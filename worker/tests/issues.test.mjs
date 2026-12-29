/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import worker from "../src/index.ts"
import { ApiError } from "../../shared/data/client.ts"
import { issues, issueBodyPrefix, issueBodyBudget } from "../../shared/data/issues.ts"

const host = "https://git.example/git"
const params = (fields) => new URLSearchParams(fields)
const details = (repo, number = 42) => params({ repo, number })
const reference = (repo, number = 42, fromPage = 1, updated = later) =>
    params({ repo, number, fromPage, updated })
const repo = "org/app"
const nested = "team/design/icons"
const body = "A".repeat(1198) + "🐱".repeat(16)
const first = "2026-01-02T03:04:05Z"
const later = "2026-01-02T05:06:07Z"
const issue = {
    number: 42,
    title: "Improve the export",
    state: "open",
    user: { login: "alice" },
    body,
    comments: 3,
    labels: [{ name: "api" }],
    created_at: first,
    updated_at: later,
    repository_url: "https://api.github.com/repos/" + repo,
}
const mr = {
    id: 87,
    iid: 42,
    title: "Release notes",
    state: "closed",
    author: { username: "Alice_1" },
    description: body,
    user_notes_count: 3,
    created_at: first,
    updated_at: later,
    closed_at: later,
    labels: ["docs"],
    confidential: false,
    issue_type: "issue",
    web_url: host + "/" + nested + "/-/issues/42",
}
function fixture(handler, origin) {
    const paths = [],
        writes = [],
        cache = new Map()
    const send = (path, payload) => {
        assert.ok(path.startsWith("/") || payload)
        const url = new URL("https://example.test" + path)
        paths.push(url)
        return handler(url, payload)
    }
    const api = {
        lab: !!origin,
        source: { url: origin || "https://github.com" },
        json: send,
        request: send,
        store: {
            observe: async () => {},
            get: async (k) => cache.get(k),
            put: async (k, v, ttl) => {
                writes.push({ key: k, value: v, ttl })
                cache.set(k, v)
            },
        },
        remember: async () => {},
        cached: async (key, fn, ttl) => {
            if (key.startsWith("issues:")) assert.ok(ttl > 0 && ttl <= 300)
            if (!cache.has(key)) cache.set(key, await fn())
            return cache.get(key)
        },
    }
    return { api, paths, writes }
}

test("GitHub lists use a single public Issue search, newest first, with subject-specific cache keys", async () => {
    const { api, paths } = fixture((url) => {
        assert.equal(url.pathname, "/search/issues")
        assert.equal(url.searchParams.get("per_page"), "100")
        assert.equal(url.searchParams.get("sort"), "created")
        assert.equal(url.searchParams.get("order"), "desc")
        const other = { ...issue, number: 43, created_at: later }
        return { total_count: 102, items: [issue, other, issue] }
    })
    const result = await issues(api, "alice", params({}))
    assert.equal(result.page, 1)
    assert.ok(result.hasMore)
    assert.deepEqual(
        result.items.map((p) => p.number),
        [43, 42],
    )
    assert.equal(result.items[0].author, "alice")
    assert.equal(result.items[0].comments, 3)
    assert.deepEqual(result.items[0].labels, ["api"])
    assert.ok(result.items[0].long)
    assert.ok(result.items[0].body.length <= 1200)
    assert.ok(result.items[0].body.isWellFormed())
    await issues(api, "ALICE", params({ page: 1 }))
    await issues(api, "alice", params({ page: 2 }))
    await issues(api, repo, params({ page: 1 }))
    assert.equal(paths.length, 3)
    assert.equal(paths[0].searchParams.get("q"), "author:alice is:issue is:public")
    assert.equal(paths[1].searchParams.get("page"), "2")
    assert.equal(paths[2].searchParams.get("q"), "repo:org/app is:issue is:public")
})

test("GitHub ignores embedded PRs, private records, other owners and unexpected source URLs", async () => {
    const rows = [
        issue,
        { ...issue, pull_request: {}, number: 43 },
        { ...issue, repository: { private: true }, number: 44 },
        { ...issue, visibility: "internal", number: 45 },
        { ...issue, repository_url: "https://other.invalid/repos/org/app", number: 46 },
        { ...issue, user: { login: "bob" }, number: 47 },
        { ...issue, repository_url: "https://api.github.com/repos/org/wiki", number: 48 },
    ]
    const { api } = fixture(() => ({ total_count: rows.length, items: rows }))
    const byAuthor = await issues(api, "alice", params({}))
    assert.deepEqual(
        byAuthor.items.map((row) => row.number),
        [48, 42],
    )
    const byProject = await issues(api, repo, params({}))
    assert.deepEqual(
        byProject.items.map((row) => row.number),
        [47, 42],
    )
    assert.equal(byProject.total, 2)
})

