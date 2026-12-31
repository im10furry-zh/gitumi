/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test, { after } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { schedule } from "../src/admin/schedule.ts"
import { seal } from "../src/admin/crypto.ts"
import { initialize, save } from "../src/admin/store.ts"
import { message } from "../src/admin/messages.ts"

const runtime = new Miniflare(
    convertV4MiniflareOptions({
        modules: true,
        script: "export default { fetch(){return new Response('ok')} }",
        d1Databases: Array.from({ length: 20 }, (_, i) => "DB" + i),
        compatibilityDate: "2026-03-01",
    }),
)
after(() => runtime.dispose())
let index = 0
const start = Date.parse("2026-02-04T00:30:00Z") / 1000
const date = (offset) => new Date((start + offset) * 1000).toISOString()
const repo = "org/app"
const origin = "https://gitumi.example"
const issue = (n, at = 600) => ({
    number: n,
    repository_url: "https://api.github.com/repos/" + repo,
    user: { login: "alice" },
    title: "Example " + n,
    state: "open",
    created_at: date(at),
    updated_at: date(at),
})
const merge = (n = 7, at = 600) => ({
    ...issue(n, at),
    created_at: date(-300000),
    state: "closed",
    closed_at: date(at),
    pull_request: { merged_at: date(at) },
})
const search = (rows, more = {}) => Response.json({ total_count: rows.length, items: rows, ...more })

async function fixture(t, rules = [{}]) {
    const env = {
        DB: await runtime.getD1Database("DB" + index++),
        GITUMI_PUBLIC_URL: origin,
        GITUMI_ADMIN_ENABLED: "true",
        GITUMI_ADMIN_TOKEN_HASH: "1".repeat(64),
        GITUMI_NOTIFY_KEY: "2".repeat(64),
    }
    await initialize(env)
    const config = {
        version: 0,
        paused: false,
        bots: [],
        rules: rules.map((rule, i) => ({
            id: "rule-" + i,
            revision: "version-" + i,
            name: "Rule " + i,
            bot: "dev",
            source: "",
            subject: repo,
            events: ["open", "merge", "close", "issue", "resolve"],
            daily: false,
            enabled: true,
            ...rule,
        })),
    }
    const addBot = async (id, revision) => {
        const sealed = await seal(env, id, revision, {
            hook: crypto.randomUUID(),
            secret: "test-notification-secret",
        })
        config.bots = config.bots.filter((bot) => bot.id !== id)
        config.bots.push({ id, revision, name: "Bot", testedAt: start - 300, sealed })
    }
    await addBot("dev", "dev-1")
    await save(env, config)
    let now = start
    const calls = [],
        posts = [],
        errors = []
    const api = { upstream: () => search([]), send: () => Response.json({ code: 0 }) }
    t.mock.method(Date, "now", () => now * 1000)
    t.mock.method(globalThis, "fetch", async (raw, init) => {
        try {
            const url = new URL(raw)
            assert.equal(init.redirect, "manual")
            if (url.hostname === "open.feishu.cn") {
                const body = JSON.parse(init.body)
                assert.ok(body.sign)
                assert.equal(body.msg_type, "text")
                assert.ok(body.content.text.startsWith("Gitumi · "))
                assert.ok(new TextEncoder().encode(init.body).length < 20000)
                posts.push(body.content.text)
                return await api.send()
            }
            calls.push(url)
            return await api.upstream(url, init)
        } catch (error) {
            errors.push(error)
            throw error
        }
    })
    t.after(() => assert.deepEqual(errors, []))
    return {
        env,
        config,
        api,
        calls,
        posts,
        addBot,
        logs: async () =>
            (await env.DB.prepare("SELECT entry FROM admin_log ORDER BY id").all()).results.map((row) =>
                JSON.parse(row.entry),
            ),
        save: () => save(env, config),
        tick: async (offset = 0) => {
            now = start + offset
            await schedule(env)
        },
    }
}

