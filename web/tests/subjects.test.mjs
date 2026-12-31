/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import {
    parseTarget,
    targetPath,
    github,
    validProject,
    recentAfterVisit,
    withoutRecent,
} from "../src/lib/source.ts"
import { parseHash, routeFor, routeLogin, prPath, uniqueRepos } from "../src/lib/links.ts"
import { periodsIn, inPeriod } from "../src/features/timeline/calendar.ts"
import { trackCount, trackWidths, pack, excerpt } from "../src/features/feed/masonry.ts"
import { contributions } from "../src/features/stats/contribution.ts"
import { contributionCSV } from "../src/features/stats/export.ts"
import { filter, summary } from "../src/lib/model.ts"

const lab = { id: "work", name: "Team", url: "https://git.example.test/gitlab" }
const instances = [github, lab]
const sample = {
    title: "Add an example",
    body: "Short.",
    labels: [],
    state: "open",
    repo: "org/project",
    number: 3,
    created: "2026-03-03T02:00:00Z",
    updated: "2026-03-04T02:00:00Z",
    comments: 2,
    author: "Dee",
}
test("removing recent subjects preserves order and survives restoring the active page", () => {
    const original = ["Dee", "org/project", "org", "ORG/Project", "dee/tools", "Sam"]
    const remaining = withoutRecent(original, "org/project")
    assert.deepEqual(remaining, ["Dee", "org", "dee/tools", "Sam"])
    assert.deepEqual(recentAfterVisit(remaining, "Org/Project", "org/project"), remaining)
    assert.deepEqual(recentAfterVisit(remaining, "org/project"), ["org/project", ...remaining])
    assert.deepEqual(recentAfterVisit([], "Dee", "dee"), [])
    assert.deepEqual(recentAfterVisit(undefined, "Dee", "dee"), ["Dee"])
    assert.deepEqual(recentAfterVisit(original, "new", "Dee"), ["new", ...original.slice(0, 5)])
})

test("account, GitHub project, and registered nested GitLab project", () => {
    assert.deepEqual(parseTarget(" @Alice "), { name: "Alice", instance: github, project: false })
    for (const input of [
        "owner/lib",
        "github.com/owner/lib",
        "https://github.com/owner/lib/pull/42",
        "https://github.com/owner/lib.git/",
        "https://github.com/owner/lib#readme",
    ]) {
        assert.deepEqual(parseTarget(input), { name: "owner/lib", instance: github, project: true })
    }
    const target = parseTarget(
        "https://git.example.test/gitlab/org/design/system/-/merge_requests/9",
        github,
        instances,
    )
    assert.deepEqual(target, { name: "org/design/system", instance: lab, project: true })
    assert.equal(targetPath(target.name, lab), "/s/work/r/org/design%2Fsystem")
    assert.equal(parseTarget("team/project", lab, instances).instance, lab)
    assert.equal(parseTarget("https://github.com/owner/lib", lab, instances).instance, github)
    assert.deepEqual(uniqueRepos(["Owner/R", "owner/r", "https://github.com/org/B.git", "alice"]), [
        "Owner/R",
        "org/B",
    ])
    for (const input of [
        "https://unknown.example/org/lib",
        "https://git.example.test/gitlab2/team/repo",
        "other//repo",
        "owner/..",
        "alice/project/xxx",
        "team/..",
        "owner/%00",
        "https://github.com.evil.example/a/b",
    ])
        assert.equal(parseTarget(input, github, instances), null)
    assert.equal(validProject("team/./a", true), false)
})
test("the account bar accepts issue links and shorthand on registered sources", () => {
    const expected = { name: "org/app", project: true, instance: github, issue: 14 }
    for (const input of [
        "org/app#14",
        "github.com/org/app/issues/14",
        "https://github.com/org/app/issues/14#issuecomment-2",
    ])
        assert.deepEqual(parseTarget(input), expected)
    assert.equal(parseTarget("https://github.com/org/app/issues/?state=open").issue, "list")
    for (const kind of ["issues", "work_items"]) {
        const target = parseTarget(
            "https://git.example.test/gitlab/org/team/app/-/" + kind + "/12",
            github,
            instances,
        )
        assert.deepEqual(target, { name: "org/team/app", project: true, instance: lab, issue: 12 })
    }
    assert.equal(parseTarget("https://other.example.test/org/app/issues/2", github, instances), null)
    assert.equal(parseTarget("org/app#0"), null)
    assert.equal(parseTarget("org/app#2147483648"), null)
    assert.equal(parseTarget("org#12"), null)
})

