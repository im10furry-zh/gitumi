/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../../shared/data/client.ts"
import { issues } from "../../shared/data/issues.ts"

const host = "https://git.example/git"
const params = (fields) => new URLSearchParams(fields)
const details = (repo, number = 42) => params({ repo, number })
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
            put: async (k, v) => cache.set(k, v),
        },
        remember: async () => {},
        cached: async (key, fn, ttl) => {
            if (key.startsWith("issues:")) assert.ok(ttl > 0 && ttl <= 300)
            if (!cache.has(key)) cache.set(key, await fn())
            return cache.get(key)
        },
    }
    return { api, paths }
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
