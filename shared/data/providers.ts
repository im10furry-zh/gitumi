/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Catalog, Feed, PR, RepoInfo } from "../api.ts"
import { validAccount, validProject } from "../source.ts"
import { ApiError, nowSeconds, validBot, type Platform, type Payload } from "./client.ts"
import { labPaging, mergePage, pageSize, withPaging } from "./pagination.ts"

export type GitHubProject = RepoInfo & { created_at: string; private: boolean; visibility?: string }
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
export type Entry = {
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
    repository?: { private?: boolean; visibility?: string }
    body?: string
    description?: string
    labels?: (string | { name: string })[]
    comments?: number
    user_notes_count?: number
    pull_request?: { merged_at?: string }
    confidential?: boolean
}
export function ghProject(p: GitHubProject): Project {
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

export function normalize(raw: Entry, target: string, labURL?: string, ownerID?: number): PR | undefined {
    const lab = !!labURL
    const user = lab ? raw.author : raw.user
    const author = user?.username || user?.login || "ghost"
    const number = lab ? raw.iid : raw.number
    if (
        !number ||
        !Number.isSafeInteger(number) ||
        number < 0 ||
        raw.confidential ||
        raw.repository?.private ||
        (raw.repository?.visibility && raw.repository.visibility !== "public") ||
        !raw.updated_at ||
        !raw.created_at ||
        (ownerID && user?.id !== ownerID)
    )
        return
    if (!validAccount(author, lab) && !(validBot(author) && !lab)) return
    const root = lab ? labURL + "/" : "https://api.github.com/repos/"
    const source = lab ? raw.web_url : raw.repository_url
    if (!source?.startsWith(root)) return
    const path = source.slice(root.length)
    const suffix = "/-/merge_requests/" + number
    if (lab && !path.endsWith(suffix)) return
    const repo = lab ? path.slice(0, -suffix.length) : path
    if (!validProject(repo, lab) || (target && target.toLowerCase() !== repo.toLowerCase())) return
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

export type SearchResponse = { items: Entry[]; total_count: number; incomplete_results?: boolean }
const incompleteWarning = "本次结果不完整，正在显示上次同步的数据"

async function githubPage(api: Platform, name: string, page: number, prev: Feed | null) {
    const repo = name.includes("/")
    const q = encodeURIComponent((repo ? "repo:" : "author:") + name + " is:pr is:public")
    const path = "/search/issues?q=" + q + "&sort=created&order=desc&per_page=" + pageSize + "&page=" + page
    // A continuation is already scoped to a verified subject. Fetch exactly
    // one search page, independently of the metadata rate-limit bucket.
    const metadata = async () => {
        if (page > 1 && prev) return { project: prev.project, user: prev.user }
        if (repo) {
            const info = await project(api, name)
            if (info.full_name.toLowerCase() !== name.toLowerCase()) throw new ApiError("找不到公开仓库", 404)
            return {
                project: info,
                user: { login: info.full_name, name: info.full_name, bio: info.description },
            }
        }
        const { user } = await account(api, name)
        if (user.login.toLowerCase() !== name.toLowerCase())
            throw new ApiError("没有找到这个 GitHub 用户，请检查用户名", 404)
        return { project: undefined, user }
    }
    const [profile, search] = await Promise.allSettled([metadata(), api.json<SearchResponse>(path)])
    if (
        profile.status === "rejected" &&
        !(profile.reason instanceof ApiError && profile.reason.status === 429)
    )
        throw profile.reason
    if (search.status === "rejected") throw search.reason
    const { items, total_count: total, incomplete_results: incomplete } = search.value
    if (!Array.isArray(items) || !Number.isSafeInteger(total) || total < 0)
        throw new ApiError("暂时无法访问 GitHub，请检查网络后重试")
    const rows: PR[] = []
    let author = ""
    for (const entry of items.slice(0, pageSize)) {
        if (!repo && entry.user?.login?.toLowerCase() !== name.toLowerCase()) continue
        if (!entry.pull_request) continue
        const p = normalize(entry, repo ? name : "")
        if (!p) continue
        if (!repo) author = entry.user?.login ?? ""
        rows.push(p)
    }
    let identity
    if (profile.status === "fulfilled") identity = profile.value
    else if (prev) identity = { project: prev.project, user: prev.user }
    else if (author) {
        // A public PR explicitly authored by this login proves the account
        // exists. Do not invent a bio, stars or repository visibility.
        identity = { user: { login: author, name: "", bio: "" }, project: undefined }
    } else throw profile.reason
    return { ...identity, rows, total, next: total > page * pageSize, incomplete: !!incomplete }
}

async function gitlabPage(api: Platform, name: string, page: number) {
    const info = name.includes("/") ? await project(api, name) : undefined
    if (info?.noRequests) throw new ApiError("找不到公开仓库", 404)
    const person = info ? undefined : await account(api, name)
    const user = info ? { login: info.full_name, name: info.full_name, bio: info.description } : person!.user
    // No token is sent to GitLab. The anonymous API returns public MRs.
    const path = info
        ? "/projects/" + encodeURIComponent(user.login) + "/merge_requests?"
        : "/merge_requests?author_id=" + person!.id + "&"
    const response = await api.request(
        path + "scope=all&state=all&order_by=created_at&sort=desc&per_page=" + pageSize + "&page=" + page,
    )
    const entries = await response.json<Entry[]>()
    const rows: PR[] = []
    for (const entry of entries.slice(0, pageSize)) {
        const p = normalize(entry, info?.full_name ?? "", api.source.url, person?.id)
        if (p) rows.push(p)
    }
    return {
        user,
        project: info,
        rows,
        incomplete: false,
        ...labPaging(response.headers, page, entries.length),
    }
}

export async function feed(
    api: Platform,
    name: string,
    refresh = false,
    id?: number,
    more = false,
    from?: number,
): Promise<Feed> {
    const loaded = await api.store.snapshot(name, id)
    if (id && !loaded) throw new ApiError("快照已过期", 404)
    const previous = loaded ? withPaging(loaded) : null
    if (previous) {
        if (id) return previous
        if (more) {
            if (!previous.hasMore || (from !== undefined && from !== previous.pages)) return previous
        } else if (!refresh || Date.now() - Date.parse(previous.at) < 60000) return previous
    }
    const page = more && previous ? (previous.pages ?? 1) + 1 : 1
    try {
        const result = api.lab
            ? await gitlabPage(api, name, page)
            : await githubPage(api, name, page, previous)
        const { rows, total, next, incomplete, user, project } = result
        if (
            previous &&
            (incomplete ||
                (total !== undefined && rows.length === 0 && total > pageSize * (page - 1) && !api.lab) ||
                (page > 1 && total !== undefined && total < previous.items.length))
        ) {
            return { ...previous, warning: incompleteWarning }
        }
        const sameSubject = previous?.user.login.toLowerCase() === user.login.toLowerCase()
        const payload: Payload = {
            user,
            project,
            ...mergePage(sameSubject ? previous : null, rows, page, total, next, incomplete),
        }
        return await api.store.save(name, payload, previous?.id ?? 0)
    } catch (error) {
        if (!previous) throw error
        const failure =
            error instanceof ApiError ? error : new ApiError("暂时无法访问 GitHub，请检查网络后重试")
        if (failure.status === 404 || failure.status === 403) throw error
        return { ...previous, warning: failure.message, retryAt: failure.retryAt }
    }
}
