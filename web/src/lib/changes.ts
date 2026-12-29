/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { keyFor, type PR, type Feed, type Diff } from "../../../shared/api.ts"
import { api, RequestError, MemoryCache, onRequestReset } from "./requests.ts"
import { gitlab } from "./source.ts"

export const detailBatch = 4
export const canPreload = (p: PR, feed: Feed) => !gitlab && (feed.items[0] === p || feed.items[1] === p)

const recent = new MemoryCache<Diff>(256, 5 * 60_000)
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
                if (error instanceof RequestError && error.retryAt) this.pause(error.retryAt)
                else this.unavailable.add(p)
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
