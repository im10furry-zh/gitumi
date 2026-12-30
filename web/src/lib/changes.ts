/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { keyFor, type PR, type Feed, type Diff } from "../../../shared/api.ts"
import { api, RequestError, MemoryCache, cacheBudget, onRequestReset } from "./requests.ts"
import { gitlab, storageSuffix } from "./source.ts"
import { sessionState } from "../features/github/session.ts"

export const detailBatch = 4
// Anonymous viewers share one upstream budget. Use existing snapshot data
// until they open a card or explicitly filter or sort by lines changed.
export const canPreload = (p: PR, feed: Feed, signedIn = !!sessionState().login) =>
    signedIn && !gitlab && !feed.retryAt && (feed.items[0] === p || feed.items[1] === p)

// Only the anonymous retry timestamp survives reloads. No request path,
// repository, user or authorized session data goes into browser storage.
const retryKey = "gitumi-public-diff-retry" + storageSuffix
export function publicRetry(until?: number) {
    if (sessionState().login || typeof window === "undefined") return 0
    try {
        const storage = window.sessionStorage
        const value = until ?? Number(storage.getItem(retryKey))
        const now = Date.now() / 1000
        if (Number.isSafeInteger(value) && value > now && value <= now + 86400) {
            if (until !== undefined) storage.setItem(retryKey, String(value))
            return value
        }
        if (value) storage.removeItem(retryKey)
    } catch {
        // Storage can be disabled. The in-memory cooldown is still enforced.
    }
    return 0
}

const recent = new MemoryCache<Diff>(256, 5 * 60_000, cacheBudget(0.5))
onRequestReset(() => recent.clear())
function combine(old: Diff | undefined, value: Diff): Diff {
    return old ? { ...old, ...value } : value
}

export function knownChanges(feed: Feed) {
    const data = { ...feed.changes }
    for (const p of feed.items) {
        const key = keyFor(p)
        const old = recent.get(key)
        if (old) data[key] = data[key] ? combine(old, data[key]) : old
        if (data[key]) recent.set(key, data[key])
    }
    return data
}

export function changePath(feed: Feed, p: PR, full: boolean) {
    return (
        "diff/" +
        encodeURIComponent(feed.user.login) +
        "/" +
        feed.id +
        "?key=" +
        encodeURIComponent(keyFor(p)) +
        (full ? "&preview=1" : "")
    )
}

type State = {
    read: (key: string) => Diff | undefined
    write: (key: string, d: Diff) => void
    pause: (until: number) => void
}
// A slow sort batch cannot block the one request the visitor actually opened.
// The background lane is serial. Detail views coalesce with the same PR.
export class Changes {
    private state: State
    private controller = new AbortController()
    private queue = Promise.resolve()
    private active = new Map<string, { full: boolean; request: Promise<void> }>()
    private until = 0
    private timer?: ReturnType<typeof setTimeout>
    private unavailable = new WeakSet<PR>()
    constructor(state: State) {
        this.state = state
        this.pause(publicRetry())
    }
    cancel() {
        this.controller.abort()
        this.controller = new AbortController()
        this.queue = Promise.resolve()
        this.active.clear()
    }
    reset() {
        this.cancel()
        clearTimeout(this.timer)
        this.until = 0
        this.state.pause(0)
        this.pause(publicRetry())
    }
    private pause(until: number) {
        if (until <= this.until) return
        this.until = until
        this.state.pause(until)
        clearTimeout(this.timer)
        this.timer = setTimeout(
            () => {
                this.until = 0
                this.state.pause(0)
            },
            Math.min(until * 1000 - Date.now() + 500, 2_147_483_647),
        )
    }
    private async read(feed: Feed, p: PR, full: boolean, signal: AbortSignal) {
        const key = keyFor(p)
        const current = this.active.get(key)
        if (current) {
            if (!full || current.full) return current.request
            await current.request
            const upgraded = this.active.get(key)
            if (upgraded) return upgraded.request
        }
        if (signal.aborted || Date.now() < this.until * 1000) return
        const old = this.state.read(key) ?? feed.changes[key]
        if (old && (!full || gitlab || (old.review_count != null && old.languages))) return
        const request = api<Diff | null>(changePath(feed, p, full), signal)
            .then((value) => {
                if (signal.aborted) return
                if (!value) {
                    this.unavailable.add(p)
                    return
                }
                const d = combine(old, value)
                recent.set(key, d)
                this.state.write(key, d)
            })
            .catch((error) => {
                if (signal.aborted) return
                if (error instanceof RequestError && error.retryAt) {
                    if (error.retryAt > this.until) publicRetry(error.retryAt)
                    this.pause(error.retryAt)
                } else this.unavailable.add(p)
            })
            .finally(() => {
                if (!signal.aborted) this.active.delete(key)
            })
        this.active.set(key, { request, full })
        return request
    }
    detail(feed: Feed, p: PR) {
        return this.read(feed, p, true, this.controller.signal)
    }
    enqueue(feed: Feed, items: PR[], current: () => boolean) {
        const { signal } = this.controller
        const batch = items.filter((p) => !this.unavailable.has(p)).slice(0, detailBatch)
        this.queue = this.queue.then(async () => {
            for (const p of batch.length ? batch : items.slice(0, detailBatch)) {
                if (signal.aborted || !current() || Date.now() < this.until * 1000) break
                await this.read(feed, p, false, signal)
            }
        })
        return this.queue
    }
}
