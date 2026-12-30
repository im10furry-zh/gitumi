/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { cachedIssues, issues, publicIssue } from "../../shared/data/issues.ts"
import type { Catalog, Feed, PR, Issue, IssuePage } from "../../shared/api.ts"
import { targetPath, validProject } from "../../shared/source.ts"
import { headerLocale } from "../../shared/locale.ts"
import { pageMetadata, remoteEntry, entryLabel, sections, type Section } from "../../shared/seo.ts"
import { ApiError, instances, type Platform } from "./platform.ts"
import type { Edge } from "./cache.ts"
import { oauthClient } from "./oauth.ts"
import { publicOrigin } from "./discovery.ts"

const esc = (v: string) =>
    v.replace(
        /[&<>"']/g,
        (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
    )
const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c")
export async function rss(api: Platform, name: string, repo: string | null, edge: Edge, issueFeed = false) {
    if (repo && !validProject(repo, api.lab)) throw new ApiError("仓库名称无效", 400)
    const read = async () => {
        if (issueFeed) {
            await api.store.initialize()
            const page = await issues(api, name, new URLSearchParams())
            return [...page.items].sort((a, b) => b.updated.localeCompare(a.updated))
        }
        const snapshot = await edge.load(name)
        const data = Date.now() - Date.parse(snapshot.at) > 900000 ? await edge.load(name, true) : snapshot
        return data.items
    }
    const items = await read()
    const title =
        name +
        " · " +
        (issueFeed ? "Issues" : api.lab ? "Merge Requests" : "Pull Requests") +
        (repo ? " · " + repo : "")
    const entries = items
        .filter((p) => !repo || p.repo.toLowerCase() === repo.toLowerCase())
        .slice(0, 50)
        .map((p) => {
            const url = esc(remoteEntry(api.source, p))
            const subject =
                "[" +
                p.state +
                "] " +
                entryLabel(p, api.lab) +
                " · " +
                p.title +
                (p.author ? " · @" + p.author : "")
            return `<item><title>${esc(subject)}</title><link>${url}</link><guid>${url}</guid><pubDate>${new Date(p.updated).toUTCString()}</pubDate><description>${esc(esc(p.body))}</description></item>`
        })
    const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${esc(title)}</title><link>${esc(api.source.url + "/" + name)}</link><description>${esc(title)}</description>${entries.join("")}</channel></rss>`
    // XML 1.0 disallows control characters except tab, LF, and CR.
    // oxlint-disable-next-line no-control-regex
    return new Response(xml.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ""), {
        headers: {
            "Content-Type": "application/rss+xml; charset=utf-8",
            "Cache-Control": "public,max-age=300",
        },
    })
}

type Route = { name: string; section: Section; detail?: { repo: string; number: number } }
function parseRoute(api: Platform, url: URL, parts: string[]): Route | null {
    if (!parts.length) {
        const name = url.searchParams.get("user") || ""
        return api.valid(name) ? { name, section: "flow" } : null
    }
    const project = parts[0] === "r"
    if (!project && parts[0] !== "u") return null
    if (!parts[1] || parts[1].includes("/") || (project && !parts[2])) return null
    const name = project ? parts.slice(1, 3).join("/") : parts[1]
    if (!name || !api.valid(name) || project !== name.includes("/")) return null
    const tail = parts.slice(project ? 3 : 2)
    if (!tail.length) return { name, section: "flow" }
    const [tab] = tail
    if (tail.length === 1) {
        const section = sections.find((key) => key === tab && key !== "flow")
        return section ? { name, section } : null
    }
    if ((tab !== "pr" && tab !== "issues") || tail.length !== (project ? 2 : 4)) return null
    const repo = project ? name : tail.slice(1, 3).join("/")
    if (!project && tail[1].includes("/")) return null
    const number = tail.at(-1)!
    if (!validProject(repo, api.lab) || !/^[1-9]\d{0,9}$/.test(number) || Number(number) > 2147483647)
        return null
    return { name, section: tab === "pr" ? "flow" : "issues", detail: { repo, number: Number(number) } }
}

function initialData(key: string, value: unknown, limit: number) {
    if (!value) return ""
    const payload = json(value)
    const type = key === "structured-data" ? "application/ld+json" : "application/json"
    return payload.length <= limit ? `<script id="${key}" type="${type}">${payload}</script>` : ""
}

export async function page(api: Platform, req: Request, url: URL, parts: string[], edge: Edge) {
    if (!parts.length && !url.searchParams.get("user"))
        return Response.redirect(url.origin + targetPath(api.fallback(), api.source), 302)
    const route = parseRoute(api, url, parts)
    if (!route) return new Response("Not Found", { status: 404 })
    const { name, section, detail } = route
    const locale = headerLocale(req.headers.get("Accept-Language"))
    const shell = api.env.ASSETS.fetch(new URL("/index.html", url))
    let feed: Feed | undefined,
        issuesPage: IssuePage | undefined,
        selected: PR | Issue | undefined,
        catalog: Catalog | undefined
    let status = 200,
        retryAt: number | undefined
    try {
        if (section === "issues") {
            await api.store.initialize()
            const [snapshot, first] = await Promise.all([api.store.snapshot(name), cachedIssues(api, name)])
            feed = snapshot ?? undefined
            issuesPage = first
            if (detail) selected = await publicIssue(api, name, detail.repo, detail.number, first)
        } else {
            feed = await edge.load(name)
            if (detail) {
                selected = feed.items.find(
                    (p) => p.number === detail.number && p.repo.toLowerCase() === detail.repo.toLowerCase(),
                )
                if (!selected) status = 404
            } else if (section === "stars" && !feed.project)
                catalog = await api.store.get<Catalog>("catalog:" + name)
        }
    } catch (e) {
        status = e instanceof ApiError ? e.status : 503
        retryAt = e instanceof ApiError ? e.retryAt : undefined
    }
    const html = await shell
    if (!html.ok) throw new ApiError("Missing web assets", 503)
    const login = feed?.user.login || name
    const meta = pageMetadata({
        origin: publicOrigin(api, url),
        instance: api.source,
        login,
        locale,
        section,
        feed,
        selected,
        issues: issuesPage?.items,
        repos: catalog?.repos,
    })
    const excluded = status !== 200 || (section === "issues" && !feed && !issuesPage && !selected)
    const title = status === 200 ? meta.title : login + " · " + status + " · Gitumi"
    const clientId = api.lab ? "" : oauthClient(api.env, url)
    const head = [
        !api.env.GITUMI_THEME ? '<meta name="gitumi-theme" content="none">' : "",
        clientId ? `<meta name="gitumi-oauth" content="${esc(clientId)}">` : "",
        "<title>" + esc(title) + "</title>",
        excluded
            ? '<meta name="robots" content="noindex,follow">'
            : `<link rel="canonical" href="${esc(meta.url)}">`,
        `<link rel="alternate" type="application/rss+xml" href="${esc(meta.alternate)}" title="${esc(meta.rssTitle)}">`,
        ...Object.entries(meta.tags)
            .filter(([name]) => status === 200 || name === "og:site_name")
            .map(
                ([name, value]) =>
                    `<meta ${name.startsWith("og:") ? "property" : "name"}="${name}" content="${esc(value)}">`,
            ),
        `<script id="instances" type="application/json">${json(instances(api.env))}</script>`,
        excluded ? "" : initialData("structured-data", meta.schema, 256000),
    ].join("\n")
    const nav = meta.nav.map((n) => `<a href="${esc(n.url)}">${esc(n.name)}</a>`).join(" ")
    const links = meta.links
        .map((link) => {
            const date = link.at
                ? `<time datetime="${esc(link.at)}">${esc(link.at.slice(0, 10))}</time> `
                : ""
            return `<li>${date}<a href="${esc(link.url)}">${esc(link.name)}</a></li>`
        })
        .join("")
    const content = selected ? `<pre>${esc(selected.body)}</pre>` : ""
    const heading = status === 200 ? meta.heading : login + " · " + status
    const body = [
        `<div id="root"><div class="app"><main class="wrap server-page"><h1>${esc(heading)}</h1>`,
        status === 200 ? `<p>${esc(meta.description)}</p>` : "",
        `<nav>${nav}</nav>${content}<ul>${links}</ul>`,
        `<a href="${esc(meta.repoURL)}">${esc(login)}</a> · <a href="${esc(meta.alternate)}">RSS</a></main></div></div>`,
        initialData("initial-feed", feed, 380000),
        section === "issues" ? initialData("initial-issue", selected, 100000) : "",
    ].join("")
    // Use function replacements so '$' sequences in user content are literal.
    const filled = (await html.text())
        .replace('<html lang="zh-CN">', `<html lang="${locale}">`)
        .replace(/<title>(?:Gitumi)?<\/title>/, () => head)
        .replace('<div id="root"></div>', () => body)
    const headers = new Headers({
        "Content-Type": "text/html; charset=utf-8",
        Vary: "Accept-Language",
        "X-Gitumi-Cache": edge.status,
        "Cache-Control": status === 200 ? "no-cache" : "no-store",
    })
    if (excluded) headers.set("X-Robots-Tag", "noindex, follow")
    if (retryAt) headers.set("Retry-After", String(Math.max(1, retryAt - Math.floor(Date.now() / 1000))))
    return new Response(filled, { status, headers })
}
