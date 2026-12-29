/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { apiURL, gitlab, parseTarget, storageSuffix } from "../lib/source"
import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import { persist } from "zustand/middleware"
import { initialChart, defaultChart, pagePath, routeLogin, type StarChart } from "../lib/links"
import type { Preference } from "../i18n"
import {
    matchesSelection,
    rangeDefaults,
    type RangeOptions,
    keyFor,
    type Diff,
    type Feed,
    type PR,
    type Layout,
    type Sort,
    type Status,
    type Tab,
    type Theme,
    type CardStyle,
} from "../lib/model"

const defaults = {
    status: "all" as Status,
    repo: "",
    days: 0,
    query: "",
    sort: "updated" as Sort,
    range: rangeDefaults,
}
export interface Settings {
    designID: string
    card: CardStyle
    theme: Theme | "system"
    language: Preference
    layout: Layout
    recent: string[]
    descriptions: boolean
    labels: boolean
    login: string
}

interface UI extends Settings {
    syncView: boolean
    contributions: "external" | "owned" | "auto"
    chart: StarChart
    tab: Tab
    status: Status
    sort: Sort
    range: RangeOptions
    query: string
    repo: string
    days: number
    feed: Feed | null
    busy: boolean
    error: string
    retryAt?: number
    failedSubject?: string
    selected: PR | null
    set: (x: Partial<UI>) => void
    reset: () => void
    load: (name: string, mode?: "cache" | "sync" | "more") => Promise<void>
}

class RequestError extends Error {
    retryAt?: number
    constructor(message: string, at?: number) {
        super(message)
        this.retryAt = at
    }
}
export async function api<T>(url: string, signal?: AbortSignal): Promise<T> {
    const r = await fetch(apiURL(url), { signal })
    const data = await r.json()
    if (!r.ok) throw new RequestError(data.error || "请求失败，请稍后重试", data.retryAt)
    return data
}

let serial = 0
export const useUI = create<UI>()(
    persist(
        (set, get) => ({
            ...defaults,
            designID: "",
            tab: "flow",
            syncView: false,
            contributions: "auto",
            theme: "night",
            language: "auto",
            layout: "grid",
            card: "paper",
            chart: initialChart,
            login: "im10furry-zh",
            recent: [],
            descriptions: true,
            labels: true,
            feed: null,
            busy: false,
            error: "",
            selected: null,
            set,
            reset: () => set(defaults),
            load: async (name, mode = "cache") => {
                const login = name.trim().replace(/^@/, "")
                if (!parseTarget(login)) {
                    set({ error: "请输入用户名或 owner/repo" })
                    return
                }
                const request = ++serial
                const prev = get()
                set({ busy: true, error: "", retryAt: undefined, failedSubject: undefined })
                try {
                    const suffix = mode === "more" ? "?more=1" : mode === "sync" ? "?refresh=1" : ""
                    const feed = await api<Feed>("feed/" + encodeURIComponent(login) + suffix)
                    if (request !== serial) return
                    const user = feed.user.login
                    useDiff.setState({ data: feed.changes, paused: false })
                    const change = prev.login !== user
                    if (
                        prev.feed &&
                        change &&
                        routeLogin(new URL(location.href))?.toLowerCase() !== user.toLowerCase()
                    )
                        history.pushState(null, "", pagePath(user))
                    const selected = get().selected
                    const recent = [user, ...prev.recent.filter((x) => x !== user)].slice(0, 6)
                    set({
                        feed,
                        recent,
                        login: user,
                        busy: false,
                        selected:
                            change || !selected
                                ? null
                                : (feed.items.find(
                                      (p) => p.repo === selected.repo && p.number === selected.number,
                                  ) ?? null),
                        ...(change || !prev.feed
                            ? {
                                  ...defaults,
                                  tab: "flow",
                                  chart: defaultChart(user),
                                  contributions: "auto",
                                  syncView: false,
                              }
                            : {}),
                        ...(prev.repo && !feed.items.some((p) => matchesSelection(p, prev.repo))
                            ? { repo: "" }
                            : {}),
                    })
                    if (change) window.scrollTo(0, 0)
                    if (mode === "cache" && Date.now() - Date.parse(feed.at) > 900000)
                        void get().load(user, "sync")
                } catch (e) {
                    if (request === serial)
                        set({
                            busy: false,
                            retryAt: e instanceof RequestError ? e.retryAt : undefined,
                            failedSubject: login,
                            error:
                                e instanceof Error && !(e instanceof TypeError)
                                    ? e.message
                                    : "无法连接服务，请稍后重试",
                        })
                }
            },
        }),
        {
            name: "gitumi-settings" + storageSuffix,
            partialize: ({
                designID,
                theme,
                language,
                layout,
                card,
                recent,
                descriptions,
                labels,
                login,
            }): Settings => ({
                designID,
                theme,
                language,
                layout,
                card,
                recent,
                descriptions,
                labels,
                login,
            }),
        },
    ),
)

