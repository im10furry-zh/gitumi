/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Issue, IssuePage } from "../api.ts"
import { validAccount, validProject } from "../source.ts"
import { ApiError, validBot, type Platform } from "./client.ts"
import { labPaging, pageSize } from "./pagination.ts"
import { project, type Entry } from "./providers.ts"

type RawIssue = Entry & {
    hidden?: boolean
    internal?: boolean
    issue_type?: string
    private?: boolean
    visibility?: string
}
type Search = { items: RawIssue[]; total_count?: number; incomplete_results?: boolean }
const ttl = 300
const maxPage = 10
const pageNumber = /^(?:[1-9]|10)$/
const preview = 1200
export const issueBodyPrefix = "issues:v2:bodies:"
export const issueBodyBudget = 352 * 1024
type PageBodies = Pick<IssuePage, "at" | "items">
const bodyKey = (api: Platform, name: string, page: number) =>
    issueBodyPrefix + api.source.url + ":" + name.toLowerCase() + ":" + page
const absent = () => new ApiError("未找到对应的 Issue", 404)
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const listKey = (name: string, page: number) => "issues:v2:" + name.toLowerCase() + ":page:" + page

// HTML and sitemaps may read an existing public page without initiating a search.
export async function cachedIssues(api: Platform, name: string) {
    const saved = await api.store.get<IssuePage>(listKey(name, 1))
    const age = saved ? Date.now() - Date.parse(saved.at) : NaN
    if (
        !saved ||
        saved.page !== 1 ||
        saved.warning ||
        saved.retryAt ||
        !Number.isFinite(age) ||
        age < 0 ||
        age >= ttl * 1000
    )
        return
    const project = name.includes("/")
    const items = saved.items.filter(
        (p) =>
            same(project ? p.repo : p.author, name) &&
            validProject(p.repo, api.lab) &&
            Number.isSafeInteger(p.number) &&
            p.number > 0,
    )
    return { ...saved, items }
}

export async function publicIssue(
    api: Platform,
    name: string,
    repo: string,
    number: number,
    first?: IssuePage,
) {
    const row = first?.items.find((i) => i.number === number && same(i.repo, repo))
    if (row && first) {
        if (!row.long) return row
        const full = await fromList(api, name, first.page, repo, number, row.updated).catch(() => undefined)
        return full?.items[0] ?? row
    }
    const data = await issues(api, name, new URLSearchParams({ repo, number: String(number) }))
    const issue = data.items.find(
        (i) =>
            i.number === number && same(i.repo, repo) && same(name.includes("/") ? i.repo : i.author, name),
    )
    if (!issue) throw absent()
    return issue
}

// The UI sorts by update time. Give the first screen priority, reserving
// space for shorter rows so one large description cannot evict every other entry.
async function saveBodies(api: Platform, name: string, page: number, at: string, rows: Issue[]) {
    if (!rows.length) return
    const items: Issue[] = []
    const encoder = new TextEncoder()
    let remaining = issueBodyBudget - 128
    const add = (issue: Issue, reserve = 0) => {
        if (issue.body.length > remaining - reserve) return
        const size = encoder.encode(JSON.stringify(issue)).byteLength + 1
        if (size > remaining - reserve) return
        items.push(issue)
        remaining -= size
    }
    rows.sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))
    for (const issue of rows.slice(0, 8)) add(issue, issueBodyBudget / 4)
    const rest = rows.filter((issue) => !items.includes(issue))
    for (const issue of rest.sort((a, b) => a.body.length - b.body.length)) add(issue)
    if (items.length) await api.store.put(bodyKey(api, name, page), { at, items }, ttl)
}

function validTime(value: string) {
    if (
        !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
            value,
        ) ||
        !Number.isFinite(Date.parse(value))
    )
        return false
    const day = value.slice(0, 10)
    return new Date(day).toISOString().slice(0, 10) === day
}

async function fromList(
    api: Platform,
    name: string,
    page: number,
    repo: string,
    number: number,
    updated: string,
): Promise<IssuePage | undefined> {
    const saved = await api.store.get<PageBodies>(bodyKey(api, name, page))
    if (!saved) return
    const age = Date.now() - Date.parse(saved.at)
    if (!Number.isFinite(age) || age < 0 || age >= ttl * 1000) return
    const issue = saved.items.find(
        (i) =>
            i.number === number &&
            i.updated === updated &&
            same(i.repo, repo) &&
            same(name.includes("/") ? i.repo : i.author, name),
    )
    if (issue) return { items: [issue], at: saved.at, total: 1, hasMore: false, page: 1 }
}

