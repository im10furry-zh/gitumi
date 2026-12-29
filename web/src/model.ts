/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { requestURL, validAccount } from "./source.ts"
import type { RepoInfo } from "./charts.ts"

export type State = "open" | "merged" | "closed"
export type Status = State | "all"
export type Sort = keyof typeof sorts
export type Tab = "flow" | "stats" | "stars" | "timeline"
export type CardStyle = "paper" | "ink" | "classic"
export type Theme = "night" | "sunset" | "day"
export type Layout = "grid" | "list" | "stream"

export interface PR {
    bot?: boolean
    author?: string
    repo: string
    number: number
    title: string
    body: string
    long?: boolean
    labels: string[]
    state: State
    draft: boolean
    comments: number
    created: string
    updated: string
    merged: string
    closed: string
}

export interface Diff {
    additions: number
    deletions: number
    changed_files: number
    commits: number
    review_comments: number
    review_count?: number
    languages?: Record<string, number>
}

export interface Feed {
    pages?: number
    limit?: number
    project?: RepoInfo
    user: { login: string; name: string; bio: string }
    total: number
    partial: boolean
    items: PR[]
    id: number
    at: string
    changes: Record<string, Diff>
    warning?: string
    retryAt?: number
}

export const statuses = { all: "全部", open: "进行中", merged: "已合并", closed: "已关闭" } as const
export const sorts = {
    updated: "最近更新",
    created: "最新创建",
    oldest: "最早创建",
    merged: "最近合并",
    changes: "改动最多",
    small: "改动最少",
    added: "新增最多",
    removed: "删除最多",
    comments: "最多评论",
} as const
export const periods = { 0: "全部时间", 7: "近 7 天", 30: "近 30 天", 90: "近 90 天", 365: "近一年" }
export const themes = { night: "星月夜", sunset: "日落时分", day: "晴空" }
export const layouts = { grid: "瀑布流", list: "紧凑列表", stream: "单列卡片" }
export const keyFor = (p: PR) => `${p.repo}#${p.number}@${p.updated}`
export const urlFor = (p: PR) => requestURL(p.repo, p.number)
export const valid = (name: string) => validAccount(name, false)
export function summary(items: PR[]) {
    const counts = { all: items.length, open: 0, merged: 0, closed: 0 }
    const repos = new Map<string, number>()
    const authors = new Set<string>()
    let comments = 0
    for (const p of items) {
        counts[p.state]++
        if (p.author) authors.add(p.author.toLowerCase())
        repos.set(p.repo, (repos.get(p.repo) ?? 0) + 1)
        comments += p.comments
    }
    const ratio = items.length ? Math.round((counts.merged / items.length) * 1000) / 10 + "%" : "—"
    return {
        ...counts,
        ratio,
        comments,
        authors: authors.size,
        repos: [...repos].sort((a, b) => b[1] - a[1]),
    }
}

export const excludeBots = "@exclude-bots"
export const isBot = (p: PR) => p.bot === true || p.author?.endsWith("[bot]") === true
export const matchesSelection = (p: PR, selection: string) =>
    selection === excludeBots ? !isBot(p) : !selection || selection === p.repo || selection === p.author
