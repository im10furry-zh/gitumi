/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import assert from "node:assert/strict"
import { createHmac, randomBytes } from "node:crypto"
import { after, before, beforeEach, test } from "node:test"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import worker from "../src/index.ts"
import { digest } from "../src/admin/crypto.ts"
import { configuration, seconds, sweep } from "../src/admin/store.ts"
import { deliver } from "../src/admin/feishu.ts"

const runtime = new Miniflare(
    convertV4MiniflareOptions({
        modules: true,
        script: "export default { fetch(){return new Response('ok')} }",
        d1Databases: ["DB"],
        compatibilityDate: "2026-03-01",
    }),
)
const origin = "https://gitumi.example"
const hook = "https://open.feishu.cn/open-apis/bot/v2/hook/" + crypto.randomUUID()
const token = randomBytes(32).toString("base64url")
const secret = randomBytes(20).toString("hex")
const env = {
    GITUMI_PUBLIC_URL: origin,
    GITUMI_ADMIN_ENABLED: "true",
    GITUMI_ADMIN_TOKEN_HASH: await digest(token),
    GITUMI_NOTIFY_KEY: randomBytes(32).toString("hex"),
    ASSETS: { fetch: async (url) => new Response(url.pathname) },
}
const previous = globalThis.fetch
const calls = []
let reply
let session
before(async () => {
    env.DB = await runtime.getD1Database("DB")
    await sweep(env)
    globalThis.fetch = async (url, options) => {
        const body = JSON.parse(options.body)
        calls.push({ url, body, redirect: options.redirect })
        return reply()
    }
})
after(async () => {
    globalThis.fetch = previous
    await runtime.dispose()
})
beforeEach(async () => {
    session = {}
    calls.length = 0
    reply = () => Response.json({ code: 0 })
    await env.DB.batch([
        env.DB.prepare(`UPDATE admin_config SET version=0,data='{"paused":false,"bots":[],"rules":[]}'`),
        ...["admin_session", "admin_verify", "admin_log", "admin_limits"].map((name) =>
            env.DB.prepare("DELETE FROM " + name),
        ),
    ])
})
const call = (path, init = {}, bindings = env) => worker.fetch(new Request(origin + path, init), bindings)
function send(action, body, auth = session, bindings = env) {
    return call(
        "/api/admin/" + action,
        {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: origin, ...auth },
            body: JSON.stringify(body),
        },
        bindings,
    )
}
async function ok(action, body) {
    const response = await send(action, body)
    const result = await response.json()
    assert.equal(response.status, 200, JSON.stringify(result))
    return result
}
async function login() {
    const response = await send("login", { token }, {})
    assert.equal(response.status, 200)
    const cookie = response.headers.get("set-cookie")
    assert.match(
        cookie,
        /^__Host-gitumi-admin=[a-f0-9]{64}; Path=\/; Max-Age=28800; Secure; HttpOnly; SameSite=Strict$/,
    )
    const state = await response.json()
    session = { Cookie: cookie.split(";")[0], "X-CSRF-Token": state.csrf }
    return state
}
const botInput = { id: "", version: 0, name: "研发动态", webhook: hook, secret }
async function connect() {
    const response = await ok("connect", botInput)
    assert.deepEqual(Object.keys(response).sort(), ["challenge", "expiresAt"])
    const code = calls.at(-1).body.content.text.match(/\b\d{6}\b/)[0]
    return { challenge: response.challenge, code, version: 0 }
}
const activate = async () => ok("verify", await connect())
const ruleFor = (bot) => ({
    id: "",
    name: "通知",
    source: "",
    subject: "team/app",
    bot,
    events: ["issue", "merge"],
    enabled: true,
    daily: false,
})

test("Admin is opt-in and confined to the configured site", async () => {
    for (const override of [
        { GITUMI_ADMIN_ENABLED: undefined },
        { GITUMI_PUBLIC_URL: "https://preview.example" },
        { GITUMI_PUBLIC_URL: "http://gitumi.example" },
        { GITUMI_NOTIFY_KEY: "" },
        { GITUMI_NOTIFY_KEY: "not-an-encryption-key" },
        { GITUMI_ADMIN_TOKEN_HASH: "short" },
        { GITUMI_ADMIN_TOKEN_HASH: "     short     " },
        { GITUMI_ADMIN_TOKEN_HASH: "🔑".repeat(7) },
        { GITUMI_ADMIN_TOKEN_HASH: "a".repeat(257) },
        { GITUMI_ADMIN_TOKEN_HASH: "one line\nmore" },
        { GITUMI_ADMIN_TOKEN_HASH: env.GITUMI_NOTIFY_KEY.toUpperCase() },
    ]) {
        for (const path of ["/admin", "/admin/", "/admin.html", "/api/admin/state"]) {
            const r = await call(path, {}, { ...env, ...override })
            assert.equal(r.status, 404)
            assert.match(r.headers.get("Cache-Control"), /no-store/)
        }
    }
    const page = await call("/admin")
    assert.equal(await page.text(), "/admin.html")
    assert.match(page.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/)
    assert.match(page.headers.get("X-Robots-Tag"), /noindex/)
    assert.equal((await call("/admin.html")).status, 404)
    assert.equal((await call("/admin?source=other")).status, 404)
    assert.equal((await call("/api/admin/state")).status, 401)
    assert.equal((await send("login", { token }, { Origin: "https://other.example" })).status, 403)
    assert.equal((await send("login", { token: "x".repeat(9000) })).status, 413)
    assert.equal(calls.length, 0)
})