test("Issue detail verifies subject, repository and number before returning unabridged text", async () => {
    const { api, paths } = fixture(() => issue)
    const result = await issues(api, "alice", details(repo))
    assert.equal(result.items[0].body, body)
    assert.equal(result.items[0].long, false)
    assert.equal(result.items.length, 1)
    assert.equal(result.hasMore, false)
    assert.equal(paths[0].pathname, "/repos/org/app/issues/42")
    await issues(api, "Alice", details(repo))
    assert.equal(paths.length, 1)
    await assert.rejects(issues(api, "bob", details(repo)), { status: 404 })
    await assert.rejects(issues(api, "alice", details("org/else")), { status: 404 })
    await assert.rejects(issues(api, repo, details(repo, 43)), { status: 404 })
    const calls = paths.length
    await assert.rejects(issues(api, repo, details("org/else")), { status: 400 })
    assert.equal(paths.length, calls)
    const full = await issues(api, repo, details(repo))
    assert.equal(full.items[0].repo, repo)
    await assert.rejects(issues(fixture(() => ({ ...issue, pull_request: {} })).api, repo, details(repo)), {
        status: 404,
    })
})

test("GitLab filters scoped public issues and keeps a nested target's project-local IID", async () => {
    const { api, paths } = fixture((url) => {
        if (url.pathname === "/projects/team%2Fdesign%2Ficons")
            return { path_with_namespace: nested, visibility: "public", star_count: 1 }
        if (url.pathname === "/projects/team%2Fdesign%2Ficons/issues/42") return mr
        assert.equal(url.searchParams.get("scope"), "all")
        assert.equal(url.searchParams.get("confidential"), "false")
        assert.equal(url.searchParams.get("order_by"), "created_at")
        const rows = [
            mr,
            { ...mr, confidential: true },
            { ...mr, issue_type: "incident" },
            { ...mr, web_url: "https://other.invalid/team/design/icons/-/issues/42" },
            { ...mr, web_url: host + "/" + nested + "/-/merge_requests/42" },
        ]
        return Response.json(rows, { headers: { "X-Next-Page": "2" } })
    }, host)
    const one = await issues(api, nested, params({}))
    assert.equal(paths[1].pathname, "/projects/team%2Fdesign%2Ficons/issues")
    assert.equal(one.hasMore, true)
    assert.deepEqual(
        one.items.map((p) => p.number),
        [42],
    )
    assert.equal(one.items[0].repo, nested)
    assert.equal(one.items[0].author, "Alice_1")
    assert.equal(one.items[0].state, "closed")
    assert.equal(one.items[0].closed, later)
    assert.equal(one.items[0].comments, 3)
    assert.deepEqual(one.items[0].labels, ["docs"])
    const two = await issues(api, "alice_1", params({}))
    assert.equal(two.items.length, 1)
    assert.equal(paths[2].searchParams.get("author_username"), "alice_1")
    const full = await issues(api, "alice_1", details(nested))
    assert.equal(full.items[0].body, body)
    await assert.rejects(issues(api, "bob", details(nested)), { status: 404 })
    const confidential = fixture(() => ({ ...mr, confidential: true }), host)
    await assert.rejects(issues(confidential.api, nested, details(nested)), { status: 404 })
    const hidden = fixture(() => ({ visibility: "private", path_with_namespace: nested }), host)
    await assert.rejects(issues(hidden.api, nested, params({})), { status: 404 })
})

