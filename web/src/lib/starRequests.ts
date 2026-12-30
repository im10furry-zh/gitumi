/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Catalog, Feed, StarData, RepoInfo, Diff } from "../../../shared/api.ts"
import { api, MemoryCache, cacheBudget, RequestError, onRequestReset } from "./requests.ts"

const catalogs = new MemoryCache<Catalog>(4, 180_000, cacheBudget(1))
const charts = new MemoryCache<StarData>(24, 180_000, cacheBudget(1.5))

let retryAfter = 0
onRequestReset(() => {
    catalogs.clear()
    charts.clear()
    retryAfter = 0
})

export function cachedCatalog(login: string) {
    return catalogs.get(login.toLowerCase())
}
export async function readCatalog(login: string, signal: AbortSignal) {
    const cached = cachedCatalog(login)
    if (cached) return cached
    const result = await api<Catalog>("repos/" + encodeURIComponent(login), signal)
    if (!signal.aborted && result.repos.length && !result.partial && !result.warning)
        catalogs.set(login.toLowerCase(), result)
    return result
}

export function starSample(
    login: string,
    repo: string,
    info: RepoInfo,
    checked: number,
    languages?: Diff["languages"],
): StarData {
    const owner = login.toLowerCase(),
        full = info.full_name.toLowerCase()
    const own = full.split("/")[0] === owner
    const kind =
        owner === full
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
    return { repo, info, total: info.stargazers_count, source: "local", checked, kind, points: [], languages }
}

export function samples(feed: Feed, catalog: Catalog | null | undefined, changes: Record<string, Diff>) {
    const results = new Map<string, StarData>()
    if (!catalog && !feed.project) return results
    const languages = new Map<string, Diff["languages"]>()
    for (const [key, d] of Object.entries(changes)) {
        if (d.languages) languages.set(key.split("#")[0].toLowerCase(), d.languages)
    }
    const items = feed.project ? [feed.project] : catalog!.repos
    const checked = feed.project ? Math.floor(Date.parse(feed.at) / 1000) : catalog!.checked
    if (!Number.isFinite(checked)) return results
    for (const item of items) {
        const name = item.full_name.toLowerCase()
        results.set(name, starSample(feed.user.login, item.full_name, item, checked, languages.get(name)))
    }
    return results
}

export function starPath(login: string, name: string, days: number | null) {
    return (
        "stars/" +
        encodeURIComponent(login) +
        "?public=1&source=1&repo=" +
        encodeURIComponent(name) +
        (days == null ? "" : "&history=1&days=" + days)
    )
}

export function cachedStar(login: string, name: string, days: number | null) {
    const key = starPath(login, name, days)
    const saved = charts.get(key)
    if (saved || !days) return saved
    // A longer series can answer a smaller range while retaining the same
    // cumulative values and the correct daily additions in the CSV.
    for (const window of [30, 90, 365, 0]) {
        if (window && window <= days) continue
        const larger = charts.get(starPath(login, name, window))
        if (!larger) continue
        const last = Math.floor((larger.observed ?? larger.checked) / 86400)
        return { ...larger, points: larger.points.filter((p) => Date.parse(p.day) / 86400000 > last - days) }
    }
}

export type StarEntry = {
    value?: StarData
    error?: string
    retryAt?: number
    pending?: boolean
    lookupParent?: boolean
}
export function starFailure(e: unknown): StarEntry {
    return {
        error: e instanceof RequestError && !e.retryAt ? e.message : "未能加载仓库数据",
        retryAt: e instanceof RequestError ? e.retryAt : undefined,
    }
}

// One user action fetches one batch per repository. Never recursively consume
// the remaining upstream allowance when comparing long-lived projects.
export async function loadStars(
    login: string,
    missing: string[],
    days: number | null,
    signal: AbortSignal,
    save: (name: string, entry: StarEntry) => void,
) {
    const queue = missing.slice()
    let limited: StarEntry | undefined =
        retryAfter > Date.now() / 1000 ? { error: "未能加载仓库数据", retryAt: retryAfter } : undefined
    async function consume() {
        while (!signal.aborted && queue.length) {
            const name = queue.shift()!
            if (limited) {
                save(name, limited)
                continue
            }
            try {
                const key = starPath(login, name, days)
                const value = await api<StarData>(key, signal)
                if (signal.aborted) return
                if (
                    !value.warning &&
                    !value.more &&
                    !value.partial &&
                    Number.isFinite(value.total) &&
                    (days == null || value.points.length)
                )
                    charts.set(key, value)
                save(name, { value })
            } catch (e) {
                if (signal.aborted) return
                const error = starFailure(e)
                if (error.retryAt) {
                    limited = error
                    retryAfter = error.retryAt
                }
                save(name, error)
            }
        }
    }
    await Promise.all([consume(), consume()])
}
