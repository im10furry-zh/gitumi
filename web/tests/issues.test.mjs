/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import {
    choices,
    defaults,
    issueApi,
    issuePath,
    issueReference,
    issueURL,
    joinPages,
    parseIssue,
    readInitialIssue,
    selectIssues,
} from "../src/features/issues/model.ts"
import { parseHash, routeFor, routeLogin } from "../src/lib/links.ts"

const item = {
    repo: "team/app",
    number: 3,
    title: "Dark mode is hard to read",
    body: "Improve contrast.",
    state: "open",
    author: "alice",
    labels: ["design", "help wanted"],
    comments: 6,
    created: "2026-03-01T04:05:06Z",
    updated: "2026-03-02T03:04:05Z",
}
const later = {
    ...item,
    number: 8,
    title: "Add a keyboard shortcut",
    state: "closed",
    author: "bob",
    comments: 10,
    labels: ["feature"],
    created: "2026-03-05T05:06:07Z",
    updated: "2026-03-05T06:07:08Z",
}
const cross = { ...item, repo: "other/app", title: "Clarify the manual", comments: 1, labels: ["docs"] }
const first = { page: 1, items: [item, later, cross], total: 103, hasMore: true, at: item.updated }

test("issue lists separate authored issues from a project's full author list", () => {
    const personal = joinPages("ALICE", undefined, first)
    assert.deepEqual(personal.items, [item, cross])
    const project = joinPages("TEAM/app", undefined, first)
    assert.deepEqual(project.items, [item, later])
    assert.deepEqual(choices(project.items, true).groups, [
        ["alice", 1],
        ["bob", 1],
    ])
    assert.deepEqual(choices(personal.items, false).groups, [
        ["other/app", 1],
        ["team/app", 1],
    ])
    assert.deepEqual(choices(project.items, true).labels, ["design", "feature", "help wanted"])
})

test("pagination de-duplicates moved boundaries, preserves distinct repositories and caps at ten pages", () => {
    const page = joinPages("alice", undefined, first)
    const changed = { ...item, title: "High contrast mode", updated: later.updated }
    const result = joinPages("alice", page, { page: 2, items: [changed, item, cross], hasMore: true })
    assert.equal(result.total, 103)
    assert.deepEqual(result.items, [changed, cross])
    assert.ok(!joinPages("alice", result, { page: 10, items: [], hasMore: true }).hasMore)
    assert.deepEqual(joinPages("alice", result, { page: 1, items: [item], hasMore: false }).items, [item])
})

test("full Issue text is requested from the page that supplied the displayed version", () => {
    const one = joinPages("alice", undefined, { ...first, items: [{ ...item, long: true }] })
    const two = joinPages("alice", one, {
        page: 2,
        items: [
            { ...item, long: true, updated: later.updated },
            { ...cross, long: true },
        ],
    })
    assert.equal(
        issueApi("alice", item, one.items[0]),
        "issues/alice?repo=team%2Fapp&number=3&fromPage=1&updated=" + encodeURIComponent(item.updated),
    )
    assert.equal(
        issueApi("alice", item, two.items[0]),
        "issues/alice?repo=team%2Fapp&number=3&fromPage=2&updated=" + encodeURIComponent(later.updated),
    )
    assert.equal(issueApi("alice", item, two.items[1]), issueApi("alice", item))
    assert.equal(issueApi("alice", item, item), issueApi("alice", item))
    assert.equal(issueApi("alice", 1, two.items[0]), issueApi("alice", 1))
})

test("state counts, labels, authors and repository queries combine on issue results", () => {
    const data = [item, later, cross]
    const results = (q, project = false) => selectIssues(data, { ...defaults, ...q }, project)
    assert.deepEqual(results({ status: "closed" }), { rows: [later], counts: { all: 3, open: 2, closed: 1 } })
    assert.deepEqual(results({ term: "@ALICE", label: "design" }).rows, [item])
    assert.deepEqual(results({ term: "contrast", group: "other/app" }).rows, [cross])
    assert.deepEqual(results({ term: "#3" }).rows, [item, cross])
    assert.deepEqual(results({ term: "other/app#3" }).rows, [cross])
    assert.deepEqual(results({ group: "bob", label: "feature" }, true).rows, [later])
    assert.deepEqual(results({ order: "comments" }).rows, [later, item, cross])
    assert.deepEqual(results({ order: "oldest" }).rows, [item, cross, later])
    assert.deepEqual(data, [item, later, cross])
})

