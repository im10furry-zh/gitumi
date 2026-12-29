/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../src/platform.ts"
import { feed } from "../../shared/data/providers.ts"
import { labPaging, withPaging } from "../../shared/data/pagination.ts"

const host = "https://git.example/git"
const repo = "org/project"
const user = "alice"
const item = (number, author = user) => {
    const date = new Date(Date.UTC(2026, 0, 1, 0, 0, number)).toISOString()
    return {
        user: { login: author },
        number,
        title: "Example",
        state: "open",
        created_at: date,
        updated_at: date,
        repository_url: "https://api.github.com/repos/" + repo,
        pull_request: {},
    }
}
const page = (first, count) => Array.from({ length: count }, (_, i) => item(first - i))
const next = (api, name, from) => feed(api, name, false, undefined, true, from)
const quota = () => new ApiError("limited", 429, Math.floor(Date.now() / 1000) + 3600)

function fixture(handler, lab = false) {
    const snapshots = []
    const cache = new Map()
    const calls = []
    const query = async (path) => {
        const url = new URL("https://example.test" + path)
        const n = Number(url.searchParams.get("page"))
        calls.push(url)
        return handler(url, n)
    }
    const api = {
        lab,
        source: { url: lab ? host : "https://github.com" },
        request: query,
        json: query,
        cached: async (key, fn) => {
            if (!cache.has(key)) cache.set(key, await fn())
            return cache.get(key)
        },
        remember: async () => {},
        store: {
            observe: async () => {},
            snapshot: async (_, id) => (id ? (snapshots[id - 1] ?? null) : (snapshots.at(-1) ?? null)),
            save: async (name, payload, expectedID) => {
                assert.equal(name.toLowerCase(), payload.user.login.toLowerCase())
                if (expectedID !== snapshots.length) return snapshots.at(-1)
                // Force the snapshot to be old enough for explicit refreshes in these tests.
                const stored = {
                    ...payload,
                    at: "2025-01-01T00:00:00Z",
                    id: snapshots.length + 1,
                    changes: {},
                }
                snapshots.push(stored)
                return stored
            },
        },
        snapshots,
        calls,
    }
    return api
}

for (const subject of [user, repo]) {
    test("GitHub " + subject + " loads one page at a time and ignores a repeated cursor", async () => {
        const api = fixture((url, n) => {
            if (url.pathname === "/users/" + user) return { login: user }
            if (url.pathname === "/repos/" + repo)
                return { full_name: repo, private: false, stargazers_count: 3, fork: false }
            assert.equal(url.pathname, "/search/issues")
            assert.equal(
                url.searchParams.get("q"),
                (subject === user ? "author:" : "repo:") + subject + " is:pr is:public",
            )
            assert.equal(url.searchParams.get("per_page"), "100")
            if (n === 1) return { total_count: 204, items: page(203, 100) }
            if (n === 2) return { total_count: 204, items: page(104, 100) }
            if (n === 3) return { total_count: 204, items: page(4, 4) }
            throw Error("Unexpected page " + n)
        })
        const first = await feed(api, subject)
        assert.equal(first.items.length, 100)
        assert.equal(first.items[0].author, subject === repo ? user : undefined)
        assert.equal(first.limit, 1000)
        assert.ok(first.hasMore)
        const second = await next(api, subject, 1)
        assert.equal(second.items.length, 199)
        assert.equal(second.pages, 2)
        assert.equal((await next(api, subject, 1)).id, second.id)
        assert.equal(api.calls.length, 3)
        const last = await next(api, subject, 2)
        assert.equal(last.pages, 3)
        assert.ok(last.partial)
        assert.ok(!last.hasMore)
        assert.equal(last.items.length, 203)
        assert.equal((await next(api, subject, 3)).id, last.id)
        assert.equal(api.calls.length, 4)
        assert.equal((await feed(api, subject, false, first.id)).items.length, 100)
    })
}

test("a legacy 100-row D1 snapshot can continue without an extra metadata query", async () => {
    const api = fixture((_, n) => {
        assert.equal(n, 2)
        return { total_count: 101, items: [item(1)] }
    })
    api.snapshots.push({
        items: Array.from({ length: 100 }, (_, i) => ({
            number: i + 2,
            repo,
            updated: "2026-03-01T01:02:03Z",
        })),
        user: { login: user },
        id: 1,
        total: 101,
        partial: true,
        limit: 100,
    })
    assert.equal((await feed(api, user)).hasMore, true)
    const result = await next(api, user, 1)
    assert.equal(result.items.length, 101)
    assert.equal(result.partial, false)
    assert.equal(api.calls.length, 1)
})

test("head refresh updates known PRs and keeps older pages without refetching them", async () => {
    let initial = true
    const api = fixture((url, n) => {
        if (url.pathname.startsWith("/users/")) return { login: user }
        if (initial) return { total_count: 300, items: page(n === 1 ? 300 : 200, 100) }
        assert.equal(n, 1)
        const items = page(301, 100)
        items[1].state = "closed"
        items[1].updated_at = "2026-02-02T00:00:00Z"
        return { total_count: 301, items }
    })
    await feed(api, user)
    await next(api, user, 1)
    initial = false
    const result = await feed(api, user, true)
    assert.equal(result.pages, 2)
    assert.equal(result.items.length, 201)
    assert.equal(result.items[0].number, 300)
    assert.equal(result.items[0].state, "closed")
    assert.equal(result.items.at(-1).number, 101)
    assert.equal(api.calls.length, 4)
})

