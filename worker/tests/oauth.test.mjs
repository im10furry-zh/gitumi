/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import worker from "../src/index.ts"

const site = "https://gitumi.example"
const env = {
    GITUMI_OAUTH_CLIENT_ID: "example-client",
    GITUMI_OAUTH_CLIENT_SECRET: "fixture-not-a-real-secret",
    ASSETS: {
        fetch: async (r) => {
            assert.equal(new URL(r).search, "")
            return new Response('<!doctype html><div id="root"></div>')
        },
    },
}
const verifier = "v".repeat(48)
const exchange = (data = { code: "temporary", verifier }, origin = site, config = env) =>
    worker.fetch(
        new Request(site + "/api/github/oauth/token", {
            method: "POST",
            headers: { Origin: origin, "Content-Type": "application/json" },
            body: JSON.stringify(data),
        }),
        config,
    )

test("OAuth is optional and its callback never initializes a feed or a database", async () => {
    const unavailable = await worker.fetch(new Request(site + "/api/github/oauth"), {})
    assert.deepEqual(await unavailable.json(), { clientId: "" })
    assert.equal((await exchange(undefined, site, {})).status, 503)
    const configured = await worker.fetch(new Request(site + "/api/github/oauth"), env)
    assert.deepEqual(await configured.json(), { clientId: "example-client" })
    const response = await worker.fetch(
        new Request(site + "/oauth/github/callback?code=unused&state=unused"),
        env,
    )
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("cache-control"), "no-store")
    assert.equal(response.headers.get("referrer-policy"), "no-referrer")
    assert.ok(!(await response.text()).includes("unused"))
    assert.equal((await worker.fetch(new Request(site + "/api/github/oauth/token"), env)).status, 405)
})
test("the exchange checks the caller and passes the verifier to GitHub only", async (t) => {
    let calls = 0
    const access = "example-access"
    t.mock.method(globalThis, "fetch", async (raw, init) => {
        calls++
        assert.equal(raw, "https://github.com/login/oauth/access_token")
        assert.equal(init.redirect, "manual")
        assert.equal(init.body.get("redirect_uri"), site + "/oauth/github/callback")
        assert.equal(init.body.get("code_verifier"), verifier)
        assert.equal(init.body.get("client_id"), env.GITUMI_OAUTH_CLIENT_ID)
        assert.equal(init.body.get("client_secret"), env.GITUMI_OAUTH_CLIENT_SECRET)
        return Response.json({
            scope: "",
            token_type: "bearer",
            access_token: access,
            refresh_token: "must-be-discarded",
        })
    })
    assert.equal((await exchange(undefined, "https://other.example")).status, 403)
    assert.equal((await exchange({ code: "temporary", verifier: "invalid" })).status, 400)
    assert.equal(calls, 0)
    const r = await exchange()
    assert.equal(calls, 1)
    assert.equal(r.headers.get("cache-control"), "no-store")
    assert.equal(r.headers.get("set-cookie"), null)
    assert.deepEqual(await r.json(), { token: access })
})
test("unexpected scopes and remote failures are never sent back to the browser", async (t) => {
    t.mock.method(globalThis, "fetch", async () =>
        Response.json({
            scope: "public_repo",
            token_type: "bearer",
            access_token: "test-only",
            error_description: "upstream-details",
        }),
    )
    const r = await exchange()
    assert.equal(r.status, 502)
    assert.deepEqual(await r.json(), { error: "GitHub 登录失败" })
    assert.equal(r.headers.get("cache-control"), "no-store")
})
