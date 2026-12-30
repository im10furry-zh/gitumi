/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { keyFor, statuses, urlFor, type PR } from "../../lib/model.ts"

const tag = (p: PR) => p.repo + "#" + p.number

function compare(p: PR, old?: PR) {
    if (!old) return "新增"
    if (p.state !== old.state) return statuses[p.state]
    if (
        p.updated !== old.updated ||
        p.comments !== old.comments ||
        p.title !== old.title ||
        (p.body !== old.body && p.body.trim() !== old.body.trim()) ||
        p.labels.length !== old.labels.length ||
        p.labels.some((label, i) => label !== old.labels[i])
    )
        return "更新"
    return ""
}

// The timeline needs just the link and label once comparison finishes.
// Keeping a pair of full feeds here also keeps both Markdown bodies alive.
export function compareSnapshots(current: PR[], previous?: PR[]) {
    const prior = new Map<string, PR>()
    if (previous) for (const p of previous) prior.set(tag(p), p)
    const rows = current.map((p) => ({
        key: keyFor(p),
        url: urlFor(p),
        repo: p.repo,
        number: p.number,
        title: p.title,
        state: p.state,
        note: previous ? compare(p, prior.get(tag(p))) : "",
    }))
    return { rows, changes: rows.filter((row) => row.note) }
}
