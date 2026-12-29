/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { keyFor, type PR, type Diff } from "../../shared/api.ts"
import { validAccount } from "../../shared/source.ts"
import { ApiError, validBot, type Platform } from "./platform.ts"
import { project } from "./providers.ts"

export async function item(api: Platform, name: string, id: number, key: string) {
    const snapshot = await api.store.snapshot(name, id)
    if (!snapshot) throw new ApiError("快照已过期", 404)
    const p = snapshot.items.find((p) => keyFor(p) === key)
    if (!p) throw new ApiError("未找到对应的 PR", 404)
    return p
}

export async function body(api: Platform, p: PR) {
    if (!p.long) return { body: p.body }
    const path = api.lab
        ? "/projects/" + encodeURIComponent(p.repo) + "/merge_requests/" + p.number
        : "/repos/" + p.repo + "/issues/" + p.number
    // Re-check the target's public visibility before retrieving any text.
    if (!api.lab) await project(api, p.repo)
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
                const info = await project(api, repo)
                let body = ""
                if (api.lab) {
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

async function githubChanges(api: Platform, p: PR, extras: boolean): Promise<Diff> {
    const path = "/repos/" + p.repo + "/pulls/" + p.number
    const raw = await api.json<Diff & { updated_at: string; base: { repo: { private: boolean } } }>(path)
    if (raw.updated_at !== p.updated || raw.base?.repo?.private !== false)
        throw new ApiError("暂无代码变更明细", 404)
    const { additions, deletions, changed_files, commits, review_comments } = raw
    const result: Diff = { additions, deletions, changed_files, commits, review_comments }
    if (!extras) return result
    try {
        result.languages = await api.cached(
            "languages:" + p.repo,
            () => api.json<Record<string, number>>("/repos/" + p.repo + "/languages"),
            86400,
        )
        const r = await api.request(path + "/reviews?per_page=1")
        const link = r.headers.get("link") || ""
        const last = link
            .split(",")
            .find((part) => part.includes('rel="last"'))
            ?.match(/[?&]page=(\d+)/)
        if (last) result.review_count = Number(last[1])
        else if (!link) result.review_count = (await r.json<unknown[]>()).length
    } catch {
        /* Optional metadata must not hide valid line counts. */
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

export async function changes(api: Platform, p: PR, extras: boolean) {
    const key = "changes:" + keyFor(p)
    const prev = await api.store.get<Diff>(key)
    if (prev && (api.lab || !extras || (prev.languages && prev.review_count != null))) return prev
    try {
        const data = api.lab ? await labChanges(api, p) : await githubChanges(api, p, extras)
        await api.store.put(key, data, 86400)
        return data
    } catch (error) {
        if (prev) return prev
        if (error instanceof ApiError && error.status === 429) throw error
        return null
    }
}

export async function avatar(api: Platform, name: string) {
    let src = ""
    if (!api.lab && (validAccount(name, false) || validBot(name)))
        src = "https://avatars.githubusercontent.com/" + encodeURIComponent(name) + "?s=160"
    if (api.lab && api.valid(name)) {
        src = (await api.store.get<string>("image:" + name)) ?? ""
        if (!src.startsWith(api.source.url + "/")) {
            if (name.includes("/")) return new Response(null, { status: 204 })
            try {
                const u = await api.cached(
                    "avatar:" + name,
                    async () => {
                        const rows = await api.json<
                            { username: string; avatar_url?: string; private_profile?: boolean }[]
                        >("/users?username=" + encodeURIComponent(name))
                        return (
                            rows.find(
                                (u) => u.username.toLowerCase() === name.toLowerCase() && !u.private_profile,
                            )?.avatar_url || ""
                        )
                    },
                    86400,
                )
                if (
                    u.startsWith(api.source.url + "/") &&
                    new URL(u).origin === new URL(api.source.url).origin
                )
                    src = u
            } catch {
                /* The UI has an initials fallback. */
            }
        }
    }
    if (!src) return new Response(null, { status: 204 })
    const r = await fetch(src, { redirect: "manual", signal: AbortSignal.timeout(7000) }).catch(() => null)
    const type = r?.headers.get("content-type")?.split(";")[0] ?? ""
    if (
        !r?.ok ||
        !/^image\/(png|jpeg|webp|gif)$/.test(type) ||
        Number(r.headers.get("content-length")) > 1024 * 1024
    )
        return new Response(null, { status: 204 })
    return new Response(r.body, {
        headers: {
            "Content-Type": type,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "public,max-age=86400",
        },
    })
}
