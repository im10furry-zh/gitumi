/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Feed, PR, Diff } from "../../shared/api.ts"
import { issueBodyPrefix, issueBodyBudget } from "../../shared/data/issues.ts"
import type { Payload } from "../../shared/data/client.ts"
type Row = { id: number; at: number; payload: string; changes: string }
const refSQL =
    "json_extract(p.value, '$.repo') || '#' || json_extract(p.value, '$.number') || '@' || json_extract(p.value, '$.updated')"
// Return known line counts with the snapshot in one D1 round trip.
const hydrate = `(SELECT json_group_object(${refSQL},json(c.value))
    FROM json_each(s.payload,'$.items') AS p JOIN cache AS c
    ON c.key=?2 || lower(${refSQL}) AND c.expires>?3) AS changes`
const maxBytes = 768 * 1024
function serialize(f: Payload) {
    let body = JSON.stringify(f)
    if (bytes(body) <= maxBytes) return body
    for (const max of [Math.min(512, Math.floor(230000 / f.items.length)), 96, 0]) {
        for (const p of f.items) {
            if (p.body.length <= max + 1) continue
            p.body = p.body.slice(0, max).replace(/[\uD800-\uDBFF]$/, "") + "…"
            p.long = true
        }
        body = JSON.stringify(f)
        if (bytes(body) <= maxBytes) return body
    }
    throw new Error("Snapshot is too large")
}
const known = new WeakSet<D1Database>()
const sql = [
    "CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, subject TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, count INTEGER, opened INTEGER, merged INTEGER, partial INTEGER)",
    "CREATE INDEX IF NOT EXISTS latest_snapshot ON snapshots(subject, id DESC)",
    "CREATE TABLE IF NOT EXISTS cache (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE, expires INTEGER NOT NULL, value TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS stars (id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT, day TEXT, count INTEGER, UNIQUE(repo,day))",
]
const bytes = (text: string) => new TextEncoder().encode(text).byteLength