// The GitHub issue endpoint also returns PRs. Verify the actual response
// belongs to this user or repository before allowing it into the cache.
function normalize(api: Platform, name: string, row: RawIssue, full: boolean): Issue | undefined {
    const number = api.lab ? row.iid : row.number
    if (
        !number ||
        number < 1 ||
        !Number.isSafeInteger(number) ||
        row.pull_request ||
        row.hidden ||
        row.confidential ||
        row.internal ||
        row.private ||
        row.repository?.private ||
        (row.repository?.visibility && row.repository.visibility !== "public") ||
        (row.visibility && row.visibility !== "public") ||
        (row.issue_type && row.issue_type !== "issue") ||
        !Number.isFinite(Date.parse(row.created_at)) ||
        !Number.isFinite(Date.parse(row.updated_at)) ||
        !["opened", "open", "closed"].includes(row.state)
    )
        return
    const author = api.lab ? row.author?.username : row.user?.login
    if (!author || (!validAccount(author, api.lab) && (api.lab || !validBot(author)))) return
    const root = api.lab ? api.source.url + "/" : "https://api.github.com/repos/"
    const source = api.lab ? row.web_url : row.repository_url
    if (!source?.startsWith(root)) return
    const path = source.slice(root.length)
    const boundary = api.lab ? path.lastIndexOf("/-/") : path.length
    // Recent GitLab versions also expose issues as work items.
    if (api.lab && !["/-/issues/" + number, "/-/work_items/" + number].includes(path.slice(boundary))) return
    const repo = path.slice(0, boundary)
    if (!validProject(repo, api.lab)) return
    if (!same(name.includes("/") ? repo : author, name)) return
    const body = (api.lab ? row.description : row.body) ?? ""
    const long = !full && body.length > preview
    return {
        author,
        repo,
        number,
        title: row.title,
        state: row.state === "closed" ? "closed" : "open",
        body: long ? body.slice(0, preview - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : body,
        long,
        comments: (api.lab ? row.user_notes_count : row.comments) ?? 0,
        labels: (row.labels ?? []).map((label) => (typeof label === "string" ? label : label.name)),
        created: row.created_at,
        updated: row.updated_at,
        closed: row.closed_at ?? "",
    }
}

type UserIssue = {
    iid: string
    title: string
    description?: string
    state: string
    type: string
    webUrl: string
    confidential: boolean
    author: { username: string }
    createdAt: string
    updatedAt: string
    closedAt?: string
    userNotesCount: number
    labels?: { nodes: { title: string }[] }
}
type Connection = { nodes: UserIssue[]; pageInfo: { endCursor?: string; hasNextPage: boolean } }

// GitLab.com rejects scope=all on the instance-wide REST endpoint. The
// author-filtered GraphQL connection supports anonymous, cursor-based reads.
async function gitlabCom(api: Platform, name: string, page: number) {
    const key = "issues:cursor:" + name.toLowerCase() + ":"
    let after = page > 1 ? await api.store.get<string>(key + page) : undefined
    // A directly linked page can outlive its cached cursor. Recover the
    // missing offsets with pageInfo alone; never fetch other pages' bodies.
    for (let i = after ? page : 1; i <= page; i++) {
        const fields =
            i === page
                ? `nodes {
            iid title description state type webUrl confidential author { username }
            createdAt closedAt updatedAt userNotesCount labels(first:10) { nodes { title } }
        }`
                : ""
        const response = await api.request("", {
            query: `query AuthoredIssues($user:String!, $cursor:String) {
                issues(authorUsername:$user, confidential:false, first:100, after:$cursor) {
                    ${fields} pageInfo { endCursor hasNextPage }
                }
            }`,
            variables: { user: name, cursor: after ?? null },
        })
        const result = await response.json<{ data?: { issues?: Connection }; errors?: unknown[] }>()
        const data = result.data?.issues
        if (result.errors?.length || !data?.pageInfo) throw new ApiError("请求失败，请稍后重试")
        const { endCursor, hasNextPage } = data.pageInfo
        if (hasNextPage) {
            if (!endCursor || after === endCursor) throw new ApiError("请求失败，请稍后重试")
            after = endCursor
            if (i < maxPage) await api.store.put(key + (i + 1), after, ttl)
        } else if (i !== page) return { rows: [], next: false }
        if (i === page) {
            const rows: RawIssue[] = data.nodes.map((n) => ({
                iid: Number(n.iid),
                title: n.title,
                description: n.description,
                state: n.state.toLowerCase(),
                issue_type: n.type?.toLowerCase() || "unknown",
                web_url: n.webUrl,
                confidential: n.confidential,
                author: n.author,
                created_at: n.createdAt,
                updated_at: n.updatedAt,
                closed_at: n.closedAt,
                user_notes_count: n.userNotesCount,
                labels: n.labels?.nodes.map((l) => l.title),
            }))
            return { rows, next: hasNextPage }
        }
    }
    throw new ApiError("无效的页码", 400)
}

async function list(api: Platform, name: string, page: number): Promise<IssuePage> {
    const repo = name.includes("/")
    const pagination = "&per_page=" + pageSize + "&page=" + page
    let rows: RawIssue[],
        next: boolean,
        total: number | undefined,
        incomplete = false
    if (api.lab && !repo && api.source.url === "https://gitlab.com") {
        const connection = await gitlabCom(api, name, page)
        rows = connection.rows
        next = connection.next
    } else if (api.lab) {
        if (repo) await project(api, name)
        const path = repo
            ? "/projects/" + encodeURIComponent(name) + "/issues?"
            : "/issues?author_username=" + encodeURIComponent(name) + "&"
        const response = await api.request(
            path +
                "scope=all&state=all&confidential=false&issue_type=issue&order_by=created_at&sort=desc" +
                pagination,
        )
        rows = await response.json<RawIssue[]>()
        const paging = labPaging(response.headers, page, rows.length)
        total = paging.total
        next = paging.next
    } else {
        const q = encodeURIComponent((repo ? "repo:" : "author:") + name + " is:issue is:public")
        const result = await api.json<Search>(
            "/search/issues?q=" + q + "&sort=created&order=desc" + pagination,
        )
        rows = result.items
        total = result.total_count
        incomplete = !!result.incomplete_results
        next = !incomplete && (total === undefined ? rows.length === pageSize : total > page * pageSize)
    }
    const seen = new Set<string>(),
        items: Issue[] = [],
        bodies: Issue[] = []
    for (const row of rows.slice(0, pageSize)) {
        const issue = normalize(api, name, row, false)
        if (!issue) continue
        const id = issue.repo.toLowerCase() + "#" + issue.number
        if (seen.has(id)) continue
        seen.add(id)
        items.push(issue)
        if (issue.long) {
            const body = api.lab ? row.description : row.body
            if (typeof body === "string") bodies.push({ ...issue, body, long: false })
        }
    }
    items.sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || b.number - a.number)
    if (items.length !== rows.length) total = page === 1 && !next ? items.length : undefined
    const hasMore = next && page < maxPage
    const at = new Date().toISOString()
    await saveBodies(api, name, page, at, bodies).catch(() => {}) // A cache miss can still use the detail endpoint.
    return {
        items,
        page,
        total,
        hasMore,
        at,
        partial: incomplete || (next && !hasMore) || items.length !== rows.length,
    }
}

