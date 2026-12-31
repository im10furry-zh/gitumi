/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { parseTarget, recentAfterVisit, storageSuffix } from "../lib/source"
import type { Issue } from "../../../shared/api"
import {
    api,
    cachedFeed,
    feedPath,
    rememberFeed,
    onRequestReset,
    RequestError,
    type LoadMode,
} from "../lib/requests"
import { canPreload, Changes, knownChanges } from "../lib/changes"
export { api } from "../lib/requests"
import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import { persist } from "zustand/middleware"
import { initialChart, defaultChart, pagePath, routeLogin, type StarChart } from "../lib/links"
import type { Preference } from "../i18n"
import {
    keyFor,
    matchesSelection,
    rangeDefaults,
    type RangeOptions,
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
    recent?: string[]
    descriptions: boolean
    labels: boolean
    login: string
}

interface UI extends Settings {
    issueRefresh: number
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
    loadingSubject?: string
    error: string
    retryAt?: number
    failedSubject?: string
    selected: PR | null
    issueTarget?: Pick<Issue, "repo" | "number">
    selectedIssue?: Issue
    set: (x: Partial<UI>) => void
    reset: () => void
    load: (name: string, mode?: LoadMode) => Promise<void>
}

let active: { path: string; controller: AbortController; result: Promise<void> } | undefined
export function cancelNavigation() {
    if (!active) return
    active.controller.abort()
    active = undefined
    useUI.setState({ busy: false, loadingSubject: undefined })
}
export const useUI = create<UI>()(
    persist(
        (set, get) => ({
            ...defaults,
            issueRefresh: 0,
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
            descriptions: true,
            labels: true,
            feed: null,
            busy: false,
            error: "",
            selected: null,
            set,
            reset: () => set(defaults),
            load: (name, mode = "cache") => {
                const target = parseTarget(name)
                if (!target) {
                    cancelNavigation()
                    set({ error: "请输入用户名或 owner/repo" })
                    return Promise.resolve()
                }
                const login = target.name
                const prev = get()
                const path = feedPath(login, mode, prev.feed)
                if (active?.path === path) return active.result
                active?.controller.abort()
                const controller = new AbortController()
                const cached = mode === "cache" ? cachedFeed(login) : undefined
                const request = cached ? Promise.resolve(cached) : api<Feed>(path, controller.signal)
                if (prev.login.toLowerCase() !== login.toLowerCase()) details.cancel()
                set({
                    busy: !cached,
                    loadingSubject: cached ? undefined : login,
                    error: "",
                    retryAt: undefined,
                    failedSubject: undefined,
                })
                const result = request
                    .then((feed) => {
                        if (controller.signal.aborted) return
                        const user = feed.user.login
                        if (!cached) rememberFeed(feed)
                        setCurrentChanges(feed)
                        const change = prev.login !== user
                        if (
                            prev.feed &&
                            change &&
                            routeLogin(new URL(location.href))?.toLowerCase() !== user.toLowerCase()
                        )
                            history.pushState(null, "", pagePath(user))
                        const { selected, recent } = get()
                        const restoring = mode === "cache" && prev.feed?.id ? undefined : prev.login
                        set({
                            feed,
                            recent: recentAfterVisit(recent, user, restoring),
                            login: user,
                            ...(change ? { issueTarget: undefined, selectedIssue: undefined } : {}),
                            busy: false,
                            loadingSubject: undefined,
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
                        if (
                            mode === "cache" &&
                            !feed.warning &&
                            !feed.retryAt &&
                            Date.now() - Date.parse(feed.at) > 900000
                        )
                            void get().load(user, "sync")
                    })
                    .catch((e: unknown) => {
                        if (!controller.signal.aborted)
                            set({
                                busy: false,
                                loadingSubject: undefined,
                                retryAt: e instanceof RequestError ? e.retryAt : undefined,
                                failedSubject: login,
                                error:
                                    e instanceof Error && !(e instanceof TypeError)
                                        ? e.message
                                        : "无法连接服务，请稍后重试",
                            })
                    })
                    .finally(() => {
                        if (active?.controller === controller) active = undefined
                    })
                active = { path, controller, result }
                return result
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

// Only subscribers to the current PR or a change-based sort repaint.
type Cache = {
    data: Record<string, Diff>
    pausedUntil: number
    loading: boolean
}
export const useDiff = create<Cache>(() => ({ data: {}, pausedUntil: 0, loading: false }))
const details = new Changes({
    read: (key) => useDiff.getState().data[key],
    write: (key, value) => useDiff.setState((s) => ({ data: { ...s.data, [key]: value } })),
    pause: (pausedUntil) => useDiff.setState({ pausedUntil }),
})

onRequestReset(() => {
    cancelNavigation()
    details.reset()
    useDiff.setState({ data: {}, loading: false })
})

export function setCurrentChanges(feed: Feed) {
    details.cancel()
    useDiff.setState({ data: knownChanges(feed), loading: false })
}

export function watchPreview(p: PR, feed: Feed, detail = false) {
    if (detail) {
        void details.detail(feed, p)
        return
    }
    if (!canPreload(p, feed)) return
    const key = keyFor(p)
    if (useDiff.getState().data[key]) return
    let visible = true
    const timer = window.setTimeout(() => {
        void details.enqueue(feed, [p], () => {
            const ui = useUI.getState()
            return (
                visible &&
                ui.feed === feed &&
                !ui.busy &&
                !ui.selected &&
                ui.tab === "flow" &&
                !document.hidden
            )
        })
    }, 180)
    return () => {
        visible = false
        window.clearTimeout(timer)
    }
}
let batch = 0
export function loadDetails(feed: Feed, items: PR[], current?: () => boolean) {
    const status = useDiff.getState()
    if ((status.loading && !current) || status.pausedUntil || !items.length) return
    const id = ++batch
    useDiff.setState({ loading: true })
    void details
        .enqueue(feed, items, () => id === batch && useUI.getState().feed === feed && (!current || current()))
        .finally(() => {
            if (id === batch && useUI.getState().feed === feed) useDiff.setState({ loading: false })
        })
}
