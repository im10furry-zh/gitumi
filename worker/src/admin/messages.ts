/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { EventKind } from "../../../shared/admin.ts"
import { entryPath, targetPath, type Instance } from "../../../shared/source.ts"
import type { Update } from "./collect.ts"

const labels: Record<EventKind, string> = {
    open: "新建 PR",
    merge: "PR 已合并",
    close: "PR 已关闭",
    issue: "新建 Issue",
    resolve: "Issue 已关闭",
    star: "Star 里程碑",
}

export type Notice = Update & { source: string }
function label(item: Notice) {
    return labels[item.kind].replace("PR", item.source ? "MR" : "PR")
}

function destination(item: Notice): Instance {
    return { id: item.source, name: "", url: "" }
}

function details(origin: string, item: Notice) {
    const source = destination(item)
    const issue = item.kind === "issue" || item.kind === "resolve"
    const prefix = source.id && !issue ? "!" : "#"
    const project = item.repo.replaceAll(".", "．")
    if (item.kind === "star")
        return project + " · " + item.number + " Stars\n" + origin + targetPath(item.repo, source) + "/stars"
    const title = item.title ? " · " + item.title : ""
    return (
        project +
        " " +
        prefix +
        item.number +
        title +
        "\n" +
        origin +
        entryPath(item.repo, issue ? "issues" : "pr", item, source)
    )
}

function summary(origin: string, items: Notice[]) {
    const groups = new Map<string, { first: Notice; counts: Map<string, number> }>()
    for (const item of items) {
        const key = item.source + ":" + item.repo.toLowerCase()
        const group = groups.get(key) || { first: item, counts: new Map<string, number>() }
        const name = item.kind === "star" ? item.number + " Stars" : label(item)
        group.counts.set(name, (group.counts.get(name) || 0) + 1)
        groups.set(key, group)
    }
    return Array.from(groups.values(), ({ first, counts }) => {
        const parts = Array.from(counts, ([name, n]) => (name.endsWith(" Stars") ? name : name + " " + n))
        return (
            first.repo.replaceAll(".", "．") +
            " · " +
            parts.join(" · ") +
            "\n" +
            origin +
            targetPath(first.repo, destination(first))
        )
    })
}

// Leave room for Feishu's signed envelope and JSON escaping. Large bursts
// are summarized rather than splitting them across many webhook requests.
export function message(origin: string, immediate: Notice[], daily: Notice[]) {
    const lines: string[] = []
    if (immediate.length === 1) {
        lines.push("Gitumi · " + label(immediate[0]), details(origin, immediate[0]))
    } else if (immediate.length) {
        lines.push("Gitumi · " + immediate.length + " 条动态")
        if (immediate.length > 12) lines.push(...summary(origin, immediate))
        else for (const item of immediate) lines.push(label(item) + " · " + details(origin, item))
    }
    if (daily.length) lines.push("Gitumi · 每日汇总", ...summary(origin, daily))
    const text = lines.join("\n")
    if (new TextEncoder().encode(JSON.stringify(text)).length <= 16_000) return text
    const counts = new Map<string, number>()
    for (const item of [...immediate, ...daily]) counts.set(label(item), (counts.get(label(item)) || 0) + 1)
    return [lines[0], ...Array.from(counts, ([key, count]) => key + " " + count), origin].join("\n")
}
