/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

// Bootstrap on a trusted deployment host. Never accept a token in argv.
import { spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { chmodSync, existsSync, lstatSync, mkdirSync, renameSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { isIP } from "node:net"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

const root = fileURLToPath(new URL("../", import.meta.url))
const require = createRequire(import.meta.url)
const hashName = "GITUMI_ADMIN_TOKEN_HASH"
const keyName = "GITUMI_NOTIFY_KEY"

function requireCondition(condition, reason) {
    if (!condition) throw new Error(reason)
}

export function settings(args) {
    const { positionals, values } = parseArgs({
        args,
        allowPositionals: true,
        options: {
            "reset-token": { type: "boolean" },
            "token-file": { type: "string" },
            proxy: { type: "string" },
            name: { type: "string", default: "gitumi" },
        },
    })
    const [target, site] = positionals
    requireCondition(
        positionals.length === 2 && ["cloudflare", "docker"].includes(target),
        "Use node tools/admin.mjs cloudflare|docker https://your.site [--proxy=IP] [--reset-token]",
    )
    const url = new URL(site)
    requireCondition(
        url.protocol === "https:" && site.replace(/\/$/, "") === url.origin,
        "Provide the exact HTTPS origin without a path, query or credentials.",
    )
    requireCondition(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(values.name), "Invalid Worker name.")
    const reset = !!values["reset-token"]
    if (target === "docker" && !reset)
        requireCondition(
            values.proxy && isIP(values.proxy),
            "Specify the IP of your HTTPS reverse proxy using --proxy=IP.",
        )
    const output = values["token-file"]
    if (output)
        requireCondition(
            isAbsolute(output) && relative(root, output).startsWith(".." + sep) && !existsSync(output),
            "Choose a new absolute file outside the repository in a private directory.",
        )
    return { target, site: url.origin, worker: values.name, proxy: values.proxy, reset, output }
}

function wrangler(worker, action, variables) {
    const pkg = require.resolve("wrangler/package.json")
    const executable = join(dirname(pkg), require(pkg).bin.wrangler)
    const result = spawnSync(process.execPath, [executable, "secret", action, "--name", worker], {
        cwd: root,
        windowsHide: true,
        encoding: "utf8",
        input: variables ? JSON.stringify(variables) : "",
        env: {
            ...process.env,
            WRANGLER_SEND_METRICS: "false",
            WRANGLER_HIDE_BANNER: "true",
            WRANGLER_LOG: "log",
            WRANGLER_LOG_SANITIZE: "true",
        },
    })
    // Raw upstream errors may contain sensitive diagnostics.
    if (result.status !== 0)
        throw new Error(
            "Wrangler secret " +
                action +
                " failed. Check Wrangler login, account, Worker name and permissions.",
        )
    if (action === "list") return JSON.parse(result.stdout).map((s) => s.name)
}

export function prepareCloudflare(options, hash, execute = wrangler) {
    const { worker, reset, site } = options
    const names = execute(worker, "list")
    requireCondition(Array.isArray(names), "Unable to read Worker secret names.")
    if (reset)
        requireCondition(
            names.includes(keyName) && names.includes(hashName),
            "No existing Gitumi admin settings to reset.",
        )
    else
        requireCondition(
            ![keyName, hashName, "GITUMI_ADMIN_ENABLED", "GITUMI_NOTIFY_PREVIOUS_KEY"].some((n) =>
                names.includes(n),
            ),
            "Admin secrets already exist. Use --reset-token to change only the login token.",
        )
    const secrets = { [hashName]: hash }
    if (!reset) {
        if (!names.includes("GITUMI_PUBLIC_URL")) secrets.GITUMI_PUBLIC_URL = site
        secrets.GITUMI_ADMIN_ENABLED = "true"
        secrets[keyName] = randomBytes(32).toString("hex")
    }
    return () => execute(worker, "bulk", secrets)
}

export function prepareDocker(options, hash, base = root) {
    const { reset, site, proxy } = options
    const directory = join(base, ".gitumi-admin")
    const path = (file) => join(directory, file)
    const file = "token-hash"
    const key = "notify-key"
    const overlay = "compose.yaml"
    if (reset) {
        requireCondition(
            existsSync(directory) &&
                lstatSync(directory).isDirectory() &&
                [file, key, overlay].every((f) => existsSync(path(f)) && lstatSync(path(f)).isFile()),
            "No existing Gitumi admin settings to reset.",
        )
    } else {
        requireCondition(
            !existsSync(directory),
            "The .gitumi-admin directory already exists. Refusing to overwrite it.",
        )
    }
    const compose = {
        services: {
            gitumi: {
                environment: {
                    GITUMI_ADMIN_ENABLED: "true",
                    GITUMI_PUBLIC_URL: site,
                    GITUMI_ADMIN_TRUSTED_PROXIES: proxy,
                    GITUMI_ADMIN_TOKEN_HASH_FILE: "/run/secrets/gitumi_hash",
                    GITUMI_NOTIFY_KEY_FILE: "/run/secrets/gitumi_key",
                },
                secrets: ["gitumi_hash", "gitumi_key"],
            },
        },
        secrets: {
            gitumi_hash: { file: "./.gitumi-admin/" + file },
            gitumi_key: { file: "./.gitumi-admin/" + key },
        },
    }
    return () => {
        // Compose file secrets are bind-mounted. Only the owner can traverse
        // this directory, but the non-root container must read each mount.
        const write = (file, value) => {
            writeFileSync(path(file), value, { flag: "wx", mode: 0o600 })
            if (process.platform !== "win32") chmodSync(path(file), 0o444)
        }
        if (!reset) {
            mkdirSync(directory, { mode: 0o700 })
            if (process.platform === "win32") {
                const system = join(process.env.SystemRoot, "System32")
                const who = spawnSync(join(system, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
                    encoding: "utf8",
                    windowsHide: true,
                })
                const sid = who.stdout?.match(/S-1-[\d-]+/)?.[0]
                requireCondition(
                    sid &&
                        spawnSync(
                            join(system, "icacls.exe"),
                            [directory, "/inheritance:r", "/grant:r", "*" + sid + ":(OI)(CI)F"],
                            { windowsHide: true },
                        ).status === 0,
                    "Unable to restrict access to the secrets directory.",
                )
            }
            write(key, randomBytes(32).toString("hex"))
            writeFileSync(path(overlay), JSON.stringify(compose, null, 2), { flag: "wx", mode: 0o600 })
        }
        const temporary = file + "." + randomBytes(8).toString("hex")
        write(temporary, hash)
        renameSync(path(temporary), path(file))
    }
}

function main() {
    const options = settings(process.argv.slice(2))
    requireCondition(
        options.output || (process.stdout.isTTY && !process.env.CI),
        "Use a private terminal or --token-file with a private absolute path outside this checkout.",
    )
    const token = randomBytes(32).toString("base64url")
    const hash = createHash("sha256").update(token).digest("hex")
    const publish =
        options.target === "cloudflare" ? prepareCloudflare(options, hash) : prepareDocker(options, hash)
    if (options.output) writeFileSync(options.output, token + "\n", { flag: "wx", mode: 0o600 })
    publish()
    if (!options.output) console.log("Save this Gitumi admin token now. It is shown only once.\n" + token)
    else console.log("The Gitumi admin token was written to your local file.")
    if (options.target === "docker")
        console.log(
            "docker compose -f compose.yaml -f .gitumi-admin/compose.yaml up -d --build --force-recreate",
        )
    console.log(options.site + "/admin")
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        main()
    } catch (error) {
        console.error(error.message)
        process.exitCode = 1
    }
}
