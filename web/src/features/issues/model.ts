/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Issue, IssuePage } from "../../../../shared/api.ts"
import { validAccount, validProject } from "../../../../shared/source.ts"
import { gitlab, remote } from "../../lib/source.ts"
import { parseIssue, type IssueReference } from "../../lib/links.ts"
export { issuePath, parseIssue } from "../../lib/links.ts"

export type Reference = IssueReference
export type ListedIssue = Issue & { fromPage?: number }
export type IssueOrder = "updated" | "created" | "oldest" | "comments"
export type Selection = {
    status: "all" | Issue["state"]
    term: string
    label: string
    group: string
    order: IssueOrder
}
export const defaults: Selection = { status: "all", term: "", label: "", group: "", order: "updated" }

export const issueKey = (p: Reference) => p.repo.toLowerCase() + "#" + p.number
export const issueURL = (repo: string, id: number | "new", lab = gitlab) =>
    remote(repo) + (lab ? "/-/issues/" : "/issues/") + id
export const issueApi = (login: string, query: number | Reference, summary?: ListedIssue) => {
    const params =
        typeof query === "number"
            ? "page=" + query
            : "repo=" + encodeURIComponent(query.repo) + "&number=" + query.number
    const source =
        typeof query !== "number" &&
        summary?.long &&
        summary.fromPage &&
        issueKey(summary) === issueKey(query)
            ? "&fromPage=" + summary.fromPage + "&updated=" + encodeURIComponent(summary.updated)
            : ""
    return "issues/" + encodeURIComponent(login) + "?" + params + source
}

// A repository-qualified ID is unambiguous even outside the loaded pages.
export function issueReference(term: string, login: string, lab = gitlab): Reference | null {
    const match = term.trim().match(/^(.*?)#(\d+)$/)
    if (!match) return null
    const repo = match[1] || login
    if (!validProject(repo, lab)) return null
    return parseIssue("#issue/" + repo + "/" + match[2], login, lab)
}

export function belongsTo(name: string, p: Issue) {
    return (name.includes("/") ? p.repo : p.author)?.toLowerCase() === name.toLowerCase()
}

// Consume the public row once. A list preview can seed the dialog but does
// not replace its full-text request.
export function readInitialIssue(login: string, target?: Reference): Issue | undefined {
    const node = document.getElementById("initial-issue")
    if (!node) return
    node.remove()
    if (!target || !node.textContent) return
    try {
        const row = JSON.parse(node.textContent) as Issue
        if (
            !row ||
            typeof row.repo !== "string" ||
            !validProject(row.repo, gitlab) ||
            "merged" in row ||
            row.repo.toLowerCase() !== target.repo.toLowerCase() ||
            row.number !== target.number ||
            typeof row.author !== "string" ||
            !validAccount(gitlab ? row.author : row.author.replace(/\[bot\]$/, ""), gitlab) ||
            !belongsTo(login, row) ||
            (row.state !== "open" && row.state !== "closed") ||
            typeof row.title !== "string" ||
            typeof row.body !== "string" ||
            (row.long !== undefined && typeof row.long !== "boolean") ||
            !Array.isArray(row.labels) ||
            !row.labels.every((label) => typeof label === "string") ||
            !Number.isSafeInteger(row.comments) ||
            row.comments < 0 ||
            !Number.isFinite(Date.parse(row.created)) ||
            !Number.isFinite(Date.parse(row.updated))
        )
            return
        return row
    } catch {
        return
    }
}

// Search page boundaries can shift while the visitor is scrolling. Keep the
// most recently updated version and never merge equal IDs across projects.
export function joinPages(login: string, previous: IssuePage | undefined, page: IssuePage): IssuePage {
    const rows = new Map<string, ListedIssue>()
    if (previous && page.page > 1) for (const p of previous.items) rows.set(issueKey(p), p)
    for (const p of page.items) {
        if (!belongsTo(login, p)) continue
        const key = issueKey(p)
        const old = rows.get(key)
        // Keep the source page when rows move across pagination boundaries.
        // The server can then serve the full text from the same public result.
        if (!old || p.updated >= old.updated) rows.set(key, p.long ? { ...p, fromPage: page.page } : p)
    }
    return {
        ...page,
        total: page.total ?? (page.page > 1 ? previous?.total : undefined),
        items: [...rows.values()],
        hasMore: page.hasMore && page.page < 10,
    }
}

export function choices(items: Issue[], project: boolean) {
    const labels = new Set<string>()
    const groups = new Map<string, number>()
    for (const p of items) {
        const group = project ? p.author : p.repo
        groups.set(group, (groups.get(group) ?? 0) + 1)
        for (const name of p.labels) labels.add(name)
    }
    return {
        labels: [...labels].sort((a, b) => a.localeCompare(b)),
        groups: [...groups].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    }
}

export function selectIssues(items: Issue[], selection: Selection, project: boolean) {
    const { status, order, term, label, group } = selection
    const q = term.trim().toLowerCase()
    const exact = q.match(/^(?:([a-z0-9._-]+(?:\/[a-z0-9._-]+)+))?#(\d+)$/i)
    const counts = { all: 0, open: 0, closed: 0 }
    const rows: Issue[] = []
    for (const p of items) {
        if ((group && group !== (project ? p.author : p.repo)) || (label && !p.labels.includes(label)))
            continue
        if (q) {
            if (exact) {
                if (p.number !== Number(exact[2]) || (exact[1] && exact[1] !== p.repo.toLowerCase())) continue
            } else if (q.startsWith("@")) {
                if (!p.author.toLowerCase().includes(q.slice(1))) continue
            } else if (
                ![p.title, p.repo, p.author, p.body, ...p.labels].some((text) =>
                    text.toLowerCase().includes(q),
                )
            )
                continue
        }
        counts.all++
        counts[p.state]++
        if (status === "all" || p.state === status) rows.push(p)
    }
    rows.sort((a, b) => {
        if (order === "comments" && b.comments !== a.comments) return b.comments - a.comments
        if (order === "created" || order === "oldest")
            return (order === "oldest" ? 1 : -1) * a.created.localeCompare(b.created)
        return b.updated.localeCompare(a.updated)
    })
    return { rows, counts }
}