test("pagination is bounded, route validation happens before contacting either provider", async () => {
    const { api, paths } = fixture(() => ({ total_count: 2010, items: [issue] }))
    for (const page of ["0", "11", "-1", "1.5", "other", ""])
        await assert.rejects(issues(api, repo, params({ page })), { status: 400 })
    for (const n of ["-2", "0", "2/3", "1.5", "2147483648"])
        await assert.rejects(issues(api, repo, details(repo, n)), { status: 400 })
    await assert.rejects(issues(api, "alice", details("https://else.invalid/a/b")), { status: 400 })
    await assert.rejects(issues(api, "alice", params({ repo })), { status: 400 })
    await assert.rejects(issues(api, "alice", params({ number: 1 })), { status: 400 })
    await assert.rejects(issues(api, "alice", params({ page: 2, repo, number: 42 })), { status: 400 })
    await assert.rejects(issues(api, "malformed/name/path", params({})), { status: 400 })
    assert.equal(paths.length, 0)
    const tail = await issues(api, repo, params({ page: 10 }))
    assert.equal(tail.hasMore, false)
    assert.ok(tail.partial)
})

test("GitLab.com personal issues use a public author query and cached cursors", async () => {
    const { api, paths } = fixture((_, payload) => {
        assert.ok(payload.query.includes("authorUsername:$user"))
        assert.ok(payload.query.includes("confidential:false"))
        assert.equal(payload.variables.user, "alice_1")
        const next = payload.variables.cursor === null
        if (!next) assert.equal(payload.variables.cursor, "cursor:two")
        const iid = next ? "42" : "41"
        const node = {
            iid,
            title: "Issue",
            type: "ISSUE",
            description: body,
            state: "opened",
            webUrl: "https://gitlab.com/" + nested + "/-/work_items/" + iid,
            createdAt: first,
            updatedAt: later,
            confidential: false,
            author: { username: "Alice_1" },
            userNotesCount: 4,
            labels: { nodes: [{ title: "Ready" }] },
        }
        return Response.json({
            data: {
                issues: {
                    nodes: [
                        node,
                        { ...node, confidential: true },
                        { ...node, author: { username: "someone_else" } },
                    ],
                    pageInfo: { endCursor: next ? "cursor:two" : null, hasNextPage: next },
                },
            },
        })
    }, "https://gitlab.com")
    const page1 = await issues(api, "alice_1", params({}))
    const page2 = await issues(api, "alice_1", params({ page: 2 }))
    assert.equal(page1.hasMore, true)
    assert.equal(page1.items.length, 1)
    assert.equal(page1.items[0].number, 42)
    assert.equal(page1.items[0].repo, nested)
    assert.deepEqual(page1.items[0].labels, ["Ready"])
    assert.equal(page1.items[0].comments, 4)
    assert.equal(page2.items[0].number, 41)
    assert.equal(page2.hasMore, false)
    assert.equal(paths.length, 2)
})

test("GitLab.com recovers missing offsets without querying extra issue bodies", async () => {
    const requested = []
    const { api } = fixture((_, payload) => {
        requested.push(payload.query.includes("description"))
        const n = requested.length
        return Response.json({
            data: { issues: { nodes: [], pageInfo: { endCursor: "page-" + n, hasNextPage: n < 3 } } },
        })
    }, "https://gitlab.com")
    const page = await issues(api, "alice_1", params({ page: 3 }))
    assert.deepEqual(page.items, [])
    assert.deepEqual(requested, [false, false, true])
})

test("a stale page can be shown with its original timestamp and exact reset time", async () => {
    const until = Math.floor(Date.now() / 1000) + 600
    const { api } = fixture(() => {
        throw new ApiError("limited", 429, until)
    })
    await assert.rejects(issues(api, "alice", params({})), { status: 429, retryAt: until })
    api.cached = async (_, fn) => fn().catch(() => ({ items: [], page: 1, hasMore: false, at: first }))
    const page = await issues(api, "alice", params({}))
    assert.equal(page.retryAt, until)
    assert.equal(page.at, first)
    assert.equal(page.warning, "limited")
})

