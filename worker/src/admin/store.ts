/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { AdminState, Delivery, Robot, Rule } from "../../../shared/admin.ts"
import { instances, type Env } from "../platform.ts"
import { seal, unseal } from "./crypto.ts"
import { reconcile } from "./destination.ts"

export type StoredBot = Robot & { revision: string; sealed: string }
export interface Configuration {
    version: number
    deployment?: string
    paused: boolean
    bots: StoredBot[]
    rules: (Rule & { revision: string })[]
}
export class AdminError extends Error {
    readonly status: number
    readonly retry: number
    constructor(message: string, status = 400, retry = 0) {
        super(message)
        this.status = status
        this.retry = retry
    }
}

export const seconds = () => Math.floor(Date.now() / 1000)

const schema = [
    "CREATE TABLE IF NOT EXISTS admin_config (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, data TEXT NOT NULL)",
    `INSERT OR IGNORE INTO admin_config VALUES(1,0,'{"paused":false,"bots":[],"rules":[]}')`,
    "CREATE TABLE IF NOT EXISTS admin_session (id TEXT PRIMARY KEY, expires INTEGER NOT NULL, seen INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS admin_limits (id TEXT PRIMARY KEY, expires INTEGER NOT NULL, hits INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS admin_verify (id TEXT PRIMARY KEY, session TEXT NOT NULL, version INTEGER NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL, digest TEXT NOT NULL, bot TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY, entry TEXT NOT NULL)",
]
const initialized = new WeakSet<D1Database>()

export async function initialize({ DB }: Env) {
    if (initialized.has(DB)) return
    await DB.batch(schema.map((sql) => DB.prepare(sql)))
    initialized.add(DB)
}

export async function sweep(env: Env) {
    await initialize(env)
    const now = seconds()
    await env.DB.batch([
        env.DB.prepare("DELETE FROM admin_session WHERE expires<=? OR seen<=?").bind(now, now - 1800),
        env.DB.prepare("DELETE FROM admin_verify WHERE expires<=? OR attempts>=5").bind(now),
        env.DB.prepare("DELETE FROM admin_limits WHERE expires<=?").bind(now),
    ])
}

// The whole bounded configuration has a single compare-and-swap version. A
// concurrent rename, pause or delivery verification cannot clobber another edit.
export async function save(env: Env, config: Configuration) {
    const { version, ...data } = config
    const result = await env.DB.prepare(
        "UPDATE admin_config SET version=version+1,data=? WHERE id=1 AND version=?",
    )
        .bind(JSON.stringify(data), version)
        .run()
    if (result.meta.changes !== 1) throw new AdminError("配置已更新，请刷新后重试", 409)
    config.version++
}

export async function configuration(env: Env): Promise<Configuration> {
    await initialize(env)
    const row = await env.DB.prepare("SELECT version,data FROM admin_config WHERE id=1").first<{
        version: number
        data: string
    }>()
    if (!row) throw new Error("Missing admin configuration")
    const config: Configuration = { ...JSON.parse(row.data), version: row.version }
    let changed = false
    if (env.GITUMI_NOTIFY_PREVIOUS_KEY) {
        for (const bot of config.bots) {
            if (bot.managed) continue
            try {
                await unseal(env, bot.id, bot.revision, bot.sealed)
            } catch {
                const credentials = await unseal(
                    env,
                    bot.id,
                    bot.revision,
                    bot.sealed,
                    env.GITUMI_NOTIFY_PREVIOUS_KEY,
                )
                bot.sealed = await seal(env, bot.id, bot.revision, credentials)
                changed = true
            }
        }
    }
    if ((await reconcile(env, config)) || changed) await save(env, config)
    return config
}

export async function record(env: Env, log: Delivery) {
    await initialize(env)
    await env.DB.batch([
        env.DB.prepare("INSERT INTO admin_log(entry) VALUES(?)").bind(JSON.stringify(log)),
        env.DB.prepare("DELETE FROM admin_log WHERE id<=(SELECT max(id) FROM admin_log)-100"),
    ])
}

export function sources(env: Env) {
    return [{ id: "", name: "GitHub" }, ...instances(env).map(({ id, name }) => ({ id, name }))]
}

export async function state(env: Env, csrf: string, config: Configuration): Promise<AdminState> {
    const rows = await env.DB.prepare("SELECT entry FROM admin_log ORDER BY id DESC LIMIT 100").all<{
        entry: string
    }>()
    return {
        version: config.version,
        paused: config.paused,
        csrf,
        sources: sources(env),
        bots: config.bots.map(({ id, name, testedAt, signed, managed }) => ({
            id,
            name,
            testedAt,
            signed: signed ?? true,
            managed: managed ?? false,
        })),
        rules: config.rules.map(({ id, name, source, subject, bot, events, daily, enabled }) => ({
            id,
            name,
            source,
            subject,
            bot,
            events,
            daily,
            enabled,
        })),
        logs: rows.results.map((row) => JSON.parse(row.entry)),
    }
}

// Reserve a slot before any authentication or outbound request, even when
// multiple isolates receive requests for the same key at once.
export async function limit(env: Env, id: string, max: number, window: number) {
    const now = seconds()
    const slot = await env.DB.prepare(`INSERT INTO admin_limits VALUES(?1,?2,1)
        ON CONFLICT(id) DO UPDATE SET
          hits=CASE WHEN expires<=?3 THEN 1 ELSE hits+1 END,
          expires=CASE WHEN expires<=?3 THEN ?2 ELSE expires END
        WHERE expires<=?3 OR hits<?4 RETURNING hits`)
        .bind(id, now + window, now, max)
        .first()
    if (slot) return
    const until = await env.DB.prepare("SELECT expires FROM admin_limits WHERE id=?")
        .bind(id)
        .first<number>("expires")
    throw new AdminError("操作过于频繁，请稍后重试", 429, Math.max(1, (until ?? now + window) - now))
}