// Subscribe only to the fields each surface renders. Typing in the filter
// must not invalidate the toolbar, the profile, or unrelated dialogs.
export function useFields<K extends keyof UI>(...keys: K[]) {
    return useUI(
        useShallow((state) => {
            const values = {} as Pick<UI, K>
            for (const key of keys) values[key] = state[key]
            return values
        }),
    )
}

// Keep detail requests outside persisted UI state. Only the subscribing cards repaint.
type Cache = {
    data: Record<string, Diff>
    paused: boolean
    fetch: (p: PR, feed: Feed, preview?: boolean) => void
}
let queue = Promise.resolve()
const pending = new Set<string>()
const tried = new WeakSet<PR>()
const watchers = new WeakMap<PR, number>()
// Scrolling a large project must not drain the detail API. Enrich on
// demand after the first few cards. Sorting by changes is an explicit request.
export const canPreload = (p: PR, feed: Feed) =>
    !gitlab && feed.items.slice(0, feed.limit ? 2 : feed.project ? 3 : 6).includes(p)
export function watchPreview(p: PR, feed: Feed) {
    watchers.set(p, (watchers.get(p) ?? 0) + 1)
    useDiff.getState().fetch(p, feed, true)
    return () => {
        watchers.set(p, Math.max(0, (watchers.get(p) ?? 0) - 1))
    }
}
let resume = 0
export const useDiff = create<Cache>((set, get) => ({
    data: {},
    paused: false,
    fetch: (p, feed, preview = false) => {
        const key = keyFor(p)
        const id = feed.user.login + "/" + feed.id + "/" + key + (preview ? "?preview" : "")
        const existing = get().data[key] ?? feed.changes[key]
        if (!feed.items.includes(p) || pending.has(id)) return
        if (
            existing &&
            (gitlab || !preview || tried.has(p) || (existing.review_count != null && existing.languages))
        )
            return
        if (Date.now() < resume) {
            if (!get().paused) set({ paused: true })
            return
        }
        pending.add(id)
        queue = queue.then(async () => {
            try {
                if (useUI.getState().feed !== feed || Date.now() < resume) return
                if (preview && !watchers.get(p)) return
                if (!preview && get().data[key]) return
                if (preview) tried.add(p)
                const r = await fetch(
                    apiURL(
                        `diff/${encodeURIComponent(feed.user.login)}/${feed.id}?key=${encodeURIComponent(key)}${preview ? "&preview=1" : ""}`,
                    ),
                )
                if (r.status === 429) {
                    const wait = Math.max(1000, (Number(r.headers.get("Retry-After")) || 60) * 1000 + 1000)
                    resume = Date.now() + wait
                    tried.delete(p)
                    set({ paused: true })
                    window.setTimeout(() => {
                        if (Date.now() < resume) return
                        set({ paused: false })
                        const live = useUI.getState().feed
                        if (live)
                            for (const item of live.items)
                                if (watchers.get(item)) get().fetch(item, live, true)
                    }, wait)
                }
                if (!r.ok || r.status === 204) return
                const d = await r.json()
                if (useUI.getState().feed === feed)
                    set((s) => ({ data: { ...s.data, [key]: d }, paused: false }))
            } catch {
                resume = Date.now() + 30000
            } finally {
                pending.delete(id)
            }
        })
    },
}))
