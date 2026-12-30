/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import assert from "node:assert/strict"
import test from "node:test"
import { estimateBytes, MemoryCache } from "../src/lib/memory.ts"
import { typingPlan } from "../src/lib/typing.ts"
import { compareSnapshots } from "../src/features/timeline/comparison.ts"

test("weighted LRU accounts for replacements and skips oversized responses", () => {
    const cache = new MemoryCache(3, 60_000, { maxWeight: 10, weigh: (v) => v.length })
    cache.set("a", "1234")
    cache.set("b", "5678")
    cache.get("a")
    cache.set("c", "abc")
    assert.equal(cache.get("b"), undefined)
    assert.equal(cache.get("a"), "1234")
    cache.set("a", "1")
    cache.set("large", "longer than the entire budget")
    assert.equal(cache.get("large"), undefined)
    cache.set("d", "123456")
    assert.equal(cache.get("c"), "abc")
    assert.equal(cache.get("a"), "1")
    cache.delete("a")
    cache.set("d", "much too large")
    assert.equal(cache.get("d"), undefined)
    assert.equal(cache.get("c"), "abc")
    cache.clear()
    assert.equal(cache.get("c"), undefined)
    assert.ok(estimateBytes({ body: "文".repeat(1500), items: [1, 2, 3] }) > 3000)
})

test("expiration releases idle entries at their own hard deadlines", (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100 })
    const cache = new MemoryCache(3, 20, { maxWeight: 6, weigh: () => 2, staleMs: 10 })
    cache.set("one", 1)
    cache.set("two", 2, 4)
    cache.set("three", 3, 6)
    const remove = t.mock.method(cache, "delete")
    t.mock.timers.tick(6)
    assert.equal(cache.get("two"), undefined)
    assert.equal(cache.get("two", true), 2)
    assert.equal(remove.mock.callCount(), 0)
    t.mock.timers.tick(8)
    assert.equal(remove.mock.callCount(), 1)
    assert.equal(cache.get("two", true), undefined)
    t.mock.timers.tick(2)
    assert.equal(remove.mock.callCount(), 2)
    assert.equal(cache.get("one"), 1)
    cache.clear()
    t.mock.timers.tick(500)
    assert.equal(remove.mock.callCount(), 2)
})

test("a refreshed cache entry outlives its original timer", (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100 })
    const cache = new MemoryCache(3, 20)
    cache.set("a", 1)
    cache.set("b", 2, 50)
    t.mock.timers.tick(10)
    cache.set("a", 3, 60)
    t.mock.timers.tick(41)
    assert.equal(cache.get("a"), 3)
    assert.equal(cache.get("b"), undefined)
    t.mock.timers.tick(19)
    assert.equal(cache.get("a"), undefined)
})

test("the biography reveals full graphemes and bounds the duration of long introductions", () => {
    const chars = ["中", "文", " ", "e\u0301", "👩🏽‍💻", "🇨🇳", "。", "A"]
    const text = chars.join("")
    const steps = typingPlan(text)
    assert.deepEqual(
        steps.map(({ end }, i) => text.slice(steps[i - 1]?.end ?? 0, end)),
        chars,
    )
    assert.equal(steps[0].at, 0)
    assert.ok(steps.at(-1).at - steps.at(-2).at > steps[1].at)
    const long = typingPlan(text.repeat(1000))
    assert.ok(long.length <= 160 && long.at(-1).at <= 2350)
    assert.deepEqual(typingPlan(""), [])
})

test("timeline comparisons keep only row metadata after looking for changes", () => {
    const first = {
        repo: "a/project",
        number: 3,
        updated: "2026-01-01T10:00:00Z",
        title: "A",
        comments: 2,
        body: "description",
        labels: ["api"],
        state: "open",
    }
    const previous = [first, { ...first, number: 4 }, { ...first, number: 5 }]
    const next = [
        { ...first, body: "  description " },
        { ...first, number: 4, body: "edited text" },
        { ...first, number: 5, state: "merged" },
        { ...first, repo: "b/project" },
    ]
    const { rows, changes } = compareSnapshots(next, previous)
    assert.equal(rows.length, 4)
    assert.deepEqual(
        changes.map((r) => r.note),
        ["更新", "已合并", "新增"],
    )
    assert.equal(changes[0], rows[1])
    assert.equal(rows[3].url, "https://github.com/b/project/pull/3")
    assert.ok(rows.every((row) => !("body" in row) && !("labels" in row) && !("p" in row)))
    assert.equal(compareSnapshots(next).changes.length, 0)
})
