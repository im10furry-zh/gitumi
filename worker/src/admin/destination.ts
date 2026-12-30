/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Env } from "../platform.ts"
import type { Configuration, StoredBot } from "./store.ts"
import { digest, random, unseal, type Credentials } from "./crypto.ts"

export const endpoint = "https://open.feishu.cn/open-apis/bot/v2/hook/"
export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
export const validSecret = (key: string) => /^[!-~]{16,128}$/.test(key)

export function identifier(value: unknown) {
    const url = typeof value === "string" ? value.trim() : ""
    if (!url.startsWith(endpoint) || !uuid.test(url.slice(endpoint.length))) return ""
    return url.slice(endpoint.length).toLowerCase()
}

// Only trusted deployment settings can supply an unsigned Feishu webhook.
// Never fall back to unsigned delivery for a malformed signing secret.
function fromDeployment(env: Env) {
    const hook = identifier(env.GITUMI_FEISHU_WEBHOOK)
    const secret = env.GITUMI_FEISHU_SECRET?.trim() ?? ""
    if (!hook || (env.GITUMI_FEISHU_SECRET !== undefined && !validSecret(secret))) return
    return { hook, secret }
}

export async function resolveCredentials(env: Env, bot: StoredBot): Promise<Credentials> {
    if (!bot.managed) return unseal(env, bot.id, bot.revision, bot.sealed)
    const value = fromDeployment(env)
    if (!value) throw new Error("Missing deployment setting")
    return value
}

// Keep just a fingerprint and display metadata in D1. A verified replacement
// through the UI takes precedence while the deployment binding is unchanged.
export async function reconcile(env: Env, config: Configuration) {
    const previous = config.bots.find((b) => b.managed)
    const credentials = fromDeployment(env)
    if (!previous && !credentials) return false
    const identity = credentials ? await digest(JSON.stringify(credentials)) : undefined
    if (identity === config.deployment) return false
    if (previous) {
        config.bots = config.bots.filter((b) => b.id !== previous.id)
        for (const rule of config.rules) {
            if (rule.bot !== previous.id) continue
            rule.enabled = false
            rule.revision = random(16)
        }
    }
    if (credentials) {
        if (config.bots.length >= 8) return false
        for (const other of config.bots) {
            if ((await resolveCredentials(env, other)).hook === credentials.hook) {
                config.deployment = identity
                return true
            }
        }
        let name = previous?.name ?? "Gitumi"
        for (let i = 2; config.bots.some((bot) => bot.name === name); i++) name = "Gitumi " + i
        config.bots.unshift({
            id: previous?.id ?? random(16),
            revision: random(16),
            sealed: "",
            name,
            signed: Boolean(credentials.secret),
            managed: true,
            testedAt: 0,
        })
    }
    config.deployment = identity
    return true
}
