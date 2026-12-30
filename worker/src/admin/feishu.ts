/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Env } from "../platform.ts"
import { mac, type Credentials } from "./crypto.ts"
import { endpoint, identifier, resolveCredentials, uuid, validSecret } from "./destination.ts"
import { AdminError, configuration, limit, record, seconds } from "./store.ts"

const encoder = new TextEncoder()
type Outcome = "success" | "retry" | "invalid" | "unknown" | "skipped"

export function credentials(webhook: unknown, key: unknown): Credentials {
    const hook = identifier(webhook)
    const secret = typeof key === "string" ? key.trim() : ""
    if (!hook) throw new AdminError("请粘贴飞书官方机器人的完整 Webhook 地址")
    if (!validSecret(secret)) throw new AdminError("请填写飞书机器人的签名密钥")
    return { hook, secret }
}

// Feishu signs an empty payload with timestamp, newline and the signing key.
async function signedBody(secret: string, text: string) {
    const timestamp = String(seconds())
    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(timestamp + "\n" + secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    )
    const signature = await crypto.subtle.sign("HMAC", key, new Uint8Array())
    const sign = btoa(String.fromCharCode(...new Uint8Array(signature)))
    return JSON.stringify({ timestamp, sign, msg_type: "text", content: { text } })
}

async function post({ hook, secret }: Credentials, text: string): Promise<Outcome> {
    if (!uuid.test(hook)) return "invalid"
    const body = secret
        ? await signedBody(secret, text)
        : JSON.stringify({ msg_type: "text", content: { text } })
    if (encoder.encode(body).length > 20000) return "invalid"
    try {
        const response = await fetch(endpoint + hook, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            redirect: "manual",
            signal: AbortSignal.timeout(8000),
        })
        if (response.status === 429) return "retry"
        if (response.status >= 500) return "unknown"
        if (!response.ok) return "invalid"
        const result = (await response.json()) as { code?: number; StatusCode?: number }
        const code = result?.code ?? result?.StatusCode
        if (code === 0) return "success"
        return code === 11232 || code === 99991400 ? "retry" : "invalid"
    } catch {
        // A timeout may happen after acceptance. Never replay it automatically.
        return "unknown"
    }
}

export async function testConnection(
    env: Env,
    bot: string,
    candidate: Credentials,
    version: number,
    code?: string,
) {
    await limit(env, "test-hook:" + (await mac(env, "test", candidate.hook)), 1, 60)
    await limit(env, "test:" + bot, 1, 60)
    await limit(env, "test-site", 10, 3600)
    const latest = await env.DB.prepare("SELECT version FROM admin_config WHERE id=1").first<number>(
        "version",
    )
    if (latest !== version) throw new AdminError("配置已更新，请刷新后重试", 409)
    const result = await post(
        candidate,
        code
            ? "Gitumi · 机器人验证码 " + code + "，5 分钟内有效。如非本人操作，请忽略。"
            : "Gitumi · 连接测试",
    )
    const success = result === "success"
    const detail = success
        ? "飞书已确认接收。"
        : result === "retry"
          ? "飞书发送受限，请稍后重试。"
          : result === "unknown"
            ? "发送结果未知，请核对群消息。"
            : "飞书未接受测试消息，请检查机器人地址、签名密钥与安全设置。"
    await record(env, {
        at: seconds(),
        bot,
        title: code ? "接入验证" : "连接测试",
        kind: "test",
        result: success ? "success" : result === "unknown" ? "unknown" : "failed",
        detail,
    })
    if (!success) throw new AdminError(detail, result === "retry" ? 429 : 502, 60)
}

export async function deliver(
    env: Env,
    bot: string,
    revision: string,
    text: string,
    expectedVersion?: number,
): Promise<Outcome> {
    const config = await configuration(env)
    if (expectedVersion !== undefined && expectedVersion !== config.version) return "skipped"
    const target = config.bots.find((b) => b.id === bot && b.revision === revision)
    if (config.paused || !target) return "skipped"
    try {
        return await post(await resolveCredentials(env, target), text)
    } catch {
        return "invalid"
    }
}
