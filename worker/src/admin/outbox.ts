/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { nowSeconds } from "../platform.ts"
import type { Cursor } from "./collect.ts"
import type { Notice } from "./messages.ts"

const day = 86400
const sql = [
    "CREATE TABLE IF NOT EXISTS notify_run(id INTEGER PRIMARY KEY,lease TEXT,hold INTEGER,state TEXT)",
    `CREATE TABLE IF NOT EXISTS notify_outbox(
        id INTEGER PRIMARY KEY, event TEXT UNIQUE, destination TEXT, seen INTEGER, due INTEGER,
        attempts INTEGER DEFAULT 0, owners TEXT, payload TEXT)`,
    "CREATE INDEX IF NOT EXISTS notify_due ON notify_outbox(destination,due) WHERE due>0",
    "CREATE INDEX IF NOT EXISTS notify_expire ON notify_outbox(seen)",
]
const initialized = new WeakSet<D1Database>()

export type Progress = {
    cursor?: Cursor
    starts: Record<string, number>
    checked: number
    warned?: number
}
export type State = {
    progress: Record<string, Progress>
    blocked: string[]
    cooldown: Record<string, number>
}
export type Pending = {
    event: string
    destination: string
    due: number
    owners: Record<string, boolean>
    payload: Notice
}
export type Row = {
    id: number
    attempts: number
    owners: string
    payload: string
}

// 09:00 UTC+8. A delayed tick still drains the completed digest window.
export function digestAt(at: number) {
    return Math.floor((at - 3600) / day) * day + 3600 + day
}

export class Outbox {
    private db: D1Database
    private lease = crypto.randomUUID()
    private now = nowSeconds()

    constructor(db: D1Database) {
        this.db = db
    }

    async claim(): Promise<State | undefined> {
        if (!initialized.has(this.db)) {
            await this.db.batch(sql.map((stmt) => this.db.prepare(stmt)))
            initialized.add(this.db)
        }
        const { now } = this
        const row = await this.db
            .prepare(
                `INSERT INTO notify_run(id,lease,hold,state) VALUES(1,?1,?2,NULL)
             ON CONFLICT(id) DO UPDATE SET lease=excluded.lease,hold=excluded.hold
             WHERE hold<=?3 RETURNING state`,
            )
            .bind(this.lease, now + 300, now)
            .first<{ state: string | null }>()
        if (!row) return
        return row.state ? JSON.parse(row.state) : { progress: {}, blocked: [], cooldown: {} }
    }

    private save(state: State) {
        return this.db
            .prepare("UPDATE notify_run SET state=? WHERE id=1 AND lease=?")
            .bind(JSON.stringify(state), this.lease)
    }

    // Write the cursor and its notifications together. Multiple matching
    // rules share one row, preserving all owners until the row is consumed.
    async commit(state: State, items: Pending[]) {
        const batch = [
            this.save(state),
            this.db
                .prepare(
                    "DELETE FROM notify_outbox WHERE seen<? AND EXISTS (SELECT 1 FROM notify_run WHERE lease=?)",
                )
                .bind(this.now - 7 * day, this.lease),
        ]
        for (let i = 0; i < items.length; i += 160) {
            batch.push(
                this.db
                    .prepare(
                        `INSERT INTO notify_outbox(event,destination,seen,due,owners,payload)
                 SELECT value->>'event',value->>'destination',?1,value->>'due',value->>'owners',value->>'payload'
                 FROM json_each(?2) WHERE EXISTS(SELECT 1 FROM notify_run WHERE lease=?3)
                 ON CONFLICT(event) DO UPDATE SET owners=json_patch(owners,excluded.owners),due=min(due,excluded.due)
                 WHERE due>0 AND attempts=0 AND owners!=excluded.owners`,
                    )
                    .bind(this.now, JSON.stringify(items.slice(i, i + 160)), this.lease),
            )
        }
        const result = await this.db.batch(batch)
        return result[0].meta.changes === 1
    }

    async pending(destinations: string[]) {
        const query = this.db.prepare(
            "SELECT id,attempts,owners,payload FROM notify_outbox WHERE destination=? AND due>0 AND due<=? ORDER BY due,id LIMIT 300",
        )
        return this.db.batch<Row>(destinations.map((destination) => query.bind(destination, this.now)))
    }

    // Mark before sending. If the Worker dies after the API accepted a
    // message, another invocation must not blindly send the same message.
    async take(ids: number[], version: number) {
        const result = await this.db
            .prepare(
                `UPDATE notify_outbox SET due=0 WHERE id IN (SELECT value FROM json_each(?1)) AND due>0
                AND EXISTS (SELECT 1 FROM notify_run WHERE lease=?2 AND hold>?3)
                AND EXISTS (SELECT 1 FROM admin_config WHERE id=1 AND version=?4)`,
            )
            .bind(JSON.stringify(ids), this.lease, nowSeconds(), version)
            .run()
        return result.meta.changes === ids.length
    }

    // Nothing left the Worker. Recheck the surviving owners on the next
    // tick without consuming a retry for an unrelated settings change.
    async defer(ids: number[]) {
        await this.db
            .prepare(
                `UPDATE notify_outbox SET due=?1 WHERE id IN (SELECT value FROM json_each(?2))
             AND due=0 AND EXISTS (SELECT 1 FROM notify_run WHERE lease=?3)`,
            )
            .bind(nowSeconds(), JSON.stringify(ids), this.lease)
            .run()
    }

    async finish(ids: number[], retry = false) {
        return this.db
            .prepare(
                `UPDATE notify_outbox SET
                due=CASE WHEN ?1=1 AND attempts<2 THEN ?2+900*(1+attempts) ELSE 0 END,
                payload=CASE WHEN ?1=1 AND attempts<2 THEN payload ELSE NULL END,
                owners=CASE WHEN ?1=1 AND attempts<2 THEN owners ELSE NULL END,
                attempts=attempts+1
             WHERE id IN (SELECT value FROM json_each(?3)) AND due=0
                AND EXISTS (SELECT 1 FROM notify_run WHERE lease=?4)`,
            )
            .bind(+retry, nowSeconds(), JSON.stringify(ids), this.lease)
            .run()
    }

    async block(state: State, destination: string) {
        state.blocked.push(destination)
        await this.save(state).run()
    }

    async release() {
        await this.db
            .prepare("UPDATE notify_run SET hold=?,lease=NULL WHERE lease=?")
            .bind(nowSeconds() + 60, this.lease)
            .run()
    }
}