test("a direct Worker secret signs in without treating a digest as a second password", async () => {
    await login()
    const password = " 临时密码@Example! "
    const hash = await digest(password)
    const bindings = Object.freeze({ ...env, GITUMI_ADMIN_TOKEN_HASH: password })
    const get = (settings) => call("/api/admin/state", { headers: session }, settings)
    assert.equal((await call("/admin", {}, bindings)).status, 200)
    assert.equal((await get(bindings)).status, 401)
    for (const wrong of [token, hash, password.trim()])
        assert.equal((await send("login", { token: wrong }, {}, bindings)).status, 401)
    const response = await send("login", { token: password }, {}, bindings)
    assert.equal(response.status, 200)
    const body = await response.text()
    assert.ok(!body.includes(password) && !body.includes(hash))
    session = { Cookie: response.headers.get("set-cookie").split(";")[0] }
    assert.equal((await get(bindings)).status, 200)
    const legacy = { ...bindings, GITUMI_ADMIN_TOKEN_HASH: hash.toUpperCase() }
    assert.equal((await get(legacy)).status, 200)
    assert.equal((await send("login", { token: legacy.GITUMI_ADMIN_TOKEN_HASH }, {}, legacy)).status, 401)
    assert.equal((await send("login", { token: password }, {}, legacy)).status, 200)
    assert.equal((await get({ ...bindings, GITUMI_ADMIN_TOKEN_HASH: "another@password" })).status, 401)
})

test("changing only the digest enables a custom password and revokes the old token and session", async () => {
    await login()
    const password = " 测试用 passphrase! 🗝️ "
    const hash = await digest(password)
    const bindings = { ...env, GITUMI_ADMIN_TOKEN_HASH: hash }
    assert.equal((await call("/api/admin/state", { headers: session }, bindings)).status, 401)
    for (const wrong of [token, hash, password.trim()])
        assert.equal((await send("login", { token: wrong }, {}, bindings)).status, 401)
    const response = await send("login", { token: password }, {}, bindings)
    assert.equal(response.status, 200)
    assert.ok(response.headers.has("Set-Cookie"))
    const body = await response.text()
    assert.ok(!body.includes(password) && !body.includes(hash))
    for (const blank of ["", "   ", null]) {
        const empty = { ...env, GITUMI_ADMIN_TOKEN_HASH: await digest(blank ?? "") }
        assert.equal((await send("login", { token: blank }, {}, empty)).status, 401)
    }
})

test("D1 reserves login attempts atomically, enforces cooldown and releases expired slots", async () => {
    const failed = await Promise.all(Array.from({ length: 6 }, () => send("login", { token: "not-a-token" })))
    assert.equal(failed.filter((r) => r.status === 401).length, 5)
    assert.equal(failed.filter((r) => r.status === 429).length, 1)
    const rejected = await send("login", { token })
    assert.equal(rejected.status, 429)
    assert.ok(Number(rejected.headers.get("Retry-After")) > 0)
    await env.DB.prepare("UPDATE admin_limits SET expires=0").run()
    const first = await login()
    assert.deepEqual(first.bots, [])
    assert.deepEqual(first.rules, [])
    assert.deepEqual(first.logs, [])
    assert.equal(first.sources[0].id, "")
})

test("Admin session is revocable, idle-limited, CSRF protected and tied to the deployment credentials", async () => {
    await login()
    const get = (bindings) => call("/api/admin/state", { headers: session }, bindings)
    assert.equal((await get()).status, 200)
    assert.equal((await send("pause", { version: 0, paused: true }, { Cookie: session.Cookie })).status, 403)
    assert.equal(
        (await send("pause", { version: 0, paused: true }, { ...session, Origin: "https://bad.example" }))
            .status,
        403,
    )
    assert.equal((await get({ ...env, GITUMI_ADMIN_TOKEN_HASH: "0".repeat(64) })).status, 401)
    const logout = await send("logout", {})
    assert.equal(logout.status, 204)
    assert.match(logout.headers.get("set-cookie"), /Max-Age=0/)
    assert.equal((await get()).status, 401)
    await login()
    await env.DB.prepare("UPDATE admin_session SET seen=?")
        .bind(seconds() - 1801)
        .run()
    assert.equal((await get()).status, 401)
})

