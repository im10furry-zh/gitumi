/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { parseTarget, source, sourcePrefix, targetPath, validProject } from "./source.ts"
import type { PR, Tab } from "./model.ts"

export const chartNames = {
    bar: "条形图",
    column: "柱状图",
    donut: "环形图",
    line: "折线图",
    area: "面积图",
    card: "仓库卡片",
} as const
export const chartPalettes = { paper: "白纸", ink: "深空", dawn: "暖阳" } as const
export type ChartKind = keyof typeof chartNames
export type Palette = keyof typeof chartPalettes
export const scopeNames = {
    original: "自有项目",
    fork: "Fork 项目",
    custom: "自选对比",
} as const
export type Scope = keyof typeof scopeNames
export type StarChart = {
    type: ChartKind
    style: Palette
    repos: string[]
    daily?: boolean
    days: number
    axis: "date" | "elapsed"
    scope: Scope | "auto"
}
export const initialChart: StarChart = {
    type: "bar",
    style: "paper",
    repos: [],
    days: 0,
    axis: "date",
    scope: "auto",
}
export const defaultChart = (login: string): StarChart =>
    login.includes("/") ? { ...initialChart, type: "card" } : initialChart
export const repoLimit = 6
export const isRepo = (s: string) => validProject(s)

export function uniqueRepos(values: string[]) {
    const seen = new Set<string>()
    const repos: string[] = []
    for (const value of values) {
        const target = parseTarget(value)
        const repo = target?.instance.id === source.id ? target.name : ""
        const key = repo.toLowerCase()
        if (!isRepo(repo) || seen.has(key)) continue
        seen.add(key)
        repos.push(repo)
        if (repos.length === repoLimit) break
    }
    return repos
}

export function starHash(chart: StarChart) {
    const params = new URLSearchParams()
    if (chart.repos.length) params.set("repos", chart.repos.join(","))
    if (chart.scope !== "auto") params.set("scope", chart.scope)
    if (chart.style !== "paper") params.set("style", chart.style)
    if (chart.daily) params.set("metric", "daily")
    if (chart.days || chart.type === "line" || chart.type === "area") params.set("days", String(chart.days))
    if (chart.axis === "elapsed") params.set("axis", "elapsed")
    const query = params.toString().replaceAll("%2F", "/").replaceAll("%2C", ",")
    return "#stars/" + chart.type + (query ? "?" + query : "")
}

export const prHash = (p: PR) => "#pr/" + p.repo + "/" + p.number
export function pagePath(login: string, tab: Tab = "flow") {
    return targetPath(login) + (tab === "flow" ? "" : "/" + tab)
}
export const prPath = (login: string, p: PR) =>
    pagePath(login) +
    "/pr/" +
    (login.includes("/")
        ? ""
        : p.repo.split("/")[0] + "/" + encodeURIComponent(p.repo.slice(p.repo.indexOf("/") + 1)) + "/") +
    p.number
export function shareUrl(login: string, hash: string) {
    if (hash.startsWith("#pr/")) {
        const last = hash.lastIndexOf("/")
        const repo = hash.slice(4, last)
        const suffix = login.includes("/")
            ? ""
            : repo.split("/")[0] + "/" + encodeURIComponent(repo.slice(repo.indexOf("/") + 1)) + "/"
        return location.origin + pagePath(login) + "/pr/" + suffix + hash.slice(last + 1)
    }
    if (hash.startsWith("#stars/")) return location.origin + pagePath(login, "stars") + hash
    return location.origin + pagePath(login) + hash
}

export function routeLogin(url: URL) {
    const parts = url.pathname.slice(sourcePrefix.length).split("/")
    try {
        if (parts[1] === "r" && parts[3]) return decodeURIComponent(parts[2] + "/" + parts[3])
        if (parts[1] === "u" && parts[2]) return decodeURIComponent(parts[2])
    } catch {
        return null
    }
    return url.searchParams.get("user")
}
export function routeFor(url: URL): Route {
    if (url.hash) return parseHash(url.hash)
    const parts = url.pathname.slice(sourcePrefix.length).split("/")
    const tail = parts.slice(parts[1] === "r" ? 4 : 3).join("/")
    if (parts[1] === "r" && tail === "stars" && !url.search)
        return { tab: "stars", chart: defaultChart(parts[2] + "/" + parts[3]) }
    return parseHash(tail + url.search)
}

