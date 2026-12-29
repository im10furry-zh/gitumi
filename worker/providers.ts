/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Catalog, RepoInfo } from "../web/src/charts.ts"
import type { Feed, PR } from "../web/src/model.ts"
import { validAccount, validProject } from "../web/src/source.ts"
import { ApiError, nowSeconds, validBot, type Platform } from "./platform.ts"
import type { Payload } from "./store.ts"

type GitHubProject = RepoInfo & { created_at: string; private: boolean; visibility?: string }
type LabProject = {
    path_with_namespace: string
    visibility: string
    description?: string
    star_count: number
    forks_count: number
    created_at: string
    forked_from_project?: LabProject
    avatar_url?: string
    readme_url?: string
    repository_access_level?: string
    merge_requests_access_level?: string
}
export type Project = RepoInfo & {
    created_at: string
    readme?: string
    restricted?: boolean
    noRequests?: boolean
}
type User = {
    id?: number
    name?: string
    bio?: string
    login?: string
    username?: string
    avatar_url?: string
    type?: string
    bot?: boolean
    private_profile?: boolean
}
type Entry = {
    title: string
    state: string
    draft?: boolean
    created_at: string
    updated_at: string
    merged_at?: string
    closed_at?: string
    number?: number
    iid?: number
    user?: User
    author?: User
    web_url?: string
    repository_url?: string
    body?: string
    description?: string
    labels?: (string | { name: string })[]
    comments?: number
    user_notes_count?: number
    pull_request?: { merged_at?: string }
    confidential?: boolean
}
function ghProject(p: GitHubProject): Project {
    if (p.private || (p.visibility && p.visibility !== "public") || !validProject(p.full_name, false))
        throw new ApiError("找不到公开仓库", 404)
    return {
        full_name: p.full_name,
        fork: p.fork,
        description: p.description ?? "",
        language: p.language ?? "",
        created_at: p.created_at,
        forks_count: p.forks_count,
        stargazers_count: p.stargazers_count,
        ...(p.parent && validProject(p.parent.full_name, false)
            ? { parent: { full_name: p.parent.full_name } }
            : {}),
    }
}
function labProject(p: LabProject): Project {
    if (p.visibility !== "public" || !validProject(p.path_with_namespace, true))
        throw new ApiError("找不到公开仓库", 404)
    const parent = p.forked_from_project
    const readme = p.readme_url?.split("/").at(-1) || ""
    return {
        full_name: p.path_with_namespace,
        fork: !!parent,
        description: p.description ?? "",
        language: "",
        created_at: p.created_at,
        forks_count: p.forks_count,
        stargazers_count: p.star_count,
        restricted: ["private", "disabled"].includes(p.repository_access_level ?? ""),
        noRequests: p.merge_requests_access_level === "private",
        readme: /^readme[.\w-]*$/i.test(readme) ? readme : "README.md",
        ...(parent?.visibility === "public" && validProject(parent.path_with_namespace, true)
            ? { parent: { full_name: parent.path_with_namespace } }
            : {}),
    }
}

export async function project(api: Platform, name: string) {
    if (!validProject(name, api.lab)) throw new ApiError("仓库名称无效", 400)
    return api.cached<Project>("project:" + name, async () => {
        let info: Project
        if (api.lab) {
            const raw = await api.json<LabProject>("/projects/" + encodeURIComponent(name))
            info = labProject(raw)
            await api.remember(info.full_name, raw.avatar_url)
        } else info = ghProject(await api.json<GitHubProject>("/repos/" + name))
        await api.store.observe(info.full_name, info.stargazers_count)
        return info
    })
}
async function account(api: Platform, name: string) {
    return api.cached(
        "account:" + name,
        async () => {
            const u = api.lab
                ? (await api.json<User[]>("/users?username=" + encodeURIComponent(name))).find(
                      (x) => x.username?.toLowerCase() === name.toLowerCase(),
                  )
                : await api.json<User>("/users/" + name)
            const login = u?.username ?? u?.login
            if (!u || !login || !validAccount(login, api.lab) || (api.lab && !u.id))
                throw new ApiError("没有找到这个 GitHub 用户，请检查用户名", 404)
            if (!u.private_profile) await api.remember(login, u.avatar_url)
            return {
                id: u.id,
                user: { login, name: u.name ?? "", bio: u.private_profile ? "" : (u.bio ?? "") },
            }
        },
        21600,
    )
}

export async function catalog(api: Platform, name: string) {
    if (!validAccount(name, api.lab)) throw new ApiError("请输入用户名或 owner/repo", 400)
    return api.cached<Catalog>("catalog:" + name, async () => {
        const repos: Project[] = []
        const user = api.lab ? await account(api, name) : undefined
        let partial = false
        // Retrieve public, owned projects only. An upstream repository's
        // popularity never contributes to a developer's personal numbers.
        for (let page = 1; page <= 3; page++) {
            const endpoint = api.lab
                ? `/users/${user!.id}/projects?visibility=public`
                : `/users/${name}/repos?type=owner&sort=updated`
            const r = await api.request(endpoint + "&per_page=100&page=" + page)
            const list = api.lab
                ? (await r.json<LabProject[]>()).filter((p) => p.visibility === "public").map(labProject)
                : (await r.json<GitHubProject[]>())
                      .filter((p) => !p.private && (!p.visibility || p.visibility === "public"))
                      .map(ghProject)
            repos.push(...list.filter((r) => r.full_name.toLowerCase().startsWith(name.toLowerCase() + "/")))
            partial = !!r.headers.get("x-next-page") || !!r.headers.get("link")?.includes('rel="next"')
            if (!partial) break
        }
        repos.sort((a, b) => b.stargazers_count - a.stargazers_count)
        return { repos, checked: nowSeconds(), partial }
    })
}

