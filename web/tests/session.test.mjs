/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { connect } from "../src/features/github/direct.ts"
import { challenge } from "../src/features/github/authorize.ts"
import { TabStore } from "../src/features/github/tabStore.ts"
import { keyFor } from "../../shared/api.ts"

test("the web verifier uses the standard S256 challenge", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    assert.equal(await challenge(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
})
test("a signed-in tab makes public reads directly, holds its own history and clears it on exit", async (t) => {
    const token = "test-only"
    const requests = []
    t.mock.method(globalThis, "fetch", async (raw, init) => {
        const u = new URL(raw)
        assert.equal(u.origin, "https://api.github.com")
        assert.equal(init.headers.get("authorization"), "Bearer " + token)
        assert.equal(init.credentials, "omit")
        assert.equal(init.redirect, "error")
        assert.equal(init.cache, "no-store")
        assert.equal(init.method, "GET")
        assert.ok(!raw.includes(token))
        requests.push(u.pathname)
        if (u.pathname === "/user") return Response.json({ login: "reader" })
        if (u.pathname === "/users/alice") return Response.json({ login: "alice" })
        if (u.pathname === "/search/issues") {
            assert.equal(u.searchParams.get("q"), "author:alice is:pr is:public")
            return Response.json({
                total_count: 1,
                items: [
                    {
                        user: { login: "alice" },
                        number: 8,
                        state: "open",
                        title: "A public change",
                        pull_request: {},
                        created_at: "2026-01-03T00:00:00Z",
                        updated_at: "2026-02-01T14:00:00Z",
                        repository_url: "https://api.github.com/repos/org/example",
                    },
                ],
            })
        }
        throw new Error("unexpected request")
    })
    const session = await connect(token, () => {}, new AbortController().signal)
    assert.equal(session.login, "reader")
    const response = await session.read("feed/alice")
    assert.ok(response.ok)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("cache-control"), "no-store")
    const result = await response.json()
    assert.equal(result.items.length, 1)
    const repeated = await (await session.read("feed/alice")).json()
    assert.equal(repeated.items, result.items)
    assert.ok(Object.isFrozen(result.items[0]))
    assert.ok(Object.isFrozen(result.items[0].labels))
    assert.equal((await (await session.read("history/alice")).json()).length, 1)
    assert.equal((await (await session.read("history/other")).json()).length, 0)
    assert.equal((await session.read("feed/unknown%2Fhost%2Frepo")).status, 400)
    assert.equal(requests.length, 3)
    session.dispose()
    assert.equal((await (await session.read("history/alice")).json()).length, 0)
    assert.ok(!(await session.read("feed/alice")).ok)
    assert.equal(requests.length, 3)
})
test("authorization errors and unexpected granted scopes never create a session", async (t) => {
    let count = 0
    t.mock.method(globalThis, "fetch", async () =>
        Response.json({ login: "reader" }, { headers: { "X-OAuth-Scopes": "repo" } }),
    )
    await assert.rejects(connect("test-only", () => count++, new AbortController().signal))
    assert.equal(count, 1)
})

const pull = (number, fields = {}) => ({
    repo: "org/demo",
    number,
    title: "Add a keyboard shortcut",
    state: "open",
    body: "Description",
    labels: ["feature"],
    comments: 0,
    draft: false,
    created: "2026-01-03T00:00:00Z",
    updated: "2026-02-01T14:00:00Z",
    merged: "",
    closed: "",
    ...fields,
})
const feed = (...items) => ({
    user: { login: "alice", name: "Alice", bio: "Developer" },
    items,
    pages: 1,
    total: items.length,
    partial: false,
})

test("signed-in snapshots share unchanged rows and preserve changes at equal timestamps", async (t) => {
    const store = new TabStore()
    t.after(() => store.dispose())
    let now = Date.now()
    t.mock.method(Date, "now", () => now)
    const one = await store.save("alice", feed(pull(1), pull(2)))
    now += 90000
    const repeat = await store.save("ALICE", feed(pull(1), pull(2)), one.id)
    assert.equal(repeat.id, one.id)
    assert.equal(repeat.items, one.items)
    assert.equal(Date.parse(repeat.at), now)
    assert.notEqual(repeat.at, one.at)
    const two = await store.save("Alice", { ...feed(pull(3), pull(2), pull(1)), pages: 2 }, one.id)
    assert.equal(two.items[2], one.items[0])
    assert.equal(two.items[1], one.items[1])
    const obsolete = await store.save("alice", feed(pull(9)), one.id)
    assert.equal(obsolete.id, two.id)
    assert.equal(await store.snapshot("bob", two.id), null)
    assert.equal(await store.item("bob", two.id, keyFor(two.items[0])), null)
    const next = await store.save("alice", {
        ...feed(pull(3), pull(2, { comments: 5 }), pull(1, { labels: ["bug"] })),
        pages: 2,
    })
    assert.notEqual(next.id, two.id)
    assert.equal(next.items[0], two.items[0])
    assert.equal(next.items[1].labels, two.items[1].labels)
    assert.notEqual(next.items[1], two.items[1])
    assert.deepEqual(next.items[2].labels, ["bug"])
    const past = await store.snapshot("alice", two.id)
    assert.deepEqual(past.items[2].labels, ["feature"])
    assert.equal(past.items[1].comments, 0)
    const settings = await store.save("alice", { ...feed(...next.items), pages: 3, total: 23, partial: true })
    assert.notEqual(settings.id, next.id)
    assert.equal(settings.items, next.items)
    assert.equal((await store.history("ALICE")).length, 4)
})