async function detail(api: Platform, name: string, repo: string, number: number): Promise<IssuePage> {
    const path = api.lab ? "/projects/" + encodeURIComponent(repo) : "/repos/" + repo
    const row = await api.json<RawIssue>(path + "/issues/" + number)
    const issue = normalize(api, name, row, true)
    if (!issue || !same(issue.repo, repo) || issue.number !== number) throw absent()
    return { items: [issue], page: 1, total: 1, hasMore: false, at: new Date().toISOString() }
}

export async function issues(api: Platform, name: string, params: URLSearchParams): Promise<IssuePage> {
    if (!validAccount(name, api.lab) && !validProject(name, api.lab))
        throw new ApiError("请输入用户名或 owner/repo", 400)
    const rawPage = params.get("page") ?? "1"
    if (!pageNumber.test(rawPage)) throw new ApiError("无效的页码", 400)
    const page = Number(rawPage)
    const repo = params.get("repo"),
        number = params.get("number")
    if (repo !== null || number !== null) {
        if (!repo || !validProject(repo, api.lab)) throw new ApiError("仓库名称无效", 400)
        if (!number || !/^[1-9]\d{0,9}$/.test(number) || Number(number) > 2147483647)
            throw new ApiError("Issue 编号无效", 400)
        if (page !== 1 || (name.includes("/") && !same(name, repo))) throw new ApiError("Issue 参数无效", 400)
    }

    if (params.has("fromPage") || params.has("updated")) {
        const from = params.get("fromPage"),
            updated = params.get("updated")
        if (
            !repo ||
            !number ||
            !from ||
            !updated ||
            !pageNumber.test(from) ||
            !validTime(updated) ||
            ["fromPage", "updated", "repo", "number", "page"].some((k) => params.getAll(k).length > 1)
        )
            throw new ApiError("Issue 参数无效", 400)
        const saved = await fromList(api, name, Number(from), repo, Number(number), updated).catch(
            () => undefined,
        )
        if (saved) return saved
    }
    const key = repo
        ? "issues:" + name.toLowerCase() + ":detail:" + repo.toLowerCase() + ":" + number
        : listKey(name, page)
    let failure: ApiError | undefined
    const result = await api.cached(
        key,
        async () => {
            try {
                return await (repo ? detail(api, name, repo, Number(number)) : list(api, name, page))
            } catch (error) {
                if (error instanceof ApiError) failure = error
                throw error
            }
        },
        ttl,
    )
    if (failure || Date.now() - Date.parse(result.at) > ttl * 1000)
        return { ...result, warning: failure?.message ?? "当前显示缓存数据", retryAt: failure?.retryAt }
    return result
}
