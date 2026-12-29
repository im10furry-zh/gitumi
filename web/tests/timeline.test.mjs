/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { inPeriod, periodKey, railFor, visibleStops } from "../src/features/timeline/calendar.ts"

const local = (year, month, day, hour = 0, minute = 0, second = 0) =>
    new Date(year, month - 1, day, hour, minute, second).getTime()
const dec = (day, hour, minute, second) => local(2026, 12, day, hour, minute, second)

test("a single month shows only occupied local dates in list order", () => {
    const stamps = [dec(12), dec(2, 12), dec(12, 21), dec(28), NaN]
    const rail = railFor(stamps)
    assert.equal(rail.unit, "day")
    assert.deepEqual(
        rail.ticks.map((t) => [t.period.day, t.count]),
        [
            [28, 1],
            [12, 2],
            [2, 1],
        ],
    )
    assert.deepEqual(
        railFor(stamps, 2026, true).ticks.map((t) => t.period.day),
        [2, 12, 28],
    )
    assert.equal(railFor([NaN]), null)
    assert.equal(railFor([]), null)
})
test("a single day shows actual minutes, including midnight, without duplicate ticks", () => {
    const stamps = [dec(1, 11, 45), dec(1, 11, 0), dec(1, 0, 0), dec(1, 0, 0, 30)]
    const rail = railFor(stamps)
    assert.equal(rail.unit, "minute")
    assert.deepEqual(
        rail.ticks.map((t) => [t.period.hour, t.period.minute, t.count]),
        [
            [11, 45, 1],
            [11, 0, 1],
            [0, 0, 2],
        ],
    )
    const midnight = rail.ticks.at(-1).period
    assert.equal(inPeriod(stamps[0], midnight), false)
    assert.equal(inPeriod(stamps[3], midnight), true)
    assert.notEqual(periodKey(midnight), periodKey({ ...midnight, minute: undefined }))
    assert.notEqual(periodKey(midnight), periodKey({ ...midnight, hour: 11 }))
})
test("a busy day groups by actual hours without inventing hourly gaps", () => {
    const stamps = Array.from({ length: 15 }, (_, i) => dec(1, i < 9 ? 0 : 15, i))
    const rail = railFor(stamps)
    assert.equal(rail.unit, "hour")
    assert.deepEqual(
        rail.ticks.map((t) => [t.period.hour, t.count]),
        [
            [15, 6],
            [0, 9],
        ],
    )
    assert.equal(stamps.filter((stamp) => inPeriod(stamp, rail.ticks[1].period)).length, 9)
    assert.equal(railFor(stamps.map((_, i) => dec(1, 4, i))).unit, "minute")
})
test("months skip missing dates and year switches recalculate the scale", () => {
    const stamps = [dec(29), dec(28), local(2024, 2, 29), local(2024, 6, 2)]
    const previous = railFor(stamps, 2024)
    assert.deepEqual(previous.years, [2024, 2026])
    assert.equal(previous.unit, "month")
    assert.deepEqual(
        previous.ticks.map((t) => t.period.month),
        [6, 2],
    )
    assert.equal(railFor(stamps, 2026).unit, "day")
    assert.equal(railFor(stamps, 2025).year, 2026)
    assert.equal(railFor(stamps, undefined, true).year, 2024)
    assert.deepEqual(
        visibleStops(stamps, { year: 2024, month: 0 }).map((row) => row.index),
        [2, 3],
    )
})
test("only the final filtered record ends the connector, even with windowed rendering", () => {
    const stamps = [dec(1, 23), local(2026, 11, 11), local(2026, 11, 9), local(2026, 10, 10)]
    const all = visibleStops(stamps, null)
    assert.ok(!all.slice(0, 3).some((r) => r.last))
    const month = visibleStops(stamps, { year: 2026, month: 11 })
    assert.deepEqual(month, [
        { index: 1, previous: undefined, last: false },
        { index: 2, previous: 1, last: true },
    ])
    const only = visibleStops(stamps, { year: 2026, month: 11, day: 11 })
    assert.deepEqual(only, [{ index: 1, previous: undefined, last: true }])
    assert.equal(visibleStops(stamps.slice().reverse(), null).filter((r) => r.last).length, 1)
    assert.deepEqual(visibleStops([], null), [])
})
