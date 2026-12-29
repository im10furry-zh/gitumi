/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { issues } from "../../shared/data/issues.ts"
import type { Catalog, Feed, PR } from "../../shared/api.ts"
import { targetPath, validProject } from "../../shared/source.ts"
import { ApiError, instances, type Platform } from "./platform.ts"
import type { Edge } from "./cache.ts"
import { oauthClient } from "./oauth.ts"

const esc = (v: string) =>
    v.replace(
        /[&<>"']/g,
        (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
    )
const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c")
function link(api: Platform, p: PR) {
    return api.source.url + "/" + p.repo + (api.lab ? "/-/merge_requests/" : "/pull/") + p.number
}
function local(api: Platform, name: string, p: PR) {
    const [org, ...tail] = p.repo.split("/")
    return (
        targetPath(name, api.source) +
        "/pr/" +
        (name.includes("/") ? "" : org + "/" + encodeURIComponent(tail.join("/")) + "/") +
        p.number
    )
}
const label = (api: Platform, p: PR) => p.repo + " " + (api.lab ? "!" : "#") + p.number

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
            const url = esc(
                "merged" in p
                    ? link(api, p)
                    : api.source.url + "/" + p.repo + (api.lab ? "/-/issues/" : "/issues/") + p.number,
            )
            const subject =
                "[" +
                p.state +
                "] " +
                ("merged" in p ? label(api, p) : p.repo + " #" + p.number) +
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

export async function sitemap(api: Platform, url: URL) {
    const name = api.fallback(),
        base = targetPath(name, api.source)
    const data = await api.store.snapshot(name)
    const pages = ["", "/stats", "/timeline", "/stars", "/issues"].map((path) => base + path)
    if (data) pages.push(...data.items.map((p) => local(api, name, p)))
    return new Response(
        `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages.map((path) => "<url><loc>" + esc(url.origin + path) + "</loc></url>").join("")}</urlset>`,
        { headers: { "Content-Type": "application/xml; charset=utf-8" } },
    )
}

const titles = {
    en: ["Public PRs", "Analytics", "Star charts", "Timeline"],
    "zh-CN": ["公开 PR", "统计分析", "Star 图", "时间轴"],
    "zh-TW": ["公開 PR", "統計分析", "Star 圖", "時間軸"],
    ja: ["公開 PR", "統計", "スターグラフ", "タイムライン"],
}
const tabs = ["", "stats", "stars", "timeline", "issues"]
export async function page(api: Platform, req: Request, url: URL, parts: string[], edge: Edge) {
    const root = parts.length === 0
    const project = parts[0] === "r"
    if (!root && !project && parts[0] !== "u") return new Response("Not Found", { status: 404 })
    if (root && !url.searchParams.get("user"))
        return Response.redirect(url.origin + targetPath(api.fallback(), api.source), 302)
    const name = root ? url.searchParams.get("user")! : project ? parts.slice(1, 3).join("/") : parts[1]
    if (!name || !api.valid(name) || (!root && project !== name.includes("/")))
        return new Response("Not Found", { status: 404 })
    const tail = parts.slice(project ? 3 : 2),
        tab = tail[0] ?? ""
    if (tab === "pr" ? tail.length !== (project ? 2 : 4) : !tabs.includes(tab) || tail.length > 1)
        return new Response("Not Found", { status: 404 })
    const pref = req.headers.get("Accept-Language")?.toLowerCase().split(",")[0] ?? "en"
    const locale = /^zh-(tw|hk|hant)/.test(pref)
        ? "zh-TW"
        : pref.startsWith("zh")
          ? "zh-CN"
          : pref.startsWith("ja")
            ? "ja"
            : "en"
    const labels = titles[locale].map((t) => (api.lab ? t.replace("PR", "MR") : t))
    labels.push("Issues")
    const home = targetPath(name, api.source)
    const platform = api.lab ? "GitLab" : "GitHub"
    const shell = api.env.ASSETS.fetch(new URL("/index.html", url))
    let data: Feed | undefined,
        status = 200
    try {
        if (tab === "issues") {
            await api.store.initialize()
            data = (await api.store.snapshot(name)) ?? undefined
        } else data = await edge.load(name)
    } catch (e) {
        status = e instanceof ApiError ? e.status : 503
    }
    const html = await shell
    if (!html.ok) throw new ApiError("Missing web assets", 503)
    const items = data?.items ?? []
    const selected =
        tab === "pr"
            ? items.find(
                  (p) =>
                      p.number === Number(tail.at(-1)) &&
                      (project || p.repo.toLowerCase() === tail.slice(1, 3).join("/").toLowerCase()),
              )
            : undefined
    if (tab === "pr" && data && !selected) status = 404
    const title = selected
        ? selected.title + " · " + label(api, selected)
        : name + " · " + platform + " " + (labels[tabs.indexOf(tab)] ?? "404")
    const desc =
        tab === "issues"
            ? title
            : (selected?.body || data?.user.bio || title).replace(/\s+/g, " ").slice(0, 175)
    const canonical = url.origin + (selected ? local(api, name, selected) : home + (tab ? "/" + tab : ""))
    const image =
        url.origin + api.prefix + "/api/avatar/" + encodeURIComponent(api.lab ? name : name.split("/")[0])
    const alternate =
        url.origin +
        api.prefix +
        "/api/rss/" +
        encodeURIComponent(name) +
        (tab === "issues" ? "?type=issues" : "")
    const schema = {
        "@context": "https://schema.org",
        "@type": selected ? "WebPage" : tab || data?.project ? "CollectionPage" : "ProfilePage",
        name: title,
        description: desc,
        url: canonical,
        mainEntity: selected
            ? { "@type": "CreativeWork", name: selected.title, url: link(api, selected) }
            : {
                  "@type": data?.project ? "SoftwareSourceCode" : "Person",
                  name,
                  url: api.source.url + "/" + name,
              },
    }
    const clientId = api.lab ? "" : oauthClient(api.env, url)
    const head = [
        !api.env.GITUMI_THEME ? '<meta name="gitumi-theme" content="none">' : "",
        clientId ? `<meta name="gitumi-oauth" content="${esc(clientId)}">` : "",
        "<title>" + esc(title) + "</title>",
        status === 200
            ? `<link rel="canonical" href="${esc(canonical)}">`
            : '<meta name="robots" content="noindex,follow">',
        `<meta name="description" content="${esc(desc)}"><meta name="twitter:card" content="summary">`,
        `<link rel="alternate" type="application/rss+xml" href="${esc(alternate)}">`,
        ...Object.entries({ title, description: desc, image, url: canonical }).map(
            ([k, v]) =>
                `<meta property="og:${k}" content="${esc(v)}"><meta name="twitter:${k}" content="${esc(v)}">`,
        ),
        `<script id="instances" type="application/json">${json(instances(api.env))}</script>`,
        `<script id="structured-data" type="application/ld+json">${json(schema)}</script>`,
    ].join("\n")
    const nav = tabs.map((t, i) => `<a href="${esc(home + (t ? "/" + t : ""))}">${labels[i]}</a>`).join(" ")
    let links = (selected ? [selected] : items.slice(0, 50))
        .map(
            (p) =>
                `<li><a href="${esc(selected ? link(api, p) : local(api, name, p))}">${esc(label(api, p) + " · " + p.title)}</a></li>`,
        )
        .join("")
    if (tab === "issues") links = ""
    if (tab === "stats") {
        const counts = new Map<string, number>()
        for (const p of items) {
            const name = data?.project ? p.author : p.repo
            if (name) counts.set(name, 1 + (counts.get(name) ?? 0))
        }
        links = [...counts]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 50)
            .map(
                ([name, n]) =>
                    `<li><a href="${esc(api.source.url + "/" + name)}">${esc(name)}</a> · ${n} ${api.lab ? "MR" : "PR"}</li>`,
            )
            .join("")
    }
    if (tab === "stars") {
        const repos = data?.project
            ? [data.project]
            : ((await api.store.get<Catalog>("catalog:" + name))?.repos ?? [])
        links = repos
            .slice(0, 50)
            .map(
                (r) =>
                    `<li><a href="${esc(api.source.url + "/" + r.full_name)}">${esc(r.full_name)}</a> · ${r.stargazers_count} Stars</li>`,
            )
            .join("")
    }
    const content = selected ? `<pre>${esc(selected.body)}</pre>` : ""
    const initial = data ? json(data) : ""
    const body =
        `<div id="root"><div class="app"><main class="wrap server-page"><h1>${esc(title)}</h1><p>${esc(desc)}</p><nav>${nav}</nav>${content}<ul>${links}</ul></main></div></div>` +
        (initial && initial.length < 380000
            ? `<script id="initial-feed" type="application/json">${initial}</script>`
            : "")
    // Use function replacements so '$' sequences in user content are literal.
    const filled = (await html.text())
        .replace('<html lang="zh-CN">', `<html lang="${locale}">`)
        .replace("<title></title>", () => head)
        .replace('<div id="root"></div>', () => body)
    return new Response(filled, {
        status,
        headers: {
            "Content-Type": "text/html; charset=utf-8",
            Vary: "Accept-Language",
            "X-Gitumi-Cache": edge.status,
            "Cache-Control": "no-cache",
        },
    })
}
