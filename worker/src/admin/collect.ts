/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { EventKind } from "../../../shared/admin.ts"
import type { Entry, SearchResponse } from "../../../shared/data/providers.ts"
import { labPaging, pageSize } from "../../../shared/data/pagination.ts"
import { validAccount, validProject } from "../../../shared/source.ts"
import { ApiError, Platform, validBot } from "../platform.ts"

export type Stream = "pr" | "issues" | "both" | "stars"
export type Update = {
    repo: string
    number: number
    kind: EventKind
    at: number
    title: string
}

type Row = Entry & {
    confidential?: boolean
    hidden?: boolean
    internal?: boolean
    private?: boolean
    issue_type?: string
    visibility?: string
}
type Node = {
    iid: string
    title: string
    type: string
    state: string
    webUrl: string
    confidential: boolean
    author: { username: string }
    createdAt: string
    updatedAt: string
    closedAt?: string
}
type Connection = {
    nodes: Node[]
    pageInfo: { hasNextPage: boolean; endCursor?: string }
}

const incomplete = () => new ApiError("上游返回的数据不完整")
const iso = (at: number) => new Date(at * 1000).toISOString().replace(".000Z", "Z")
const seconds = (value?: string) => Math.floor(Date.parse(value || "") / 1000)
const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase()

// The only links in outgoing text are built by Gitumi. Strip mentions,
// control characters and link syntax before persisting untrusted titles.
function headline(text: string) {
    return text
        .slice(0, 512)
        .normalize("NFKC")
        .split(/\s+/)
        .filter((word) => !/:\/\/|www\.|\.[a-z]{2,}(?:[/:]|\b)/i.test(word))
        .join(" ")
        .replace(/[\p{C}\s<>@/:\\.&]+/gu, " ")
        .trim()
        .slice(0, 128)
        .replace(/[\uD800-\uDBFF]$/, "")
}

function changes(api: Platform, subject: string, stream: Stream, row: Row, from: number, until: number) {
    const number = api.lab ? row.iid : row.number
    const author = api.lab ? row.author?.username : row.user?.login
    const issue = api.lab ? stream === "issues" : !row.pull_request
    if (
        !number ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        !author ||
        (!validAccount(author, api.lab) && (api.lab || !validBot(author))) ||
        row.confidential ||
        row.hidden ||
        row.internal ||
        row.private ||
        row.repository?.private ||
        (row.visibility && row.visibility !== "public") ||
        (row.repository?.visibility && row.repository.visibility !== "public") ||
        (row.issue_type && row.issue_type !== "issue") ||
        (stream === "pr" && issue) ||
        (stream === "issues" && !issue) ||
        !["opened", "open", "closed", "merged"].includes(row.state)
    )
        return []
    const root = api.lab ? api.source.url + "/" : "https://api.github.com/repos/"
    const url = api.lab ? row.web_url : row.repository_url
    if (!url?.startsWith(root)) return []
    const path = url.slice(root.length)
    const boundary = api.lab ? path.lastIndexOf("/-/") : path.length
    if (api.lab) {
        const paths = issue ? ["issues", "work_items"] : ["merge_requests"]
        if (!paths.some((section) => path.slice(boundary) === "/-/" + section + "/" + number)) return []
    }
    const repo = path.slice(0, boundary)
    if (!validProject(repo, api.lab) || !same(subject.includes("/") ? repo : author, subject)) return []
    const updated = seconds(row.updated_at)
    if (!(updated >= from && updated <= until)) return []
    const result: Update[] = []
    const add = (kind: EventKind, date?: string) => {
        const at = seconds(date)
        if (at >= from && at <= until && at <= updated) {
            result.push({ repo, number, title: headline(row.title || ""), kind, at })
        }
    }
    add(issue ? "issue" : "open", row.created_at)
    const merged = row.pull_request?.merged_at || row.merged_at
    if (!issue && (merged || row.state === "merged")) add("merge", merged)
    else if (row.state === "closed") add(issue ? "resolve" : "close", row.closed_at)
    return result
}

// The anonymous GitLab.com REST endpoint for instance-wide issues rejects
// scope=all. Request the same time range through its public GraphQL API.
async function authoredIssues(api: Platform, subject: string, from: number, until: number, cursor?: string) {
    const response = await api.request("", {
        query: `query Activity($name:String!, $from:Time!, $until:Time!, $cursor:String) {
            issues(authorUsername:$name, confidential:false, updatedAfter:$from, updatedBefore:$until,
                sort:UPDATED_ASC, first:100, after:$cursor) {
                nodes { iid title type state webUrl confidential author { username } createdAt updatedAt closedAt }
                pageInfo { endCursor hasNextPage }
            }
        }`,
        variables: { name: subject, from: iso(from - 1), until: iso(until + 1), cursor: cursor ?? null },
    })
    const data = await response.json<{ data?: { issues?: Connection }; errors?: unknown[] }>()
    const result = data.data?.issues
    if (data.errors?.length || !result?.pageInfo || !Array.isArray(result.nodes)) throw incomplete()
    const { hasNextPage, endCursor } = result.pageInfo
    if (hasNextPage && (!endCursor || endCursor === cursor)) throw incomplete()
    const rows = result.nodes.map((item): Row => ({
        iid: Number(item.iid),
        state: item.state.toLowerCase(),
        issue_type: item.type.toLowerCase(),
        title: item.title,
        web_url: item.webUrl,
        confidential: item.confidential,
        author: item.author,
        created_at: item.createdAt,
        updated_at: item.updatedAt,
        closed_at: item.closedAt,
    }))
    return { rows, next: hasNextPage, cursor: endCursor }
}

