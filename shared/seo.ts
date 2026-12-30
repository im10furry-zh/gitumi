/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Feed, Issue, PR, RepoInfo } from "./api.ts"
import type { Locale } from "./locale.ts"
import { entryPath, targetPath, type Instance } from "./source.ts"

export const sections = ["flow", "stats", "stars", "timeline", "issues"] as const
export type Section = (typeof sections)[number]
type Entry = PR | Issue
type Link = { name: string; url: string; at?: string }
type Page = {
    origin: string
    instance: Instance
    login: string
    locale: Locale
    section: Section
    feed?: Feed
    selected?: Entry
    issues?: Issue[]
    repos?: RepoInfo[]
}

const text = {
    en: {
        flow: "Public PRs",
        stats: "Analytics",
        stars: "Star charts",
        timeline: "Timeline",
        open: "Open",
        merged: "Merged",
        closed: "Closed",
        og: "en_US",
    },
    "zh-CN": {
        flow: "公开 PR",
        stats: "统计分析",
        stars: "Star 图",
        timeline: "时间轴",
        open: "进行中",
        merged: "已合并",
        closed: "已关闭",
        og: "zh_CN",
    },
    "zh-TW": {
        flow: "公開 PR",
        stats: "統計分析",
        stars: "Star 圖",
        timeline: "時間軸",
        open: "進行中",
        merged: "已合併",
        closed: "已關閉",
        og: "zh_TW",
    },
    ja: {
        flow: "公開 PR",
        stats: "統計",
        stars: "スターグラフ",
        timeline: "タイムライン",
        open: "オープン",
        merged: "マージ済",
        closed: "クローズ",
        og: "ja_JP",
    },
}

const compact = (value: string) => value.replace(/\s+/g, " ").trim()

