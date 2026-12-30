/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { parseTarget, source } from "../lib/source"
import { pageMetadata } from "../../../shared/seo.ts"
import type { Issue, Feed, RepoInfo } from "../../../shared/api"
import { useEffect } from "react"
import { defaultChart, issuePath, routeFor, routeLogin } from "../lib/links"
import { cancelNavigation, useUI, setCurrentChanges } from "./store"
import { cachedFeed, rememberFeed } from "../lib/requests"
import { useLocale } from "./preferences"
import { readInitialIssue } from "../features/issues/model"

const initialPath = location.pathname
const initiallyExcluded = !!document.querySelector('meta[name="robots"][content*="noindex"]')
const canonicalOrigin = new URL(
    document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ||
        document.querySelector<HTMLMetaElement>('meta[property="og:url"]')?.content ||
        location.origin,
).origin

// A direct link to Issues should not spend a second search on unrelated PRs.
// ID zero denotes an identity-only view. It is never stored as a snapshot.
export function prepareIssuePage() {
    const url = new URL(location.href)
    const login = routeLogin(url)
    const route = routeFor(url)
    if (!login || route.tab !== "issues" || !parseTarget(login)) return
    cancelNavigation()
    const ui = useUI.getState()
    const same = ui.login.toLowerCase() === login.toLowerCase()
    const feed: Feed = (same ? ui.feed : null) ??
        cachedFeed(login) ?? {
            id: 0,
            user: { login, name: "", bio: "" },
            items: [],
            changes: {},
            total: 0,
            partial: false,
            at: new Date().toISOString(),
        }
    if (!same) ui.reset()
    if (ui.feed !== feed) setCurrentChanges(feed)
    useUI.setState({
        login,
        feed,
        tab: "issues",
        issueTarget: route.issue,
        selectedIssue: readInitialIssue(login, route.issue),
        error: "",
        retryAt: undefined,
        selected: null,
        failedSubject: undefined,
        recent: [login, ...ui.recent.filter((n) => n.toLowerCase() !== login.toLowerCase())].slice(0, 6),
        ...(!same || !ui.feed ? { chart: defaultChart(login), contributions: "auto", syncView: false } : {}),
    })
}

// Reuse the public snapshot received with the HTML on the first paint.
export function bootFeed() {
    const node = document.getElementById("initial-feed")
    if (!node?.textContent) {
        prepareIssuePage()
        return
    }
    node.remove()
    const url = new URL(location.href)
    const saved = useUI.getState()
    const login = routeLogin(url) || saved.login
    let feed: Feed
    try {
        feed = JSON.parse(node.textContent)
    } catch {
        return
    }
    if (!feed?.user?.login || feed.user.login.toLowerCase() !== login.toLowerCase()) return prepareIssuePage()
    const name = feed.user.login
    const route = routeFor(url)
    const matches =
        route.tab === "flow" && route.number
            ? feed.items.filter(
                  (p) =>
                      p.number === route.number &&
                      (!route.repo || p.repo.toLowerCase() === route.repo.toLowerCase()),
              )
            : []
    rememberFeed(feed)
    setCurrentChanges(feed)
    useUI.setState({
        login: name,
        feed,
        tab: route.tab,
        selected: matches.length === 1 ? matches[0] : null,
        issueTarget: route.tab === "issues" ? route.issue : undefined,
        selectedIssue: route.tab === "issues" ? readInitialIssue(name, route.issue) : undefined,
        syncView: route.tab === "timeline" && !!route.sync,
        contributions: route.tab === "stats" ? (route.contributions ?? "auto") : "auto",
        chart: route.tab === "stars" ? route.chart : defaultChart(name),
        recent: [name, ...saved.recent.filter((x) => x !== name)].slice(0, 6),
    })
}

function meta(prop: string, value: string) {
    const attr = prop.startsWith("og:") ? "property" : "name"
    const tag =
        document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${prop}"]`) ??
        document.createElement("meta")
    tag.setAttribute(attr, prop)
    tag.content = value
    if (!tag.isConnected) document.head.append(tag)
}

function link(rel: string, href: string, type?: string) {
    const tag =
        document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`) ?? document.createElement("link")
    tag.href = href
    tag.rel = rel
    if (type) tag.type = type
    if (!tag.isConnected) document.head.append(tag)
    return tag
}

export function useMetadata(feed: Feed, issues: Issue[], repos?: RepoInfo[]) {
    const section = useUI((s) => s.tab)
    const pull = useUI((s) => s.selected)
    const issue = useUI((s) => s.selectedIssue)
    const target = useUI((s) => s.issueTarget)
    const { locale } = useLocale()
    useEffect(() => {
        const login = feed.user.login
        const selected = section === "issues" ? (target ? issue : undefined) : pull
        // A missing entry must not inherit the previous page's canonical URL.
        if (initiallyExcluded && location.pathname === initialPath && !selected && (!issues.length || target))
            return
        if (section === "issues" && target && !issue) {
            const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')
            const path = canonicalOrigin + issuePath(login, target)
            if (canonical?.href === path) return
            const title = target.repo + " #" + target.number + " · Gitumi"
            document.title = title
            for (const name of ["og:title", "twitter:title"]) meta(name, title)
            meta("og:url", path)
            for (const name of ["description", "og:description", "twitter:description"]) meta(name, "")
            canonical?.remove()
            document.getElementById("structured-data")?.remove()
            meta("robots", "noindex,follow")
            return
        }
        const data = pageMetadata({
            origin: canonicalOrigin,
            instance: source,
            login,
            locale,
            section,
            feed,
            selected: selected ?? undefined,
            issues: section === "issues" ? issues : undefined,
            repos: section === "stars" ? repos : undefined,
        })
        document.title = data.title
        document.querySelector('meta[name="robots"][content*="noindex"]')?.remove()
        link("canonical", data.url)
        link("alternate", data.alternate, "application/rss+xml").title = data.rssTitle
        for (const [name, value] of Object.entries(data.tags)) meta(name, value)
        const tag = document.getElementById("structured-data") || document.createElement("script")
        tag.id = "structured-data"
        tag.setAttribute("type", "application/ld+json")
        tag.textContent = JSON.stringify(data.schema).replaceAll("<", "\\u003c")
        if (!tag.isConnected) document.head.append(tag)
    }, [feed, pull, issue, target, issues, repos, section, locale])
}
