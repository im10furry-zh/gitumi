/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { PR } from "../../lib/model.ts"

export type EventKind = "created" | "merged" | "closed"
export type Activity = { p: PR; kind: EventKind; at: string; stamp: number }

export function activities(items: PR[]): Activity[] {
    const rows: Activity[] = []
    for (const p of items) {
        const append = (kind: EventKind) => {
            const stamp = Date.parse(p[kind])
            if (Number.isFinite(stamp)) rows.push({ p, at: p[kind], stamp, kind })
        }
        append("created")
        // A merge also populates closed_at. Show only one terminal event.
        if (p.merged) append("merged")
        else if (p.state === "closed") append("closed")
    }
    return rows.sort((a, b) => b.stamp - a.stamp || b.p.number - a.p.number)
}