test("project page and its details preserve the repository as subject", () => {
    const page = new URL("https://example.test/r/org/project/stats?scope=external")
    assert.equal(routeLogin(page), "org/project")
    assert.deepEqual(routeFor(page), { tab: "stats", contributions: "external" })
    assert.deepEqual(parseHash("#history"), { tab: "timeline", sync: true })
    assert.deepEqual(routeFor(new URL("/u/a/timeline?view=sync", page)), parseHash("#history"))
    assert.deepEqual(parseHash("#stars/bar?scope=external"), routeFor(page))
    assert.equal(prPath("org/project", sample), "/r/org/project/pr/3")
    assert.equal(prPath("dee", sample), "/u/dee/pr/org/project/3")
    assert.equal(routeFor(new URL("/r/org/project/pr/3", page)).number, 3)
})
test("external PRs count once per target, project stats group authors", () => {
    const data = [
        sample,
        { ...sample, number: 4, author: "dee", state: "merged", merged: sample.updated },
        { ...sample, number: 5, author: "Sam", state: "closed" },
    ]
    const account = [...data.slice(0, 2), { ...sample, repo: "dee/me" }]
    const ext = contributions(account, "Dee", "external")
    assert.equal(ext.length, 1)
    assert.equal(ext[0].all, 2)
    assert.equal(ext[0].average, 24)
    assert.equal(ext[0].merged, 1)
    assert.equal(contributions(account, "dee", "owned")[0].key, "dee/me")
    assert.deepEqual(
        contributions(data, "org/project", "authors").map((a) => a.all),
        [2, 1],
    )
    assert.equal(summary(data).authors, 2)
    assert.equal(filter(data, "Sam", 0, "", "created", 0).length, 1)
    assert.equal(filter(data, "", 0, "!3", "created", 0).length, 1)
    assert.equal(contributionCSV(ext), "name,PR,open,merged,closed\r\norg/project,2,1,1,0\r\n")
})
test("calendar bins use local month boundaries, even across years", () => {
    const marks = [
        new Date(2025, 11, 31, 23, 59).getTime(),
        new Date(2026, 0, 1).getTime(),
        new Date(2026, 0, 12).getTime(),
    ]
    const calendar = periodsIn([...marks, NaN])
    assert.equal(calendar.get(2025)[11], 1)
    assert.equal(calendar.get(2026)[0], 2)
    assert.equal(inPeriod(marks[0], { year: 2026, month: 12 }), false)
    assert.ok(inPeriod(marks[1], { year: 2026, month: 0 }))
    assert.ok(inPeriod(marks[2], null))
})
test("responsive masonry preserves 1,000 unique items, widths and order at 1-6 columns", () => {
    const items = Array.from({ length: 1000 }, (_, i) => ({
        ...sample,
        number: i,
        body: i % 2 ? "Brief." : "An extended paragraph. ".repeat(24) + "\n\nSecond paragraph.",
    }))
    for (const [w, n] of [
        [340, 1],
        [710, 2],
        [1030, 3],
        [1350, 4],
        [1780, 5],
        [2100, 6],
        [3300, 6],
    ]) {
        const gap = 18
        assert.equal(trackCount(w, gap), n)
        const widths = trackWidths(w, gap, n)
        assert.ok(Math.abs(widths.reduce((x, y) => x + y, 0) + gap * (n - 1) - w) < 0.001)
        assert.ok(Math.min(...widths) >= 285)
        if (n > 1) assert.ok(Math.max(...widths) > Math.min(...widths))
        const lanes = pack(items, {
            gap,
            widths,
            fontSize: 14,
            descriptions: true,
            preview: true,
            labels: true,
            spread: 100,
        })
        assert.equal(new Set(lanes.flat()).size, 1000)
        for (const lane of lanes)
            assert.ok(lane.every((item, i) => i === 0 || item.number > lane[i - 1].number))
        assert.ok(trackWidths(w, gap, n, 0).every((v, _, x) => v === x[0]))
    }
})
test("briefs, Markdown tables and fenced code use content-aware card heights", () => {
    assert.equal(excerpt(sample).depth, "brief")
    const table = "| Case | Time |\n| --- | ---: |\n| Start | 12 |"
    assert.deepEqual(excerpt({ ...sample, body: table }).table.rows, [["Start", "12"]])
    assert.equal(excerpt({ ...sample, body: "```\n" + table + "\n```" }).table, undefined)
    assert.equal(
        excerpt({
            ...sample,
            body: '<img width="42" src="https://example.com"/>\n\n> [!IMPORTANT]\n> Useful text.',
        }).paragraphs[0],
        "Useful text.",
    )
})

test("a project starts with its own card and can exclude bot authors from the feed", () => {
    const route = routeFor(new URL("https://example.test/r/org/project/stars"))
    assert.equal(route.chart.type, "card")
    const items = [
        sample,
        { ...sample, number: 4, author: "robot[bot]" },
        { ...sample, number: 5, bot: true, author: "service" },
    ]
    assert.deepEqual(filter(items, "@exclude-bots", 0, "", "updated", 0), [sample])
})
