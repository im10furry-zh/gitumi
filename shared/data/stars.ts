/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { StarData, StarPoint } from "../api.ts"
import { validProject } from "../source.ts"
import { ApiError, nowSeconds, type Platform } from "./client.ts"
import { project } from "./providers.ts"

const day = 86400
const utc = (at: number) => Math.floor(at / day) * day
const date = (at: number) => new Date(at * 1000).toISOString().slice(0, 10)
const since = (days: number) => (days ? utc(nowSeconds()) - (days - 1) * day : 0)
type Week = { week: number; total: number; days: number[] }
type History = { weeks: Week[]; complete: boolean; at: number }
type Retained = {
    dates: Record<string, number>
    pages: number
    total: number
    visible: number
    loaded: number
    at: number
}

function validWeek(w: Week) {
    return (
        w.week > 0 &&
        Number.isInteger(w.week) &&
        w.days.length === 7 &&
        w.days.every((n) => Number.isInteger(n) && n >= 0) &&
        w.days.reduce((a, b) => a + b, 0) === w.total
    )
}

export function ghPoints(history: History, total: number, created: string, days: number) {
    const from = Math.max(since(days), utc(Date.parse(created) / 1000) || 0)
    const points: StarPoint[] = []
    const sum = history.weeks.reduce((n, w) => n + w.total, 0)
    const metric = history.complete ? "cumulative" : sum <= total ? "anchored" : "window"
    let count = metric === "anchored" ? total - sum : 0
    for (const week of history.weeks.slice().reverse()) {
        const first = utc(week.week + day / 2)
        week.days.forEach((added, i) => {
            const stamp = first + i * day
            if (stamp > history.at) return
            count += added
            if (stamp >= from) points.push({ day: date(stamp), count, added })
        })
    }
    return { points, metric } as const
}
async function ghHistory(api: Platform, data: StarData, created: string, days: number) {
    const key = "weeks:" + data.repo
    const history = (await api.store.get<History>(key)) ?? { weeks: [], complete: false, at: nowSeconds() }
    const needs = () =>
        !history.complete && (!history.weeks.length || history.weeks.at(-1)!.week > since(days))
    let changed = false,
        unavailable = false
    for (let i = 0; i < 2 && needs(); i++) {
        const page = 1 + Math.floor(history.weeks.length / 30)
        if (page > 100) {
            unavailable = true
            break
        }
        try {
            const r = await api.request(`/repos/${data.repo}/stargazers/history?per_page=30&page=${page}`)
            const rows = await r.json<Week[]>()
            const next = !!r.headers.get("link")?.includes('rel="next"')
            const last = history.weeks.at(-1)?.week
            if (
                !Array.isArray(rows) ||
                !rows.length ||
                rows.length > 30 ||
                !rows.every(validWeek) ||
                (next && rows.length !== 30) ||
                (last && (last - rows[0].week < 6 * day || last - rows[0].week > 8 * day))
            ) {
                unavailable = true
                break
            }
            history.weeks.push(...rows)
            history.complete = !next
            changed = true
        } catch {
            unavailable = true
            break
        }
    }
    if (changed) await api.store.put(key, history)
    if (!history.weeks.length) {
        const last = await api.store.get<History>(key, true)
        if (!last?.weeks.length) return false
        Object.assign(history, last)
        data.warning = "当前显示缓存数据"
    }
    const { metric, points } = ghPoints(history, data.total, created, days)
    if (!points.length) return false
    data.source = "github"
    data.points = points
    data.metric = metric
    data.observed = history.at
    data.partial = needs()
    data.more = data.partial && !unavailable
    if (unavailable && !data.warning) data.warning = "仅显示已获取的历史，稍后可继续加载"
    return true
}

async function labHistory(api: Platform, data: StarData, created: string, days: number) {
    const key = "retained:" + data.repo
    let h = await api.store.get<Retained>(key)
    if (!h || h.total !== data.total)
        h = { dates: {}, pages: 0, total: data.total, visible: data.total, loaded: 0, at: nowSeconds() }
    let changed = false
    // GitLab's visible starrers can be fewer than the project's public count.
    // Only keep per-day totals. Never write the list of people to D1.
    for (let i = 0; i < 3 && h.loaded < h.visible; i++) {
        const r = await api.request(
            `/projects/${encodeURIComponent(data.repo)}/starrers?per_page=100&page=${h.pages + 1}`,
        )
        const rows = await r.json<{ starred_since: string }[]>()
        const visible = Number(r.headers.get("x-total")) || h.total
        if (!h.pages) h.visible = visible
        if (!rows.length || visible !== h.visible || visible > h.total || h.loaded + rows.length > visible)
            return false
        for (const row of rows) {
            const stamp = Date.parse(row.starred_since) / 1000
            if (!Number.isFinite(stamp) || stamp <= 0 || stamp > nowSeconds() + 60) return false
            const d = date(stamp)
            h.dates[d] = (h.dates[d] ?? 0) + 1
        }
        h.pages++
        h.loaded += rows.length
        if (
            h.loaded < h.visible &&
            !r.headers.get("x-next-page") &&
            !r.headers.get("link")?.includes('rel="next"') &&
            rows.length < 100
        )
            return false
        changed = true
    }
    if (changed) await api.store.put(key, h)
    if (h.loaded < h.visible) {
        data.sampled = h.loaded
        data.partial = true
        data.warning = "历史采集中，显示本地记录"
        return false
    }
    data.source = "gitlab"
    data.observed = h.at
    data.metric = h.loaded < h.total ? "retained_visible" : "retained"
    if (h.loaded < h.total) data.sampled = h.loaded
    const start = utc(Date.parse(created) / 1000) || utc(h.at)
    const from = since(days)
    let count = 0
    for (let d = Math.max(0, start); d <= h.at; d += day) {
        const label = date(d),
            added = h.dates[label] ?? 0
        count += added
        if (d >= from) data.points.push({ day: label, count, added })
    }
    return true
}
export async function stars(api: Platform, name: string, params: URLSearchParams) {
    const repo = params.get("repo") ?? ""
    if (!validProject(repo, api.lab)) throw new ApiError("仓库名称无效", 400)
    const info = await project(api, repo)
    const me = name.toLowerCase(),
        full = info.full_name.toLowerCase()
    const own = me === full.split("/")[0]
    const kind =
        me === full
            ? info.fork
                ? "fork"
                : "project"
            : !own
              ? "external"
              : info.fork
                ? "fork"
                : info.fork === false
                  ? "original"
                  : "unknown"
    const result: StarData = {
        repo,
        info,
        total: info.stargazers_count,
        source: "local",
        checked: nowSeconds(),
        kind,
        points: [],
    }
    result.languages = await api.store.get("languages:" + repo)
    if (params.get("history") === "1") {
        const raw = Number(params.get("days") ?? 90)
        const days = [7, 30, 90, 365, 0].includes(raw) ? raw : 90
        try {
            if (await (api.lab ? labHistory : ghHistory)(api, result, info.created_at, days)) return result
        } catch {
            /* Daily observations provide a real fallback during outages. */
        }
        result.warning ??= "历史接口暂不可用，显示本地记录"
        result.points = await api.store.observations(repo)
    }
    return result
}
