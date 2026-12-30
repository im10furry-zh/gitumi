/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { github, validAccount } from "../../../../shared/source.ts"
import { ApiError, requestFailure, type Platform } from "../../../../shared/data/client.ts"
import { query } from "../../../../shared/data/endpoints.ts"
import { Budget } from "../../../../shared/data/limits.ts"
import { TabStore } from "./tabStore.ts"

export type DirectResponse = Pick<Response, "ok" | "headers" | "status" | "json">

type GithubSession = {
    login: string
    read: (path: string, signal?: AbortSignal) => Promise<DirectResponse>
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
        controller.signal.throwIfAborted()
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
            store.dispose()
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
                let result = await query(
                    api,
                    route.split("/").map(decodeURIComponent),
                    new URLSearchParams(args),
                )
                if (controller.signal.aborted) {
                    if (!route.startsWith("history/")) throw new ApiError("GitHub 授权已失效", 401)
                    result = []
                }
                if (result === null) return new Response(null, { status: 204 })
                // The data never crosses a network boundary. Avoid serializing and
                // parsing the complete feed only to hand it to another function.
                return {
                    ok: true,
                    status: 200,
                    headers: new Headers({ "Cache-Control": "no-store", "Content-Type": "application/json" }),
                    json: async () => result,
                }
            } catch (e) {
                return requestFailure(e)
            }
        },
    }
}