// D1 is automatically provisioned by Wrangler. A new database is usable on
// the very first request, without provisioning credentials in the repository.
export class Store {
    db: D1Database
    prefix: string
    constructor(db: D1Database, prefix: string) {
        this.db = db
        this.prefix = prefix + "|"
    }
    async initialize() {
        if (known.has(this.db)) return
        await this.db.batch(sql.map((stmt) => this.db.prepare(stmt)))
        known.add(this.db)
    }
    key(id: string) {
        return this.prefix + id.toLowerCase()
    }
    async get<T>(key: string, stale = false): Promise<T | undefined> {
        const v = await this.db
            .prepare("SELECT value FROM cache WHERE key=? AND expires>?")
            .bind(this.key(key), Date.now() - (stale ? 86400000 : 0))
            .first<string>("value")
        return v === null ? undefined : JSON.parse(v)
    }
    async put(key: string, value: unknown, ttl = 3600) {
        const body = JSON.stringify(value)
        if (bytes(body) > (key.startsWith(issueBodyPrefix) ? issueBodyBudget : 192 * 1024)) return
        await this.db.batch([
            this.db
                .prepare("INSERT OR REPLACE INTO cache(key,expires,value) VALUES(?,?,?)")
                .bind(this.key(key), Date.now() + ttl * 1000, body),
            this.db.prepare("DELETE FROM cache WHERE id <= (SELECT max(id) FROM cache)-700"),
        ])
    }
    async observe(repo: string, count: number) {
        const day = new Date().toISOString().slice(0, 10)
        await this.db.batch([
            this.db
                .prepare("INSERT OR REPLACE INTO stars(repo,day,count) VALUES(?,?,?)")
                .bind(this.key(repo), day, count),
            this.db.prepare("DELETE FROM stars WHERE id <= (SELECT max(id) FROM stars)-12000"),
        ])
    }
    async observations(repo: string) {
        return (
            await this.db
                .prepare("SELECT day,count FROM stars WHERE repo=? ORDER BY day")
                .bind(this.key(repo))
                .all<{ day: string; count: number }>()
        ).results
    }
    private select(name: string, id?: number, metadataOnly = false) {
        const stmt = this.db.prepare(`SELECT s.id,s.at,${metadataOnly ? "" : "s.payload,"} ${hydrate}
            FROM snapshots s WHERE s.subject=?1 ${id ? "AND s.id=?4" : ""} ORDER BY s.id DESC LIMIT 1`)
        return stmt.bind(this.key(name), this.key("changes:"), Date.now(), ...(id ? [id] : []))
    }
    async snapshot(name: string, id?: number): Promise<Feed | null> {
        const row = await this.select(name, id).first<Row>()
        if (!row) return null
        return {
            ...JSON.parse(row.payload),
            id: row.id,
            at: new Date(row.at).toISOString(),
            changes: JSON.parse(row.changes || "{}"),
        }
    }
    async item(name: string, id: number, key: string) {
        const row = await this.db
            .prepare(`SELECT p.value AS item,c.value AS details FROM snapshots s
            JOIN json_each(s.payload,'$.items') AS p
            LEFT JOIN cache c ON c.key=?4 AND c.expires>?5
            WHERE s.subject=?1 AND s.id=?2 AND (${refSQL})=?3 LIMIT 1`)
            .bind(this.key(name), id, key, this.key("changes:" + key), Date.now())
            .first<{ item: string; details: string | null }>()
        if (!row) return null
        return {
            p: JSON.parse(row.item) as PR,
            d: row.details ? (JSON.parse(row.details) as Diff) : undefined,
        }
    }
    async history(name: string) {
        const rows = await this.db
            .prepare(
                "SELECT id,at,count,opened,merged,partial FROM snapshots WHERE subject=? ORDER BY id DESC LIMIT 30",
            )
            .bind(this.key(name))
            .all<{ id: number; at: number; count: number; opened: number; merged: number; partial: number }>()
        return rows.results.map((r) => ({
            id: r.id,
            at: new Date(r.at).toISOString(),
            count: r.count,
            open: r.opened,
            merged: r.merged,
            partial: !!r.partial,
        }))
    }
    async save(name: string, f: Payload, expectedID?: number): Promise<Feed> {
        const key = this.key(name)
        const body = serialize(f)
        const at = Date.now(),
            open = f.items.filter((p) => p.state === "open").length,
            merged = f.items.filter((p) => p.state === "merged").length
        // Compare and append in a single transaction. Identical refreshes
        // update the timestamp without creating duplicate timeline entries.
        const writes = await this.db.batch<Row>([
            this.db
                .prepare(`INSERT INTO snapshots(subject,at,payload,count,opened,merged,partial)
                SELECT ?1,?2,?3,?4,?5,?6,?7
                WHERE (?8 IS NULL OR coalesce((SELECT max(id) FROM snapshots WHERE subject=?1),0)=?8)
                AND NOT EXISTS (
                    SELECT 1 FROM (SELECT payload FROM snapshots WHERE subject=?1 ORDER BY id DESC LIMIT 1) WHERE payload=?3
                )`)
                .bind(key, at, body, f.items.length, open, merged, +f.partial, expectedID ?? null),
            this.db
                .prepare(
                    "UPDATE snapshots SET at=?1 WHERE id=(SELECT id FROM snapshots WHERE subject=?2 ORDER BY id DESC LIMIT 1) AND at<?1 AND (?3 IS NULL OR id=?3)",
                )
                .bind(at, key, expectedID ?? null),
            this.db
                .prepare(
                    "DELETE FROM snapshots WHERE subject=?1 AND id IN (SELECT id FROM snapshots WHERE subject=?1 ORDER BY id DESC LIMIT -1 OFFSET 30)",
                )
                .bind(key),
            this.db.prepare("DELETE FROM snapshots WHERE id <= (SELECT max(id) FROM snapshots)-240"),
            this.select(name, undefined, true),
        ])
        const row = writes[4].results[0]
        if (expectedID != null && row.id !== expectedID && !writes[0].meta.changes) {
            // Another request published a newer version while this one was fetching.
            const current = await this.snapshot(name)
            if (current) return current
        }
        return {
            ...f,
            id: row.id,
            at: new Date(row.at).toISOString(),
            changes: JSON.parse(row.changes || "{}"),
        } satisfies Feed
    }
}
