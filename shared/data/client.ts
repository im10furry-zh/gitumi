/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Feed, Diff, PR, StarPoint } from "../api.ts"
import type { Instance } from "../source.ts"
import { validAccount } from "../source.ts"

export type Payload = Pick<
    Feed,
    "user" | "project" | "total" | "items" | "partial" | "hasMore" | "pages" | "limit"
>
export type SnapshotRow = {
    id: number
    at: string
    count: number
    open: number
    merged: number
    partial: boolean
}
export interface DataStore {
    get<T>(key: string, stale?: boolean): Promise<T | undefined>
    put(key: string, value: unknown, ttl?: number): Promise<void>
    snapshot(name: string, id?: number): Promise<Feed | null>
    item(name: string, id: number, key: string): Promise<{ p: PR; d?: Diff } | null>
    history(name: string): Promise<SnapshotRow[]>
    save(name: string, f: Payload, expectedID?: number): Promise<Feed>
    observe(name: string, count: number): Promise<void>
    observations(name: string): Promise<StarPoint[]>
}

// The browser and the Worker use the same public-data contract. Credentials
// and HTTP transport stay in the respective adapters.
export interface Platform {
    lab: boolean
    source: Instance
    store: DataStore
    request(
        path: string,
        query?: object,
    ): Promise<{ headers: Headers; json<T>(): Promise<T>; text(): Promise<string> }>
    json<T>(path: string): Promise<T>
    cached<T>(key: string, fn: () => Promise<T>, seconds?: number): Promise<T>
    remember(name: string, url?: string): Promise<void>
    lowBudget?(): boolean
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

export const nowSeconds = () => Math.floor(Date.now() / 1000)
export const validBot = (name: string) => name.endsWith("[bot]") && validAccount(name.slice(0, -5), false)

export function requestFailure(e: unknown) {
    const err = e instanceof ApiError ? e : new ApiError("请求失败，请稍后重试")
    const headers = new Headers({ "Cache-Control": "no-store" })
    if (err.retryAt) headers.set("Retry-After", String(Math.max(1, err.retryAt - nowSeconds())))
    return Response.json({ error: err.message, retryAt: err.retryAt }, { status: err.status, headers })
}

export function parseNumber(value: string) {
    if (!/^[1-9]\d{0,14}$/.test(value)) throw new ApiError("快照编号无效", 400)
    return Number(value)
}
