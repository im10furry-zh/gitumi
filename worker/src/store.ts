/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Feed } from "../../shared/api.ts"

export type Payload = Pick<Feed, "user" | "project" | "total" | "items" | "partial">
type Row = { id: number; at: number; payload: string }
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
            .bind(this.key(key), stale ? 0 : Date.now())
            .first<string>("value")
        return v === null ? undefined : JSON.parse(v)
    }
    async put(key: string, value: unknown, ttl = 3600) {
        const body = JSON.stringify(value)
        if (bytes(body) > 192 * 1024) return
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
    async snapshot(name: string, id?: number): Promise<Feed | null> {
        const stmt = this.db.prepare(
            "SELECT id,at,payload FROM snapshots WHERE subject=?" +
                (id ? " AND id=?" : " ORDER BY id DESC LIMIT 1"),
        )
        const row = await (id ? stmt.bind(this.key(name), id) : stmt.bind(this.key(name))).first<Row>()
        if (!row) return null
        return {
            ...JSON.parse(row.payload),
            id: row.id,
            at: new Date(row.at).toISOString(),
            changes: {},
            limit: 100,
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
    async save(name: string, f: Payload) {
        const key = this.key(name)
        let body = JSON.stringify(f)
        if (bytes(body) > 768 * 1024) {
            for (const p of f.items) {
                if (p.body.length <= 512) continue
                p.body = p.body.slice(0, 512) + "…"
                p.long = true
            }
            body = JSON.stringify(f)
        }
        if (bytes(body) > 768 * 1024) throw new Error("Snapshot is too large")
        const at = Date.now(),
            open = f.items.filter((p) => p.state === "open").length,
            merged = f.items.filter((p) => p.state === "merged").length
        // Compare and append in a single transaction. Identical refreshes
        // update the timestamp without creating duplicate timeline entries.
        const writes = await this.db.batch<{ id: number; at: number }>([
            this.db
                .prepare(`INSERT INTO snapshots(subject,at,payload,count,opened,merged,partial)
                SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE NOT EXISTS (
                    SELECT 1 FROM (SELECT payload FROM snapshots WHERE subject=?1 ORDER BY id DESC LIMIT 1) WHERE payload=?3
                )`)
                .bind(key, at, body, f.items.length, open, merged, +f.partial),
            this.db
                .prepare(
                    "UPDATE snapshots SET at=?1 WHERE id=(SELECT id FROM snapshots WHERE subject=?2 ORDER BY id DESC LIMIT 1) AND at<?1",
                )
                .bind(at, key),
            this.db
                .prepare(
                    "DELETE FROM snapshots WHERE subject=?1 AND id IN (SELECT id FROM snapshots WHERE subject=?1 ORDER BY id DESC LIMIT -1 OFFSET 30)",
                )
                .bind(key),
            this.db.prepare("DELETE FROM snapshots WHERE id <= (SELECT max(id) FROM snapshots)-240"),
            this.db.prepare("SELECT id,at FROM snapshots WHERE subject=? ORDER BY id DESC LIMIT 1").bind(key),
        ])
        const row = writes[4].results[0]
        return {
            ...f,
            id: row.id,
            at: new Date(row.at).toISOString(),
            changes: {},
            limit: 100,
        } satisfies Feed
    }
}
