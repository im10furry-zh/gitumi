/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Feed, Diff } from "../../../../shared/api.ts"
import { keyFor } from "../../../../shared/api.ts"
import { github, validAccount } from "../../../../shared/source.ts"
import {
    ApiError,
    requestFailure,
    type DataStore,
    type Payload,
    type Platform,
} from "../../../../shared/data/client.ts"
import { query } from "../../../../shared/data/endpoints.ts"
import { Budget } from "../../../../shared/data/limits.ts"

// An authorized tab owns its data. It never writes a personal response to the
// origin, browser Cache Storage, IndexedDB or the persisted UI preferences.
class TabStore implements DataStore {
    private sequence = 0
    private rows: { name: string; feed: Feed; payload: string }[] = []
    private values = new Map<string, { expires: number; data: unknown }>()
    private samples = new Map<string, Map<string, number>>()
    async get<T>(key: string, stale = false) {
        const row = this.values.get(key.toLowerCase())
        if (row && row.expires > Date.now() - (stale ? 86400000 : 0)) return structuredClone(row.data) as T
    }
    async put(key: string, data: unknown, ttl = 3600) {
        this.values.set(key.toLowerCase(), { data: structuredClone(data), expires: Date.now() + ttl * 1000 })
        if (this.values.size > 256) this.values.delete(this.values.keys().next().value!)
    }
    async snapshot(name: string, id?: number) {
        return this.rows.find((r) => r.name === name.toLowerCase() && (!id || r.feed.id === id))?.feed ?? null
    }
    async history(name: string) {
        return this.rows
            .filter((r) => r.name === name.toLowerCase())
            .map(({ feed }) => ({
                id: feed.id,
                at: feed.at,
                count: feed.items.length,
                open: feed.items.filter((p) => p.state === "open").length,
                merged: feed.items.filter((p) => p.state === "merged").length,
                partial: feed.partial,
            }))
    }
    async item(name: string, id: number, key: string) {
        const p = (await this.snapshot(name, id))?.items.find((p) => keyFor(p) === key)
        if (!p) return null
        return { p, d: await this.get<Diff>("changes:" + key) }
    }
    async save(name: string, f: Payload, expectedID?: number) {
        name = name.toLowerCase()
        const previous = this.rows.find((r) => r.name === name)
        if (previous && expectedID != null && expectedID !== previous.feed.id) return previous.feed
        const timestamp = new Date().toISOString()
        const payload = JSON.stringify(f)
        if (previous?.payload === payload) {
            previous.feed = { ...previous.feed, at: timestamp }
            return previous.feed
        }
        const changes: Record<string, Diff> = {}
        for (const p of f.items) {
            const key = keyFor(p),
                d = this.values.get(("changes:" + key).toLowerCase())
            if (d && d.expires > Date.now()) changes[key] = d.data as Diff
        }
        const feed: Feed = { ...f, id: ++this.sequence, at: timestamp, changes }
        this.rows.unshift({ name, feed, payload })
        this.rows.length = Math.min(30, this.rows.length)
        return feed
    }
    async observe(repo: string, count: number) {
        let dates = this.samples.get(repo)
        if (!dates) {
            dates = new Map()
            this.samples.set(repo, dates)
        }
        dates.set(new Date().toISOString().slice(0, 10), count)
        if (this.samples.size > 64) this.samples.delete(this.samples.keys().next().value!)
    }
    async observations(repo: string) {
        return Array.from(this.samples.get(repo) ?? new Map<string, number>(), ([day, count]) => ({
            day,
            count,
        }))
    }
    clear() {
        this.values.clear()
        this.samples.clear()
        this.rows = []
    }
}

type GithubSession = {
    login: string
    read: (path: string, signal?: AbortSignal) => Promise<Response>
    dispose: () => void
}

export async function connect(
    token: string,
    expired: () => void,
    signal: AbortSignal,
): Promise<GithubSession> {
    const controller = new AbortController()
    const store = new TabStore()
    const budget = new Budget()
    const request = async (path: string, signal?: AbortSignal) => {
        if (!path.startsWith("/") || path.startsWith("//")) throw new ApiError("请求失败，请稍后重试", 400)
        const url = new URL("https://api.github.com" + path)
        if (url.origin !== "https://api.github.com" || url.username || url.password)
            throw new ApiError("请求失败，请稍后重试", 400)
        budget.check(path)
        const headers = new Headers({
            Accept: "application/vnd.github+json",
            Authorization: "Bearer " + token,
        })
        if (path.includes("/stargazers/history?")) headers.set("X-GitHub-Api-Version", "2026-03-10")
        const abort = AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(12000),
            ...(signal ? [signal] : []),
        ])
        const res = await fetch(url.href, {
            headers,
            method: "GET",
            credentials: "omit",
            redirect: "error",
            cache: "no-store",
            referrerPolicy: "no-referrer",
            signal: abort,
        })
        await budget.record(path, res)
        if (res.status === 401 || res.headers.get("x-oauth-scopes")?.trim()) {
            expired()
            throw new ApiError("GitHub 授权已失效", 401)
        }
        if (res.status === 404)
            throw new ApiError(
                path.startsWith("/users/") ? "没有找到这个 GitHub 用户，请检查用户名" : "找不到公开仓库",
                404,
            )
        if (res.status === 403) throw new ApiError("GitHub 拒绝访问，请检查权限", 403)
        if (!res.ok) throw new ApiError("暂时无法访问 GitHub，请检查网络后重试")
        return res
    }
    const identity = (await (await request("/user", signal)).json()) as { login?: string }
    if (!identity.login || !validAccount(identity.login, false)) throw new ApiError("GitHub 登录失败")
    return {
        login: identity.login,
        dispose() {
            controller.abort()
            store.clear()
            token = ""
        },
        async read(path, signal) {
            const api: Platform = {
                lab: false,
                source: github,
                store,
                request: (path) => request(path, signal),
                async json<T>(path: string): Promise<T> {
                    return (await request(path, signal)).json()
                },
                async cached<T>(key: string, fn: () => Promise<T>, seconds?: number) {
                    const hit = await store.get<T>(key)
                    if (hit !== undefined) return hit
                    const data = await fn()
                    await store.put(key, data, seconds)
                    return data
                },
                async remember() {},
                lowBudget: () => budget.low,
            }
            try {
                const [route, args] = path.split("?", 2)
                const result = await query(
                    api,
                    route.split("/").map(decodeURIComponent),
                    new URLSearchParams(args),
                )
                if (result === null) return new Response(null, { status: 204 })
                return Response.json(result, { headers: { "Cache-Control": "no-store" } })
            } catch (e) {
                return requestFailure(e)
            }
        },
    }
}
