/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { keyFor, type Diff, type Feed, type PR } from "../../../../shared/api.ts"
import type { DataStore, Payload, SnapshotRow } from "../../../../shared/data/client.ts"
import { cacheBudget, MemoryCache } from "../../lib/memory.ts"

type Snapshot = { name: string; data: Payload; id: number; at: string }
type Fields = Record<string, unknown>

// Share only identical public data. A timestamp alone can miss edits to
// comments or labels, and object key ordering is not part of a snapshot.
function equal(a: unknown, b: unknown): boolean {
    if (a === b) return true
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
    if (Array.isArray(a)) {
        return Array.isArray(b) && a.length === b.length && a.every((value, i) => equal(value, b[i]))
    }
    if (Array.isArray(b)) return false
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    for (const key of keys) {
        if (!Object.hasOwn(b, key) || !equal((a as Fields)[key], (b as Fields)[key])) return false
    }
    return true
}

// Data adapters publish plain JSON. Freeze each object once so the UI can
// read cache hits and history without cloning entire payloads.
function immutable<T>(value: T): T {
    if (!value || typeof value !== "object" || Object.isFrozen(value)) return value
    Object.freeze(value)
    if (Array.isArray(value)) {
        for (const child of value) immutable(child)
    } else {
        for (const key in value) if (Object.hasOwn(value, key)) immutable(value[key])
    }
    return value
}

const identity = (p: PR) => p.repo + "#" + p.number

function shareItems(incoming: PR[], previous: PR[] = []): PR[] {
    let byID: Map<string, PR> | undefined
    let unchanged = incoming.length === previous.length
    const items = incoming.map((p, index) => {
        const prior = previous[index]
        // The usual case is a stable prefix and a newly fetched page.
        // Build an index only when updates move a PR to another position.
        if (!byID && prior && (p.number !== prior.number || p.repo !== prior.repo)) {
            byID = new Map()
            for (const item of previous) byID.set(identity(item), item)
        }
        const old = byID ? byID.get(identity(p)) : prior
        if (old !== prior) unchanged = false
        if (old && equal(p, old)) return old
        unchanged = false
        // A sliced preview can pin the original Markdown backing string.
        // Detach only a new truncated body, never a full response.
        const body = old && old.body === p.body ? old.body : p.long ? structuredClone(p.body) : p.body
        const labels = old && equal(old.labels, p.labels) ? old.labels : p.labels.slice()
        return immutable({ ...p, body, labels })
    })
    return unchanged ? previous : immutable(items)
}

// All state belongs to this tab. The history contains only normalized rows,
// never a second JSON copy or a retained copy of the change-detail cache.
export class TabStore implements DataStore {
    private disposed = false
    private sequence = 0
    private rows: Snapshot[] = []
    private values = new MemoryCache<unknown>(256, 3600000, {
        ...cacheBudget(6),
        staleMs: 86400000,
    })
    private samples = new Map<string, Map<string, number>>()
    private hasChanges = false

    async get<T>(key: string, stale = false) {
        const name = key.toLowerCase()
        const value = this.values.get(name, stale)
        // The star provider appends weeks in place before committing a page.
        // Only its outer object and array are mutable, never historical weeks.
        if (value && name.startsWith("weeks:")) {
            const history = value as { weeks: unknown[] }
            return { ...history, weeks: history.weeks.slice() } as T
        }
        return value as T | undefined
    }

    async put(key: string, data: unknown, ttl = 3600) {
        if (this.disposed) return
        const name = key.toLowerCase()
        if (name.startsWith("changes:")) this.hasChanges = true
        if (
            name.startsWith("issues:") &&
            data &&
            typeof data === "object" &&
            "items" in data &&
            Array.isArray(data.items)
        ) {
            for (const item of data.items) {
                if (item.long && !Object.isFrozen(item)) item.body = structuredClone(item.body)
            }
        }
        this.values.set(name, immutable(data), ttl * 1000)
    }

    private find(name: string, id?: number) {
        const subject = name.toLowerCase()
        return this.rows.find((row) => row.name === subject && (!id || row.id === id))
    }

    private feed({ data, id, at }: Snapshot): Feed {
        const changes: Record<string, Diff> = {}
        if (this.hasChanges) {
            for (const p of data.items) {
                const key = keyFor(p)
                const value = this.values.get("changes:" + key.toLowerCase())
                if (value) changes[key] = value as Diff
            }
        }
        return { ...data, id, at, changes }
    }

    async snapshot(name: string, id?: number) {
        const row = this.find(name, id)
        return row ? this.feed(row) : null
    }

    async history(name: string) {
        const subject = name.toLowerCase()
        const history: SnapshotRow[] = []
        for (const { name, data, id, at } of this.rows) {
            if (name !== subject) continue
            let open = 0,
                merged = 0
            for (const p of data.items) {
                if (p.state === "open") open++
                else if (p.state === "merged") merged++
            }
            history.push({ id, at, count: data.items.length, open, merged, partial: data.partial })
        }
        return history
    }

    async item(name: string, id: number, key: string) {
        const p = this.find(name, id)?.data.items.find((p) => keyFor(p) === key)
        if (!p) return null
        return { p, d: await this.get<Diff>("changes:" + key) }
    }

    async save(name: string, f: Payload, expectedID?: number) {
        if (this.disposed) throw new DOMException("Session closed", "AbortError")
        const previous = this.find(name)
        if (previous && expectedID != null && expectedID !== previous.id) return this.feed(previous)
        const at = new Date(Date.now()).toISOString()
        const { user, project, total, partial, pages, limit, hasMore } = f
        const items = shareItems(f.items, previous?.data.items)
        const data = { user, project, total, partial, pages, limit, hasMore, items }
        if (previous && previous.data.items === data.items && equal(data, previous.data)) {
            previous.at = at
            return this.feed(previous)
        }
        const row = { name: name.toLowerCase(), data: immutable(data), id: ++this.sequence, at }
        this.rows.unshift(row)
        if (this.rows.length > 30) this.rows.pop()
        return this.feed(row)
    }

    async observe(repo: string, count: number) {
        if (this.disposed) return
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

    dispose() {
        this.disposed = true
        this.values.clear()
        this.samples.clear()
        this.rows = []
    }
}
