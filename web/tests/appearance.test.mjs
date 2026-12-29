/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { readYaml, asYaml, assetsFor } from "../src/features/appearance/themeYaml.ts"
import { defaults, pictureDefaults, accentColors, parseDesign } from "../src/features/appearance/design.ts"
import { activities } from "../src/features/timeline/activity.ts"
import { parseHash } from "../src/lib/links.ts"
import { series, nearestDay } from "../src/features/stars/charts.ts"

test("themes round-trip without embedding photos in the YAML", () => {
    const skin = {
        ...defaults,
        name: "Lake",
        accent: "#117e83",
        gap: 25,
        cover: pictureDefaults("cover", "data:image/webp;base64,QUJD"),
    }
    const yaml = asYaml(skin)
    assert.ok(yaml.includes("cover.webp") && !yaml.includes("data:image/"))
    assert.deepEqual(readYaml(yaml, assetsFor(skin)), skin)
    assert.throws(() => readYaml(yaml))
    assert.ok(!!accentColors("#ffffff", true)["--accent"])
    assert.throws(() => parseDesign({ ...skin, radius: 180 }))
})
test("invalid options, tags and network images never enter the editor", () => {
    for (const option of [
        "accent: #ff0000",
        "accent: bad",
        "foo: 3",
        "theme: darkish",
        "card: !!js/regexp test",
        "gap: 50",
        "cover: https://example.com/p.png",
        "labels: 'false'",
        "name: other",
    ]) {
        assert.throws(() => readYaml("version: 1\nname: Sample\n" + option))
    }
})
test("timeline groups terminal events without double-counting merges", () => {
    const items = [
        { number: 1, created: "2026-01-01", state: "merged", merged: "2026-01-03", closed: "2026-01-03" },
        { number: 2, created: "2026-01-02", state: "closed", closed: "2026-01-05" },
    ]
    assert.deepEqual(
        activities(items).map((ev) => ev.kind),
        ["closed", "merged", "created", "created"],
    )
    assert.equal(parseHash("#history").tab, "timeline")
    assert.equal(parseHash("#timeline").tab, "timeline")
})
test("official daily and cumulative data have separate chart values", () => {
    const data = {
        checked: Date.parse("2026-01-05") / 1000,
        points: [
            { day: "2026-01-01", count: 50, added: 1 },
            { day: "2026-01-03", count: 52, added: 2 },
        ],
    }
    const daily = series(data, 90, true, true)
    assert.deepEqual(
        daily.map((x) => x.count),
        [1, 2],
    )
    assert.equal(nearestDay(daily, 1.8).count, 2)
    assert.equal(nearestDay(daily, -100).count, 1)
    assert.equal(series(data, 90, false).at(-1).count, 52)
    assert.equal(parseHash("#stars/area?scope=custom&metric=daily").chart.daily, true)
    assert.deepEqual(parseHash("#stars/area?scope=external&metric=daily"), {
        tab: "stats",
        contributions: "external",
    })
})
