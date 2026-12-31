/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { github, type Instance } from "../../../shared/source.ts"
import { ApiError, instances, nowSeconds, Platform, type Env } from "../platform.ts"
import { collect, type Stream } from "./collect.ts"
import { adminEnvironment, adminOrigin } from "./crypto.ts"
import { deliver } from "./feishu.ts"
import { message, type Notice } from "./messages.ts"
import { digestAt, Outbox, type Pending, type Progress, type Row, type State } from "./outbox.ts"
import { configuration, record, sweep, type Configuration, type StoredBot } from "./store.ts"

type Rule = Configuration["rules"][number]
type Job = {
    source: Instance
    subject: string
    stream: Stream
    rules: Rule[]
    progress: Progress
}

function streams(rule: Rule, combined: boolean) {
    const streams = new Set<Stream>()
    for (const kind of rule.events) {
        if (kind === "star") streams.add("stars")
        else if (combined) streams.add("both")
        else streams.add(kind === "issue" || kind === "resolve" ? "issues" : "pr")
    }
    return streams
}

const owner = (source: Instance, rule: Rule, bot: StoredBot) =>
    [source.url, rule.id, rule.revision, bot.revision].join("|")

function jobs(config: Configuration, state: State, sources: Instance[], anonymous: boolean, now: number) {
    const active: Record<string, Progress> = {}
    const jobs = new Map<string, Job>()
    state.blocked = state.blocked.filter((id) => config.bots.some((bot) => bot.revision === id))
    for (const rule of config.rules) {
        const source = sources.find((item) => item.id === rule.source)
        const bot = config.bots.find((item) => item.id === rule.bot)
        if (!rule.enabled || !source || !bot || state.blocked.includes(bot.revision)) continue
        // GitHub Apps require an explicit is:pr or is:issue. Anonymous search
        // can retrieve both from one public query.
        for (const stream of streams(rule, anonymous && !source.id)) {
            const key = [source.url, rule.subject.toLowerCase(), stream].join("|")
            const previous = state.progress[key]
            const progress = (active[key] ??= {
                starts: {},
                checked: previous?.checked || 0,
                warned: previous?.warned,
            })
            const id = owner(source, rule, bot)
            const start = previous?.starts[id]
            progress.starts[id] = start ?? now
            if (start !== undefined) progress.cursor = previous.cursor
            const job: Job = jobs.get(key) ?? { source, subject: rule.subject, stream, rules: [], progress }
            job.rules.push(rule)
            jobs.set(key, job)
        }
    }
    state.progress = active
    return Array.from(jobs.values()).sort((a, b) => a.progress.checked - b.progress.checked)
}

function enqueue(config: Configuration, pending: Map<string, Pending>, job: Job, item: Notice) {
    for (const rule of job.rules) {
        const bot = config.bots.find((b) => b.id === rule.bot)!
        const id = owner(job.source, rule, bot)
        if (!rule.events.includes(item.kind) || item.at <= job.progress.starts[id]) continue
        const event = [
            bot.revision,
            job.source.url,
            item.repo.toLowerCase(),
            item.kind,
            item.number,
            item.kind === "star" ? 0 : item.at,
        ].join("|")
        const due = rule.daily ? digestAt(item.at) : item.at
        const row: Pending = pending.get(event) || {
            event,
            destination: bot.revision,
            owners: {},
            due,
            payload: item,
        }
        row.owners[id] = true
        row.due = Math.min(row.due, due)
        pending.set(event, row)
    }
}

// Reserve room for at most eight outbound posts. The least recently checked
// subjects get priority on the next tick if a provider's quota is exhausted.
async function poll(env: Env, config: Configuration, state: State, sources: Instance[]) {
    const now = nowSeconds()
    let remaining = 32,
        searches = env.GITUMI_TOKEN ? 24 : 8,
        stars = 10
    const exhausted = new Error("Budget exhausted")
    const pending = new Map<string, Pending>()
    for (const key of Object.keys(state.cooldown)) if (state.cooldown[key] <= now) delete state.cooldown[key]
    for (const job of jobs(config, state, sources, !env.GITUMI_TOKEN, now)) {
        const { source, stream, subject, progress } = job
        const search = !source.id && stream !== "stars"
        const key = source.url + (search ? "|search" : "|core")
        if (state.cooldown[key] > now) continue
        // The metadata endpoint can otherwise read non-public projects when
        // the site token has wider permissions than a public visitor.
        const api = new Platform(!source.id && !search ? { ...env, GITUMI_TOKEN: undefined } : env, source)
        const reserve = () => {
            if (
                nowSeconds() >= now + 90 ||
                remaining <= 0 ||
                (search && searches <= 0) ||
                (!source.id && !search && stars <= 0)
            )
                throw exhausted
            remaining--
            if (search) searches--
            else if (!source.id) stars--
        }
        try {
            const result = await collect(api, subject, stream, progress.cursor, now, reserve)
            for (const item of result.updates) enqueue(config, pending, job, { ...item, source: source.id })
            progress.cursor = result.cursor
            progress.warned = undefined
        } catch (error) {
            if (error === exhausted) continue
            if (error instanceof ApiError && error.retryAt) state.cooldown[key] = error.retryAt
            if (!progress.warned || now >= progress.warned + 3600) {
                progress.warned = now
                const rule = job.rules[0]
                await record(env, {
                    at: now,
                    bot: rule.bot,
                    title: rule.name,
                    kind: "sync",
                    result: "failed",
                    detail: state.cooldown[key]
                        ? "数据源暂时限流，将在额度恢复后继续。"
                        : "未能完整读取公开动态，已保留上次采集进度。",
                })
            }
        }
        progress.checked = now
    }
    return Array.from(pending.values())
}