test("Feishu confirmation is signed, bound to one session, single-use and write-only", async () => {
    await login()
    const request = await connect()
    const { url, redirect, body } = calls[0]
    assert.equal(url, hook)
    assert.equal(redirect, "manual")
    assert.equal(
        body.sign,
        createHmac("sha256", body.timestamp + "\n" + secret)
            .update("")
            .digest("base64"),
    )
    assert.equal(body.msg_type, "text")
    const first = session
    const second = await login()
    assert.equal(second.bots.length, 0)
    assert.equal((await send("verify", request)).status, 400)
    session = first
    const state = await ok("verify", request)
    assert.equal(state.bots[0].name, "研发动态")
    assert.equal((await send("verify", { ...request, version: state.version })).status, 400)
    const stored = await configuration(env)
    const encoded = JSON.stringify(stored)
    const rendered = JSON.stringify(state)
    for (const value of [hook.split("/").pop(), secret, request.challenge, token]) {
        assert.ok(!encoded.includes(value) && !rendered.includes(value))
    }
    assert.ok(!rendered.includes(stored.bots[0].sealed))
    assert.equal((await send("test", { id: stored.bots[0].id })).status, 429)
    const updated = await ok("rename", { id: state.bots[0].id, name: "合并提醒", version: state.version })
    assert.equal(updated.bots[0].name, "合并提醒")
    assert.equal((await configuration(env)).bots[0].sealed, stored.bots[0].sealed)
    assert.equal(calls.length, 1)
})

test("Only fixed Feishu hooks are accepted, verification expires and failed replacements preserve the connection", async () => {
    await login()
    for (const webhook of [
        "https://example.org/hook",
        hook + "#extra",
        hook + "?query",
        hook.replace(".cn/", ".cn:8443/"),
    ]) {
        assert.equal((await send("connect", { ...botInput, webhook })).status, 400)
    }
    assert.equal(calls.length, 0)
    const verification = await connect()
    await env.DB.prepare("UPDATE admin_verify SET expires=0").run()
    assert.equal((await send("verify", verification)).status, 400)
    await env.DB.prepare("DELETE FROM admin_limits").run()
    const state = await activate()
    const bot = (await configuration(env)).bots[0]
    reply = () => Response.json({ code: 19021, msg: secret })
    const replacement = {
        ...botInput,
        id: bot.id,
        version: state.version,
        webhook: hook.slice(0, -36) + crypto.randomUUID(),
    }
    assert.equal((await send("connect", replacement)).status, 429)
    await env.DB.prepare("UPDATE admin_limits SET expires=0 WHERE id LIKE 'test%'").run()
    const failed = await send("connect", replacement)
    assert.equal(failed.status, 502)
    assert.ok(!(await failed.text()).includes(secret))
    assert.deepEqual((await configuration(env)).bots[0], bot)
    assert.equal((await call("/api/admin/state", { headers: session })).status, 200)
})

test("A challenge allows up to five attempts and stale writes cannot replace newer edits", async () => {
    await login()
    const verification = await connect()
    const wrong = { ...verification, code: verification.code === "000000" ? "000001" : "000000" }
    for (let i = 0; i < 5; i++) assert.equal((await send("verify", wrong)).status, 400)
    assert.equal((await send("verify", verification)).status, 400)
    const writes = await Promise.all([
        send("pause", { version: 0, paused: true }),
        send("pause", { version: 0, paused: true }),
    ])
    assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409])
    assert.equal((await send("connect", { ...botInput, version: 1 })).status, 400)
    assert.equal((await send("pause", { version: 1, paused: false })).status, 429)
})

test("Rules enforce public source scope, protect referenced bots, invalidate queued work on resume", async () => {
    await login()
    const state = await activate()
    const id = state.bots[0].id
    const rule = ruleFor(id)
    assert.equal(
        (await send("rule", { version: 1, rule: { ...rule, subject: "owner", events: ["star"] } })).status,
        400,
    )
    assert.equal((await send("rule", { version: 1, rule: { ...rule, source: "unused" } })).status, 400)
    const result = await ok("rule", { version: 1, rule })
    const prev = await configuration(env)
    assert.equal((await send("removeBot", { version: 2, id })).status, 400)
    await ok("pause", { version: 2, paused: true })
    assert.equal(await deliver(env, id, prev.bots[0].revision, "test"), "skipped")
    assert.equal(calls.length, 1)
    await ok("pause", { version: 3, paused: false })
    assert.notEqual((await configuration(env)).rules[0].revision, prev.rules[0].revision)
    await ok("removeRule", { id: result.rules[0].id, version: 4 })
    assert.equal((await ok("removeBot", { version: 5, id })).bots.length, 0)
})