test("thirty 1000-row snapshots retain just one additional row per edited PR", async (t) => {
    const store = new TabStore()
    t.after(() => store.dispose())
    for (let i = 0; i < 31; i++) {
        const items = Array.from({ length: 1000 }, (_, n) => pull(n + 1, { comments: n === 0 ? i : 0 }))
        await store.save("alice", feed(...items))
    }
    const history = await store.history("alice")
    assert.equal(history.length, 30)
    assert.equal(await store.snapshot("alice", 1), null)
    const records = new Set()
    for (const { id, open, count } of history) {
        assert.equal(open, 1000)
        assert.equal(count, 1000)
        const { items } = await store.snapshot("alice", id)
        assert.equal(items[0].comments, id - 1)
        for (const row of items) records.add(row)
    }
    assert.equal(records.size, 1029)
})

test("cache weights, TTL and change details stay separate from saved PR history", async (t) => {
    const store = new TabStore()
    t.after(() => store.dispose())
    let now = Date.now()
    t.mock.method(Date, "now", () => now)
    const entry = pull(42, { long: true, body: "🧭".repeat(1024) + "…" })
    const saved = await store.save("alice", feed(entry))
    assert.equal(saved.items[0].body, entry.body)
    const key = keyFor(entry)
    const changes = { additions: 7, deletions: 1, languages: { Go: 24 } }
    await store.put("changes:" + key, changes, 5)
    assert.equal((await store.snapshot("alice", saved.id)).changes[key], changes)
    assert.equal((await store.item("alice", saved.id, key)).d, changes)
    now += 5000
    assert.deepEqual((await store.snapshot("alice", saved.id)).changes, {})
    assert.equal(await store.get("changes:" + key, true), changes)
    now += 86400000
    assert.equal(await store.get("changes:" + key, true), undefined)
    const first = { body: "a".repeat(1024 * 1024) }
    await store.put("readme:a", first)
    await store.put("readme:b", { body: "b".repeat(1024 * 1024) })
    assert.equal(await store.get("README:A"), first)
    await store.put("readme:c", { body: "c".repeat(1024 * 1024) })
    assert.equal(await store.get("readme:b"), undefined)
    assert.equal(await store.get("readme:a"), first)
    await store.put("oversize", { body: "a".repeat(4 * 1024 * 1024) })
    assert.equal(await store.get("oversize"), undefined)
    assert.equal(await store.get("readme:a"), first)
    assert.equal((await store.history("alice")).length, 1)
})

test("mutable star pagination copies only its working array and logout rejects late writes", async () => {
    const store = new TabStore()
    const week = { week: 123, days: [1, 0, 0, 0, 0, 0, 1], total: 2 }
    await store.put("weeks:org/demo", { weeks: [week], complete: false })
    const first = await store.get("weeks:org/demo")
    const second = await store.get("weeks:org/demo")
    assert.notEqual(first.weeks, second.weeks)
    assert.equal(first.weeks[0], second.weeks[0])
    first.weeks.push(week)
    first.complete = true
    assert.equal(second.weeks.length, 1)
    assert.equal(second.complete, false)
    await store.put("weeks:org/demo", first)
    assert.equal((await store.get("weeks:org/demo")).weeks.length, 2)
    await store.observe("org/demo", 23)
    await store.save("alice", feed(pull(8)))
    store.dispose()
    await store.put("weeks:org/demo", first)
    await store.observe("org/demo", 24)
    await assert.rejects(store.save("alice", feed(pull(10))), { name: "AbortError" })
    assert.equal(await store.get("weeks:org/demo", true), undefined)
    assert.deepEqual(await store.observations("org/demo"), [])
    assert.deepEqual(await store.history("alice"), [])
})

test("opening a long issue reuses the authenticated page without exposing the full body in the list", async (t) => {
    const body = "More details ".repeat(200)
    let searches = 0
    t.mock.method(globalThis, "fetch", async (raw) => {
        const url = new URL(raw)
        if (url.pathname === "/user") return Response.json({ login: "reader" })
        assert.equal(url.pathname, "/search/issues")
        searches++
        return Response.json({
            total_count: 1,
            items: [
                {
                    number: 8,
                    title: "Long issue",
                    body,
                    state: "open",
                    user: { login: "alice" },
                    created_at: "2026-01-03T00:00:00Z",
                    updated_at: "2026-02-01T14:00:00Z",
                    repository_url: "https://api.github.com/repos/org/example",
                },
            ],
        })
    })
    const session = await connect("test-only", () => {}, new AbortController().signal)
    t.after(() => session.dispose())
    const list = await (await session.read("issues/alice?page=1")).json()
    const preview = list.items[0]
    assert.ok(preview.long && preview.body.length < body.length)
    const detail = await (
        await session.read(
            "issues/alice?repo=org%2Fexample&number=8&fromPage=1&updated=" +
                encodeURIComponent(preview.updated),
        )
    ).json()
    assert.equal(detail.items[0].body, body)
    assert.equal(searches, 1)
    assert.equal((await (await session.read("issues/alice?page=1")).json()).items[0], preview)
})

test("in-flight reads cannot repopulate history after logout", async (t) => {
    const started = Promise.withResolvers(),
        pending = Promise.withResolvers()
    t.mock.method(globalThis, "fetch", async (raw) => {
        const { pathname } = new URL(raw)
        if (pathname === "/user") return Response.json({ login: "reader" })
        if (pathname === "/users/alice") return Response.json({ login: "alice" })
        assert.equal(pathname, "/search/issues")
        started.resolve()
        return pending.promise
    })
    const session = await connect("test-only", () => {}, new AbortController().signal)
    const result = session.read("feed/alice")
    await started.promise
    session.dispose()
    pending.resolve(Response.json({ items: [], total_count: 0 }))
    assert.equal((await result).ok, false)
    assert.deepEqual(await (await session.read("history/alice")).json(), [])
})
