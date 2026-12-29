/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { parseTarget, apiURL, avatarURL, gitlab, platform, remote, noun, sign } from "../lib/source"
import { useEffect } from "react"
import { defaultChart, pagePath, prPath, routeFor, routeLogin } from "../lib/links"
import { summary, urlFor, type Feed } from "../lib/model"
import { cancelNavigation, useUI, setCurrentChanges } from "./store"
import { cachedFeed, rememberFeed } from "../lib/requests"
import { useLocale } from "./preferences"

const canonicalOrigin = new URL(
    document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href || location.origin,
).origin

// A direct link to Issues should not spend a second search on unrelated PRs.
// ID zero denotes an identity-only view. It is never stored as a snapshot.
export function prepareIssuePage() {
    const url = new URL(location.href)
    const login = routeLogin(url)
    if (!login || routeFor(url).tab !== "issues" || !parseTarget(login)) return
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
    rememberFeed(feed)
    setCurrentChanges(feed)
    useUI.setState({
        login: name,
        feed,
        tab: route.tab,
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

export function useMetadata() {
    const feed = useUI((s) => s.feed)
    const tab = useUI((s) => s.tab)
    const p = useUI((s) => s.selected)
    const { t } = useLocale()
    useEffect(() => {
        if (!feed) return
        const login = feed.user.login
        const pageName = t(
            { flow: "公开 PR", stats: "统计分析", stars: "Star 图", timeline: "时间轴", issues: "Issues" }[
                tab
            ],
        )
        const title = p
            ? `${p.title} · ${p.repo} ${sign}${p.number}`
            : `${login} · ${platform} ${tab === "timeline" ? noun + " " : ""}${pageName}`
        const url = canonicalOrigin + (p ? prPath(login, p) : pagePath(login, tab))
        const project = !!feed.project || login.includes("/")
        const image = canonicalOrigin + avatarURL(gitlab ? login : login.split("/")[0])
        const stats = summary(feed.items)
        const description = p
            ? `@${p.author || login} · ${p.repo}${sign}${p.number} · ${p.title}`
            : tab === "issues"
              ? `${login} · ${platform} Issues`
              : `${feed.project ? "" : "@"}${login} · ${pageName} · ${stats.all} ${noun} · ${t("进行中")} ${stats.open} · ${t("已合并")} ${stats.merged} · ${t("已关闭")} ${stats.closed}`
        document.title = title
        link("canonical", url)
        link(
            "alternate",
            canonicalOrigin +
                apiURL("rss/" + encodeURIComponent(login)) +
                (tab === "issues" ? "?type=issues" : ""),
            "application/rss+xml",
        ).title = login + " · " + platform + " " + (tab === "issues" ? "Issues" : noun)
        meta("description", description)
        meta("og:url", url)
        meta("og:image:alt", login)
        for (const ns of ["og", "twitter"]) {
            meta(ns + ":title", title)
            meta(ns + ":description", description)
            meta(ns + ":image", image)
        }
        const person = {
            "@type": project ? "SoftwareSourceCode" : "Person",
            name: login,
            url: remote(login),
            ...(feed.project ? { codeRepository: remote(login), description: feed.project.description } : {}),
            image,
        }
        const type = p ? "WebPage" : tab === "flow" && !feed.project ? "ProfilePage" : "CollectionPage"
        const repos = tab === "stats" && !feed.project
        const entries =
            tab === "issues"
                ? [{ name: login + " · Issues", url }]
                : tab === "stars"
                  ? [{ name: login, url: person.url + (feed.project || gitlab ? "" : "?tab=repositories") }]
                  : repos
                    ? stats.repos.map(([name]) => ({ name, url: remote(name) }))
                    : feed.items
                          .slice(0, 50)
                          .map((item) => ({ name: item.title, url: canonicalOrigin + prPath(login, item) }))
        const entity = p
            ? {
                  "@type": "CreativeWork",
                  name: p.title,
                  url: urlFor(p),
                  author: p.author ? { "@type": "Person", name: p.author, url: remote(p.author) } : person,
                  dateCreated: p.created,
                  dateModified: p.updated,
              }
            : tab === "flow"
              ? person
              : {
                    "@type": "ItemList",
                    itemListElement: entries.map((item, i) => ({
                        "@type": "ListItem",
                        position: i + 1,
                        ...item,
                    })),
                }
        const tag = document.getElementById("structured-data") || document.createElement("script")
        tag.id = "structured-data"
        tag.setAttribute("type", "application/ld+json")
        tag.textContent = JSON.stringify({
            "@context": "https://schema.org",
            "@type": type,
            name: title,
            url,
            description,
            mainEntity: entity,
        }).replaceAll("<", "\\u003c")
        if (!tag.isConnected) document.head.append(tag)
    }, [feed, p, t, tab])
}
