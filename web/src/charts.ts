/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { StarChart, Palette } from "./links.ts"

export type StarPoint = { day: string; count: number; added?: number }
export type RepoInfo = {
    full_name: string
    fork?: boolean
    stargazers_count: number
    description: string
    language: string
    forks_count: number
    parent?: { full_name: string }
}
export type Catalog = { repos: RepoInfo[]; checked: number; partial: boolean; warning?: string }
export type Kind = "original" | "fork" | "external" | "unknown" | "project"
export type StarData = {
    repo: string
    total: number
    checked: number
    points: StarPoint[]
    source: "github" | "local" | "gitlab"
    sampled?: number
    observed?: number
    partial?: boolean
    more?: boolean
    metric?: "cumulative" | "anchored" | "window" | "retained" | "retained_visible"
    warning?: string
    languages?: Record<string, number>
    kind: Kind
    info?: RepoInfo
}
export function kindName(r: StarData) {
    if (r.kind === "project") return "当前项目"
    if (r.kind === "original") return "自有"
    if (r.kind === "fork") return "Fork"
    if (r.kind === "external") return r.info?.fork ? "外部 Fork" : "外部"
    return "未分类"
}
export function repositoryGroups(login: string, list: RepoInfo[], targets: string[]) {
    const mine = (name: string) => name.split("/")[0].toLowerCase() === login.toLowerCase()
    const owned = list.filter((r) => mine(r.full_name))
    const original = owned.filter((r) => r.fork === false).map((r) => r.full_name)
    const fork = owned.filter((r) => r.fork === true).map((r) => r.full_name)
    const external = targets.filter((name) => !mine(name))
    return { original, fork, external, custom: [...original, ...fork, ...external] }
}
export type Row = StarData & { color: string }
export type Paint = {
    bg: string
    text: string
    secondary: string
    track: string
    gold: string
    series: string[]
}

export const palette: Record<Palette, Paint> = {
    paper: {
        bg: "#ffffff",
        text: "#242931",
        secondary: "#606a79",
        track: "#eaeef4",
        gold: "#ec9a15",
        series: ["#177fbc", "#13a198", "#ec8256", "#3b89df", "#cc5282", "#81993d"],
    },
    ink: {
        bg: "#111b22",
        text: "#edf1fc",
        secondary: "#aab6cb",
        track: "#2c3444",
        gold: "#ffc459",
        series: ["#68c4f6", "#4fd3bd", "#ff9c78", "#68b8ff", "#eb85b4", "#bbd574"],
    },
    dawn: {
        bg: "#fffbf1",
        text: "#452f30",
        secondary: "#856150",
        track: "#f5e6d9",
        gold: "#e88618",
        series: ["#e16648", "#f3ac33", "#398f90", "#c06246", "#4f81a8", "#8a8941"],
    },
}

export const timeline = (kind: StarChart["type"]) => kind === "line" || kind === "area"
export function ranked(rows: Row[]) {
    return rows.toSorted((a, b) => b.total - a.total)
}
export const sumStars = (rows: Row[]) => rows.reduce((sum, r) => sum + r.total, 0)

export function starCSV(rows: StarData[]) {
    const lines = ["repository,kind,day,stars_added,stars_cumulative,calculation,current_stars,source"]
    for (const row of rows) {
        for (const p of row.points) {
            lines.push(
                [
                    row.repo,
                    row.kind,
                    p.day,
                    p.added ?? "",
                    p.count,
                    row.metric ?? "observed",
                    row.total,
                    row.source,
                ].join(","),
            )
        }
    }
    return lines.join("\r\n") + "\r\n"
}

// Use the last reading per UTC day. Multi-day gaps remain explicit in the data.
export function series(row: StarData, days: number, elapsed: boolean, daily = false) {
    const map = new Map<number, number>()
    const last = Math.floor((row.observed ?? row.checked) / 86400)
    for (const item of row.points) {
        const date = Date.parse(item.day) / 86400000
        const n = daily ? item.added : item.count
        if (Number.isFinite(date) && n != null && Number.isFinite(n) && n >= 0) map.set(date, n)
    }
    const sorted = [...map].sort((a, b) => a[0] - b[0])
    const start = sorted[0]?.[0] ?? 0
    return sorted
        .filter(([date]) => !days || date > last - days)
        .map(([date, count]) => ({ day: date, time: elapsed ? date - start : date, count }))
}

export function tickStep(span: number) {
    const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, span / 4)))
    return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((x) => x * magnitude * 4 >= span) ?? 10) * magnitude
}
export function lineDomain(rows: Row[], chart: StarChart) {
    const items = rows.map((r) => series(r, chart.days, chart.axis === "elapsed", chart.daily))
    const points = items.flat()
    const counts = points.map((p) => p.count)
    const days = points.map((p) => p.time)
    const from = days.length ? Math.min(...days) : 0
    const to = days.length ? Math.max(...days) : 0
    const min = counts.length ? Math.min(...counts) : 0
    const max = counts.length ? Math.max(...counts) : 0
    const floor = chart.type === "area" || min === max ? 0 : min
    const step = Math.ceil(tickStep(max - floor))
    const low = Math.floor(floor / step) * step
    const high = low + step * (max > low + step * 4 ? 5 : 4)
    return { from, to, low, high, step, items }
}

// Pointer moves must not rescan or re-serialize years of daily history.
export function nearestDay(points: ReturnType<typeof series>, time: number) {
    if (!points.length) return
    let left = 0,
        right = points.length - 1
    while (left < right) {
        const mid = Math.floor((left + right) / 2)
        if (points[mid].time < time) left = mid + 1
        else right = mid
    }
    if (left && time - points[left - 1].time <= points[left].time - time) return points[left - 1]
    return points[left]
}

export function percent(n: number, total: number) {
    if (!total) return "—"
    if (n && (n * 100) / total < 0.1) return "<0.1%"
    return ((n * 100) / total).toFixed(1) + "%"
}
