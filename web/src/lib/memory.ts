/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

// An estimate for JSON responses, not a second serialized copy. Count UTF-16
// storage for strings and allow for object slots and array entries.
export function estimateBytes(value: unknown): number {
    if (typeof value === "string") return 16 + value.length * 2
    if (!value || typeof value !== "object") return 8
    let bytes = 32
    if (Array.isArray(value)) {
        for (const item of value) bytes += 8 + estimateBytes(item)
    } else {
        for (const key in value) {
            if (Object.hasOwn(value, key))
                bytes += 16 + estimateBytes((value as Record<string, unknown>)[key])
        }
    }
    return bytes
}

export function cacheBudget(mebibytes: number) {
    return { maxWeight: mebibytes * 1024 * 1024, weigh: estimateBytes }
}

type Entry<T> = { value: T; expires: number; weight: number }
type Budget<T> = { maxWeight: number; weigh: (value: T) => number; staleMs?: number }

// One expiry timer per cache also releases entries in an idle tab. Reads
// update the eviction order without extending a response's freshness.
export class MemoryCache<T> {
    private entries = new Map<string, Entry<T>>()
    private capacity: number
    private ttl: number
    private budget?: Budget<T>
    private staleMs: number
    private weight = 0
    private timer?: ReturnType<typeof setTimeout>
    private next = Infinity

    constructor(capacity: number, ttlMs: number, budget?: Budget<T>) {
        this.capacity = capacity
        this.ttl = ttlMs
        this.budget = budget
        this.staleMs = budget?.staleMs ?? 0
    }

    get(key: string, stale = false) {
        const entry = this.entries.get(key)
        if (!entry) return
        const now = Date.now()
        if (entry.expires + this.staleMs <= now) {
            this.delete(key)
            return
        }
        if (!stale && entry.expires <= now) return
        this.entries.delete(key)
        this.entries.set(key, entry)
        return entry.value
    }

    set(key: string, value: T, ttlMs = this.ttl) {
        const now = Date.now()
        if (this.next <= now) this.expire()
        this.delete(key)
        if (this.capacity <= 0 || ttlMs + this.staleMs <= 0) return
        const weight = this.budget?.weigh(value) ?? 1
        const max = this.budget?.maxWeight ?? Infinity
        if (!Number.isFinite(weight) || weight < 0 || weight > max) return
        while (this.entries.size && (this.entries.size >= this.capacity || this.weight + weight > max))
            this.delete(this.entries.keys().next().value!)
        const expires = now + ttlMs
        this.entries.set(key, { value, expires, weight })
        this.weight += weight
        this.schedule(expires + this.staleMs)
    }

    delete(key: string) {
        const entry = this.entries.get(key)
        if (!entry) return
        this.weight -= entry.weight
        this.entries.delete(key)
        if (!this.entries.size) this.clear()
    }

    clear() {
        clearTimeout(this.timer)
        this.timer = undefined
        this.next = Infinity
        this.entries.clear()
        this.weight = 0
    }

    private schedule(at: number) {
        if (at >= this.next) return
        this.next = at
        clearTimeout(this.timer)
        this.timer = setTimeout(() => this.expire(), Math.min(2147483647, Math.max(1, at - Date.now())))
        // Node-based consumers should be able to exit while entries are fresh.
        const timer = this.timer as unknown as { unref?: () => void }
        timer.unref?.()
    }

    private expire() {
        clearTimeout(this.timer)
        this.timer = undefined
        this.next = Infinity
        const now = Date.now()
        let next = Infinity
        for (const [key, entry] of this.entries) {
            const at = entry.expires + this.staleMs
            if (at <= now) this.delete(key)
            else next = Math.min(next, at)
        }
        this.schedule(next)
    }
}
