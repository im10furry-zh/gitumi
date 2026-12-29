/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Feed } from "../../shared/api.ts"
import type { Platform } from "./platform.ts"
import { feed } from "../../shared/data/providers.ts"

// Only fully decoded public results can be shared by overlapping requests.
// A Response stream, request context or database handle never leaves its request.
const pending = new WeakMap<D1Database, Map<string, Promise<unknown>>>()
export function together<T>(db: D1Database, key: string, load: () => Promise<T>): Promise<T> {
    let group = pending.get(db)
    if (!group) {
        group = new Map()
        pending.set(db, group)
    }
    const task = group.get(key)
    if (task) return task as Promise<T>
    const current = load().finally(() => group.delete(key))
    group.set(key, current)
    return current
}

type Result = { warning?: string; error?: string; retryAt?: number; more?: boolean; partial?: boolean }

// Only public anonymous reads use the edge cache. HTML, OAuth routes, custom
// instances and explicit refreshes always run in the current request.
export class Edge {
    private api: Platform
    private ctx?: ExecutionContext
    private base: string
    private read: boolean
    status: "BYPASS" | "MISS" | "HIT" = "BYPASS"
    constructor(request: Request, api: Platform, ctx?: ExecutionContext) {
        this.api = api
        this.base = new URL(request.url).origin + "/.gitumi/cache/v2" + api.prefix + "/"
        this.read = !/no-cache|no-store/i.test(request.headers.get("cache-control") ?? "")
        if (
            typeof caches !== "undefined" &&
            ctx &&
            !request.headers.has("authorization") &&
            api.source.id !== "team"
        )
            this.ctx = ctx
    }
    private key(name: string) {
        return "feed/" + encodeURIComponent(name.toLowerCase())
    }
    private async match(key: string) {
        if (!this.ctx || !this.read) return
        const hit = await caches.default.match(this.base + key).catch(() => undefined)
        this.status = hit ? "HIT" : "MISS"
        return hit
    }
    private save(key: string, response: Response, ttl: number) {
        if (!this.ctx) return
        const copy = new Response(response.body, response)
        copy.headers.set("Cache-Control", "public, max-age=" + ttl)
        this.ctx.waitUntil(caches.default.put(this.base + key, copy).catch(() => undefined))
    }
    invalidate(name: string) {
        if (this.ctx) this.ctx.waitUntil(caches.default.delete(this.base + this.key(name)).catch(() => false))
    }
    async load(name: string, refresh = false, id?: number, more = false, from?: number): Promise<Feed> {
        const key = this.key(name)
        if (!id && !refresh && !more) {
            const cached = await this.match(key)
            if (cached) {
                const result = await cached.json<Feed>().catch(() => null)
                if (result) return result
            }
        }
        const api = this.api
        const flight = JSON.stringify([api.source.url, key, refresh, id, more, from])
        const value = await together(api.env.DB, flight, async () => {
            await api.store.initialize()
            return feed(api, name, refresh, id, more, from)
        })
        if (!id && this.ctx && !value.warning && !value.retryAt && value.items.length <= 300) {
            this.save(key, Response.json(value), 60)
        } else if (!id && (refresh || more)) this.invalidate(name)
        return value
    }
    async image(name: string, load: () => Promise<Response>) {
        const key = "avatar/" + encodeURIComponent(name.toLowerCase())
        const hit = await this.match(key)
        if (hit) return hit
        const res = await load()
        if (this.ctx && res.status === 200) this.save(key, res.clone(), 86400)
        return res
    }
    async json(key: string, ttl: number, load: () => Promise<unknown>) {
        const hit = await this.match(key)
        if (hit) return hit
        const result = (await together(this.api.env.DB, this.base + key, load)) as Result | null
        if (!result) return new Response(null, { status: 204 })
        const r = Response.json(result, { headers: { "Cache-Control": "no-store" } })
        if (!result.error && !result.warning && !result.more && !result.retryAt && !result.partial) {
            r.headers.set("Cache-Control", "private, max-age=" + Math.min(ttl, 120))
            if (this.ctx) this.save(key, r.clone(), ttl)
        }
        return r
    }
}