test("issue links contain both the repository and the number, including GitLab subgroups", () => {
    const link = issuePath("alice", item)
    assert.equal(link, "/u/alice/issues/team/app/3")
    assert.equal(issuePath(item.repo, item), "/r/team/app/issues/3")
    assert.deepEqual(parseIssue("#issue/team/app/3", "alice"), { repo: "team/app", number: 3 })
    assert.deepEqual(parseIssue("#issue/team/group/app/4", "team/group/app", true), {
        repo: "team/group/app",
        number: 4,
    })
    assert.equal(parseIssue("#issue/team/app/3", "other/app"), null)
    for (const value of [
        "#issue/foo/0",
        "#issue/a/b/1e3",
        "#issue/a/b/0",
        "#issue/a/b/5/test",
        "#issue/a/%00/2",
        "#pr/team/app/3",
    ])
        assert.equal(parseIssue(value, "alice"), null)
    assert.equal(issueApi(item.repo, 1), "issues/team%2Fapp?page=1")
    assert.equal(issueApi("alice", item), "issues/alice?repo=team%2Fapp&number=3")
    assert.equal(issueURL("team/app", "new"), "https://github.com/team/app/issues/new")
    assert.ok(issueURL("team/group/app", 4, true).endsWith("team/group/app/-/issues/4"))
    assert.ok(issueURL("team/group/app", "new", true).endsWith("team/group/app/-/issues/new"))
})
test("direct Issue lookup needs an unambiguous project and a valid ID", () => {
    const ref = { repo: "team/app", number: 7 }
    assert.deepEqual(issueReference("  #7 ", "team/app"), ref)
    assert.deepEqual(issueReference("team/app#7", "alice"), ref)
    assert.equal(issueReference("#7", "alice"), null)
    assert.equal(issueReference("team/app#7", "other/app"), null)
    for (const raw of ["#0", "#01", "#-42", "#4.6", "#2147483648", "#2?", "#foo"]) {
        assert.equal(issueReference(raw, "team/app"), null)
    }
})

test("issue hashes, direct links and navigation stay on the Issues tab", () => {
    assert.equal(parseHash("#issue/team/tools/142").tab, "issues")
    const url = (path) => new URL(path, "https://example.test")
    const expected = { tab: "issues", issue: { repo: "team/tools", number: 142 } }
    for (const path of [
        "/u/alice/issues/team/tools/142",
        "/u/alice/issues/team/tools/142?source=rss",
        "/u/alice/issues#issue/team/tools/142",
        "/r/team/tools/issues#issue/team/tools/142",
        "/r/team/tools/issues/142",
        "/r/team/tools/issues/142#comment",
        "/r/team/tools/issues/142#issue/other/project/123",
    ])
        assert.deepEqual(routeFor(url(path)), expected, path)
    for (const path of [
        "/u/alice/issues",
        "/r/team/tools/issues",
        "/u/alice/issues/142",
        "/u/team%2Ftools/issues/team/tools/142",
        "/u/alice/issues/org/%00/2",
        "/u/alice/issues/other/org/app/2",
        "/r/team/tools/issues#issue/other/project/142",
        "/r/team/tools/issues/other/project/142",
        "/r/team/tools/issues/0",
        "/r/team/tools/issues/2147483648",
    ])
        assert.deepEqual(routeFor(url(path)), { tab: "issues" }, path)
})

test("nested GitLab issue paths round-trip the instance, subject and repository", () => {
    const lab = { id: "work", name: "GitLab", url: "https://team.example/self" }
    const issue = { repo: "group/team/project", number: 31 }
    for (const [login, path] of [
        ["alice_1", "/s/work/u/alice_1/issues/group/team%2Fproject/31"],
        [issue.repo, "/s/work/r/group/team%2Fproject/issues/31"],
    ]) {
        assert.equal(issuePath(login, issue, lab), path)
        const url = new URL(path, "https://example.test")
        assert.equal(routeLogin(url, lab), login)
        assert.deepEqual(routeFor(url, lab), { tab: "issues", issue })
    }
    const old = new URL("https://example.test/s/work/u/alice_1/issues#issue/group/team/project/31")
    assert.deepEqual(routeFor(old, lab), { tab: "issues", issue })
})

test("an embedded issue is used only once and must match both the subject and route", () => {
    const previous = globalThis.document
    let node
    globalThis.document = { getElementById: (id) => (id === "initial-issue" ? node : null) }
    const read = (login, row, target = item) => {
        node = {
            textContent: typeof row === "string" ? row : JSON.stringify(row),
            remove() {
                node = null
            },
        }
        const value = readInitialIssue(login, target)
        assert.equal(node, null)
        assert.equal(readInitialIssue(login, target), undefined)
        return value
    }
    try {
        assert.deepEqual(read("alice", item), item)
        assert.deepEqual(read("team/app", item), item)
        const preview = { ...item, long: true }
        assert.deepEqual(read("alice", preview), preview)
        assert.equal(read("bob", item), undefined)
        assert.equal(read("other/app", item), undefined)
        assert.equal(read("alice", item, cross), undefined)
        assert.equal(read("alice", item, later), undefined)
        for (const row of [
            "broken",
            "null",
            { ...item, author: "" },
            { ...item, state: "merged" },
            { ...item, merged: "" },
            { ...item, long: "false" },
            { ...item, labels: null },
            { ...item, updated: "invalid" },
        ])
            assert.equal(read("alice", row), undefined)
    } finally {
        if (previous === undefined) delete globalThis.document
        else globalThis.document = previous
    }
})
