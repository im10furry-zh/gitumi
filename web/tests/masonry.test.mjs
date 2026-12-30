/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import {
    estimate,
    excerpt,
    pack,
    trackWidths,
    needsWarmup,
    warmMeasurements,
    initialRows,
} from "../src/features/feed/masonry.ts"

const item = {
    repo: "app/demo",
    number: 1,
    title: "A small change",
    labels: ["api"],
    comments: 0,
    body: "Short.",
}
const config = {
    gap: 18,
    widths: trackWidths(1390, 18, 4, 100),
    spread: 100,
    fontSize: 13.6,
    preview: true,
    descriptions: true,
    labels: true,
}

test("the first screen keeps its placement as a large feed is measured in batches", async () => {
    const items = Array.from({ length: 1000 }, (_, i) => ({
        ...item,
        number: i + 1,
        body: "測試文字 ".repeat(1 + (i % 90)),
    }))
    assert.ok(needsWarmup(items, true, true))
    const first = pack(items.slice(0, initialRows), config)
    await new Promise((resolve) => warmMeasurements(items, true, true, resolve))
    assert.ok(!needsWarmup(items, true, true))
    const complete = pack(items, config)
    assert.equal(complete.flat().length, items.length)
    for (const [i, col] of first.entries()) assert.deepEqual(complete[i].slice(0, col.length), col)
})

test("leaving a feed cancels scheduled layout work", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const items = Array.from({ length: 260 }, (_, i) => ({ ...item, author: "author", number: i + 1 }))
    const done = t.mock.fn()
    const cancel = warmMeasurements(items, true, false, done)
    cancel()
    t.mock.timers.tick(100)
    assert.equal(done.mock.callCount(), 0)
    assert.ok(needsWarmup(items, true, false))
    assert.equal(needsWarmup(items, false, false), false)
    assert.equal(needsWarmup(items, false, true), false)
})

test("later paragraphs set the depth but only the first two are displayed", () => {
    const result = excerpt({ ...item, body: "first\n\nsecond\n\n" + "z".repeat(511) })
    assert.equal(result.depth, "long")
    assert.deepEqual(result.paragraphs, ["first", "second"])
    const body = "## Heading\n\n> [!NOTE]\n> **前後** \t🦊\n\n" + "x".repeat(800) + "\n\ntrailing"
    assert.deepEqual(excerpt({ ...item, body }).paragraphs, ["前後 🦊", "x".repeat(700)])
    const snippet = "```\n| Before | Now |\n|---|---|\n| 100 | 10 |\n```"
    assert.deepEqual(
        excerpt({ ...item, body: "Summary.\n\n" + snippet + "\n\n```diff\n- secret" }).paragraphs,
        ["Summary."],
    )
})

test("repacking the same objects reuses measurements and skips hidden descriptions", () => {
    let reads = 0
    const pr = {
        ...item,
        author: "guest",
        get body() {
            reads++
            return "Summary with a [link](https://example.test).\n\n" + "More text. ".repeat(65)
        },
    }
    const noBody = { ...config, descriptions: false }
    const hidden = estimate(pr, 0, noBody)
    assert.equal(reads, 0)
    assert.ok(estimate(pr, 0, config) > hidden)
    assert.equal(reads, 1)
    for (const spread of [0, 34, 35, 49, 50, 100]) {
        pack([pr], { ...config, widths: trackWidths(2300, 18, 6, spread), spread })
    }
    assert.equal(estimate(pr, 0, noBody), hidden)
    assert.equal(reads, 1)
    assert.equal(excerpt(pr).paragraphs[0], "Summary with a link.")
})

test("wide characters and tables preserve the shortest-column placement after changing styles", () => {
    const samples = [
        "Short.",
        "目标改进".repeat(90) + "\n\n" + "🦊 会话记录 ".repeat(24),
        "|Before|Now|\n|---|---|\n|100|10|\n|30|3|",
        "A long sentence with many words. ".repeat(9),
        "\n\n### Heading\n\n[A reference](https://example.test) \n\nOne more paragraph.",
        "```\ncode-only\n```",
    ]
    const rows = Array.from({ length: 18 }, (_, i) => ({
        ...item,
        number: i + 1,
        author: i % 3 === 0 ? "guest" : undefined,
        title: (i % 4 ? "宽度测试" : "long title ").repeat(i + 1),
        comments: i % 5,
        labels: i % 3 ? ["one"] : [],
        body: samples[i % samples.length],
    }))
    const lanes = (options) =>
        pack(rows, { ...config, ...options }).map((lane) => lane.map((row) => row.number))
    const initial = lanes({})
    assert.deepEqual(initial, [
        [1, 5, 10, 13, 17],
        [2, 8, 15, 18],
        [3, 7, 11, 14],
        [4, 6, 9, 12, 16],
    ])
    assert.deepEqual(lanes({ spread: 34 }), [
        [1, 5, 9, 13, 17],
        [2, 8, 12, 16],
        [3, 6, 10, 15, 18],
        [4, 7, 11, 14],
    ])
    assert.deepEqual(lanes({ descriptions: false, labels: false }), [
        [1, 5, 10, 14, 18],
        [2, 6, 9, 15],
        [3, 8, 12, 16],
        [4, 7, 11, 13, 17],
    ])
    assert.deepEqual(lanes({ preview: false }), [
        [1, 5, 9, 14],
        [2, 8, 15, 18],
        [3, 7, 11, 12, 16],
        [4, 6, 10, 13, 17],
    ])
    assert.deepEqual(lanes({}), initial)
})
