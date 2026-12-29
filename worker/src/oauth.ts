/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Env } from "./platform.ts"

export const callbackPath = "/oauth/github/callback"

export function oauthClient(env: Env, url: URL) {
    if (
        url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
        return ""
    const id = env.GITUMI_OAUTH_CLIENT_ID ?? ""
    return /^[a-zA-Z0-9._-]{1,128}$/.test(id) && env.GITUMI_OAUTH_CLIENT_SECRET?.trim() ? id : ""
}

const headers = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
}

const failed = (status: number) => Response.json({ error: "GitHub 登录失败" }, { status, headers })

// No D1, Cache API, analytics or user cookies participate in the exchange.
// The browser keeps the verifier, state and access token in the initiating tab.
export async function oauth(request: Request, url: URL, env: Env) {
    if (url.pathname === callbackPath) {
        if (request.method !== "GET") return failed(405)
        const shell = await env.ASSETS.fetch(new URL("/index.html", url))
        if (!shell.ok) return failed(503)
        return new Response(shell.body, {
            headers: {
                ...headers,
                "Content-Type": "text/html; charset=utf-8",
                "Content-Security-Policy":
                    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
            },
        })
    }
    const clientId = oauthClient(env, url)
    if (url.pathname === "/api/github/oauth") {
        return request.method === "GET" ? Response.json({ clientId }, { headers }) : failed(405)
    }
    if (request.method !== "POST") return failed(405)
    if (!clientId) return failed(503)
    if (request.headers.get("origin") !== url.origin) return failed(403)
    if (
        url.search ||
        request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
        Number(request.headers.get("content-length")) > 2048
    )
        return failed(400)
    try {
        const stream = request.body?.getReader()
        if (!stream) return failed(400)
        let text = ""
        const decode = new TextDecoder()
        while (true) {
            const { done, value } = await stream.read()
            if (done) break
            if (value.byteLength > 2048 || text.length + value.byteLength > 2048) {
                void stream.cancel()
                return failed(400)
            }
            text += decode.decode(value, { stream: true })
        }
        const data = JSON.parse(text + decode.decode())
        if (
            !data ||
            typeof data.code !== "string" ||
            typeof data.verifier !== "string" ||
            Object.keys(data).length !== 2 ||
            !/^[a-zA-Z0-9._~-]{1,512}$/.test(data.code) ||
            !/^[a-zA-Z0-9._~-]{43,128}$/.test(data.verifier)
        )
            return failed(400)
        const answer = await fetch("https://github.com/login/oauth/access_token", {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/x-www-form-urlencoded",
                "User-Agent": "Gitumi",
            },
            body: new URLSearchParams({
                client_id: clientId,
                client_secret: env.GITUMI_OAUTH_CLIENT_SECRET!,
                code: data.code,
                code_verifier: data.verifier,
                redirect_uri: url.origin + callbackPath,
            }),
            redirect: "manual",
            signal: AbortSignal.timeout(12000),
        })
        if (answer.status !== 200) return failed(502)
        const token = await answer.json<{
            access_token?: string
            token_type?: string
            scope?: string
            error?: string
        }>()
        if (
            token.error ||
            token.scope !== "" ||
            token.token_type?.toLowerCase() !== "bearer" ||
            typeof token.access_token !== "string" ||
            !/^[a-zA-Z0-9._~-]{1,512}$/.test(token.access_token)
        )
            return failed(502)
        return Response.json({ token: token.access_token }, { headers })
    } catch (error) {
        return failed(error instanceof SyntaxError ? 400 : 502)
    }
}