async function flush(
    env: Env,
    box: Outbox,
    state: State,
    sources: Instance[],
    current: Configuration,
    bot: StoredBot,
    rows: Row[],
    origin: string,
) {
    if (!rows.length) return
    if (bot.testedAt >= nowSeconds() - 1) return
    const rules = current.rules.filter((rule) => rule.bot === bot.id && rule.enabled)
    const stale: number[] = [],
        selected: number[] = []
    const immediate: Notice[] = [],
        daily: Notice[] = []
    let title = "",
        retryable = false
    for (const row of rows) {
        const item: Notice = JSON.parse(row.payload)
        const owners: Record<string, boolean> = JSON.parse(row.owners)
        const source = sources.find((entry) => entry.id === item.source)
        const matching = source
            ? rules.filter((rule) => rule.source === item.source && owners[owner(source, rule, bot)])
            : []
        if (!matching.length) {
            stale.push(row.id)
            continue
        }
        if (matching.some((rule) => !rule.daily)) immediate.push(item)
        else if (digestAt(item.at) <= nowSeconds()) daily.push(item)
        else continue
        if (!selected.length) title = matching[0].name
        if (row.attempts < 2) retryable = true
        selected.push(row.id)
    }
    if (stale.length && (await box.take(stale, current.version))) await box.finish(stale)
    if (!selected.length) return
    const text = message(origin, immediate, daily)
    if (!(await box.take(selected, current.version))) return
    const result = await deliver(env, bot.id, bot.revision, text, current.version)
    if (result === "invalid") await box.block(state, bot.revision)
    if (result === "skipped") await box.defer(selected)
    else await box.finish(selected, result === "retry")
    const details = {
        success: "飞书已确认接收 " + selected.length + " 条动态。",
        unknown: "发送结果未知，请核对群消息。不会自动重发。",
        skipped: "配置已变更，下次发送前将重新核对规则。",
        retry: retryable ? "飞书暂时限流，将稍后重试。" : "已达到重试上限。",
        invalid: "飞书拒绝请求，已停止发送。请核对签名和安全设置，重新接入机器人。",
    }
    await record(env, {
        at: nowSeconds(),
        bot: bot.id,
        title: selected.length === 1 ? title : "合并发送 · " + selected.length + " 条动态",
        kind: !immediate.length ? "daily" : selected.length === 1 ? immediate[0].kind : "sync",
        result: result === "invalid" || result === "retry" ? "failed" : result,
        detail: details[result],
    })
}

export async function schedule(bindings: Env) {
    const env = await adminEnvironment(bindings)
    const origin = adminOrigin(env)
    if (!origin) return
    await sweep(env)
    const config = await configuration(env)
    if (config.paused || !config.rules.some((rule) => rule.enabled)) return
    const box = new Outbox(env.DB)
    const state = await box.claim()
    if (!state) return
    try {
        const sources = [github, ...instances(env)]
        const items = await poll(env, config, state, sources)
        if (!(await box.commit(state, items))) return
        // One coalesced post per destination per tick. The lease also guards
        // against duplicate scheduled deliveries across Worker isolates.
        const current = await configuration(env)
        const bots = current.bots.filter((bot) => !state.blocked.includes(bot.revision))
        if (current.paused || !bots.length) return
        const queued = await box.pending(bots.map((bot) => bot.revision))
        for (const [i, bot] of bots.entries())
            await flush(env, box, state, sources, current, bot, queued[i].results, origin)
    } finally {
        await box.release()
    }
}
