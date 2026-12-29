/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { github, validAccount, validProject, type Instance } from "../../shared/source.ts"
import { Store } from "./store.ts"

export interface Env {
    DB: D1Database
    ASSETS: Fetcher
    GITUMI_USER?: string
    GITUMI_TOKEN?: string
    GITUMI_GITLAB_URL?: string
    GITUMI_GITLAB_DEFAULT?: string
    GITUMI_THEME?: string
}

export function instances(env: Env) {
    const list: Instance[] = [
        { id: "gitlab", name: "GitLab.com", url: "https://gitlab.com", default: "gitlab-examples/nodejs" },
    ]
    if (env.GITUMI_GITLAB_URL) {
        const u = new URL(env.GITUMI_GITLAB_URL)
        const target = env.GITUMI_GITLAB_DEFAULT
        if (
            u.protocol !== "https:" ||
            u.search ||
            u.hash ||
            u.username ||
            u.password ||
            !target ||
            !(validAccount(target, true) || validProject(target, true))
        )
            throw new Error("Invalid GitLab configuration")
        list.push({ id: "team", name: u.host, url: u.href.replace(/\/+$/, ""), default: target })
    }
    return list
}

export class ApiError extends Error {
    status: number
    retryAt?: number
    constructor(message: string, status = 502, retryAt?: number) {
        super(message)
        this.status = status
        this.retryAt = retryAt
    }
}

const limits = new Map<string, number>()
export const nowSeconds = () => Math.floor(Date.now() / 1000)
export const validBot = (name: string) => name.endsWith("[bot]") && validAccount(name.slice(0, -5), false)

export class Platform {
    source: Instance
    env: Env
    store: Store
    lab: boolean
    prefix: string
    constructor(env: Env, instance: Instance = github) {
        this.env = env
        this.source = instance
        this.lab = !!instance.id
        this.store = new Store(env.DB, instance.url)
        this.prefix = this.lab ? "/s/" + instance.id : ""
    }
    valid(name: string) {
        return validAccount(name, this.lab) || validProject(name, this.lab)
    }
    fallback() {
        const name = this.source.default || this.env.GITUMI_USER || "im10furry-zh"
        return this.valid(name) ? name : "im10furry-zh"
    }
    async request(path: string, query?: object) {
        const base = this.lab
            ? this.source.url + (query ? "/api/graphql" : "/api/v4")
            : "https://api.github.com"
        const key = base + (path.startsWith("/search/") ? "/search" : "/core")
        const limit = limits.get(key) || 0
        if (limit > nowSeconds()) throw new ApiError("GitHub 请求额度暂时用完，请稍后再同步", 429, limit)
        const headers = new Headers({
            Accept: this.lab ? "application/json" : "application/vnd.github+json",
            "User-Agent": "Gitumi/1.0",
        })
        // Tokens are optional, scoped to the GitHub API and never forwarded.
        if (!this.lab && this.env.GITUMI_TOKEN && !/\/(?:readme|issues\/\d+)$/.test(path))
            headers.set("Authorization", "Bearer " + this.env.GITUMI_TOKEN)
        if (!this.lab && path.includes("/stargazers/history?"))
            headers.set("X-GitHub-Api-Version", "2026-03-10")
        if (query) headers.set("Content-Type", "application/json")
        const res = await fetch(base + path, {
            method: query ? "POST" : "GET",
            body: query ? JSON.stringify(query) : undefined,
            headers,
            redirect: "manual",
            signal: AbortSignal.timeout(12000),
        }).catch(() => {
            throw new ApiError("暂时无法访问 GitHub，请检查网络后重试")
        })
        const delay = Number(res.headers.get("retry-after"))
        const empty = res.headers.get("x-ratelimit-remaining") === "0"
        const limited = res.status === 429 || (res.status === 403 && (empty || delay > 0))
        if (limited || empty) {
            const reset = Number(res.headers.get("x-ratelimit-reset"))
            const until = reset > nowSeconds() ? reset : nowSeconds() + (delay || 60)
            limits.set(key, until)
            if (limited) throw new ApiError("GitHub 请求额度暂时用完，请稍后再同步", 429, until)
        }
        if (res.status === 404) throw new ApiError("找不到公开仓库", 404)
        if (res.status === 403 || res.status === 401) throw new ApiError("GitHub 拒绝访问，请检查权限", 403)
        if (!res.ok) throw new ApiError("暂时无法访问 GitHub，请检查网络后重试")
        return res
    }
    async json<T>(path: string): Promise<T> {
        return (await this.request(path)).json<T>()
    }
    async cached<T>(key: string, fn: () => Promise<T>, seconds = 3600) {
        const old = await this.store.get<T>(key)
        if (old !== undefined) return old
        const value = await fn()
        await this.store.put(key, value, seconds)
        return value
    }
    async remember(name: string, url?: string) {
        if (!this.lab || !url || !url.startsWith(this.source.url + "/")) return
        const u = new URL(url)
        if (u.origin === new URL(this.source.url).origin && !u.username && !u.password)
            await this.store.put("image:" + name, u.href, 86400)
    }
}
