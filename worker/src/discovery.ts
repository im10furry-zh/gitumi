/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { cachedIssues } from "../../shared/data/issues.ts"
import { entryPath, targetPath, validProject } from "../../shared/source.ts"
import { sections } from "../../shared/seo.ts"
import { instances, type Platform } from "./platform.ts"

export function publicOrigin(api: Platform, url: URL) {
    const configured = api.env.GITUMI_PUBLIC_URL
    if (configured) {
        try {
            const u = new URL(configured)
            if (
                (u.protocol === "https:" || u.protocol === "http:") &&
                !u.username &&
                !u.password &&
                u.pathname === "/" &&
                !u.search &&
                !u.hash
            )
                return u.origin
        } catch {
            // Deployments without a public origin use the current site.
        }
    }
    return url.origin
}

export function robots(api: Platform, url: URL) {
    const origin = publicOrigin(api, url)
    const prefixes = api.prefix ? [api.prefix] : ["", ...instances(api.env).map((s) => "/s/" + s.id)]
    const rules = ["User-agent: *", "Allow: /", "Disallow: /oauth/"]
    for (const prefix of prefixes) {
        rules.push("Disallow: " + prefix + "/api/", "Allow: " + prefix + "/api/avatar/")
    }
    for (const prefix of prefixes) rules.push("Sitemap: " + origin + prefix + "/sitemap.xml")
    return new Response(rules.join("\n") + "\n", {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
    })
}

function modified(stamp: string | undefined) {
    if (!stamp || !/^\d{4}-\d{2}-\d{2}T/.test(stamp)) return ""
    const time = Date.parse(stamp)
    return time <= Date.now() ? new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z") : ""
}

// A public directory of visitor searches would expose browsing history.
// Each sitemap only reads the configured account or project's own snapshots.
export async function sitemap(api: Platform, url: URL) {
    const origin = publicOrigin(api, url)
    const name = api.fallback()
    const [feed, issues] = await Promise.all([api.store.snapshot(name), cachedIssues(api, name)])
    const login = feed?.user.login.toLowerCase() === name.toLowerCase() ? feed.user.login : name
    const base = targetPath(login, api.source)
    const links = new Map<string, string>()
    function add(kind: "pr" | "issues", items: { number: number; repo: string; updated: string }[]) {
        let last = ""
        for (const p of items) {
            if (
                !Number.isSafeInteger(p.number) ||
                p.number < 1 ||
                !validProject(p.repo, api.lab) ||
                (login.includes("/") && login.toLowerCase() !== p.repo.toLowerCase())
            )
                continue
            const path = entryPath(login, kind, p, api.source)
            if (origin.length + path.length >= 2048 || links.has(path)) continue
            const updated = modified(p.updated)
            links.set(path, updated)
            if (updated > last) last = updated
        }
        return last
    }
    const pulls = add("pr", feed?.items ?? [])
    const tickets = add("issues", issues?.items ?? [])
    // Neither a sync nor the date a crawler visits counts as a content change.
    for (const section of sections) {
        const path = base + (section === "flow" ? "" : "/" + section)
        if (origin.length + path.length < 2048)
            links.set(path, section === "issues" ? tickets : section === "stars" ? "" : pulls)
    }
    const entries = [...links].map(([path, stamp]) => {
        const href = (origin + path).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
        return "<url><loc>" + href + "</loc>" + (stamp ? "<lastmod>" + stamp + "</lastmod>" : "") + "</url>"
    })
    return new Response(
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
            entries.join("\n") +
            "\n</urlset>",
        {
            headers: {
                "Content-Type": "application/xml; charset=utf-8",
                "Cache-Control": "public, max-age=60",
            },
        },
    )
}
