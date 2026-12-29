/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { PR } from "../../lib/model.ts"

export type ContributionScope = "external" | "owned" | "authors"
export type ContributionRow = {
    key: string
    all: number
    open: number
    merged: number
    closed: number
    items: PR[]
    comments: number
    average: number | null
}
export function contributions(items: PR[], login: string, scope: ContributionScope) {
    const rows = new Map<string, ContributionRow>()
    for (const p of items) {
        const owned = p.repo.split("/")[0].toLowerCase() === login.toLowerCase()
        if (scope !== "authors" && owned !== (scope === "owned")) continue
        const key = scope === "authors" ? p.author || "ghost" : p.repo
        const id = key.toLowerCase()
        let row = rows.get(id)
        if (!row) {
            row = { key, all: 0, open: 0, merged: 0, closed: 0, items: [], comments: 0, average: null }
            rows.set(id, row)
        }
        row.all++
        row[p.state]++
        row.items.push(p)
        row.comments += p.comments
    }
    for (const row of rows.values()) {
        row.items.sort((a, b) => b.updated.localeCompare(a.updated))
        const times = row.items
            .filter((p) => p.merged)
            .map((p) => Date.parse(p.merged) - Date.parse(p.created))
            .filter((n) => Number.isFinite(n) && n >= 0)
        if (times.length) row.average = times.reduce((a, b) => a + b, 0) / times.length / 3600000
    }
    return [...rows.values()].sort(
        (a, b) => b.all - a.all || b.merged - a.merged || a.key.localeCompare(b.key),
    )
}
