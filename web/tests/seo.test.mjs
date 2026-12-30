/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import assert from "node:assert/strict"
import test from "node:test"
import { github } from "../../shared/source.ts"
import { headerLocale } from "../../shared/locale.ts"
import { pageMetadata, snippet, sections } from "../../shared/seo.ts"

const repo = "team/app"
const origin = "https://gitumi.example"
const pull = {
    number: 19,
    repo,
    title: "Improve the editor",
    author: "alice",
    state: "merged",
    merged: "2026-02-05T05:30:00Z",
    body: "## Notes\n**Typing** is smoother. [Details](https://example.test)",
    created: "2026-02-03T08:30:00Z",
    updated: "2026-02-05T05:30:00Z",
}
const issue = {
    number: 7,
    repo,
    title: "Layout shift",
    author: "alice",
    body: "Fix the mobile header.",
    state: "open",
    created: pull.created,
    updated: pull.updated,
}
const feed = {
    user: { login: "alice", bio: "Maintainer of [App](https://example.test)" },
    items: [pull],
    total: 1,
    partial: false,
}
const page = { origin, instance: github, login: "alice", feed, locale: "zh-CN", section: "flow" }

test("the browser and metadata use the same fixed site name on every view", () => {
    for (const [locale, og] of [
        ["zh-CN", "zh_CN"],
        ["en", "en_US"],
        ["zh-TW", "zh_TW"],
        ["ja", "ja_JP"],
    ]) {
        const titles = new Set()
        for (const section of sections) {
            const data = pageMetadata({ ...page, locale, section })
            assert.ok(data.title.endsWith(" · Gitumi"))
            assert.equal(data.tags["og:title"], data.title)
            assert.equal(data.tags["twitter:title"], data.title)
            assert.equal(data.tags["og:site_name"], "Gitumi")
            assert.equal(data.tags["og:locale"], og)
            assert.equal(data.schema.inLanguage, locale)
            assert.deepEqual(data.schema.isPartOf, { "@type": "WebSite", name: "Gitumi", url: origin + "/" })
            assert.equal(data.schema.url, origin + "/u/alice" + (section === "flow" ? "" : "/" + section))
            assert.equal(data.url, data.tags["og:url"])
            assert.ok(data.description.includes("alice"))
            assert.ok(data.description.includes("GitHub"))
            titles.add(data.title)
        }
        assert.equal(titles.size, sections.length)
        assert.ok(titles.has("alice · Gitumi"))
    }
    const project = pageMetadata({
        ...page,
        login: repo,
        feed: { ...feed, project: { full_name: repo, stargazers_count: 23, description: "A project" } },
    })
    assert.equal(project.title, "team/app · Gitumi")
    assert.equal(project.tags["og:image"], origin + "/api/avatar/team")
    assert.equal(project.schema.mainEntity["@type"], "SoftwareSourceCode")
    assert.equal(project.schema.mainEntity.codeRepository, "https://github.com/team/app")
})
test("partial feeds describe loaded records and keep stars and issues separate", () => {
    const partial = { ...feed, partial: true, total: 7200 }
    const profile = pageMetadata({ ...page, feed: partial })
    assert.match(profile.description, /已加载 1 PR/)
    assert.doesNotMatch(profile.description, /7200|https:|[[\]]/)
    assert.ok(profile.description.includes("Maintainer of App"))
    const issues = pageMetadata({ ...page, issues: [issue], section: "issues" })
    assert.ok(issues.alternate.endsWith("/api/rss/alice?type=issues"))
    assert.equal(issues.schema.mainEntity.itemListElement[0].url, origin + "/u/alice/issues/team/app/7")
    assert.doesNotMatch(issues.description, /PR|已合并/)
    const stars = pageMetadata({
        ...page,
        section: "stars",
        repos: [{ full_name: repo, stargazers_count: 14 }],
    })
    assert.doesNotMatch(stars.description, /已合并|PR/)
    assert.equal(stars.schema.mainEntity.itemListElement[0].name, "team/app · 14 Stars")
})
test("details retain a meaningful subject and number for GitHub and nested GitLab repositories", () => {
    const details = pageMetadata({ ...page, selected: pull })
    assert.equal(details.title, "Improve the editor · team/app #19 · Gitumi")
    assert.equal(details.url, origin + "/u/alice/pr/team/app/19")
    assert.equal(details.schema.mainEntity.dateModified, pull.updated)
    assert.equal(details.schema.mainEntity.url, "https://github.com/team/app/pull/19")
    assert.equal(details.description, "team/app #19 · @alice · Notes Typing is smoother. Details")
    const instance = { id: "lab", name: "Team", url: "https://lab.example/git" }
    const nested = "org/group/app"
    const mr = pageMetadata({ ...page, instance, selected: { ...pull, repo: nested } })
    assert.equal(mr.title, "Improve the editor · org/group/app !19 · Gitumi")
    assert.equal(mr.url, origin + "/s/lab/u/alice/pr/org/group%2Fapp/19")
    assert.equal(mr.schema.mainEntity.url, instance.url + "/org/group/app/-/merge_requests/19")
    const ticket = pageMetadata({
        ...page,
        instance,
        login: nested,
        section: "issues",
        selected: { ...issue, repo: nested },
    })
    assert.equal(ticket.title, "Layout shift · org/group/app #7 · Gitumi")
    assert.equal(ticket.url, origin + "/s/lab/r/org/group%2Fapp/issues/7")
    assert.equal(ticket.schema.mainEntity.url, instance.url + "/org/group/app/-/issues/7")
    assert.equal(ticket.alternate, origin + "/s/lab/api/rss/org%2Fgroup%2Fapp?type=issues")
})
test("the timeline describes real creation and merge events without adding a second detail URL", () => {
    const data = pageMetadata({ ...page, section: "timeline" })
    assert.deepEqual(
        data.links.map((item) => item.at),
        [pull.merged, pull.created],
    )
    assert.match(data.links[0].name, /^已合并/)
    assert.equal(data.links[0].url, data.links[1].url)
})

test("descriptions exclude code blocks and HTML and never cut a surrogate pair", () => {
    assert.equal(
        snippet(
            "<!-- hidden -->\n## Summary\n- [clean](https://example.test) <span>text</span> \n```js\nlet hidden\n```\n![img](source)\n<style>junk</style>",
        ),
        "Summary clean text",
    )
    const data = pageMetadata({
        ...page,
        selected: { ...pull, title: "🍃".repeat(150), body: "🌱".repeat(300) },
    })
    assert.equal(Array.from(data.description).length, 160)
    assert.ok(data.description.endsWith("…"))
    assert.ok(data.title.endsWith("… · team/app #19 · Gitumi"))
    assert.ok(data.description.isWellFormed() && data.title.isWellFormed())
})
test("server locale selection honors the best supported language and ignores exclusions", () => {
    assert.equal(headerLocale("en;q=0.3,zh-TW;q=0.8"), "zh-TW")
    assert.equal(headerLocale("fr, ja-JP;q=0.9, en;q=0.8"), "ja")
    assert.equal(headerLocale("zh;q=0, yue-HK;q=0.7"), "zh-TW")
    assert.equal(headerLocale("zh-Hans-HK"), "zh-CN")
    assert.equal(headerLocale(null), "en")
})
