/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { ApiError, instances, nowSeconds, Platform, type Env } from "./platform.ts"
import { catalog, feed } from "./providers.ts"
import { avatar, body, changes, item, readme } from "./details.ts"
import { stars } from "./stars.ts"
import { page, rss, sitemap } from "./pages.ts"

function reply(value: unknown) {
    return Response.json(value, { headers: { "Cache-Control": "no-store" } })
}
function failure(e: unknown) {
    const err = e instanceof ApiError ? e : new ApiError("请求失败，请稍后重试")
    const headers = new Headers({ "Cache-Control": "no-store" })
    if (err.retryAt) headers.set("Retry-After", String(Math.max(1, err.retryAt - nowSeconds())))
    return Response.json({ error: err.message, retryAt: err.retryAt }, { status: err.status, headers })
}
function id(value: string) {
    if (!/^[1-9]\d{0,14}$/.test(value)) throw new ApiError("快照编号无效", 400)
    return Number(value)
}
async function handle(request: Request, env: Env) {
    if (!["GET", "HEAD"].includes(request.method))
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } })
    const url = new URL(request.url)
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
    const path = parts.join("/")
    if (path === "index.html") return Response.redirect(url.origin + api.prefix + "/", 302)
    if (path === "licenses" || path === "licenses.txt") return env.ASSETS.fetch(new URL("/licenses.txt", url))
    if (path === "api/sources") return reply(instances(env))
    if (path === "api/site-theme")
        return env.GITUMI_THEME
            ? new Response(env.GITUMI_THEME, {
                  headers: {
                      "Content-Disposition": "attachment; filename=theme.yaml",
                      "Content-Type": "application/octet-stream",
                  },
              })
            : new Response(null, { status: 204 })
    if (path === "robots.txt")
        return new Response(
            `User-agent: *\nAllow: /\nDisallow: /api/\nAllow: /api/avatar/\nSitemap: ${url.origin}${api.prefix}/sitemap.xml\n`,
        )
    await api.store.initialize()
    if (path === "healthz") {
        await env.DB.prepare("SELECT 1").first()
        return new Response(null, { status: 204 })
    }
    if (path === "sitemap.xml") return sitemap(api, url)
    if (parts[0] !== "api") return page(api, request, url, parts)
    const [, method, name, version] = parts
    if (!name || parts.length !== (method === "body" || method === "diff" ? 4 : 3))
        return new Response("Not Found", { status: 404 })
    if (method === "avatar") return avatar(api, name)
    if (!api.valid(name)) throw new ApiError("请输入用户名或 owner/repo", 400)
    const params = url.searchParams
    switch (method) {
        case "feed":
            return reply(
                await feed(
                    api,
                    name,
                    params.get("refresh") === "1",
                    params.has("at") ? id(params.get("at")!) : undefined,
                ),
            )
        case "history":
            return reply(await api.store.history(name))
        case "repos":
            return reply(await catalog(api, name))
        case "stars":
            return reply(await stars(api, name, params))
        case "rss":
            return rss(api, name, params.get("repo"))
        case "readme":
            return reply(await readme(api, name))
        case "body":
        case "diff": {
            const p = await item(api, name, id(version), params.get("key") ?? "")
            if (method === "body") return reply(await body(api, p))
            const d = await changes(api, p, params.get("preview") === "1")
            return d ? reply(d) : new Response(null, { status: 204 })
        }
        default:
            throw new ApiError("Not Found", 404)
    }
}

export default {
    async fetch(request: Request, env: Env) {
        let response: Response
        try {
            response = await handle(request, env)
        } catch (e) {
            response = failure(e)
        }
        return request.method === "HEAD"
            ? new Response(null, { status: response.status, headers: response.headers })
            : response
    },
} satisfies ExportedHandler<Env>
