/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { Store } from "../src/store.ts"
import worker from "../src/index.ts"
import { Budget } from "../../shared/data/limits.ts"
import { keyFor } from "../../shared/api.ts"
import { together } from "../src/cache.ts"

const runtime = new Miniflare(
    convertV4MiniflareOptions({
        modules: true,
        script: "export default { fetch(){return new Response('ok')} }",
        d1Databases: ["DB"],
        compatibilityDate: "2026-03-01",
    }),
)
let db, store
const url = "https://gitumi.example"
const env = {
    ASSETS: {
        fetch: async () =>
            new Response(
                '<html lang="zh-CN"><head><title></title></head><body><div id="root"></div></body></html>',
            ),
    },
}
before(async () => {
    db = env.DB = await runtime.getD1Database("DB")
    store = new Store(db, "https://github.com")
    await store.initialize()
})
after(async () => runtime.dispose())

const request = (path, ctx) => worker.fetch(new Request(url + path), env, ctx)
const row = (number) => ({
    repo: "alice/demo",
    number,
    title: "PR " + number,
    body: "test",
    state: "open",
    comments: 0,
    labels: [],
    draft: false,
    created: "2026-11-01T00:00:00Z",
    updated: "2026-11-02T00:00:00Z",
    closed: "",
    merged: "",
})
const feed = (name, items) => ({
    user: { login: name, bio: "", name },
    items,
    total: items.length,
    partial: false,
})
const stats = { additions: 15, deletions: 4, commits: 3, changed_files: 2, review_comments: 1 }