function normalize(api: Platform, raw: Entry, target: string, ownerID?: number): PR | undefined {
    const user = api.lab ? raw.author : raw.user
    const author = user?.username || user?.login || "ghost"
    const number = raw.iid || raw.number
    if (
        !number ||
        raw.confidential ||
        !raw.updated_at ||
        !raw.created_at ||
        (ownerID && user?.id !== ownerID)
    )
        return
    if (!validAccount(author, api.lab) && !(validBot(author) && !api.lab)) return
    const root = api.source.url + "/"
    const repo = api.lab
        ? raw.web_url?.startsWith(root)
            ? raw.web_url.slice(root.length).split("/-/merge_requests/")[0]
            : ""
        : raw.repository_url?.replace(/^https:\/\/api\.github\.com\/repos\//, "")
    if (!repo || !validProject(repo, api.lab) || (target && target.toLowerCase() !== repo.toLowerCase()))
        return
    const merged = raw.pull_request?.merged_at || raw.merged_at || ""
    const body = raw.body ?? raw.description ?? ""
    const limit = 2048
    return {
        number,
        repo,
        title: (raw.title || "").slice(0, 512),
        draft: !!raw.draft,
        created: raw.created_at,
        updated: raw.updated_at,
        closed: raw.closed_at || "",
        merged,
        state: merged || raw.state === "merged" ? "merged" : raw.state === "closed" ? "closed" : "open",
        labels: (raw.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)).slice(0, 50),
        comments: raw.comments ?? raw.user_notes_count ?? 0,
        body: body.length > limit ? body.slice(0, limit) + "…" : body,
        long: body.length > limit,
        ...(target ? { author, bot: user?.bot || user?.type === "Bot" || validBot(author) } : {}),
    }
}

async function collect(api: Platform, name: string, prev: Feed | null): Promise<Payload> {
    const repo = name.includes("/")
    const info = repo
        ? await project(api, name).catch((e) => {
              if (e instanceof ApiError && e.status === 429 && prev?.project) return prev.project as Project
              throw e
          })
        : undefined
    const person = repo
        ? undefined
        : await account(api, name).catch((e) => {
              if (!api.lab && prev && e instanceof ApiError && e.status === 429)
                  return { user: prev.user, id: undefined }
              throw e
          })
    if (info?.noRequests) throw new ApiError("找不到公开仓库", 404)
    const user = info ? { login: info.full_name, name: info.full_name, bio: info.description } : person!.user
    let list: Entry[],
        total: number,
        partial = false
    if (api.lab) {
        // No token is sent to GitLab. The anonymous API returns public MRs.
        const path = info
            ? "/projects/" + encodeURIComponent(user.login) + "/merge_requests?"
            : "/merge_requests?author_id=" + person!.id + "&"
        const response = await api.request(
            path + "scope=all&state=all&order_by=created_at&sort=desc&per_page=100",
        )
        list = await response.json<Entry[]>()
        total = Number(response.headers.get("x-total")) || list.length
        partial =
            !!response.headers.get("x-next-page") || !!response.headers.get("link")?.includes('rel="next"')
    } else {
        const q = encodeURIComponent((repo ? "repo:" : "author:") + user.login + " is:pr is:public")
        const response = await api.json<{
            items: Entry[]
            total_count: number
            incomplete_results?: boolean
        }>("/search/issues?q=" + q + "&sort=created&order=desc&per_page=100")
        list = response.items
        total = response.total_count
        partial = !!response.incomplete_results
    }
    const seen = new Set<string>(),
        items: PR[] = []
    for (const entry of list.slice(0, 100)) {
        const p = normalize(api, entry, info?.full_name ?? "", api.lab ? person?.id : undefined)
        if (!p || seen.has(p.repo + "#" + p.number)) continue
        seen.add(p.repo + "#" + p.number)
        items.push(p)
    }
    items.sort((a, b) => b.updated.localeCompare(a.updated))
    return { user, project: info, items, total, partial: partial || items.length !== total }
}

export async function feed(api: Platform, name: string, refresh = false, id?: number) {
    const previous = await api.store.snapshot(name, id)
    if (id && !previous) throw new ApiError("快照已过期", 404)
    if (previous && (id || !refresh || Date.now() - Date.parse(previous.at) < 60000)) return previous
    try {
        const result = await collect(api, name, previous)
        if (previous && result.partial && result.items.length < Math.min(previous.items.length, result.total))
            return { ...previous, warning: "本次结果不完整，正在显示上次同步的数据" }
        return await api.store.save(name, result)
    } catch (error) {
        if (!previous) throw error
        const failure =
            error instanceof ApiError ? error : new ApiError("暂时无法访问 GitHub，请检查网络后重试")
        if (failure.status === 404 || failure.status === 403) throw error
        return { ...previous, warning: failure.message, retryAt: failure.retryAt }
    }
}
