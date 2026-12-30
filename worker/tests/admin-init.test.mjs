/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { prepareCloudflare, prepareDocker, settings } from "../../tools/admin.mjs"

const site = "https://gitumi.example"
const hash = "a".repeat(64)

test("Initialization requires an HTTPS origin and a single trusted Docker proxy", () => {
    for (const url of ["http://gitumi.example", site + "/sub", "https://other@gitumi.example", site + "?x=1"])
        assert.throws(() => settings(["cloudflare", url]))
    assert.throws(() => settings(["docker", site, "--proxy=0.0.0.0/0"]))
    assert.throws(() => settings(["docker", site]))
    assert.throws(() => settings(["cloudflare", site, "--token-file=./token"]))
})

test("Worker initialization uses one write, refuses replacement and preserves the encryption key on reset", () => {
    const options = settings(["cloudflare", site, "--name=gitumi-test"])
    let published
    const calls = []
    function execute(worker, action, variables) {
        assert.equal(worker, "gitumi-test")
        calls.push(action)
        if (action === "list") return Object.keys(published ?? {})
        published = variables
    }
    const publish = prepareCloudflare(options, hash, execute)
    assert.deepEqual(calls, ["list"])
    publish()
    assert.deepEqual(calls, ["list", "bulk"])
    assert.equal(published.GITUMI_ADMIN_TOKEN_HASH, hash)
    assert.match(published.GITUMI_NOTIFY_KEY, /^[a-f0-9]{64}$/)
    assert.equal(published.GITUMI_ADMIN_ENABLED, "true")
    assert.equal(published.GITUMI_PUBLIC_URL, site)
    assert.throws(() => prepareCloudflare(options, hash, execute))
    prepareCloudflare({ ...options, reset: true }, "b".repeat(64), execute)()
    assert.deepEqual(published, { GITUMI_ADMIN_TOKEN_HASH: "b".repeat(64) })
})

test("Docker mounts separate secrets and resets only the token hash", (t) => {
    const temp = mkdtempSync(join(tmpdir(), "gitumi-init-"))
    t.after(() => rmSync(temp, { recursive: true, force: true }))
    const admin = join(temp, ".gitumi-admin")
    const read = (file) => readFileSync(join(admin, file), "utf8")
    const options = settings(["docker", site, "--proxy=172.18.0.1"])
    prepareDocker(options, hash, temp)()
    const key = read("notify-key")
    assert.equal(read("token-hash"), hash)
    assert.match(key, /^[a-f0-9]{64}$/)
    if (process.platform !== "win32") assert.equal(statSync(admin).mode & 0o077, 0)
    const overlay = read("compose.yaml")
    assert.ok(!overlay.includes(key) && !overlay.includes(hash))
    const { environment, secrets } = JSON.parse(overlay).services.gitumi
    assert.deepEqual(secrets, ["gitumi_hash", "gitumi_key"])
    assert.equal(environment.GITUMI_ADMIN_TRUSTED_PROXIES, "172.18.0.1")
    assert.equal(environment.GITUMI_PUBLIC_URL, site)
    assert.throws(() => prepareDocker(options, hash, temp))
    prepareDocker({ ...options, reset: true }, "b".repeat(64), temp)()
    assert.equal(read("notify-key"), key)
    assert.equal(read("token-hash"), "b".repeat(64))
})
