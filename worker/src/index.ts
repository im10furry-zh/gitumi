/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { ApiError, instances, Platform, type Env } from "./platform.ts"
import { requestFailure } from "../../shared/data/client.ts"
import { query } from "../../shared/data/endpoints.ts"
import { avatar } from "./avatar.ts"
import { page, rss } from "./pages.ts"
import { robots, sitemap } from "./discovery.ts"
import { Edge } from "./cache.ts"
import { callbackPath, oauth } from "./oauth.ts"
import { admin } from "./admin/http.ts"
import { adminOrigin } from "./admin/crypto.ts"
import { schedule } from "./admin/schedule.ts"

async function handle(request: Request, env: Env, ctx?: ExecutionContext) {
    const url = new URL(request.url)
    if (/^\/(?:api\/admin|admin(?:\.html)?)(?:\/|$)/i.test(url.pathname)) return admin(request, url, env)
    if (
        url.pathname === callbackPath ||
        url.pathname === "/api/github/oauth" ||
        url.pathname === "/api/github/oauth/token"
    ) {
        return oauth(request, url, env)
    }
    if (!["GET", "HEAD"].includes(request.method))
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } })
    if (url.pathname.startsWith("/assets/")) return env.ASSETS.fetch(request)
    let parts: string[]
    try {
        const path = url.pathname.slice(1).replace(/\/$/, "")
        parts = path ? path.split("/").map(decodeURIComponent) : []
    } catch {
        throw new ApiError("请输入用户名或 owner/repo", 400)
    }
    let source
    if (parts[0] === "s") {
        source = instances(env).find((v) => v.id === parts[1])
        if (!source) return new Response("Not Found", { status: 404 })
        parts = parts.slice(2)
    }
    const api = new Platform(env, source)
    const edge = new Edge(request, api, ctx)
    const path = parts.join("/")
    if (path === "index.html") return Response.redirect(url.origin + api.prefix + "/", 302)
    if (path === "licenses" || path === "licenses.txt") return env.ASSETS.fetch(new URL("/licenses.txt", url))
    if (path === "api/sources")
        return Response.json(instances(env), { headers: { "Cache-Control": "private, max-age=120" } })
    if (path === "api/site-theme")
        return env.GITUMI_THEME
            ? new Response(env.GITUMI_THEME, {
                  headers: {
                      "Content-Disposition": "attachment; filename=theme.yaml",
                      "Content-Type": "application/octet-stream",
                      "Cache-Control": "private, max-age=120",
                  },
              })
            : new Response(null, { status: 204, headers: { "Cache-Control": "private, max-age=300" } })
    if (path === "robots.txt") return robots(api, url)
    if (path === "healthz") {
        await api.store.initialize()
        await env.DB.prepare("SELECT 1").first()
        return new Response(null, { status: 204 })
    }
    if (path === "sitemap.xml") {
        await api.store.initialize()
        return sitemap(api, url)
    }
    if (parts[0] !== "api") return page(api, request, url, parts, edge)
    const [, method, name] = parts
    if (!name) return new Response("Not Found", { status: 404 })
    if (method === "avatar" && parts.length === 3)
        return edge.image(name, async () => {
            if (api.lab) await api.store.initialize()
            return avatar(api, name)
        })
    if (!api.valid(name)) throw new ApiError("请输入用户名或 owner/repo", 400)
    const params = url.searchParams
    if (method === "rss" && parts.length === 3)
        return rss(api, name, params.get("repo"), edge, params.get("type") === "issues")
    const resolve = async () => {
        if (method !== "feed") await api.store.initialize()
        return query(api, parts.slice(1), params, {
            load: edge.load.bind(edge),
            invalidate: edge.invalidate.bind(edge),
        })
    }
    if (
        parts.length === 3 &&
        (method === "repos" ||
            method === "readme" ||
            method === "stars" ||
            (method === "issues" && !params.has("fromPage") && !params.has("updated")))
    ) {
        const args =
            method === "stars"
                ? [params.get("repo"), params.get("days"), params.get("history")]
                : method === "issues"
                  ? ["v2", params.get("page"), params.get("repo"), params.get("number")]
                  : []
        const key = encodeURIComponent(JSON.stringify([method, name, ...args]))
        return edge.json(key, method === "stars" ? 120 : 300, resolve)
    }
    const result = await resolve()
    if (result === null) return new Response(null, { status: 204 })
    const versioned = method === "body" || method === "diff"
    return Response.json(result, {
        headers: {
            "Cache-Control": versioned ? "private, max-age=300" : "no-store",
            "X-Gitumi-Cache": edge.status,
        },
    })
}

export default {
    async scheduled(_event: ScheduledController, env: Env) {
        if (adminOrigin(env)) await schedule(env)
    },
    async fetch(request: Request, env: Env, ctx?: ExecutionContext) {
        let response: Response
        try {
            response = await handle(request, env, ctx)
        } catch (e) {
            response = requestFailure(e)
        }
        if (response.status >= 400 && !response.headers.has("X-Robots-Tag")) {
            response = new Response(response.body, response)
            response.headers.set("X-Robots-Tag", "noindex, follow")
        }
        return request.method === "HEAD"
            ? new Response(null, { status: response.status, headers: response.headers })
            : response
    },
} satisfies ExportedHandler<Env>
