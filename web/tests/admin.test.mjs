/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { request, secondsLeft } from "../src/admin/api.ts"
import {
    canSubscribe,
    connectedBot,
    newRule,
    normalizedRule,
    pastedTarget,
    selectRules,
} from "../src/admin/model.ts"
import { useAdmin, run } from "../src/admin/session.ts"

const bot = { id: "bot-1", name: "Team", testedAt: 1 }
const base = {
    version: 1,
    csrf: "test-csrf",
    paused: false,
    bots: [bot],
    sources: [
        { id: "", name: "GitHub" },
        { id: "team", name: "GitLab" },
    ],
    rules: [],
    logs: [],
}

test("admin reads use no-store and writes send secrets in same-origin JSON only", async (context) => {
    const requests = []
    context.mock.method(globalThis, "fetch", async (path, options) => {
        requests.push({ path, options })
        return path.endsWith("/logout") ? new Response(null, { status: 204 }) : Response.json(base)
    })
    await request("state", undefined)
    await request("login", { token: "test-token" })
    await assert.rejects(request("logout", {}), { status: 401 })
    assert.equal(await request("logout", {}, base.csrf), null)
    assert.deepEqual(
        requests.map((r) => r.path),
        ["/api/admin/state", "/api/admin/login", "/api/admin/logout"],
    )
    for (const { options } of requests) {
        assert.equal(options.cache, "no-store")
        assert.equal(options.credentials, "same-origin")
        assert.equal(options.mode, "same-origin")
        assert.equal(options.redirect, "error")
        assert.equal(options.referrerPolicy, "same-origin")
    }
    const [read, login, logout] = requests.map((r) => r.options)
    assert.equal(read.method, "GET")
    assert.equal(read.body, undefined)
    assert.equal(login.method, "POST")
    assert.deepEqual(JSON.parse(login.body), { token: "test-token" })
    assert.equal(login.headers.get("X-CSRF-Token"), null)
    assert.equal(logout.headers.get("X-CSRF-Token"), base.csrf)
})

test("rate limits use Retry-After and reject non-JSON sign-in responses", async (context) => {
    context.mock.method(globalThis, "fetch", async (path) =>
        path.endsWith("login")
            ? Response.json({ error: "wait" }, { status: 429, headers: { "Retry-After": "120" } })
            : new Response("<html></html>"),
    )
    await assert.rejects(request("login", { token: "unused" }), (error) => {
        assert.equal(error.status, 429)
        assert.ok(secondsLeft(error.retryAt) > 115)
        assert.ok(secondsLeft(error.retryAt) <= 120)
        return true
    })
    await assert.rejects(request("state", undefined), { status: 502 })
})

test("credentials and confirmation codes stay out of app state, and an expired session clears it", async (context) => {
    const challenge = { challenge: "once", expiresAt: 500 }
    const calls = []
    context.mock.method(globalThis, "fetch", async (path) => {
        calls.push(path)
        if (path.endsWith("connect")) return Response.json(challenge)
        if (path.endsWith("verify")) return Response.json(base)
        return Response.json({ error: "expired" }, { status: 401 })
    })
    useAdmin.setState({ data: base })
    const connecting = run("connect", {
        version: 1,
        id: "",
        name: "Team",
        webhook: "test-hook",
        secret: "signing-secret",
    })
    assert.equal(await run("state", undefined), undefined)
    assert.deepEqual(await connecting, challenge)
    await run("verify", { version: 1, challenge: "once", code: "012345" })
    assert.doesNotMatch(JSON.stringify(useAdmin.getState()), /test-hook|signing-secret|once|012345/)
    await run("state", undefined)
    assert.equal(useAdmin.getState().data, null)
    assert.equal(useAdmin.getState().error.status, 401)
    assert.deepEqual(calls, ["/api/admin/connect", "/api/admin/verify", "/api/admin/state"])
})

test("only registered sources and connected bots may be selected, with stars for projects only", () => {
    const draft = { ...newRule(bot.id), subject: "  user/repo ", events: ["star"] }
    assert.equal(canSubscribe(base, draft), true)
    assert.equal(normalizedRule(draft).name, "user/repo")
    assert.equal(canSubscribe(base, { ...draft, subject: "person" }), false)
    assert.deepEqual(normalizedRule({ ...draft, subject: "person", events: ["issue", "star"] }).events, [
        "issue",
    ])
    assert.equal(canSubscribe(base, { ...draft, source: "unknown" }), false)
    assert.equal(canSubscribe(base, { ...draft, bot: "unknown" }), false)
    const nested = { ...draft, subject: "org/team/project" }
    assert.equal(canSubscribe(base, nested), false)
    assert.equal(canSubscribe(base, { ...nested, source: "team" }), true)
})

test("pasting a public repository link selects only a configured source", () => {
    assert.deepEqual(pastedTarget("https://github.com/org/repo/pull/42", base.sources), {
        subject: "org/repo",
        source: "",
    })
    assert.equal(pastedTarget("https://gitlab.com/org/repo", base.sources), undefined)
    assert.equal(pastedTarget("https://example.test/team/repo", base.sources), undefined)
    const sources = [...base.sources, { id: "gitlab", name: "GitLab.com" }]
    assert.deepEqual(pastedTarget("gitlab.com/org/team/repo/-/issues/9", sources), {
        subject: "org/team/repo",
        source: "gitlab",
    })
})

test("renaming a bot keeps rules and filters bound to its verified ID", () => {
    const first = { ...newRule(bot.id), subject: "alice", name: "Contributions", id: "a" }
    const second = { ...first, subject: "owner/repo", name: "Releases", id: "b", enabled: false }
    const another = { ...bot, id: "bot-2", name: "Team 2" }
    const after = [another, { ...bot, name: "Engineering" }]
    assert.equal(connectedBot([bot], after, "").id, another.id)
    assert.equal(connectedBot([bot], after, bot.id).name, "Engineering")
    const state = { ...base, bots: after, rules: [first, second] }
    assert.deepEqual(selectRules(state, "active", " engineer "), [first])
    assert.deepEqual(selectRules(state, "paused", "OWNER/repo"), [second])
    assert.deepEqual(selectRules(state, "all", "team"), [])
    assert.deepEqual(selectRules(state, "all", ""), [first, second])
})
