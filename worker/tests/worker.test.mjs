/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import worker from "../src/index.ts"
import { Store } from "../src/store.ts"
import { ghPoints } from "../../shared/data/stars.ts"

const runtime = new Miniflare(
    convertV4MiniflareOptions({
        modules: true,
        script: "export default { fetch(){return new Response('ok')} }",
        d1Databases: ["DB"],
        compatibilityDate: "2026-03-01",
    }),
)
const env = {
    GITUMI_USER: "alice",
    ASSETS: {
        fetch: async () =>
            new Response(
                '<html lang="zh-CN"><head><title></title></head><body><div id="root"></div></body></html>',
            ),
    },
}
before(async () => {
    env.DB = await runtime.getD1Database("DB")
})
after(async () => {
    await runtime.dispose()
})
const get = (path, config = env) => worker.fetch(new Request("https://gitumi.example" + path), config)
const json = async (path) => {
    const r = await get(path)
    assert.equal(r.status, 200, path)
    return r.json()
}
const project = {
    full_name: "team/app",
    private: false,
    stargazers_count: 12,
    fork: false,
    forks_count: 1,
    created_at: "2026-01-01T00:00:00Z",
    description: "A <useful> project",
}
const row = {
    user: { login: "alice" },
    number: 17,
    title: "Fit cards & tables",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    state: "closed",
    body: "Quick summary",
    repository_url: "https://api.github.com/repos/team/app",
    pull_request: { merged_at: "2026-01-02T00:00:00Z" },
}