test("baseline, concurrent cron invocations and overlapping subjects produce one public merge", async (t) => {
    const f = await fixture(t, [{}, { subject: "alice" }, { subject: "ORG/APP" }])
    // An existing sealed bot must still work when the login secret changes format.
    f.env.GITUMI_ADMIN_TOKEN_HASH = "test-only@password"
    await f.tick()
    assert.equal(f.calls.length, 0)
    const merged = merge()
    merged.title = 'Public update <at user_id="all">@all</at> https://untrusted.example/test'
    f.api.upstream = (url) => {
        assert.equal(url.host, "api.github.com")
        assert.equal(url.pathname, "/search/issues")
        assert.ok(url.searchParams.get("q").includes(" is:public updated:"))
        assert.equal(url.searchParams.get("sort"), "updated")
        return search([
            merged,
            merge(8, -100),
            { ...merge(9), confidential: true },
            { ...merge(10), repository: { private: true } },
            { ...merge(11), visibility: "internal" },
            { ...merge(12), repository_url: "https://other.invalid/repos/org/app" },
            {
                ...issue(13),
                user: { login: "bob" },
                repository_url: "https://api.github.com/repos/team/other",
            },
        ])
    }
    await Promise.all([f.tick(900), f.tick(900)])
    assert.equal(f.calls.length, 2)
    assert.equal(f.posts.length, 1)
    assert.match(f.posts[0], /^Gitumi · PR 已合并\norg\/app #7 · Public update/)
    assert.doesNotMatch(f.posts[0], /untrusted|<|>|@|已关闭|#9/)
    assert.ok(f.posts[0].endsWith(origin + "/r/org/app/pr/7"))
    await f.tick(1800)
    assert.equal(f.posts.length, 1)
    assert.equal((await f.logs())[0].kind, "merge")
})

test("partial page two is discarded and the next tick resumes the entire update window", async (t) => {
    const f = await fixture(t)
    await f.tick()
    let incomplete = true
    const first = Array.from({ length: 100 }, (_, i) => ({ ...issue(i + 10, -3600), updated_at: date(410) }))
    f.api.upstream = (url) =>
        url.searchParams.get("page") === "1"
            ? search(first, { total_count: 101 })
            : search([merge()], { total_count: 101, incomplete_results: incomplete })
    await f.tick(900)
    assert.equal(f.posts.length, 0)
    assert.equal((await f.logs())[0].result, "failed")
    incomplete = false
    await f.tick(1800)
    assert.equal(f.calls.length, 4)
    assert.equal(
        f.calls[0].searchParams.get("q").split("..")[0],
        f.calls[2].searchParams.get("q").split("..")[0],
    )
    assert.equal(f.posts.length, 1)
    assert.match(f.posts[0], /PR 已合并/)
})

test("upstream Retry-After survives cron ticks without losing the previous checkpoint", async (t) => {
    const f = await fixture(t)
    await f.tick()
    f.api.upstream = () => new Response(null, { status: 429, headers: { "retry-after": "1800" } })
    await f.tick(900)
    f.api.upstream = () => search([issue(8)])
    await f.tick(1800)
    assert.equal(f.calls.length, 1)
    await f.tick(2700)
    assert.equal(f.posts.length, 1)
    assert.match(f.posts[0], /新建 Issue/)
})

test("daily summary waits for 09:00 UTC+8 and coalesces duplicate rules", async (t) => {
    const f = await fixture(t, [{ daily: true }, { daily: true, events: ["issue"] }])
    await f.tick()
    f.api.upstream = () => search([issue(2), issue(3), merge(4)])
    await f.tick(900)
    assert.deepEqual(f.posts, [])
    await f.tick(1800)
    await f.tick(2700)
    assert.deepEqual(f.posts, [
        "Gitumi · 每日汇总\norg/app · 新建 Issue 2 · PR 已合并 1\n" + origin + "/r/org/app",
    ])
    assert.equal((await f.logs())[0].kind, "daily")
})

test("a replacement bot, an edited rule and global pause cannot replay queued messages", async (t) => {
    const f = await fixture(t, [{ daily: true }, { daily: true, bot: "other" }])
    await f.addBot("other", "other-1")
    await f.save()
    await f.tick()
    f.api.upstream = () => search([issue(2)])
    await f.tick(900)
    await f.addBot("dev", "dev-2")
    f.config.rules[1].revision = "changed"
    await f.save()
    await f.tick(1800)
    assert.deepEqual(f.posts, [])
    f.config.paused = true
    await f.save()
    const previous = f.calls.length
    await f.tick(2700)
    assert.equal(f.calls.length, previous)
    f.config.paused = false
    for (const rule of f.config.rules) {
        rule.revision += "resumed"
        rule.daily = false
    }
    await f.save()
    f.api.upstream = () => search([issue(3, 3500)])
    await f.tick(3600)
    await f.tick(4500)
    assert.deepEqual(f.posts, [])
})

test("only explicit throttling is retried and at most twice", async (t) => {
    const f = await fixture(t)
    await f.tick()
    f.api.upstream = () => search([issue(5)])
    f.api.send = () => Response.json({ code: 11232 })
    for (const now of [900, 1800, 2700, 3600, 4500, 5400]) await f.tick(now)
    assert.equal(f.posts.length, 3)
    assert.match((await f.logs()).at(-1).detail, /上限/)
    f.api.upstream = () => search([issue(6, 6000)])
    f.api.send = () => new Response(null, { status: 503 })
    await f.tick(6300)
    await f.tick(7200)
    assert.equal(f.posts.length, 4)
    assert.equal((await f.logs()).at(-1).result, "unknown")
})

test("a signature failure stops the destination until a fresh connection is verified", async (t) => {
    const f = await fixture(t)
    await f.tick()
    f.api.upstream = () => search([issue(2)])
    f.api.send = () => Response.json({ code: 19021 })
    await f.tick(900)
    f.api.upstream = () => search([issue(3, 1000)])
    await f.tick(1800)
    assert.equal(f.posts.length, 1)
    assert.equal(f.calls.length, 1)
    await f.addBot("dev", "dev-2")
    await f.save()
    f.api.send = () => Response.json({ code: 0 })
    await f.tick(2700)
    f.api.upstream = () => search([issue(4, 3000)])
    await f.tick(3600)
    assert.equal(f.posts.length, 2)
    assert.match(f.posts[1], /#4/)
})

test("stars use the selected fork's own high-water mark without GitHub authorization", async (t) => {
    const f = await fixture(t, [{ events: ["star"] }])
    f.env.GITUMI_TOKEN = "site-token"
    let count = 98
    f.api.upstream = (url, init) => {
        assert.equal(init.headers.has("authorization"), false)
        assert.equal(url.pathname, "/repos/org/app")
        return Response.json({
            full_name: repo,
            private: false,
            fork: true,
            stargazers_count: count,
            parent: { stargazers_count: 8000 },
        })
    }
    await f.tick()
    for (const [i, n] of [101, 99, 100, 202].entries()) {
        count = n
        await f.tick((i + 1) * 900)
    }
    assert.equal(f.posts.length, 2)
    assert.match(f.posts[0], /100 Stars/)
    assert.match(f.posts[1], /200 Stars/)
    assert.ok(f.posts[0].endsWith(origin + "/r/org/app/stars"))
})

test("a paused or disabled installation does not contact any provider", async (t) => {
    const f = await fixture(t, [{ events: ["star"] }])
    f.env.GITUMI_ADMIN_ENABLED = "false"
    await f.tick()
    f.env.GITUMI_ADMIN_ENABLED = "true"
    f.config.paused = true
    await f.save()
    await f.tick(900)
    assert.deepEqual(f.calls, [])
    assert.deepEqual(f.posts, [])
})

test("large messages fit inside the signed body budget", () => {
    const entries = Array.from({ length: 260 }, (_, i) => ({
        source: "",
        repo: "org/" + "y".repeat(96) + i,
        kind: "issue",
        at: start,
        number: i + 1,
        title: "公开标题".repeat(32),
    }))
    const result = message(origin, entries, [])
    assert.ok(new TextEncoder().encode(result).length <= 16000)
    assert.match(result, /新建 Issue 260/)
})

test("GitLab.com author GraphQL uses a time range and a verified cursor", async (t) => {
    const f = await fixture(t, [{ source: "gitlab", subject: "alice", events: ["issue", "resolve"] }])
    f.env.GITUMI_TOKEN = "site-token"
    await f.tick()
    f.api.upstream = (url, init) => {
        assert.equal(url.href, "https://gitlab.com/api/graphql")
        assert.equal(init.headers.has("authorization"), false)
        const { variables, query } = JSON.parse(init.body)
        assert.match(query, /updatedAfter:\$from/)
        assert.match(query, /updatedBefore:\$until/)
        assert.equal(variables.name, "alice")
        const node = {
            iid: "34",
            type: "ISSUE",
            state: "CLOSED",
            confidential: false,
            webUrl: "https://gitlab.com/org/sub/app/-/work_items/34",
            author: { username: "Alice" },
            title: "GraphQL update",
            createdAt: date(-120000),
            updatedAt: date(600),
            closedAt: date(600),
        }
        if (variables.cursor === null)
            return Response.json({
                data: {
                    issues: {
                        nodes: [
                            { ...node, confidential: true },
                            { ...node, author: { username: "other" } },
                        ],
                        pageInfo: { endCursor: "next", hasNextPage: true },
                    },
                },
            })
        assert.equal(variables.cursor, "next")
        return Response.json({ data: { issues: { nodes: [node], pageInfo: { hasNextPage: false } } } })
    }
    await f.tick(900)
    assert.equal(f.calls.length, 2)
    assert.deepEqual(f.posts, [
        "Gitumi · Issue 已关闭\norg/sub/app #34 · GraphQL update\n" +
            origin +
            "/s/gitlab/r/org/sub%2Fapp/issues/34",
    ])
})

test("self-hosted GitLab validates project and MR IDs, never following upstream URLs", async (t) => {
    const subject = "org/sub/repo"
    const f = await fixture(t, [{ source: "team", subject, events: ["merge", "close"] }])
    f.env.GITUMI_TOKEN = "site-token"
    f.env.GITUMI_GITLAB_URL = "https://lab.example/public"
    f.env.GITUMI_GITLAB_DEFAULT = subject
    await f.tick()
    f.api.upstream = (url, init) => {
        assert.equal(url.host, "lab.example")
        assert.equal(url.pathname, "/public/api/v4/projects/org%2Fsub%2Frepo/merge_requests")
        assert.equal(url.searchParams.get("order_by"), "updated_at")
        assert.equal(init.headers.has("authorization"), false)
        const mr = {
            iid: 15,
            id: 250,
            title: "Updated",
            state: "merged",
            web_url: "https://lab.example/public/org/sub/repo/-/merge_requests/15",
            author: { username: "alice" },
            merged_at: date(600),
            created_at: date(-100),
            updated_at: date(600),
        }
        if (url.searchParams.get("page") === "1")
            return Response.json(
                [
                    { ...mr, iid: 23 },
                    { ...mr, web_url: "https://other.invalid/org/sub/repo/-/merge_requests/15" },
                ],
                { headers: { link: '<https://other.invalid/next>; rel="next"' } },
            )
        return Response.json([mr])
    }
    await f.tick(900)
    assert.equal(f.calls.length, 2)
    assert.deepEqual(f.posts, [
        "Gitumi · MR 已合并\norg/sub/repo !15 · Updated\n" + origin + "/s/team/r/org/sub%2Frepo/pr/15",
    ])
})

test("authorized searches separate PRs and issues while retaining public-only qualifiers", async (t) => {
    const f = await fixture(t)
    f.env.GITUMI_TOKEN = "site-token"
    await f.tick()
    f.api.upstream = (url, init) => {
        assert.equal(url.host, "api.github.com")
        assert.equal(init.headers.get("authorization"), "Bearer site-token")
        const q = url.searchParams.get("q")
        assert.match(q, /is:public is:(pr|issue) updated:/)
        return search([issue(2), merge(3), { ...issue(4), repository: { visibility: "private" } }])
    }
    await f.tick(900)
    assert.equal(f.calls.length, 2)
    assert.equal(f.posts.length, 1)
    assert.match(f.posts[0], /2 条动态/)
    assert.match(f.posts[0], /PR 已合并/)
    assert.match(f.posts[0], /新建 Issue/)
    assert.doesNotMatch(f.posts[0], /#4/)
})

test("a rule edited during an in-flight poll does not receive obsolete events", async (t) => {
    const f = await fixture(t)
    await f.tick()
    f.api.upstream = async () => {
        f.config.rules[0].enabled = false
        f.config.rules[0].revision = "paused"
        await f.save()
        return search([merge()])
    }
    await f.tick(900)
    assert.equal(f.posts.length, 0)
})

test("anonymous budgets rotate across subjects so the last rule is never starved", async (t) => {
    const rules = Array.from({ length: 20 }, (_, i) => ({ subject: "person-" + i, events: ["issue"] }))
    const f = await fixture(t, rules)
    await f.tick()
    for (let i = 1; i <= 3; i++) {
        const previous = f.calls.length
        await f.tick(i * 900)
        assert.ok(f.calls.length - previous <= 8)
    }
    const names = f.calls.map((url) => url.searchParams.get("q").split(" ")[0])
    assert.equal(new Set(names).size, 20)
})

test("group and user subscriptions with different send modes do not duplicate one event", async (t) => {
    const f = await fixture(t, [{ daily: true }, { subject: "alice", daily: false }])
    await f.tick()
    f.api.upstream = () => search([issue(8)])
    await f.tick(900)
    await f.tick(1800)
    assert.equal(f.posts.length, 1)
    assert.match(f.posts[0], /新建 Issue/)
    assert.doesNotMatch(f.posts[0], /每日汇总/)
})

function countDatabase(env, afterRun) {
    const db = env.DB
    let requests = 0
    function wrap(sql, statement) {
        return {
            statement,
            bind: (...args) => wrap(sql, statement.bind(...args)),
            first: (...args) => {
                requests++
                return statement.first(...args)
            },
            run: async () => {
                requests++
                const result = await statement.run()
                await afterRun?.(sql)
                return result
            },
        }
    }
    env.DB = {
        prepare(sql) {
            return wrap(sql, db.prepare(sql))
        },
        batch(statements) {
            requests++
            return db.batch(statements.map((x) => x.statement))
        },
    }
    return () => requests
}

test("a rename between dequeue and dispatch defers the message without losing it", async (t) => {
    const f = await fixture(t)
    await f.tick()
    f.api.upstream = () => search([issue(8)])
    let renamed = false
    countDatabase(f.env, async (sql) => {
        if (!renamed && sql.includes("UPDATE notify_outbox SET due=0")) {
            renamed = true
            f.config.bots[0].name = "New label"
            await f.save()
        }
    })
    await f.tick(900)
    assert.equal(renamed, true)
    assert.deepEqual(f.posts, [])
    f.api.upstream = () => search([])
    await f.tick(1800)
    assert.equal(f.posts.length, 1)
    assert.match(f.posts[0], /#8/)
})

test("twenty rules and eight bots stay within external and D1 request budgets", async (t) => {
    const names = ["dev", "one", "two", "three", "four", "five", "six", "seven"]
    const f = await fixture(
        t,
        Array.from({ length: 20 }, (_, i) => ({
            source: "gitlab",
            subject: "team/project-" + i,
            events: ["open", "issue"],
            bot: names[i % 8],
        })),
    )
    for (const bot of names.slice(1)) await f.addBot(bot, bot + "-1")
    await f.save()
    const requests = countDatabase(f.env)
    await f.tick()
    const baseline = requests()
    f.api.upstream = (url) => {
        const parts = url.pathname.split("/")
        const name = decodeURIComponent(parts.at(-2))
        return Response.json([
            {
                iid: 7,
                title: "Example",
                author: { username: "test" },
                state: "opened",
                created_at: date(600),
                updated_at: date(600),
                web_url: "https://gitlab.com/" + name + "/-/" + parts.at(-1) + "/7",
            },
        ])
    }
    await f.tick(900)
    assert.equal(f.calls.length, 32)
    assert.equal(f.posts.length, 8)
    assert.ok(requests() - baseline <= 50)
})

test("busy projects retain the boundary second when progressing in bounded windows", async (t) => {
    const f = await fixture(t)
    await f.tick()
    f.api.upstream = (url) => {
        const page = Number(url.searchParams.get("page"))
        const data = Array.from({ length: 100 }, (_, i) => ({
            ...issue((page - 1) * 100 + i + 1, -36000),
            updated_at: date(page * 100),
        }))
        data[99] = issue(page * 100, page * 100)
        return search(data, { total_count: 405 })
    }
    await f.tick(900)
    assert.equal(f.posts.length, 1)
    assert.match(f.posts[0], /3 条动态/)
    assert.doesNotMatch(f.posts[0], /#400/)
    f.api.upstream = (url) => {
        assert.ok(url.searchParams.get("q").includes("updated:" + date(400).replace(".000Z", "Z")))
        return search([issue(400, 400), issue(401, 400), issue(402, 420)])
    }
    await f.tick(1800)
    assert.equal(f.posts.length, 2)
    assert.match(f.posts[1], /#400/)
    assert.match(f.posts[1], /#401/)
})
