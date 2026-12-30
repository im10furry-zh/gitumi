/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { switchView, switchArtwork } from "../lib/motion"
import { useEffect } from "react"
import {
    issuePath,
    pagePath,
    prPath,
    routeFor,
    routeLogin,
    shareUrl,
    starHash,
    type StarChart,
} from "../lib/links"
import { excludeBots, type PR, type Tab } from "../lib/model"
import { useUI } from "./store"
import { prepareIssuePage } from "./seo"

function applyHash() {
    const ui = useUI.getState()
    if (!ui.feed) return
    if (location.hash === "#history")
        history.replaceState(null, "", pagePath(ui.login, "timeline") + "?view=sync")
    const route = routeFor(new URL(location.href))
    if (route.tab === "issues") {
        const target = route.issue
        if (target && location.hash.startsWith("#issue/"))
            history.replaceState(history.state, "", issuePath(ui.login, target))
        if (ui.tab === "issues" && !ui.selected) {
            // Returning to the list must preserve its scroll offset and filters.
            if (target?.repo !== ui.issueTarget?.repo || target?.number !== ui.issueTarget?.number)
                ui.set({ issueTarget: target, selectedIssue: undefined })
            return
        }
    }
    const update = {
        tab: route.tab,
        selected: null,
        issueTarget: route.tab === "issues" ? route.issue : undefined,
        selectedIssue: undefined,
        error: "",
        ...(route.tab === "timeline" ? { syncView: !!route.sync } : {}),
    }
    if (route.tab === "stats") {
        if (route.contributions && location.hash)
            history.replaceState(null, "", pagePath(ui.login, "stats") + "?scope=" + route.contributions)
        ui.set({
            ...update,
            contributions: route.contributions ?? "auto",
            ...(ui.feed.project && new URL(location.href).searchParams.get("bots") === "hide"
                ? { repo: excludeBots }
                : {}),
        })
    } else if (route.tab === "stars") {
        ui.set({ ...update, chart: route.chart })
    } else if (route.tab === "flow" && route.number) {
        const matches = ui.feed.items.filter(
            (p) =>
                p.number === route.number &&
                (!route.repo || p.repo.toLowerCase() === route.repo.toLowerCase()),
        )
        if (matches.length === 1) {
            ui.set({ ...update, selected: matches[0] })
            return
        }
        ui.reset()
        ui.set({
            ...update,
            query: (route.repo ?? "") + "#" + route.number,
            error: matches.length
                ? "多个仓库有此编号，请选择要查看的 PR"
                : "当前账号已加载的公开 PR 中没有这个编号",
        })
    } else if (route.tab === "flow" && route.query) {
        ui.reset()
        ui.set({ ...update, query: route.query })
    } else if (route.tab === "flow" && route.card) {
        ui.set({ ...update, card: route.card, layout: "grid" })
    } else {
        ui.set(update)
    }
    if (
        history.state?.feedScroll != null &&
        (route.tab === "flow" || route.tab === "timeline" || route.tab === "stats")
    ) {
        const top = history.state.feedScroll
        window.requestAnimationFrame(() => window.scrollTo(0, top))
    } else window.scrollTo(0, 0)
}

export function useRoutes() {
    const login = useUI((s) => s.feed?.user.login)
    useEffect(() => {
        if (!login) return
        applyHash()
        let frame = 0
        function changed() {
            cancelAnimationFrame(frame)
            frame = requestAnimationFrame(() => {
                const url = new URL(location.href)
                const user = routeLogin(url)
                const ui = useUI.getState()
                if (user && user.toLowerCase() !== ui.login.toLowerCase()) {
                    if (routeFor(url).tab === "issues") prepareIssuePage()
                    else void ui.load(user)
                    return
                }
                const before = ui.tab,
                    after = routeFor(url).tab
                if (before === after || ui.selected) applyHash()
                else switchView(applyHash, transitionFor(before, after))
            })
        }
        window.addEventListener("hashchange", changed)
        window.addEventListener("popstate", changed)
        return () => {
            window.removeEventListener("hashchange", changed)
            window.removeEventListener("popstate", changed)
            cancelAnimationFrame(frame)
        }
    }, [login])
}

function transitionFor(a: Tab, b: Tab) {
    return a === "issues" || b === "issues" || a === "stars" || b === "stars" ? "page" : "dashboard"
}

export function openIssues(path: string) {
    const url = new URL(path, location.origin)
    const ui = useUI.getState()
    if (ui.tab === "issues" && routeLogin(url)?.toLowerCase() === ui.login.toLowerCase()) {
        if (url.href === location.href) return
        history.pushState({ fromIssueList: !ui.issueTarget }, "", path)
        applyHash()
        return
    }
    history.pushState(null, "", path)
    switchView(() => {
        prepareIssuePage()
        window.scrollTo(0, 0)
    }, "page")
}

export function navigate(tab: Tab) {
    const ui = useUI.getState()
    if (ui.tab === tab) return
    const path =
        pagePath(ui.login, tab) +
        (tab === "stars" && ui.chart.repos.length
            ? starHash(ui.chart)
            : tab === "timeline" && ui.syncView
              ? "?view=sync"
              : tab === "stats" && ui.contributions !== "auto"
                ? "?scope=" + ui.contributions
                : "")
    history.pushState(null, "", path)
    switchView(
        () => {
            ui.set({ tab, selected: null, issueTarget: undefined, selectedIssue: undefined, error: "" })
            window.scrollTo(0, 0)
        },
        transitionFor(ui.tab, tab),
    )
}

export function setChart(chart: StarChart) {
    const ui = useUI.getState()
    history.replaceState(null, "", shareUrl(ui.login, starHash(chart)))
    switchArtwork(() => ui.set({ chart }))
}
export function selectTimeline(syncView: boolean) {
    const ui = useUI.getState()
    if (ui.syncView === syncView) return
    history.pushState(null, "", pagePath(ui.login, "timeline") + (syncView ? "?view=sync" : ""))
    switchView(() => ui.set({ syncView }), "dashboard")
}

export function openPull(p: PR) {
    const ui = useUI.getState()
    history.replaceState({ ...history.state, feedScroll: window.scrollY }, "")
    history.pushState({ fromFeed: true }, "", prPath(ui.login, p))
    ui.set({ selected: p })
}

export function closePull() {
    const ui = useUI.getState()
    ui.set({ selected: null })
    if (history.state?.fromFeed) history.back()
    else history.replaceState(null, "", pagePath(ui.login, ui.tab))
}
