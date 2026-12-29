/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { detectLocale, localeTools } from "../src/i18n/index.ts"
import {
    routeFor,
    routeLogin,
    pagePath,
    prPath,
    parseHash,
    starHash,
    initialChart,
    uniqueRepos,
} from "../src/lib/links.ts"
import { kindName, repositoryGroups, series, lineDomain, percent } from "../src/features/stars/charts.ts"
import { filter } from "../src/lib/model.ts"

test("browser locale resolution and fallback", () => {
    assert.equal(detectLocale(["zh-Hant-HK"]), "zh-TW")
    assert.equal(detectLocale(["zh-SG"]), "zh-CN")
    assert.equal(detectLocale(["ja-JP", "en"]), "ja")
    assert.equal(detectLocale(["fr-CA", "zh-CN"]), "zh-CN")
    assert.equal(detectLocale(["es"]), "en")
    assert.equal(localeTools("en").unit(1, "review"), "1 review")
    assert.equal(localeTools("zh-CN").unit(0, "review"), "0 次评审")
})
test("hash links round-trip chart options, order and repository identity", () => {
    const chart = {
        ...initialChart,
        type: "area",
        scope: "custom",
        style: "ink",
        axis: "elapsed",
        days: 90,
        repos: ["A/r", "b/s"],
    }
    assert.deepEqual(parseHash(starHash(chart)), { tab: "stars", chart })
    assert.equal(parseHash("#4820").number, 4820)
    assert.equal(parseHash("#4820?theme=dark").card, "ink")
    assert.equal(parseHash("#tag/arm").query, "#arm")
    assert.equal(parseHash("#tag/pending%20review").query, "#pending review")
    assert.equal(parseHash("#pr/monero-project/monero-gui/4820?style=ink").card, "ink")
    assert.equal(parseHash("#a/b#123").repo, "a/b")
    assert.equal(parseHash("#xmrig/xmrig&Timeline").chart.axis, "elapsed")
    assert.equal(parseHash("#stars/donut").chart.type, "donut")
    assert.equal(parseHash("#stars?type=pie").chart.type, "donut")
    assert.equal(parseHash("#%e0").tab, "flow")
    assert.deepEqual(
        uniqueRepos(["../r", "a/b", "A/B", "https://github.com/x/y", "a/..", "owner/repo/pulls"]),
        ["a/b", "x/y"],
    )
})
test("exact PR number and label lookup", () => {
    const prs = [
        { number: 42, repo: "x/y", labels: ["speed"] },
        { number: 420, repo: "a/b", labels: [] },
        { number: 42, repo: "other/r", labels: [] },
    ]
    const search = (q) => filter(prs, "", 0, q, "updated", 0)
    assert.equal(search("#42").length, 2)
    assert.deepEqual(search("x/Y#42"), [prs[0]])
    assert.deepEqual(search("#speed"), [prs[0]])
})
test("forks never become originals; PR targets do not increase personal counts", () => {
    const groups = repositoryGroups(
        "alice",
        [
            { full_name: "Alice/a", fork: false },
            { full_name: "alice/b", fork: true },
            { full_name: "alice/c" },
            { full_name: "notAlice/o", fork: false },
        ],
        ["other/b", "alice/a"],
    )
    assert.deepEqual(groups.original, ["Alice/a"])
    assert.deepEqual(groups.fork, ["alice/b"])
    assert.deepEqual(groups.external, ["other/b"])
    assert.equal(kindName({ kind: "external", info: { fork: true } }), "外部 Fork")
    assert.equal(percent(0, 0), "—")
})
test("charts handle zero, duplicate dates, gaps, negative growth and empty ranges", () => {
    const row = {
        checked: Date.parse("2026-01-21") / 1000,
        points: [
            { day: "2026-01-01", count: 5 },
            { day: "2026-01-01", count: 9 },
            { day: "2026-01-20", count: 7 },
        ],
    }
    assert.deepEqual(
        series(row, 0, true).map((x) => [x.time, x.count]),
        [
            [0, 9],
            [19, 7],
        ],
    )
    assert.equal(series(row, 7, false).length, 1)
    for (const points of [[], [{ day: "2026-01-20", count: 0 }], row.points]) {
        const bounds = lineDomain([{ ...row, points }], initialChart)
        assert.ok(bounds.high > bounds.low && Number.isFinite(bounds.high))
    }
})

test("canonical routes open the same pages and PRs as legacy fragments", () => {
    const site = "https://public.example"
    for (const tab of ["flow", "stats", "stars", "timeline"]) {
        const url = new URL(pagePath("alice", tab), site)
        assert.equal(routeLogin(url), "alice")
        assert.equal(routeFor(url).tab, tab)
    }
    const p = { repo: "org/demo", number: 42 }
    const link = new URL(prPath("alice", p) + "?style=ink", site)
    assert.deepEqual(routeFor(link), parseHash("#pr/org/demo/42?style=ink"))
    assert.equal(routeFor(new URL("/?user=alice#history", site)).tab, "timeline")
})