test("verified long issue bodies cost one page write, no new requests, and stay out of list JSON", async () => {
    const rows = [
        issue,
        { ...issue, number: 43, body: "short" },
        { ...issue, number: 44, user: { login: "bob" } },
        { ...issue, number: 45, pull_request: {} },
        { ...issue, number: 46, repository: { private: true } },
        { ...issue, number: 47, repository_url: "https://elsewhere.test/repos/org/app" },
        { ...issue, number: 48, confidential: true },
        { ...issue, number: 49, body: "other body".repeat(200) },
    ]
    const { api, paths, writes } = fixture((url) => {
        if (url.pathname === "/search/issues") return { items: rows, total_count: rows.length }
        throw new ApiError("limited", 429, Math.floor(Date.now() / 1000) + 120)
    })
    const page = await issues(api, "alice", params({ page: 1 }))
    assert.equal(JSON.stringify(page).includes(body), false)
    assert.equal(writes.length, 1)
    assert.equal(writes[0].ttl, 300)
    assert.deepEqual(
        writes[0].value.items.map((i) => i.number),
        [42, 49],
    )
    const detail = await issues(api, "ALICE", reference(repo))
    assert.equal(detail.items.length, 1)
    assert.equal(detail.items[0].body, body)
    assert.equal(detail.items[0].long, false)
    assert.equal(detail.at, page.at)
    assert.equal((await issues(api, "alice", reference(repo, 49))).items[0].body, rows.at(-1).body)
    assert.equal(paths.length, 1)
    await assert.rejects(issues(api, "alice", details(repo)), { status: 429 })
    assert.equal(paths[1].pathname, "/repos/org/app/issues/42")
})

test("page, instance, subject, repo, number and exact version scope the full-body lookup", async () => {
    const { api, paths, writes } = fixture((url) => {
        if (url.pathname === "/search/issues") return { items: [issue], total_count: 101 }
        throw new ApiError("limited", 429)
    })
    const page = await issues(api, "alice", params({ page: 2 }))
    const match = reference(repo, 42, 2)
    assert.equal((await issues(api, "alice", match)).items[0].body, body)
    for (const [name, args] of [
        ["alice", reference(repo)],
        ["alice", reference(repo, 43, 2)],
        ["alice", reference("org/else", 42, 2)],
        ["alice", reference(repo, 42, 2, later.replace("Z", ".000Z"))],
        ["bob", match],
        [repo, match],
    ])
        await assert.rejects(issues(api, name, args), { status: 429 })
    const other = { ...api, source: { url: "https://other.invalid" } }
    await assert.rejects(issues(other, "alice", match), { status: 429 })
    writes[0].value.at = new Date(Date.parse(page.at) - 301000).toISOString()
    await assert.rejects(issues(api, "alice", match), { status: 429 })
    assert.equal(paths.length, 9)
})

test("invalid or ambiguous list references fail before cache or network access", async () => {
    const { api, paths } = fixture(() => issue)
    const args = details(repo)
    const withArgs = (extra) => params(args.toString() + "&" + extra)
    const stamp = encodeURIComponent(later)
    const good = "fromPage=1&updated=" + stamp
    for (const query of [
        params(good),
        withArgs("fromPage=1"),
        withArgs("updated=" + stamp),
        withArgs(good + "&fromPage=1"),
        withArgs(good + "&updated=" + stamp),
        withArgs(good + "&number=12"),
        withArgs(good + "&repo=else%2Fapp"),
        withArgs(good + "&page=1&page=2"),
        ...["0", "11", "-1", "1.2", "01", "abc", ""].map((p) =>
            withArgs("fromPage=" + p + "&updated=" + stamp),
        ),
        ...["", "2026", "2026-02-31T01:02:03Z", "2026-01-02T03:04:05", "2026-01-02T24:00:00Z", "abc"].map(
            (v) => withArgs("fromPage=1&updated=" + encodeURIComponent(v)),
        ),
    ])
        await assert.rejects(issues(api, "alice", query), { status: 400 })
    assert.equal(paths.length, 0)
})

test("a missing or unavailable page-body cache falls back to the existing detail path", async () => {
    const { api, paths } = fixture((url) =>
        url.pathname === "/search/issues" ? { items: [issue], total_count: 1 } : { ...issue, body: "fresh" },
    )
    api.store.put = async () => {
        throw new Error("storage full")
    }
    const page = await issues(api, "alice", params({}))
    assert.ok(page.items[0].long)
    api.store.get = async () => {
        throw new Error("cache unavailable")
    }
    const direct = await issues(api, "alice", reference(repo, 42, 1, "2026-01-02T13:06:07.000+08:00"))
    assert.equal(direct.items[0].body, "fresh")
    assert.equal(paths.length, 2)
    assert.equal(paths[1].pathname, "/repos/org/app/issues/42")
})

