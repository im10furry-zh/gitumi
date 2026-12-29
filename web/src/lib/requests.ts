/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Feed } from "../../../shared/api.ts"
import { requestData } from "../features/github/session.ts"

const resets = new Set<() => void>()
export function onRequestReset(reset: () => void) {
    resets.add(reset)
}

export function clearRequestCache() {
    for (const task of flights.values()) task.controller.abort()
    flights.clear()
    documents.clear()
    feeds.clear()
    for (const reset of resets) reset()
}

// Public responses are scoped to this page. Never put API payloads in the
// persisted Zustand preferences, IndexedDB or the browser's Cache Storage.
export class MemoryCache<T> {
    private entries = new Map<string, { value: T; expires: number }>()
    private capacity: number
    private ttl: number
    constructor(capacity: number, ttl: number) {
        this.capacity = capacity
        this.ttl = ttl
    }
    get(key: string) {
        const row = this.entries.get(key)
        if (!row) return
        this.entries.delete(key)
        if (row.expires <= Date.now()) return
        this.entries.set(key, row)
        return row.value
    }
    set(key: string, value: T) {
        this.entries.delete(key)
        this.entries.set(key, { value, expires: Date.now() + this.ttl })
        if (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!)
    }
    delete(key: string) {
        this.entries.delete(key)
    }
    clear() {
        this.entries.clear()
    }
}

export function retryTime(headers: Headers, provided?: number) {
    const value = headers.get("Retry-After")
    const now = Date.now() / 1000
    const reset = Number.isFinite(provided) ? provided! : 0
    const time = value && /^\d+$/.test(value) ? now + Number(value) : Date.parse(value || "") / 1000
    const end = Math.max(reset, Number.isFinite(time) ? time : 0)
    return Math.ceil(end > now ? end : now + 60)
}

export class RequestError extends Error {
    retryAt?: number
    constructor(message: string, at?: number) {
        super(message)
        this.retryAt = at
    }
}

type Flight = { controller: AbortController; listeners: number; promise: Promise<unknown> }
const flights = new Map<string, Flight>()
const documents = new MemoryCache<unknown>(8, 120_000)

async function read(path: string, signal: AbortSignal) {
    const response = await requestData(path, signal)
    if (!response.ok) {
        const data = await response.json().catch(() => null)
        const until = response.status === 429 ? retryTime(response.headers, data?.retryAt) : data?.retryAt
        throw new RequestError(data?.error || "请求失败，请稍后重试", until)
    }
    if (response.status === 204) return null
    const data = await response.json()
    signal.throwIfAborted()
    if (
        (path.startsWith("readme/") || path.startsWith("body/")) &&
        data?.body &&
        !data.error &&
        !data.warning
    ) {
        documents.set(path, data)
    }
    return data
}

// One component leaving the page must not cancel work still needed by another.
export async function api<T>(path: string, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    const saved = documents.get(path)
    if (saved) return saved as T
    let current = flights.get(path)
    if (!current) {
        const controller = new AbortController()
        const promise = read(path, controller.signal).finally(() => {
            if (flights.get(path)?.controller === controller) flights.delete(path)
        })
        current = { controller, promise, listeners: 0 }
        flights.set(path, current)
    }
    const task = current
    task.listeners++
    return new Promise<T>((resolve, reject) => {
        const cancel = () => {
            if (--task.listeners === 0) {
                if (flights.get(path) === task) flights.delete(path)
                task.controller.abort()
            }
            reject(signal?.reason)
        }
        signal?.addEventListener("abort", cancel, { once: true })
        task.promise.then(
            (value) => {
                signal?.removeEventListener("abort", cancel)
                resolve(value as T)
            },
            (e) => {
                signal?.removeEventListener("abort", cancel)
                reject(e)
            },
        )
    })
}

export function pageCount(feed: Feed) {
    return feed.pages ?? Math.max(1, Math.ceil(feed.items.length / 100))
}
export function hasNextPage(feed: Feed) {
    return (
        pageCount(feed) < 10 &&
        feed.items.length < (feed.limit ?? 1000) &&
        (feed.hasMore ?? (feed.partial && feed.items.length < feed.total))
    )
}
export type LoadMode = "cache" | "sync" | "more"
export function feedPath(name: string, mode: LoadMode, current: Feed | null) {
    const suffix =
        mode === "more" && current
            ? "?more=1&from=" + pageCount(current)
            : mode === "sync"
              ? "?refresh=1"
              : ""
    return "feed/" + encodeURIComponent(name) + suffix
}

const feeds = new MemoryCache<Feed>(4, 60_000)
export const cachedFeed = (name: string) => feeds.get(name.toLowerCase())
export function rememberFeed(feed: Feed) {
    const key = feed.user.login.toLowerCase()
    if (!feed.items.length || feed.warning || feed.retryAt) feeds.delete(key)
    else feeds.set(key, feed)
}
