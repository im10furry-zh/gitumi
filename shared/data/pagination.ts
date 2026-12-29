/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Feed, PR } from "../api.ts"

export const pageSize = 100
const pageLimit = 10
const limit = pageSize * pageLimit

// Offset-based APIs can repeat a row when new requests arrive between pages.
// Track the actual page number independently of the number of unique rows.
export function withPaging(f: Feed): Feed {
    const pages = Math.max(1, f.pages ?? Math.ceil(f.items.length / pageSize))
    const hasMore =
        pages < pageLimit &&
        f.items.length < limit &&
        (f.hasMore ?? (f.partial && (f.total > f.items.length || f.items.length === pages * pageSize)))
    return { ...f, pages, limit, hasMore }
}

export function labPaging(headers: Headers, page: number, count: number) {
    const value = headers.get("x-total")
    const total = value && /^\d+$/.test(value) ? Number(value) : undefined
    // GitLab omits totals for some large projects. Follow its pagination
    // signals without ever requesting a URL taken from a response header.
    const next =
        Number(headers.get("x-next-page")) > page ||
        !!headers.get("link")?.includes('rel="next"') ||
        (total !== undefined && total > page * pageSize) ||
        (total === undefined && !headers.has("x-next-page") && !headers.has("link") && count === pageSize)
    return { total, next }
}

const key = (p: PR) => p.repo.toLowerCase() + "#" + p.number
const descending = (a: string, b: string) => (a > b ? -1 : a < b ? 1 : 0)

export function mergePage(
    previous: Feed | null,
    rows: PR[],
    page: number,
    total: number | undefined,
    next: boolean,
    incomplete = false,
) {
    let pages = page
    const seen = new Map<string, PR>()
    for (const row of rows) {
        const id = key(row)
        const old = seen.get(id)
        if (!old || row.updated > old.updated) seen.set(id, row)
    }

    // Refresh only the newest page. A changed identity, a shrinking total or
    // an entirely new window invalidates old offsets; restart at page one.
    const refreshTail =
        previous &&
        page === 1 &&
        (previous.pages ?? 1) > 1 &&
        next &&
        !incomplete &&
        (total === undefined || total >= previous.total) &&
        previous.items.some((p) => seen.has(key(p)))
    if (previous && (page > 1 || refreshTail)) {
        const oldest = refreshTail
            ? rows.reduce((date, p) => (date < p.created ? date : p.created), rows[0].created)
            : ""
        for (const row of previous.items) {
            if (refreshTail && row.created > oldest) continue
            const id = key(row)
            const current = seen.get(id)
            if (!current || row.updated > current.updated) seen.set(id, row)
        }
        if (refreshTail) {
            pages = previous.pages ?? 1
            next = total === undefined ? !!previous.hasMore : total > pages * pageSize
        }
    }
    const items = [...seen.values()]
    if (items.length > limit) {
        items.sort((a, b) => descending(a.created, b.created))
        items.length = limit
    }
    items.sort((a, b) => descending(a.updated, b.updated))
    const hasMore =
        !incomplete &&
        next &&
        pages < pageLimit &&
        items.length < limit &&
        (total === undefined || items.length < total)
    return {
        items,
        total: total ?? items.length,
        pages,
        limit,
        hasMore,
        partial: incomplete || next || items.length !== (total ?? items.length),
    }
}