export function filter(items: PR[], repo: string, days: number, term: string, sort: Sort, now: number) {
    const q = term.trim().toLowerCase()
    const ref = q.replace(/!(\d+)$/, "#$1").match(/^(?:([a-z0-9_.-]+(?:\/[a-z0-9_.-]+)+))?#(\d+)$/)
    const cutoff = now - days * 86400000
    const list = items.filter((p) => {
        if (!matchesSelection(p, repo) || (days && Date.parse(p.created) < cutoff)) return false
        if (ref) return (!ref[1] || ref[1] === p.repo.toLowerCase()) && p.number === Number(ref[2])
        if (q.startsWith("#") && q.length > 1)
            return p.labels.some((label) => label.toLowerCase() === q.slice(1))
        return (
            !q ||
            [p.title, p.author || "", p.repo, "#" + p.number, ...p.labels, p.body].some((x) =>
                x.toLowerCase().includes(q),
            )
        )
    })
    if (sort === "comments") list.sort((a, b) => b.comments - a.comments)
    if (sort === "created" || sort === "oldest")
        list.sort((a, b) => (sort === "created" ? 1 : -1) * b.created.localeCompare(a.created))
    if (sort === "merged") list.sort((a, b) => b.merged.localeCompare(a.merged))
    return list
}

export const rangeDefaults = {
    start: "",
    end: "",
    minLines: "",
    maxLines: "",
    axis: "created" as "created" | "updated" | "merged",
}
export type RangeOptions = typeof rangeDefaults
export const changeSort = (sort: Sort) => ["changes", "small", "added", "removed"].includes(sort)
export const lineCount = (d: Diff) => d.additions + d.deletions

export function byRange(items: PR[], options: RangeOptions, days: number, now: number) {
    const { start, end, axis } = options
    if (!days && !start && !end) return items
    const from = start ? Date.parse(start + "T00:00:00") : days ? now - days * 86400000 : 0
    const until = end ? Date.parse(end + "T23:59:59.999") : Infinity
    return items.filter((p) => {
        const time = Date.parse(p[axis])
        return time >= from && time <= until
    })
}
export function byChanges(
    items: PR[],
    data: Record<string, Diff>,
    sort: Sort,
    { minLines, maxLines }: RangeOptions,
) {
    if (!minLines && !maxLines && !changeSort(sort)) return items
    const min = Number(minLines),
        max = maxLines ? Number(maxLines) : Infinity
    const rows = items.filter((p) => {
        const d = data[keyFor(p)]
        return d ? lineCount(d) >= min && lineCount(d) <= max : !minLines && !maxLines
    })
    if (!changeSort(sort)) return rows
    const score = (d: Diff) =>
        sort === "added" ? d.additions : sort === "removed" ? d.deletions : lineCount(d)
    return rows.sort((a, b) => {
        const x = data[keyFor(a)],
            y = data[keyFor(b)]
        if (!x || !y) return Number(!x) - Number(!y)
        return (sort === "small" ? 1 : -1) * (score(x) - score(y))
    })
}

export function description(body: string) {
    const text = body
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(
            /<\/?(?:img|source|picture|video|a|div|span|br|summary|details|code|p|hr|pre|kbd|sup|sub|strong|em|b)\b[^>]*>/gi,
            " ",
        )
        .replace(/^\s*>\s*(?:\[!(?:NOTE|IMPORTANT|WARNING|TIP|CAUTION)\]\s*)?/gim, "")
        .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/^#+\s+.*$/gm, "")
        .replace(/[*`]/g, "")
        .trim()
    return text
        .split(/\n\s*\n/)
        .slice(0, 2)
        .join(" ")
        .replace(/\s+/g, " ")
        .slice(0, 600)
}

export function lines(p: PR, d?: Diff) {
    const n = d ? lineCount(d) : 0
    if (!d) return p.body.length > 750 ? 6 : p.body.length < 300 ? 2 : 4
    return n >= 400 ? 7 : n >= 100 ? 5 : n >= 20 ? 4 : n >= 10 ? 3 : 2
}

export function trend(items: PR[], now: number, days: number) {
    const end = new Date(now)
    end.setHours(0, 0, 0, 0)
    const span =
        days || Math.max(14, ...items.map((p) => Math.ceil((now - Date.parse(p.created)) / 86400000) + 1))
    const step = Math.max(1, Math.ceil(span / 30))
    const count = Math.ceil(span / step)
    const buckets = Array.from({ length: count }, (_, i) => {
        const d = new Date(end)
        d.setDate(end.getDate() - (count - i) * step + 1)
        return { start: d.getTime(), open: 0, merged: 0, closed: 0, total: 0 }
    })
    for (const p of items) {
        const day = Date.parse(p.created)
        const b = buckets.findLast((x) => x.start <= day) ?? buckets[0]
        b[p.state]++
        b.total++
    }
    return { buckets, step }
}
