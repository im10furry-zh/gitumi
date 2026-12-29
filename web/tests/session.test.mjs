/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { connect } from "../src/features/github/direct.ts"
import { challenge } from "../src/features/github/authorize.ts"

test("the web verifier uses the standard S256 challenge", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    assert.equal(await challenge(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
})
test("a signed-in tab makes public reads directly, holds its own history and clears it on exit", async (t) => {
    const token = "test-only"
    const requests = []
    t.mock.method(globalThis, "fetch", async (raw, init) => {
        const u = new URL(raw)
        assert.equal(u.origin, "https://api.github.com")
        assert.equal(init.headers.get("authorization"), "Bearer " + token)
        assert.equal(init.credentials, "omit")
        assert.equal(init.redirect, "error")
        assert.equal(init.cache, "no-store")
        assert.equal(init.method, "GET")
        assert.ok(!raw.includes(token))
        requests.push(u.pathname)
        if (u.pathname === "/user") return Response.json({ login: "reader" })
        if (u.pathname === "/users/alice") return Response.json({ login: "alice" })
        if (u.pathname === "/search/issues") {
            assert.equal(u.searchParams.get("q"), "author:alice is:pr is:public")
            return Response.json({
                total_count: 1,
                items: [
                    {
                        user: { login: "alice" },
                        number: 8,
                        state: "open",
                        title: "A public change",
                        pull_request: {},
                        created_at: "2026-01-03T00:00:00Z",
                        updated_at: "2026-02-01T14:00:00Z",
                        repository_url: "https://api.github.com/repos/org/example",
                    },
                ],
            })
        }
        throw new Error("unexpected request")
    })
    const session = await connect(token, () => {}, new AbortController().signal)
    assert.equal(session.login, "reader")
    const result = await (await session.read("feed/alice")).json()
    assert.equal(result.items.length, 1)
    assert.equal((await (await session.read("history/alice")).json()).length, 1)
    assert.equal((await (await session.read("history/other")).json()).length, 0)
    assert.equal((await session.read("feed/unknown%2Fhost%2Frepo")).status, 400)
    assert.equal(requests.length, 3)
    session.dispose()
    assert.equal((await (await session.read("history/alice")).json()).length, 0)
})
test("authorization errors and unexpected granted scopes never create a session", async (t) => {
    let count = 0
    t.mock.method(globalThis, "fetch", async () =>
        Response.json({ login: "reader" }, { headers: { "X-OAuth-Scopes": "repo" } }),
    )
    await assert.rejects(connect("test-only", () => count++, new AbortController().signal))
    assert.equal(count, 1)
})