test("snapshot hydration uses versioned change data without refetching counts", async (t) => {
    const f = await store.save("ada", feed("ada", [row(1), row(2)]))
    const key = keyFor(f.items[0])
    await store.put("changes:" + key, stats)
    await store.put("changes:" + keyFor({ ...row(2), updated: "2025-01-03T11:00:00Z" }), stats)
    assert.deepEqual((await store.snapshot("ada")).changes, { [key]: stats })
    const detail = await store.item("ada", f.id, key)
    assert.deepEqual(detail.d, stats)
    assert.equal(await store.item("other", f.id, key), null)
    let calls = 0
    t.mock.method(globalThis, "fetch", async (raw) => {
        calls++
        if (raw.endsWith("/languages")) return Response.json({ Go: 123 })
        if (raw.endsWith("/reviews?per_page=1")) return Response.json([{}])
        throw new Error("Unexpected request")
    })
    const r = await request("/api/diff/ada/" + f.id + "?key=" + encodeURIComponent(key) + "&preview=1")
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { ...stats, languages: { Go: 123 }, review_count: 1 })
    assert.equal(calls, 2)
    assert.equal((await store.snapshot("ada")).changes[key].review_count, 1)
    const next = await store.save("ada", feed("ada", [row(1), row(3)]), f.id)
    assert.equal(next.changes[key].review_count, 1)
})
test("two clients requesting the same continuation cannot roll back a later page", async () => {
    const f = await store.save("alice", feed("alice", [row(1)]), 0)
    const second = await store.save("alice", feed("alice", [row(1), row(2)]), f.id)
    const duplicate = await store.save("alice", feed("alice", [row(3)]), f.id)
    assert.equal(duplicate.id, second.id)
    assert.deepEqual(duplicate.items, second.items)
    assert.equal((await store.history("alice")).length, 2)
})
test("large snapshots retain all change IDs and mark truncated text", async () => {
    const data = feed(
        "wide",
        Array.from({ length: 1000 }, (_, i) => ({ ...row(i + 1), body: "较长的描述".repeat(150) })),
    )
    const view = await store.save("wide", data)
    assert.equal(view.items.length, 1000)
    assert.ok(view.items.every((p) => p.long))
    assert.ok(Buffer.byteLength(JSON.stringify(view)) < 768 * 1024)
})
test("overlapping work is coalesced and rejected promises never become sticky", async () => {
    let calls = 0
    const load = async () => {
        calls++
        return { items: [] }
    }
    await Promise.all([together(db, "shared", load), together(db, "shared", load)])
    assert.equal(calls, 1)
    await assert.rejects(
        together(db, "shared", async () => {
            throw Error("transient")
        }),
    )
    await together(db, "shared", load)
    assert.equal(calls, 2)
})
test("public edge data can be shared by HTML and JSON; refresh and credentials bypass it", async (t) => {
    const cache = new Map(),
        jobs = []
    const ctx = {
        waitUntil(job) {
            jobs.push(job)
        },
    }
    const prior = Object.getOwnPropertyDescriptor(globalThis, "caches")
    t.after(() => {
        if (prior) Object.defineProperty(globalThis, "caches", prior)
        else delete globalThis.caches
    })
    Object.defineProperty(globalThis, "caches", {
        configurable: true,
        value: {
            default: {
                put: async (k, v) => {
                    cache.set(k, await v.text())
                },
                match: async (k) => (cache.has(k) ? new Response(cache.get(k)) : undefined),
                delete: async (k) => cache.delete(k),
            },
        },
    })
    const f = await store.save("edge", feed("edge", [row(17)]))
    const first = await request("/u/edge", ctx)
    assert.equal(first.headers.get("x-gitumi-cache"), "MISS")
    await Promise.all(jobs)
    const second = await request("/api/feed/edge", ctx)
    assert.equal(second.headers.get("x-gitumi-cache"), "HIT")
    assert.equal((await second.json()).id, f.id)
    const other = await worker.fetch(
        new Request(url + "/api/feed/edge", { headers: { authorization: "test" } }),
        env,
        ctx,
    )
    assert.equal(other.headers.get("x-gitumi-cache"), "BYPASS")
    const updated = await request("/api/feed/edge?refresh=1", ctx)
    assert.equal(updated.headers.get("x-gitumi-cache"), "BYPASS")
    assert.equal(cache.size, 1)
    const noTheme = await first.text()
    assert.ok(noTheme.includes('name="gitumi-theme" content="none"'))
    assert.ok(!noTheme.includes('name="gitumi-oauth"'))
    const secured = await worker.fetch(
        new Request(url + "/u/edge"),
        { ...env, GITUMI_OAUTH_CLIENT_ID: "demo-id", GITUMI_OAUTH_CLIENT_SECRET: "fixture-only" },
        ctx,
    )
    const html = await secured.text()
    assert.ok(html.includes('name="gitumi-oauth" content="demo-id"'))
    assert.ok(!html.includes("fixture-only"))
})
test("last core read does not block unrelated search requests", async () => {
    const budget = new Budget(),
        reset = Math.floor(Date.now() / 1000) + 1800
    await budget.record(
        "/users/a",
        new Response("{}", { headers: { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(reset) } }),
    )
    assert.throws(
        () => budget.check("/repos/b/c"),
        (e) => e.status === 429 && e.retryAt === reset,
    )
    assert.doesNotThrow(() => budget.check("/search/issues"))
    const denial = new Budget()
    await denial.record("/repos/a/b", Response.json({ message: "Resource not accessible" }, { status: 403 }))
    assert.doesNotThrow(() => denial.check("/repos/a/b"))
})
test("opening Issues or subscribing uses only the issue query and shares its cache", async (t) => {
    let calls = 0
    t.mock.method(globalThis, "fetch", async (raw) => {
        const target = new URL(raw)
        assert.equal(target.pathname, "/search/issues")
        assert.equal(target.searchParams.get("q"), "repo:org/docs is:issue is:public")
        calls++
        const base = {
            user: { login: "dev" },
            title: "Notes & <test>",
            body: "Example",
            created_at: "2026-03-02T00:00:00Z",
            updated_at: "2026-03-03T00:00:00Z",
            repository_url: "https://api.github.com/repos/org/docs",
            state: "open",
            number: 5,
        }
        return Response.json({ total_count: 1, items: [base] })
    })
    const html = await (await request("/r/org/docs/issues")).text()
    assert.ok(html.includes("<title>org/docs · Issues · Gitumi</title>"))
    assert.ok(html.includes("org%2Fdocs?type=issues"))
    assert.equal(calls, 0)
    const page = await (await request("/api/issues/org%2Fdocs?page=1")).json()
    assert.equal(page.items[0].number, 5)
    const rss = await (await request("/api/rss/org%2Fdocs?type=issues")).text()
    assert.ok(rss.includes("org/docs/issues/5") && rss.includes("Notes &amp; &lt;test&gt;"))
    assert.equal(calls, 1)
})

test("normal access is not locked out when the optional detail budget runs low", async () => {
    const budget = new Budget(),
        reset = Math.floor(Date.now() / 1000) + 3600
    await budget.record(
        "/repos/org/repo/pulls/3",
        new Response("{}", { headers: { "X-RateLimit-Remaining": "4", "X-RateLimit-Reset": String(reset) } }),
    )
    assert.throws(
        () => budget.check("/repos/org/repo/pulls/19"),
        (e) => e.status === 429 && e.retryAt === reset,
    )
    assert.doesNotThrow(() => budget.check("/users/user"))
    assert.doesNotThrow(() => budget.check("/repos/org/project"))
})