// Bound work on large Markdown documents and truncate by code point.
export function snippet(value: string) {
    return compact(
        value
            .slice(0, 4096)
            .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
            .replace(/(?:```|~~~)[\s\S]*?(?:```|~~~|$)/g, " ")
            .replace(/<(?:script|style)\b[^>]*>[\s\S]*?(?:<\/(?:script|style)>|$)/gi, " ")
            .replace(/<[^<>\n]+>/g, " ")
            .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, " ")
            .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1")
            .replace(/^\s*(?:#{1,6}\s+|[-+*>]\s+|\d+[.)]\s+)/gm, "")
            .replace(/[*`~]+/g, "")
            .replace(
                /&(?:nbsp|amp|quot|#39);/g,
                (s) => ({ "&amp;": "&", "&nbsp;": " ", "&quot;": '"', "&#39;": "'" })[s] ?? s,
            ),
    )
}

function shorten(value: string, limit: number) {
    const chars = Array.from(value)
    return chars.length <= limit
        ? value
        : chars
              .slice(0, limit - 1)
              .join("")
              .trimEnd() + "…"
}

function describe(page: Page, label: string, platform: string, noun: string) {
    const { login, feed, section, locale } = page
    const name = login.includes("/") ? login : "@" + login
    if (section === "issues") {
        const project = login.includes("/")
        return {
            en: project
                ? "Open and closed public issues in " + name + " on " + platform
                : "Public issues opened by " + name + " on " + platform,
            "zh-CN": name + " 的 " + platform + " 公开 Issues · 进行中与已关闭的议题",
            "zh-TW": name + " 的 " + platform + " 公開 Issues · 進行中與已關閉的議題",
            ja: name + " の " + platform + " 公開 Issues · オープンとクローズ済みの課題",
        }[locale]
    }
    if (section === "stars") {
        const stars = feed?.project?.stargazers_count
        return [login, platform, label, stars == null ? "" : stars + " Stars"].filter(Boolean).join(" · ")
    }
    const parts = [name, platform + " " + noun]
    if (section !== "flow") parts.push(label)
    if (!feed) return parts.join(" · ")
    const words = text[locale]
    const counts = { open: 0, closed: 0, merged: 0 }
    for (const p of feed.items) counts[p.state]++
    const n = feed.items.length
    const total = n + " " + noun + (locale === "en" && n !== 1 ? "s" : "")
    const loaded = {
        en: total + " loaded",
        "zh-CN": "已加载 " + total,
        "zh-TW": "已載入 " + total,
        ja: "取得済み " + total,
    }
    parts.push(
        feed.partial ? loaded[locale] : total,
        words.open + " " + counts.open,
        words.merged + " " + counts.merged,
        words.closed + " " + counts.closed,
    )
    const bio = feed.project?.description || feed.user.bio
    if (section === "flow" && bio) parts.push(snippet(bio))
    return parts.join(" · ")
}

const marker = (p: Entry, lab: boolean) => (lab && "merged" in p ? "!" : "#")
export const entryLabel = (p: Entry, lab: boolean) => p.repo + " " + marker(p, lab) + p.number
export function remoteEntry(instance: Instance, p: Entry) {
    const path =
        "merged" in p
            ? instance.id
                ? "/-/merge_requests/"
                : "/pull/"
            : instance.id
              ? "/-/issues/"
              : "/issues/"
    return instance.url + "/" + p.repo + path + p.number
}

function pageLinks(page: Page, repoURL: string): Link[] {
    const { instance, login, section, feed, selected } = page
    const lab = !!instance.id
    if (selected)
        return [
            { name: entryLabel(selected, lab), url: remoteEntry(instance, selected), at: selected.created },
        ]
    const items = feed?.items ?? []
    if (section === "stats") {
        const totals = new Map<string, number>()
        for (const p of items) {
            const name = feed?.project ? p.author : p.repo
            if (name) totals.set(name, (totals.get(name) ?? 0) + 1)
        }
        return [...totals]
            .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
            .slice(0, 50)
            .map(([name, n]) => ({
                name: name + " · " + n + (lab ? " MR" : " PR"),
                url: instance.url + "/" + name,
            }))
    }
    if (section === "stars") {
        const repos = feed?.project ? [feed.project] : page.repos
        if (!repos?.length) return [{ name: login, url: repoURL }]
        return repos.slice(0, 50).map((r) => ({
            name: r.full_name + " · " + r.stargazers_count + " Stars",
            url: instance.url + "/" + r.full_name,
        }))
    }
    if (section === "timeline") {
        const events: Link[] = []
        for (const p of items) {
            const name = entryLabel(p, lab) + " · " + compact(p.title)
            const url = entryPath(login, "pr", p, instance)
            events.push({ name, url, at: p.created })
            const end = p.merged || p.closed
            if (end) {
                const state = p.merged ? text[page.locale].merged : text[page.locale].closed
                events.push({ name: state + " · " + name, url, at: end })
            }
        }
        return events.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")).slice(0, 50)
    }
    const rows = section === "issues" ? (page.issues ?? []) : items
    return rows.slice(0, 50).map((p) => ({
        name: entryLabel(p, lab) + " · " + compact(p.title),
        url: entryPath(login, section === "issues" ? "issues" : "pr", p, instance),
        at: p.created,
    }))
}

// The Worker and React use the same metadata on a direct visit and on navigation.
export function pageMetadata(page: Page) {
    const { origin, instance, login, locale, section, feed, selected } = page
    const lab = !!instance.id
    const project = login.includes("/")
    const platform = lab ? "GitLab" : "GitHub"
    const noun = lab ? "MR" : "PR"
    const labels = { ...text[locale], flow: text[locale].flow.replace("PR", noun), issues: "Issues" }
    const home = targetPath(login, instance)
    const nav = sections.map((key) => ({ name: labels[key], url: home + (key === "flow" ? "" : "/" + key) }))
    const path = selected
        ? entryPath(login, "merged" in selected ? "pr" : "issues", selected, instance)
        : home + (section === "flow" ? "" : "/" + section)
    const url = origin + path
    const api = origin + (lab ? "/s/" + instance.id : "") + "/api/"
    const image = api + "avatar/" + encodeURIComponent(lab ? login : login.split("/")[0])
    const alternate = api + "rss/" + encodeURIComponent(login) + (section === "issues" ? "?type=issues" : "")
    const rssTitle = login + " · " + platform + " " + (section === "issues" ? "Issues" : noun)
    const heading = selected
        ? shorten(compact(selected.title), 110) + " · " + entryLabel(selected, lab)
        : login + (section === "flow" ? "" : " · " + labels[section])
    const title = heading + " · Gitumi"
    const author = selected?.author || login
    const description = shorten(
        selected
            ? [
                  entryLabel(selected, lab),
                  "@" + author,
                  snippet(selected.body) || snippet(selected.title),
              ].join(" · ")
            : describe(page, labels[section], platform, noun),
        160,
    )
    const repoURL = instance.url + "/" + login
    const links = pageLinks(page, repoURL)
    const type = selected ? "WebPage" : section === "flow" && !project ? "ProfilePage" : "CollectionPage"
    const entity = selected
        ? {
              "@type": "CreativeWork",
              name: selected.title,
              url: remoteEntry(instance, selected),
              author: { "@type": "Person", name: author, url: instance.url + "/" + author },
              dateCreated: selected.created,
              dateModified: selected.updated,
          }
        : section === "flow"
          ? {
                "@type": project ? "SoftwareSourceCode" : "Person",
                name: login,
                url: repoURL,
                image,
                ...(project
                    ? {
                          codeRepository: repoURL,
                          description: shorten(snippet(feed?.project?.description ?? ""), 160),
                      }
                    : {}),
            }
          : {
                "@type": "ItemList",
                itemListElement: links.map((link, index) => ({
                    "@type": "ListItem",
                    position: index + 1,
                    name: link.name,
                    url: link.url.startsWith("/") ? origin + link.url : link.url,
                })),
            }
    const schema = {
        "@context": "https://schema.org",
        "@type": type,
        name: title,
        description,
        url,
        inLanguage: locale,
        isPartOf: { "@type": "WebSite", name: "Gitumi", url: origin + "/" },
        mainEntity: entity,
    }
    const tags = {
        description,
        "og:type": "website",
        "og:site_name": "Gitumi",
        "og:locale": labels.og,
        "og:title": title,
        "og:description": description,
        "og:url": url,
        "og:image": image,
        "og:image:alt": login,
        "twitter:card": "summary",
        "twitter:title": title,
        "twitter:description": description,
        "twitter:image": image,
        "twitter:image:alt": login,
    }
    return { heading, title, description, url, alternate, rssTitle, tags, schema, nav, links, repoURL }
}