async function entries(
    api: Platform,
    subject: string,
    stream: Stream,
    from: number,
    until: number,
    page: number,
    cursor?: string,
): Promise<{ rows: Row[]; next: boolean; cursor?: string }> {
    const project = subject.includes("/")
    const pagination = "&per_page=" + pageSize + "&page=" + page
    if (!api.lab) {
        const type = stream === "both" ? "" : stream === "pr" ? " is:pr" : " is:issue"
        const query =
            (project ? "repo:" : "author:") +
            subject +
            " is:public" +
            type +
            " updated:" +
            iso(from) +
            ".." +
            iso(until)
        const result = await api.json<SearchResponse>(
            "/search/issues?q=" + encodeURIComponent(query) + "&sort=updated&order=asc" + pagination,
        )
        const { items: rows, total_count: total } = result
        const seen = (page - 1) * pageSize + rows?.length
        if (
            result.incomplete_results ||
            !Array.isArray(rows) ||
            !Number.isSafeInteger(total) ||
            total < seen ||
            (total > seen && rows.length < pageSize)
        )
            throw incomplete()
        return { rows, next: seen < total }
    }
    if (!project && stream === "issues" && api.source.url === "https://gitlab.com")
        return authoredIssues(api, subject, from, until, cursor)
    const path =
        (project ? "/projects/" + encodeURIComponent(subject) : "") +
        (stream === "issues" ? "/issues?confidential=false&issue_type=issue&" : "/merge_requests?") +
        (project ? "" : "author_username=" + encodeURIComponent(subject) + "&") +
        "scope=all&state=all&order_by=updated_at&sort=asc&updated_after=" +
        iso(from) +
        "&updated_before=" +
        iso(until + 1) +
        pagination
    const response = await api.request(path)
    const rows = await response.json<Row[]>()
    if (!Array.isArray(rows)) throw incomplete()
    const { next, total } = labPaging(response.headers, page, rows.length)
    if (total !== undefined && total > (page - 1) * pageSize + rows.length && rows.length < pageSize)
        throw incomplete()
    return { rows, next }
}

async function starCount(api: Platform, subject: string) {
    if (!validProject(subject, api.lab)) throw incomplete()
    const raw = await api.json<{
        full_name?: string
        path_with_namespace?: string
        visibility?: string
        private?: boolean
        stargazers_count?: number
        star_count?: number
    }>(api.lab ? "/projects/" + encodeURIComponent(subject) : "/repos/" + subject)
    const name = api.lab ? raw.path_with_namespace : raw.full_name
    const count = api.lab ? raw.star_count : raw.stargazers_count
    if (
        !name ||
        !same(name, subject) ||
        (api.lab ? raw.visibility !== "public" : raw.private !== false) ||
        (raw.visibility && raw.visibility !== "public") ||
        count == null ||
        !Number.isSafeInteger(count) ||
        count < 0
    )
        throw incomplete()
    return count
}

export type Cursor = { at: number; high?: number; catchingUp?: boolean }

export async function collect(
    api: Platform,
    subject: string,
    stream: Stream,
    cursor: Cursor | undefined,
    now: number,
    reserve: () => void,
): Promise<{ updates: Update[]; cursor: Cursor }> {
    if (!api.valid(subject)) throw incomplete()
    if (stream === "stars") {
        reserve()
        const count = await starCount(api, subject)
        const high = Math.floor(count / 100) * 100
        const previous = cursor?.high ?? high
        // Track the highest milestone for this repository only. Fluctuations
        // around the boundary must not repeat a notification.
        const updates: Update[] =
            high > previous ? [{ repo: subject, number: high, kind: "star", title: "", at: now }] : []
        return { updates, cursor: { at: now, high: Math.max(high, previous) } }
    }
    if (!cursor) return { updates: [], cursor: { at: now } }
    const from = cursor.catchingUp ? cursor.at + 1 : cursor.at - 600
    const updates: Update[] = []
    let after: string | undefined
    for (let page = 1; page <= 4; page++) {
        reserve()
        const {
            rows,
            next,
            cursor: continuation,
        } = await entries(api, subject, stream, from, now, page, after)
        if (rows.length > pageSize || (next && !rows.length)) throw incomplete()
        for (const row of rows) updates.push(...changes(api, subject, stream, row, from, now))
        if (!next) return { updates, cursor: { at: now } }
        after = continuation
        if (page === 4) {
            // Keep the entire boundary second for the next run. Do not lose
            // rows tied on updated_at when a busy project spans many pages.
            const at = seconds(rows.at(-1)?.updated_at) - 1
            if (!(at > cursor.at && at < now)) throw incomplete()
            return { updates: updates.filter((item) => item.at <= at), cursor: { at, catchingUp: true } }
        }
    }
    throw incomplete()
}