test("GitLab bodies use project-local IIDs and exclude confidential or unrelated items", async () => {
    const rows = [
        mr,
        { ...mr, confidential: true, iid: 46, web_url: host + "/" + nested + "/-/issues/46" },
        { ...mr, author: { username: "bob" }, iid: 32, web_url: host + "/" + nested + "/-/issues/32" },
    ]
    const { api, paths, writes } = fixture((url) => {
        if (url.pathname === "/issues") return Response.json(rows)
        throw new ApiError("limited", 429)
    }, host)
    await issues(api, "alice_1", params({}))
    assert.deepEqual(
        writes[0].value.items.map((i) => i.number),
        [42],
    )
    assert.equal((await issues(api, "alice_1", reference(nested))).items[0].body, body)
    assert.equal(paths.length, 1)
})

test("D1 retains large pages within budget, prioritizes recent issues and isolates edge responses", async (t) => {
    const runtime = new Miniflare(
        convertV4MiniflareOptions({
            modules: true,
            script: "export default { fetch(){return new Response('ok')} }",
            d1Databases: ["DB"],
            compatibilityDate: "2026-03-01",
        }),
    )
    t.after(() => runtime.dispose())
    const DB = await runtime.getD1Database("DB")
    const edge = new Map(),
        jobs = []
    const previous = Object.getOwnPropertyDescriptor(globalThis, "caches")
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, "caches", previous)
        else delete globalThis.caches
    })
    Object.defineProperty(globalThis, "caches", {
        configurable: true,
        value: {
            default: {
                put: async (k, v) => edge.set(k, await v.text()),
                match: async (k) => (edge.has(k) ? new Response(edge.get(k)) : undefined),
            },
        },
    })
    const request = async (query) => {
        const url = "https://gitumi.example/api/issues/org%2Fapp?" + query
        const res = await worker.fetch(new Request(url), { DB }, { waitUntil: (p) => jobs.push(p) })
        await Promise.all(jobs)
        return res
    }
    const items = Array.from({ length: 100 }, (_, i) => ({
        ...issue,
        number: i + 1,
        updated_at: first,
        body: "a".repeat(4800),
    }))
    items[97] = { ...issue, number: 98, body: "超长".repeat(150000) }
    items[98] = { ...issue, number: 99, body: "最近更新".repeat(3000) }
    items[99] = { ...issue, number: 100, body: "新".repeat(13000) }
    let search = 0,
        direct = 0
    t.mock.method(globalThis, "fetch", async (raw) => {
        const url = new URL(raw)
        if (url.pathname === "/search/issues") {
            search++
            return Response.json({ items, total_count: 100 })
        }
        direct++
        const number = Number(url.pathname.split("/").at(-1))
        return Response.json({ ...items[number - 1], body: "direct" })
    })
    const response = await request("page=1")
    assert.equal(response.status, 200)
    const list = await response.json()
    assert.equal(list.items.length, 100)
    assert.ok(list.items.every((i) => i.body.length <= 1200))
    assert.ok([...edge.keys()].some((url) => decodeURIComponent(url).includes('"issues","org/app","v2"')))
    assert.equal(search, 1)
    const cached = await DB.prepare(
        "SELECT value,length(CAST(value AS BLOB)) AS bytes FROM cache WHERE key LIKE ?",
    )
        .bind("%|" + issueBodyPrefix + "%")
        .all()
    assert.equal(cached.results.length, 1)
    assert.ok(cached.results[0].bytes > 192 * 1024)
    assert.ok(cached.results[0].bytes <= issueBodyBudget)
    const rows = JSON.parse(cached.results[0].value).items
    assert.ok(
        rows.some((i) => i.number === 99) &&
            rows.some((i) => i.number === 100) &&
            rows.some((i) => i.number === 1),
    )
    assert.ok(!rows.some((i) => i.number === 98))
    const legacy = await request(details(repo, 99))
    assert.equal((await legacy.json()).items[0].body, "direct")
    const hit = await request(reference(repo, 99))
    assert.equal(hit.headers.get("X-Gitumi-Cache"), "BYPASS")
    assert.equal(hit.headers.get("Cache-Control"), "no-store")
    assert.equal((await hit.json()).items[0].body, items[98].body)
    assert.equal((await request(details(repo, 99) + "&fromPage=1")).status, 400)
    assert.equal((await (await request(reference(repo, 100))).json()).items[0].body, items[99].body)
    assert.equal(direct, 1)
    await DB.prepare("UPDATE cache SET expires=0 WHERE key LIKE ?")
        .bind("%|" + issueBodyPrefix + "%")
        .run()
    assert.equal((await (await request(reference(repo, 100))).json()).items[0].body, "direct")
    assert.equal(direct, 2)
})
