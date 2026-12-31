/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Env } from "../platform.ts"
import { adminEnvironment, adminOrigin } from "./crypto.ts"
import { change } from "./config.ts"
import { authenticate, login, logout } from "./session.ts"
import { AdminError, configuration, initialize, limit, state } from "./store.ts"

const headers = {
    "Cache-Control": "private, no-store",
    "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}
const missing = () => new Response("Not Found", { status: 404, headers })

async function requestBody(request: Request) {
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
        throw new AdminError("仅支持 JSON 请求", 415)
    const maxBytes = 8192
    const reader = request.body?.getReader()
    if (!reader) throw new AdminError("请求内容不能为空")
    const decoder = new TextDecoder()
    let bytes = 0
    let body = ""
    for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > maxBytes) {
            void reader.cancel()
            throw new AdminError("请求过大", 413)
        }
        body += decoder.decode(value, { stream: true })
    }
    const data = JSON.parse(body + decoder.decode()) as unknown
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new AdminError("请检查请求格式")
    return data as Record<string, unknown>
}

const methods = new Set([
    "login",
    "logout",
    "connect",
    "verify",
    "test",
    "rename",
    "removeBot",
    "rule",
    "removeRule",
    "pause",
])

async function route(request: Request, url: URL, env: Env) {
    if (url.origin !== adminOrigin(env) || url.search) return missing()
    if (url.pathname === "/admin" || url.pathname === "/admin/") {
        if (request.method !== "GET" && request.method !== "HEAD") return missing()
        const html = await env.ASSETS.fetch(new URL("/admin.html", url))
        if (!html.ok) return new Response(null, { status: 503, headers })
        return new Response(html.body, {
            headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
        })
    }
    if (!url.pathname.startsWith("/api/admin/")) return missing()
    const action = url.pathname.slice("/api/admin/".length)
    const writing = methods.has(action)
    if (!writing && action !== "state") return missing()
    if (request.method !== (writing ? "POST" : "GET")) throw new AdminError("不支持此请求方法", 405)
    const site = request.headers.get("Sec-Fetch-Site")
    if (
        (site && site !== "same-origin" && site !== "none") ||
        (writing && request.headers.get("Origin") !== url.origin)
    )
        throw new AdminError("请从本站后台操作", 403)
    await initialize(env)
    const body = writing ? await requestBody(request) : {}
    if (action === "login") {
        const session = await login(env, request, body.token)
        return Response.json(await state(env, session.csrf, await configuration(env)), {
            headers: { ...headers, "Set-Cookie": session.cookie },
        })
    }
    const session = await authenticate(env, request)
    if (action === "logout") {
        return new Response(null, {
            status: 204,
            headers: { ...headers, "Set-Cookie": await logout(env, session.id) },
        })
    }
    if (writing) await limit(env, "write:" + session.id, 10, 60)
    const config = await configuration(env)
    if (writing) {
        const challenge = await change(env, session.id, config, action, body)
        if (challenge) return Response.json(challenge, { headers })
    }
    return Response.json(await state(env, session.csrf, config), { headers })
}

export async function admin(request: Request, url: URL, env: Env) {
    try {
        return await route(request, url, await adminEnvironment(env))
    } catch (error) {
        const failure =
            error instanceof AdminError
                ? error
                : error instanceof SyntaxError
                  ? new AdminError("请检查请求格式")
                  : new AdminError("管理服务暂时不可用", 503)
        const h = new Headers(headers)
        if (failure.retry) h.set("Retry-After", String(failure.retry))
        return Response.json({ error: failure.message }, { status: failure.status, headers: h })
    }
}
