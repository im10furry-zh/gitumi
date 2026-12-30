/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Env } from "../platform.ts"
import { digest, equal, mac, random } from "./crypto.ts"
import { AdminError, limit, seconds } from "./store.ts"

const cookie = "__Host-gitumi-admin"
const lifetime = 8 * 3600
const idle = 30 * 60
const denied = () => new AdminError("请重新登录管理后台", 401)

function setCookie(value: string, ttl: number) {
    return `${cookie}=${value}; Path=/; Max-Age=${ttl}; Secure; HttpOnly; SameSite=Strict`
}

function sessionID(env: Env, value: string) {
    return mac(env, "session", env.GITUMI_ADMIN_TOKEN_HASH + "." + value)
}

export async function login(env: Env, request: Request, token: unknown) {
    const source = request.headers.get("CF-Connecting-IP") || "unknown"
    const bucket = "login:" + (await mac(env, "source", source))
    await limit(env, "login", 60, 60)
    await limit(env, bucket, 5, 900)
    const text = typeof token === "string" ? token.trim() : ""
    const actual = await digest(text)
    if (!equal(actual, env.GITUMI_ADMIN_TOKEN_HASH!) || !/^[a-zA-Z0-9_-]{43}$/.test(text))
        throw new AdminError("管理令牌无效", 401)
    const value = random()
    const id = await sessionID(env, value)
    const now = seconds()
    await env.DB.batch([
        env.DB.prepare("DELETE FROM admin_limits WHERE id=?").bind(bucket),
        env.DB.prepare("INSERT INTO admin_session VALUES(?,?,?)").bind(id, now + lifetime, now),
        env.DB.prepare(
            "DELETE FROM admin_session WHERE rowid IN (SELECT rowid FROM admin_session ORDER BY rowid DESC LIMIT -1 OFFSET 10)",
        ),
    ])
    return { csrf: await mac(env, "csrf", value), cookie: setCookie(value, lifetime) }
}

export async function authenticate(env: Env, request: Request) {
    const cookies = (request.headers.get("Cookie") ?? "")
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part.startsWith(cookie + "="))
    const value = cookies[0]?.slice(cookie.length + 1)
    if (cookies.length !== 1 || !/^[a-f0-9]{64}$/.test(value)) throw denied()
    const id = await sessionID(env, value)
    const now = seconds()
    const row = await env.DB.prepare("SELECT seen FROM admin_session WHERE id=? AND expires>? AND seen>?")
        .bind(id, now, now - idle)
        .first<{ seen: number }>()
    if (!row) throw denied()
    const csrf = await mac(env, "csrf", value)
    if (request.method === "POST" && !equal(request.headers.get("X-CSRF-Token") ?? "", csrf))
        throw new AdminError("登录验证失败，请刷新页面", 403)
    if (now - row.seen >= 60)
        await env.DB.prepare("UPDATE admin_session SET seen=? WHERE id=? AND seen<?").bind(now, id, now).run()
    return { id, csrf }
}

export async function logout(env: Env, id: string) {
    await env.DB.batch([
        env.DB.prepare("DELETE FROM admin_session WHERE id=?").bind(id),
        env.DB.prepare("DELETE FROM admin_verify WHERE session=?").bind(id),
    ])
    return setCookie("", 0)
}
