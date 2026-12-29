/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import {
    api,
    cachedFeed,
    rememberFeed,
    retryTime,
    MemoryCache,
    RequestError,
    clearRequestCache,
    feedPath,
    hasNextPage,
} from "../src/lib/requests.ts"
import { Changes, knownChanges, canPreload, detailBatch, publicRetry } from "../src/lib/changes.ts"
import { cachedCatalog, readCatalog, cachedStar, loadStars, samples } from "../src/lib/starRequests.ts"
import { keyFor } from "../../shared/api.ts"

afterEach(clearRequestCache)
const fixture = () => ({
    id: 42,
    user: { login: "a/repo" },
    items: Array.from({ length: 10 }, (_, i) => ({
        number: i + 1,
        repo: "a/repo",
        updated: "2026-03-03T02:00:00Z",
    })),
    changes: {},
    at: new Date().toISOString(),
    pages: 1,
    partial: true,
    total: 210,
})
const changes = () => {
    const data = {}
    let paused = 0
    const queue = new Changes({
        read: (k) => data[k],
        write: (k, value) => (data[k] = value),
        pause: (until) => (paused = until),
    })
    return { queue, data, paused: () => paused }
}
const star = (name, meta = {}) => ({
    repo: name,
    full_name: name,
    fork: false,
    stargazers_count: 12,
    total: 12,
    points: [],
    checked: Math.floor(Date.now() / 1000),
    ...meta,
})

test("recent public feeds obey TTL, LRU, account, page and error boundaries", (t) => {
    const stamp = Date.now()
    const tiny = new MemoryCache(2, 100)
    t.mock.method(Date, "now", () => stamp)
    tiny.set("alpha", 1)
    tiny.set("beta", 2)
    assert.equal(tiny.get("alpha"), 1)
    tiny.set("gamma", 3)
    assert.equal(tiny.get("beta"), undefined)
    Date.now.mock.mockImplementation(() => stamp + 101)
    assert.equal(tiny.get("alpha"), undefined)
    const feed = fixture()
    rememberFeed(feed)
    assert.equal(cachedFeed("A/repo"), feed)
    assert.equal(feedPath("a/repo", "cache", feed), "feed/a%2Frepo")
    assert.equal(feedPath("a/repo", "sync", feed), "feed/a%2Frepo?refresh=1")
    assert.equal(feedPath("a/repo", "more", feed), "feed/a%2Frepo?more=1&from=1")
    assert.ok(hasNextPage(feed))
    assert.ok(!hasNextPage({ ...feed, pages: 10 }))
    assert.ok(!hasNextPage({ ...feed, hasMore: false }))
    assert.ok(hasNextPage({ ...feed, total: 10, hasMore: true }))
    for (const patch of [{ warning: "stale" }, { retryAt: 10 }, { items: [] }]) {
        rememberFeed({ ...feed, ...patch })
        assert.equal(cachedFeed("a/repo"), undefined)
    }
})

test("coalesce identical requests, abort only when the last subscriber leaves", async (t) => {
    const pending = Promise.withResolvers()
    let active
    const fetch = t.mock.method(globalThis, "fetch", (_url, init) => {
        active = init.signal
        return pending.promise
    })
    const first = new AbortController(),
        second = new AbortController()
    const one = api("readme/test", first.signal),
        two = api("readme/test", second.signal)
    first.abort()
    await assert.rejects(one, { name: "AbortError" })
    assert.ok(!active.aborted)
    pending.resolve(Response.json({ body: "hello" }))
    assert.deepEqual(await two, { body: "hello" })
    await api("readme/test")
    assert.equal(fetch.mock.callCount(), 1)
    clearRequestCache()
    fetch.mock.mockImplementation(
        (_url, { signal }) =>
            new Promise((_, reject) => {
                active = signal
                signal.addEventListener("abort", () => reject(signal.reason))
            }),
    )
    const three = api("readme/test", second.signal)
    second.abort()
    await assert.rejects(three, { name: "AbortError" })
    assert.ok(active.aborted)
    assert.equal(fetch.mock.callCount(), 2)
})

test("rate limit pauses only change lookups and never resubmits the entire queue", async (t) => {
    const now = Date.now()
    t.mock.method(Date, "now", () => now)
    const later = new Date(now + 91_000).toUTCString()
    assert.equal(retryTime(new Headers({ "Retry-After": later })), Date.parse(later) / 1000)
    const fetch = t.mock.method(globalThis, "fetch", async (path) =>
        path.includes("/diff/")
            ? new Response("rate limit", { status: 429, headers: { "retry-after": "70" } })
            : Response.json({ body: "ok" }),
    )
    const { queue, paused } = changes()
    const f = fixture()
    await queue.enqueue(f, f.items, () => true)
    assert.equal(paused(), Math.ceil(now / 1000 + 70))
    await queue.detail(f, f.items[1])
    assert.equal(fetch.mock.callCount(), 1)
    assert.deepEqual(await api("readme/test"), { body: "ok" })
    queue.reset()
    assert.equal(paused(), 0)
    await assert.rejects(api("diff/test"), RequestError)
})