test("limited and incomplete searches preserve the snapshot without advancing its cursor", async () => {
    let broken = false
    const api = fixture((url, n) => {
        if (url.pathname.startsWith("/users/")) return { login: user }
        if (broken) return { total_count: 200, items: [], incomplete_results: true }
        if (n === 2) throw quota()
        return { total_count: 200, items: page(200, 100) }
    })
    const first = await feed(api, user)
    const paused = await next(api, user, 1)
    assert.equal(paused.id, first.id)
    assert.ok(paused.retryAt > Date.now() / 1000)
    assert.equal(paused.pages, 1)
    broken = true
    const stale = await feed(api, user, true)
    assert.equal(stale.id, first.id)
    assert.equal(stale.items.length, 100)
    assert.equal(api.snapshots.length, 1)
})

test("metadata exhaustion may use matched public authored PRs only", async () => {
    const create = (entries) =>
        fixture((url) => {
            if (url.pathname.startsWith("/users/") || url.pathname.startsWith("/repos/")) throw quota()
            return { total_count: entries.length, items: entries }
        })
    const good = item(3, "Alice")
    const hidden = [
        item(4, "different"),
        { ...item(5), repository: { private: true } },
        { ...item(6), repository_url: "https://example.com/org/project" },
        { ...item(7), pull_request: undefined },
    ]
    const result = await feed(create([good, ...hidden]), user)
    assert.deepEqual(result.user, { login: "Alice", name: "", bio: "" })
    assert.deepEqual(
        result.items.map((p) => p.number),
        [3],
    )
    await assert.rejects(feed(create(hidden), user), { status: 429 })
    await assert.rejects(feed(create([]), user), { status: 429 })
    await assert.rejects(feed(create([good]), repo), { status: 429 })
    const denied = fixture((url) => {
        if (url.pathname.startsWith("/users/")) throw new ApiError("denied", 403)
        return { total_count: 1, items: [good] }
    })
    await assert.rejects(feed(denied, user), { status: 403 })
})

test("GitHub offsets never exceed page ten, even with repeated items or larger totals", async () => {
    const api = fixture((url, n) => {
        if (url.pathname.startsWith("/users/")) return { login: user }
        assert.ok(n > 0 && n <= 10)
        return { total_count: 42000, items: page(1100 - 100 * n, 100) }
    })
    await feed(api, user)
    for (let i = 1; i <= 9; i++) await next(api, user, i)
    const result = await next(api, user, 10)
    assert.equal(result.items.length, 1000)
    assert.equal(result.partial, true)
    assert.equal(result.hasMore, false)
    assert.equal(result.pages, 10)
    assert.equal(api.calls.length, 11)
})

for (const subject of ["alice_1", "team/sub/project"]) {
    test("GitLab " + subject + " honors next-page metadata without following external links", async () => {
        const path = "team/sub/project"
        const api = fixture((url, n) => {
            if (url.pathname.startsWith("/projects/") && !url.pathname.endsWith("/merge_requests")) {
                assert.equal(url.pathname, "/projects/team%2Fsub%2Fproject")
                return { path_with_namespace: path, visibility: "public", star_count: 2 }
            }
            if (url.pathname === "/users") return [{ id: 8, username: "alice_1" }]
            if (subject === "alice_1") assert.equal(url.searchParams.get("author_id"), "8")
            assert.equal(url.searchParams.get("per_page"), "100")
            const i = n === 1 ? 2 : 1
            const row = {
                ...item(i),
                iid: i,
                author: { username: "alice_1", id: 8 },
                web_url: host + "/" + path + "/-/merge_requests/" + i,
            }
            const headers =
                n === 1
                    ? { Link: '<https://elsewhere.test/items?page=2>; rel="next"' }
                    : { "x-next-page": "" }
            return Response.json([row, { ...row, confidential: true }], { headers })
        }, true)
        const first = await feed(api, subject)
        assert.ok(first.hasMore)
        assert.equal(first.total, 1)
        const second = await next(api, subject, 1)
        assert.equal(second.items.length, 2)
        assert.ok(!second.hasMore)
        assert.equal(second.pages, 2)
        assert.equal(api.calls.length, 3)
    })
}

test("GitLab stops on an explicit final page and protects project visibility", async () => {
    assert.ok(!labPaging(new Headers({ "x-next-page": "" }), 1, 100).next)
    assert.ok(labPaging(new Headers({ "x-total": "120" }), 1, 100).next)
    assert.ok(labPaging(new Headers({ "x-next-page": "2" }), 1, 100).next)
    const api = fixture(() => ({ visibility: "private", path_with_namespace: "team/private" }), true)
    await assert.rejects(feed(api, "team/private"), { status: 404 })
    assert.equal(api.calls.length, 1)
    assert.equal(withPaging({ items: [], partial: false, total: 0 }).hasMore, false)
})
