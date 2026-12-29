/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { keyFor, type PR, type Diff } from "../api.ts"
import { ApiError, type Platform } from "./client.ts"
import { project } from "./providers.ts"

export async function body(api: Platform, p: PR) {
    if (!p.long) return { body: p.body }
    const path = api.lab
        ? "/projects/" + encodeURIComponent(p.repo) + "/merge_requests/" + p.number
        : "/repos/" + p.repo + "/issues/" + p.number
    // This endpoint always uses public-only access, including for large text.
    const data = await api.json<{
        description?: string
        body?: string
        updated_at: string
        confidential?: boolean
    }>(path)
    if (data.updated_at !== p.updated || data.confidential) throw new ApiError("未找到对应的 PR", 404)
    return { body: data.body ?? data.description ?? "" }
}

function decode64(encoded: string) {
    const data = atob(encoded.replace(/\s/g, ""))
    return new TextDecoder().decode(Uint8Array.from(data, (c) => c.charCodeAt(0)))
}

export async function readme(api: Platform, name: string) {
    const repo = name.includes("/") ? name : name + "/" + name
    try {
        return await api.cached(
            "readme:" + repo,
            async () => {
                let body = ""
                if (api.lab) {
                    const info = await project(api, repo)
                    if (!info.restricted) {
                        const res = await api.request(
                            "/projects/" +
                                encodeURIComponent(repo) +
                                "/repository/files/" +
                                encodeURIComponent(info.readme ?? "README.md") +
                                "/raw?ref=HEAD",
                        )
                        body = await res.text()
                    }
                } else {
                    const file = await api.json<{ encoding: string; content: string }>(
                        "/repos/" + repo + "/readme",
                    )
                    if (file.encoding === "base64" && file.content.length < 1500000)
                        body = decode64(file.content)
                }
                return { repo, body: body.slice(0, 1048576) }
            },
            21600,
        )
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) return { repo, body: "" }
        return { repo, body: "", error: error instanceof ApiError ? error.message : "未能加载仓库数据" }
    }
}

async function githubChanges(api: Platform, p: PR, extras: boolean, previous?: Diff): Promise<Diff> {
    const path = "/repos/" + p.repo + "/pulls/" + p.number
    let result = previous ? { ...previous } : undefined
    if (!result) {
        const raw = await api.json<Diff & { updated_at: string; base: { repo: { private: boolean } } }>(path)
        if (raw.updated_at !== p.updated || raw.base?.repo?.private !== false)
            throw new ApiError("暂无代码变更明细", 404)
        const { additions, deletions, changed_files, commits, review_comments } = raw
        result = { additions, deletions, changed_files, commits, review_comments }
    }
    if (!extras || api.lowBudget?.()) return result
    // A card preview has already paid for its basic counts. Only fetch the
    // missing optional fields when someone opens the full dialog.
    if (!result.languages) {
        result.languages = await api
            .cached(
                "languages:" + p.repo,
                () => api.json<Record<string, number>>("/repos/" + p.repo + "/languages"),
                86400,
            )
            .catch(() => undefined)
    }
    if (result.review_count == null && !api.lowBudget?.()) {
        try {
            const r = await api.request(path + "/reviews?per_page=1")
            const link = r.headers.get("link") || ""
            const last = link
                .split(",")
                .find((part) => part.includes('rel="last"'))
                ?.match(/[?&]page=(\d+)/)
            const rows = await r.json<unknown[]>()
            if (last) result.review_count = Number(last[1])
            else if (!link) result.review_count = rows.length
        } catch {
            /* Keep valid change counts if reviews are unavailable. */
        }
    }
    return result
}

async function labChanges(api: Platform, p: PR): Promise<Diff> {
    const response = await api.request("", {
        query: "query Stats($path: ID!, $number: String!) { project(fullPath: $path) { fullPath visibility mergeRequest(iid: $number) { iid updatedAt commitCount diffStatsSummary { additions deletions fileCount } } } }",
        variables: { path: p.repo, number: String(p.number) },
    })
    type MR = {
        iid: string
        updatedAt: string
        commitCount: number
        diffStatsSummary: { additions: number; deletions: number; fileCount: number }
    }
    const data = await response.json<{
        data?: { project?: { fullPath: string; visibility: string; mergeRequest?: MR } }
    }>()
    const repo = data.data?.project,
        mr = repo?.mergeRequest,
        d = mr?.diffStatsSummary
    if (
        !repo ||
        repo.visibility?.toLowerCase() !== "public" ||
        repo.fullPath !== p.repo ||
        !d ||
        !mr ||
        Number(mr.iid) !== p.number ||
        Math.floor(Date.parse(mr.updatedAt) / 1000) !== Math.floor(Date.parse(p.updated) / 1000) ||
        ![d.additions, d.deletions, d.fileCount, mr.commitCount].every(Number.isInteger)
    )
        throw new ApiError("暂无代码变更明细", 404)
    return {
        additions: d.additions,
        deletions: d.deletions,
        commits: mr.commitCount,
        changed_files: d.fileCount,
        review_comments: 0,
    }
}

export async function changes(api: Platform, p: PR, extras: boolean, prev?: Diff) {
    const key = "changes:" + keyFor(p)
    if (prev && (api.lab || !extras || (prev.languages && prev.review_count != null))) return prev
    try {
        const data = api.lab ? await labChanges(api, p) : await githubChanges(api, p, extras, prev)
        await api.store.put(key, data, 86400)
        return data
    } catch (error) {
        if (prev) return prev
        if (error instanceof ApiError && error.status === 429) throw error
        return null
    }
}