test("Rotation re-encrypts a bot without changing the destination or persisting cleartext", async () => {
    await login()
    await activate()
    const old = (await configuration(env)).bots[0]
    const key = randomBytes(32).toString("hex")
    const rotated = await configuration({
        ...env,
        GITUMI_NOTIFY_PREVIOUS_KEY: env.GITUMI_NOTIFY_KEY,
        GITUMI_NOTIFY_KEY: key,
    })
    assert.notEqual(old.sealed, rotated.bots[0].sealed)
    assert.equal(await deliver({ ...env, GITUMI_NOTIFY_KEY: key }, old.id, old.revision, "test"), "success")
    assert.equal(calls.at(-1).url, hook)
})

test("Only a trusted binding may supply an unsigned bot, with no test or auto-subscription on startup", async () => {
    env.GITUMI_FEISHU_WEBHOOK = hook
    try {
        const first = await login()
        const [bot] = first.bots
        assert.equal(bot.managed, true)
        assert.equal(bot.signed, false)
        assert.equal(bot.testedAt, 0)
        assert.deepEqual(first.rules, [])
        assert.deepEqual(first.logs, [])
        assert.equal(calls.length, 0)
        assert.ok(!JSON.stringify(first).includes(hook.split("/").pop()))
        assert.equal((await send("connect", { ...botInput, version: first.version })).status, 400)
        const config = await configuration(env)
        assert.equal(config.bots[0].sealed, "")
        assert.ok(!JSON.stringify(config).includes(hook.split("/").pop()))
        assert.equal((await send("removeBot", { id: bot.id, version: first.version })).status, 400)
        assert.equal(
            (await send("connect", { ...botInput, secret: "", version: first.version, id: bot.id })).status,
            400,
        )
        const renamed = await ok("rename", { id: bot.id, name: "订阅", version: first.version })
        const state = await ok("rule", { version: renamed.version, rule: ruleFor(bot.id) })
        assert.equal(state.bots[0].name, "订阅")
        assert.equal(calls.length, 0)
        assert.equal(await deliver(env, bot.id, config.bots[0].revision, "test"), "success")
        assert.equal(calls[0].body.sign, undefined)
        assert.equal(calls[0].url, hook)
        env.GITUMI_FEISHU_WEBHOOK = hook.slice(0, -36) + crypto.randomUUID()
        assert.equal(await deliver(env, bot.id, config.bots[0].revision, "no"), "skipped")
        const rotated = await configuration(env)
        assert.equal(rotated.bots[0].id, bot.id)
        assert.equal(rotated.rules[0].enabled, false)
        assert.notEqual(rotated.bots[0].revision, config.bots[0].revision)
        delete env.GITUMI_FEISHU_WEBHOOK
        assert.equal((await configuration(env)).bots.length, 0)
        assert.equal(calls.length, 1)
    } finally {
        delete env.GITUMI_FEISHU_WEBHOOK
    }
})

test("Signed upgrades supersede the deployment binding and require a new confirmation", async () => {
    env.GITUMI_FEISHU_WEBHOOK = hook
    try {
        const initial = await login()
        const candidate = { ...botInput, id: initial.bots[0].id, version: initial.version }
        const result = await ok("connect", candidate)
        assert.ok(calls[0].body.sign)
        const code = calls[0].body.content.text.match(/\b\d{6}\b/)[0]
        const state = await ok("verify", { version: initial.version, challenge: result.challenge, code })
        assert.equal(state.bots[0].signed, true)
        assert.equal(state.bots[0].managed, false)
        const reloaded = await configuration(env)
        assert.equal(reloaded.bots.length, 1)
        assert.ok(reloaded.bots[0].sealed)
        await ok("removeBot", { id: candidate.id, version: state.version })
        assert.equal((await configuration(env)).bots.length, 0)
    } finally {
        delete env.GITUMI_FEISHU_WEBHOOK
    }
})

test("Invalid deployment settings cannot silently downgrade signed Feishu delivery", async () => {
    const broken = { ...env, GITUMI_FEISHU_WEBHOOK: hook, GITUMI_FEISHU_SECRET: "short" }
    assert.deepEqual((await configuration(broken)).bots, [])
    const signed = { ...broken, GITUMI_FEISHU_SECRET: secret }
    const [bot] = (await configuration(signed)).bots
    assert.equal(bot.managed, true)
    assert.equal(bot.signed, true)
    assert.equal(await deliver(signed, bot.id, bot.revision, "test"), "success")
    assert.ok(calls.at(-1).body.sign)
    assert.equal(await deliver(broken, bot.id, bot.revision, "no"), "skipped")
    assert.equal(calls.length, 1)
})