test("anonymous visits only preload snapshot data and honor the public retry time across reloads", async (t) => {
    const feed = fixture()
    assert.ok(!feed.items.some((p) => canPreload(p, feed)))
    assert.ok(!canPreload(feed.items[0], { ...feed, retryAt: Date.now() / 1000 + 300 }, true))
    const saved = new Map()
    const before = globalThis.window
    globalThis.window = {
        sessionStorage: {
            getItem: (key) => saved.get(key),
            setItem: (key, v) => saved.set(key, v),
            removeItem: (key) => saved.delete(key),
        },
    }
    const now = Date.now()
    t.mock.method(Date, "now", () => now)
    const fetch = t.mock.method(
        globalThis,
        "fetch",
        async () => new Response(null, { status: 429, headers: { "retry-after": "70" } }),
    )
    const first = changes()
    let restored
    try {
        await first.queue.detail(feed, feed.items[0])
        assert.deepEqual([...saved.values()], [String(first.paused())])
        restored = changes()
        assert.equal(restored.paused(), first.paused())
        await restored.queue.detail(feed, feed.items[1])
        assert.equal(fetch.mock.callCount(), 1)
        Date.now.mock.mockImplementation(() => now + 72000)
        assert.equal(publicRetry(), 0)
        assert.equal(saved.size, 0)
        Object.defineProperty(globalThis.window, "sessionStorage", {
            get() {
                throw new Error("disabled")
            },
        })
        assert.equal(publicRetry(), 0)
    } finally {
        if (before === undefined) delete globalThis.window
        else globalThis.window = before
        first.queue.reset()
        restored?.queue.reset()
    }
})

test("two signed-in previews, four-item batches and a separate priority for the open detail", async (t) => {
    const feed = fixture()
    const p = feed.items[0],
        urgent = feed.items.at(-1)
    const { queue, data } = changes()
    assert.deepEqual(
        feed.items.filter((item) => canPreload(item, feed, true)),
        feed.items.slice(0, 2),
    )
    const pending = Promise.withResolvers()
    const urls = []
    t.mock.method(globalThis, "fetch", (path) => {
        urls.push(path)
        if (urls.length === 1) return pending.promise
        return Promise.resolve(Response.json({ additions: 7, review_count: 1, languages: { Go: 4 } }))
    })
    const background = queue.enqueue(feed, feed.items, () => true)
    await Promise.resolve()
    await Promise.all([queue.detail(feed, urgent), queue.detail(feed, urgent)])
    assert.equal(urls.length, 2)
    assert.ok(!urls[0].includes("preview=1"))
    assert.ok(urls[1].includes("preview=1"))
    assert.equal(data[keyFor(urgent)].additions, 7)
    pending.resolve(Response.json({ additions: 1 }))
    await background
    assert.equal(urls.length, detailBatch + 1)
    await queue.enqueue(feed, [p], () => true)
    assert.equal(urls.length, detailBatch + 1)
    await queue.detail(feed, p)
    assert.equal(data[keyFor(p)].review_count, 1)
    assert.equal(knownChanges(feed)[keyFor(p)].additions, 7)
    clearRequestCache()
    assert.deepEqual(knownChanges(feed), {})
    feed.changes[keyFor(p)] = { additions: 5 }
    assert.deepEqual(knownChanges(feed)[keyFor(p)], { additions: 5 })
    queue.reset()
})

test("catalog and project counts retain ownership without a separate stars request", async (t) => {
    const catalog = {
        repos: [star("a/original"), star("a/fork", { fork: true })],
        checked: Math.floor(Date.now() / 1000),
    }
    const request = t.mock.method(globalThis, "fetch", async () => Response.json(catalog))
    const first = await readCatalog("a", new AbortController().signal)
    assert.equal(first, cachedCatalog("A"))
    await readCatalog("a", new AbortController().signal)
    assert.equal(request.mock.callCount(), 1)
    const seed = samples({ ...fixture(), user: { login: "a" } }, first, {})
    assert.equal(seed.get("a/original").kind, "original")
    assert.equal(seed.get("a/fork").kind, "fork")
    const project = samples({ ...fixture(), project: star("a/repo") }, undefined, {
        "a/repo#1@v": { languages: { Go: 2 } },
    }).get("a/repo")
    assert.equal(project.kind, "project")
    assert.deepEqual(project.languages, { Go: 2 })
    clearRequestCache()
    assert.equal(cachedCatalog("a"), undefined)
})

test("star lookups use at most two lanes, reuse longer windows and stop at partial pages", async (t) => {
    const entries = [],
        repos = ["one/lib", "two/lib", "three/lib", "four/lib"]
    let active = 0,
        peak = 0
    const fetch = t.mock.method(globalThis, "fetch", async (url) => {
        peak = Math.max(peak, ++active)
        await Promise.resolve()
        active--
        const name = new URL(url, "https://example.test").searchParams.get("repo")
        if (name === "four/lib") return new Response(null, { status: 404 })
        const at = new Date().toISOString().slice(0, 10)
        const old = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10)
        return Response.json(
            star(name, {
                more: name === "two/lib",
                partial: name === "two/lib",
                points: [
                    { day: old, count: 7 },
                    { day: at, count: 12 },
                ],
            }),
        )
    })
    await loadStars("a", repos, 30, new AbortController().signal, (name, v) => entries.push([name, v]))
    assert.equal(peak, 2)
    assert.equal(fetch.mock.callCount(), 4)
    assert.equal(cachedStar("a", "one/lib", 7).points.length, 1)
    assert.equal(cachedStar("a", "two/lib", 30), undefined)
    assert.ok(entries.find(([name]) => name === "four/lib")[1].error)
    clearRequestCache()
    assert.equal(cachedStar("a", "one/lib", 30), undefined)
})