test("a fresh D1 instance starts with no account-specific IDs", async () => {
    assert.equal((await get("/healthz")).status, 204)
    assert.equal((await get("/")).headers.get("location"), "https://gitumi.example/u/alice")
    assert.equal((await get("/api/feed/a%2Fb%2Fc")).status, 400)
    assert.equal((await get("/api/feed/alice?at=0")).status, 400)
    assert.equal((await get("/api/feed/alice?at=88")).status, 404)
    assert.equal((await get("/s/unknown/api/sources")).status, 404)
    assert.equal((await get("/api/site-theme")).status, 204)
})
test("snapshots are isolated, deduplicated and retain the most recent 30 changes", async () => {
    const store = new Store(env.DB, "snapshots.example")
    await store.initialize()
    const base = { items: [], total: 0, partial: false, user: { login: "user" } }
    const one = await store.save("user", base)
    const two = await store.save("USER", base)
    assert.equal(one.id, two.id)
    assert.equal(await store.snapshot("other", one.id), null)
    assert.equal(await new Store(env.DB, "other.example").snapshot("user"), null)
    for (let i = 1; i <= 31; i++) await store.save("user", { ...base, total: i })
    const rows = await store.history("user")
    assert.equal(rows.length, 30)
    assert.equal(await store.snapshot("user", one.id), null)
    assert.equal((await store.snapshot("user", rows.at(-1).id)).total, 2)
})
test("public project pages, RSS, metadata and changes share a snapshot", async (t) => {
    let searches = 0
    t.mock.method(globalThis, "fetch", async (raw) => {
        const url = new URL(raw)
        assert.equal(url.host, "api.github.com")
        if (url.pathname === "/repos/team/app") return Response.json(project)
        if (url.pathname === "/search/issues") {
            assert.equal(url.searchParams.get("q"), "repo:team/app is:pr is:public")
            searches++
            return Response.json({
                total_count: 201,
                items: [
                    row,
                    { ...row, number: 18, user: { login: "helper[bot]" }, body: "a".repeat(2200) },
                    row,
                ],
            })
        }
        if (url.pathname === "/repos/team/app/pulls/17")
            return Response.json({
                base: { repo: { private: false } },
                updated_at: row.updated_at,
                additions: 7,
                deletions: 1,
                commits: 2,
                changed_files: 3,
                review_comments: 0,
            })
        if (url.pathname === "/repos/team/app/readme")
            return Response.json({ encoding: "base64", content: btoa("# Hello") })
        if (url.pathname === "/repos/team/app/issues/18")
            return Response.json({ ...row, body: "a".repeat(2200) })
        throw new Error("unexpected endpoint " + url.pathname)
    })
    const f = await json("/api/feed/team%2Fapp")
    assert.ok(f.partial)
    assert.equal(f.items.length, 2)
    assert.equal(f.items[0].state, "merged")
    assert.equal(f.items[0].author, "alice")
    assert.equal(f.items[1].bot, true)
    assert.equal(f.items[1].long, true)
    for (const tail of ["", "/stats", "/timeline", "/stars", "/pr/17"]) {
        const html = await (await get("/r/team/app" + tail)).text()
        assert.ok(html.includes('rel="canonical" href="https://gitumi.example/r/team/app' + tail + '"'))
        assert.ok(html.includes('id="initial-feed"'))
        assert.ok(!html.includes("<useful>"))
        if (tail === "/pr/17") assert.ok(html.includes("<pre>Quick summary</pre>"))
    }
    const rss = await (await get("/api/rss/team%2Fapp")).text()
    assert.ok(rss.includes("Fit cards &amp; tables") && rss.includes("@alice"))
    assert.equal(searches, 1)
    assert.equal((await json("/api/readme/team%2Fapp")).body, "# Hello")
    const key = encodeURIComponent("team/app#17@" + row.updated_at)
    assert.equal((await json("/api/diff/team%2Fapp/" + f.id + "?key=" + key)).additions, 7)
    assert.equal((await get("/api/diff/other/" + f.id + "?key=" + key)).status, 404)
    const body = await json("/api/body/team%2Fapp/" + f.id + "?key=" + key.replace("17%40", "18%40"))
    assert.equal(body.body.length, 2200)
    assert.equal((await json("/api/stars/team%2Fapp?repo=team%2Fapp")).kind, "project")
})
test("GitLab uses its own MR IDs, keeps only confirmed dates and sends no GitHub credentials", async (t) => {
    const subject = "org%2Fgroup%2Ftool"
    const lab = {
        ...env,
        GITUMI_TOKEN: "test-only",
        GITUMI_GITLAB_URL: "https://git.example/git",
        GITUMI_GITLAB_DEFAULT: "org/group/tool",
    }
    const request = async (path) => (await get("/s/team/api/" + path, lab)).json()
    t.mock.method(globalThis, "fetch", async (raw, init) => {
        const u = new URL(raw)
        assert.equal(u.host, "git.example")
        assert.ok(u.pathname.startsWith("/git/api/"))
        assert.equal(init.headers.has("Authorization"), false)
        if (u.pathname.endsWith("/merge_requests")) {
            const mr = {
                iid: 3,
                title: "Update",
                created_at: row.created_at,
                updated_at: row.updated_at,
                author: { username: "bob" },
                web_url: "https://git.example/git/org/group/tool/-/merge_requests/3",
                state: "opened",
            }
            return Response.json([mr, { ...mr, confidential: true, iid: 4 }])
        }
        if (u.pathname.endsWith("/starrers"))
            return Response.json([{ starred_since: "2026-01-02T02:03:00Z", user: { name: "ignored" } }], {
                headers: { "X-Total": "1" },
            })
        if (u.pathname.endsWith("/graphql"))
            return Response.json({
                data: {
                    project: {
                        visibility: "public",
                        fullPath: "org/group/tool",
                        mergeRequest: {
                            iid: "3",
                            updatedAt: row.updated_at,
                            commitCount: 2,
                            diffStatsSummary: { additions: 11, deletions: 3, fileCount: 4 },
                        },
                    },
                },
            })
        return Response.json({
            path_with_namespace: "org/group/tool",
            created_at: project.created_at,
            visibility: "public",
            star_count: 2,
            forks_count: 1,
        })
    })
    const f = await request("feed/" + subject)
    assert.equal(f.items.length, 1)
    assert.equal(f.items[0].number, 3)
    const key = encodeURIComponent("org/group/tool#3@" + row.updated_at)
    assert.equal((await request("diff/" + subject + "/" + f.id + "?key=" + key)).changed_files, 4)
    const chart = await request("stars/" + subject + "?history=1&days=7&repo=" + subject)
    assert.equal(chart.metric, "retained_visible")
    assert.equal(chart.points.at(-1).count, 1)
    assert.equal(chart.total, 2)
    assert.ok(!JSON.stringify(chart).includes("ignored"))
    assert.ok(!(await (await get("/api/sources", lab)).text()).includes("test-only"))
})
test("GitHub weekly counts distinguish estimates from complete history", () => {
    const week = Date.parse("2026-01-04T00:00:00Z") / 1000
    const history = {
        at: week + 6 * 86400,
        weeks: [{ week, total: 5, days: [2, 0, 1, 1, 0, 0, 1] }],
        complete: false,
    }
    const fromStart = ghPoints(history, 20, project.created_at, 0)
    assert.equal(fromStart.metric, "anchored")
    assert.equal(fromStart.points[0].count, 17)
    assert.equal(fromStart.points.at(-1).count, 20)
    assert.equal(ghPoints({ ...history, complete: true }, 20, project.created_at, 0).points.at(-1).count, 5)
})
test("a rate-limited search keeps the last snapshot and a precise retry time", async (t) => {
    const store = new Store(env.DB, "https://github.com")
    await store.save("limited", { items: [], partial: false, total: 0, user: { login: "limited" } })
    await env.DB.prepare("UPDATE snapshots SET at=0 WHERE subject=?").bind(store.key("limited")).run()
    t.mock.method(globalThis, "fetch", async (raw) => {
        if (raw.includes("/users/")) return Response.json({ login: "limited" })
        return new Response("limited", { status: 429, headers: { "Retry-After": "120" } })
    })
    const old = await json("/api/feed/limited?refresh=1")
    assert.equal(old.user.login, "limited")
    assert.ok(old.retryAt > Date.now() / 1000 + 100)
})
