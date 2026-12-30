/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { pack, trackWidths } from "../src/features/feed/masonry.ts"
import test from "node:test"
import assert from "node:assert/strict"
import {
    valid,
    keyFor,
    statusCounts,
    summary,
    filter,
    rangeDefaults,
    byChanges,
    byRange,
    trend,
} from "../src/lib/model.ts"

const sample = ["open", "merged", "closed"].map((state, i) => ({
    number: i + 1,
    state,
    title: "Change " + i,
    repo: i ? "a/b" : "a/c",
    comments: i,
    body: "test",
    labels: [],
    created: "2026-01-0" + (i + 1) + "T12:00:00",
    updated: "2026-01-05T05:10:00",
    merged: i === 1 ? "2026-01-07T12:00:00" : "",
}))
const numbers = (items) => items.map((p) => p.number)
const now = Date.parse("2026-01-08T12:00:00")
test("username validation", () => {
    assert.ok(valid("a-b"))
    for (const n of ["", "a--b", "--", "a/b", "a b", "a".repeat(40)]) assert.ok(!valid(n))
})
test("search, sort and status totals", () => {
    assert.deepEqual(numbers(filter(sample, "a/b", 0, "#3", "created", now)), [3])
    assert.deepEqual(numbers(filter(sample, "", 0, "", "comments", now)), [3, 2, 1])
    assert.equal(summary(sample).ratio, "33.3%")
    assert.equal(summary([]).ratio, "—")
})
test("status counts follow the result set while the profile describes the loaded feed", () => {
    const profile = summary(sample)
    const matches = filter(sample, "a/b", 0, "", "updated", now)
    assert.deepEqual(statusCounts(matches), { all: 2, open: 0, merged: 1, closed: 1 })
    assert.deepEqual(statusCounts(matches.filter((p) => p.state === "merged")), {
        all: 1,
        open: 0,
        merged: 1,
        closed: 0,
    })
    assert.deepEqual(statusCounts([]), { all: 0, open: 0, merged: 0, closed: 0 })
    assert.deepEqual(summary(sample), profile)
    assert.equal(profile.all, 3)
    assert.equal(profile.ratio, "33.3%")
    assert.equal(profile.repos.length, 2)
})
test("custom local date ranges are inclusive and support multiple timestamps", () => {
    const opt = { ...rangeDefaults, start: "2026-01-02", end: "2026-01-02" }
    assert.deepEqual(numbers(byRange(sample, opt, 0, now)), [2])
    assert.deepEqual(numbers(byRange(sample, { ...rangeDefaults, axis: "merged" }, 7, now)), [2])
    assert.equal(
        trend(sample, now, 30).buckets.reduce((a, b) => a + b.total, 0),
        3,
    )
})
test("unknown diffs sort last and do not count as zero", () => {
    const data = {
        [keyFor(sample[1])]: { additions: 4, deletions: 6 },
        [keyFor(sample[2])]: { additions: 5, deletions: 0 },
    }
    assert.deepEqual(numbers(byChanges(sample, data, "changes", rangeDefaults)), [2, 3, 1])
    assert.deepEqual(numbers(byChanges(sample, data, "small", rangeDefaults)), [3, 2, 1])
    assert.deepEqual(numbers(byChanges(sample, data, "added", rangeDefaults)), [3, 2, 1])
    assert.deepEqual(numbers(byChanges(sample, data, "updated", { ...rangeDefaults, maxLines: "5" })), [3])
})
test("1000 cards assigned once, first three span the columns", () => {
    const items = Array.from({ length: 1000 }, (_, i) => ({ ...sample[i % 3], number: i }))
    const columns = pack(items, {
        widths: trackWidths(1250, 20, 3),
        gap: 20,
        fontSize: 14,
        preview: true,
        descriptions: true,
        labels: true,
        spread: 100,
    })
    assert.deepEqual(
        columns.map((c) => c[0].number),
        [0, 1, 2],
    )
    assert.equal(new Set(columns.flat()).size, 1000)
})