export type Route =
    | { tab: "issues" }
    | { tab: "stars"; chart: StarChart }
    | { tab: "stats"; contributions?: "owned" | "external" }
    | { tab: "timeline"; sync?: boolean }
    | { tab: "flow"; query?: string; number?: number; repo?: string; card?: "paper" | "ink" | "classic" }

export function parseHash(hash: string): Route {
    let raw = hash.replace(/^#\/?/, "")
    const split = raw.indexOf("?")
    const params = new URLSearchParams(split < 0 ? "" : raw.slice(split + 1))
    try {
        raw = decodeURIComponent(split < 0 ? raw : raw.slice(0, split))
    } catch {
        return { tab: "flow" }
    }
    if (raw === "issues" || raw.startsWith("issue/")) return { tab: "issues" }
    if (raw === "stats") {
        const scope = params.get("scope")
        return scope === "external" || scope === "owned"
            ? { tab: "stats", contributions: scope }
            : { tab: "stats" }
    }
    if (raw === "timeline" || raw === "history")
        return { tab: "timeline", sync: raw === "history" || params.get("view") === "sync" }
    if (raw.startsWith("tag/")) return { tab: "flow", query: "#" + raw.slice(4, 132) }
    if (raw === "paper" || raw === "ink" || raw === "classic") return { tab: "flow", card: raw }
    const rawStyle = params.get("style") ?? params.get("theme")
    const card =
        rawStyle === "ink" || rawStyle === "dark"
            ? "ink"
            : rawStyle === "paper" || rawStyle === "light"
              ? "paper"
              : undefined
    const pr = raw.match(/^(?:pr\/)?(?:([a-z0-9_.-]+(?:\/[a-z0-9_.-]+)+?)(?:#|\/(?:pull\/)?))?(\d{1,12})$/i)
    if (pr && (!pr[1] || isRepo(pr[1])))
        return {
            tab: "flow",
            number: +pr[2],
            repo: pr[1],
            card,
        }
    const star = raw.match(/^stars?(?:\/([a-z]+))?$/i)
    const [names, mode] = raw.split("&")
    if (star || isRepo(names.split(",")[0])) {
        const kind = (
            star?.[1] ||
            params.get("type") ||
            (mode ? "line" : !star && !names.includes(",") ? "card" : "bar")
        ).toLowerCase()
        const type =
            (
                { pie: "donut", ring: "donut", bars: "bar", columns: "column", cards: "card" } as Record<
                    string,
                    string
                >
            )[kind] || kind
        const style = card ?? rawStyle ?? "paper"
        const repos = uniqueRepos((star ? params.get("repos") || params.get("repo") || "" : names).split(","))
        const days = Number(params.get("days") ?? (mode ? 0 : type === "line" || type === "area" ? 90 : 0))
        const scope = params.get("scope") || ""
        if (scope === "external") return { tab: "stats", contributions: "external" }
        return {
            tab: "stars",
            chart: {
                scope: Object.hasOwn(scopeNames, scope) ? (scope as Scope) : repos.length ? "custom" : "auto",
                type: Object.hasOwn(chartNames, type) ? (type as ChartKind) : "bar",
                style: Object.hasOwn(chartPalettes, style) ? (style as Palette) : "paper",
                repos,
                ...(params.get("metric") === "daily" ? { daily: true } : {}),
                days: [7, 30, 90, 365].includes(days) ? days : 0,
                axis:
                    params.get("axis") === "elapsed" || mode?.toLowerCase() === "timeline"
                        ? "elapsed"
                        : "date",
            },
        }
    }
    if (!raw || raw === "flow") return { tab: "flow" }
    return { tab: "flow", query: "#" + raw.slice(0, 128) }
}
