/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { PR } from "../../lib/model.ts"

export type Depth = "brief" | "normal" | "long" | "report"
type Table = { head: string[]; rows: string[][] }
export type Excerpt = { depth: Depth; paragraphs: string[]; table?: Table; maxLines: number }

function cells(text: string) {
    return text
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim().replace(/[*`]/g, ""))
}

// A small read-only table preview. Full Markdown rendering belongs in the
// detail view. Don't treat escaped pipes or fenced code as table delimiters.
function tableIn(text: string): Table | undefined {
    const rows = text.replace(/```[\s\S]*?```/g, "").split("\n")
    for (let i = 1; i < rows.length - 1; i++) {
        if (!rows[i].includes("|") || !rows[i].includes("---")) continue
        const separator = cells(rows[i])
        if (
            separator.length < 2 ||
            separator.length > 5 ||
            !separator.every((cell) => /^:?-{3,}:?$/.test(cell))
        )
            continue
        const head = cells(rows[i - 1])
        if (head.length !== separator.length || head.some((c) => !c || c.length > 25)) continue
        const data: string[][] = []
        for (const row of rows.slice(i + 1, i + 5)) {
            if (!row.trim() || row.includes("\\|")) break
            const values = cells(row)
            if (values.length !== head.length || values.some((c) => c.length > 48)) break
            data.push(values)
        }
        if (data.length) return { head, rows: data }
    }
}

const cache = new WeakMap<PR, Excerpt>()
export function excerpt(p: PR): Excerpt {
    const saved = cache.get(p)
    if (saved) return saved
    const text = p.body
        .replaceAll("\r", "")
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(
            /<\/?(?:img|source|picture|video|a|div|span|br|summary|details|code|p|hr|pre|kbd|sup|sub|strong|em|b)\b[^>]*>/gi,
            " ",
        )
        .replace(/^\s*>\s*(?:\[!(?:NOTE|IMPORTANT|WARNING|TIP|CAUTION)\]\s*)?/gim, "")
        .replace(/^\s*(?:---+|___+)\s*$/gm, "")
        .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/^#{1,6}\s+.*$/gm, "")
        .replace(/\*\*/g, "")
        .trim()
    const table = tableIn(text)
    const blocks = text
        .replace(/```[\s\S]*?(?:```|$)/g, "")
        .split(/\n\s*\n/)
        .map((x) => x.trim())
        .filter((x) => x && !x.startsWith("|") && !/\n[ :|-]*---[ :|-]*\n/.test(x))
        .map((x) => x.replace(/\s+/g, " "))
    const size = blocks.join(" ").length
    const depth: Depth = table
        ? "report"
        : (size >= 510 || (size >= 385 && text.includes("`")) || p.comments >= 3) && blocks.length >= 2
          ? "long"
          : size < 235 || (!p.comments && !p.labels.length && size < 340)
            ? "brief"
            : "normal"
    const maxLines = depth === "brief" ? 2 : depth === "normal" ? 5 : depth === "report" ? 4 : 6
    const paragraphs = blocks.slice(0, depth === "long" ? 2 : 1).map((s) => s.slice(0, 700))
    if (depth === "brief" && paragraphs[0]) {
        const sentence = paragraphs[0].match(/^.{24,105}?[.!?。！？](?=\s|$)/u)
        if (sentence) paragraphs[0] = sentence[0]
    }
    const result = { depth, paragraphs, table, maxLines }
    cache.set(p, result)
    return result
}

// The sorted stream keeps the same width per track while it scrolls. A wider
// track accommodates detailed PRs; the narrower one keeps short updates compact.
export function trackCount(width: number, gap: number) {
    return Math.max(1, Math.min(6, Math.floor((width + gap) / (315 + gap))))
}
const proportions = [
    [],
    [0],
    [0.7, -0.7],
    [0.18, -1, 0.82],
    [-0.4, 0.15, 1, -0.75],
    [-0.4, 0.3, 1, -0.95, 0.05],
    [-0.22, -0.8, 1, 0.28, -0.85, 0.59],
]
export function trackWidths(width: number, gap: number, tracks: number, spread = 100) {
    const usable = Math.max(1, width - (tracks - 1) * gap)
    const mean = usable / tracks
    const room = (Math.min(Math.max(0, mean - 285), mean * 0.165) * spread) / 100
    return proportions[tracks].map((weight) => mean + weight * room)
}

function textUnits(text: string) {
    let weight = 0
    for (const c of text) weight += c.charCodeAt(0) > 0x2ff ? 1.85 : 1
    return weight
}
export function lineLimit(x: Excerpt, index: number, spread: number) {
    const max = index ? 4 : x.maxLines
    return Math.max(1, Math.round(4 + ((max - 4) * spread) / 100))
}
export function showsExtra(spread: number) {
    return spread >= 35
}

export type Placement = {
    widths: number[]
    gap: number
    fontSize: number
    preview: boolean
    descriptions: boolean
    labels: boolean
    spread: number
}

export function estimate(p: PR, lane: number, config: Placement) {
    const { widths, preview, descriptions, labels, spread, fontSize } = config
    const w = widths[lane]
    const previewData = excerpt(p)
    const { depth, paragraphs, table } = previewData
    const titleLines = Math.max(1, Math.ceil(textUnits(p.title) / (w / 10)))
    const rows = Math.min(3 + Math.ceil(spread * 0.03), Math.max(1, Math.ceil((textUnits(p.title) + 6) / 22)))
    const shift = (rows - 3) * 73 * (rows > 3 ? 1 : spread / 100)
    const art = 600 + shift - (!p.author && depth === "brief" && spread >= 50 ? 120 : 0)
    let h = preview ? (art * w) / 1200 + 58 : 135 + titleLines * 25
    if (descriptions && paragraphs.length) {
        h += preview ? 29 : 9
        for (const [index, text] of paragraphs.entries()) {
            if (index && !showsExtra(spread)) break
            const n = Math.ceil((textUnits(text) * fontSize * 0.54) / Math.max(1, w - 39))
            h += Math.min(n, lineLimit(previewData, index, spread)) * (fontSize * 1.6) + (index ? 10 : 0)
        }
    }
    if (table && descriptions && showsExtra(spread)) h += 14 + (table.rows.length + 1) * 28
    if (labels && p.labels.length) h += 34
    return h + config.gap
}

// Append in reading order, always to the shortest running track. Width and
// content, never arrival order of network metadata, determine the placement.
export function pack(items: PR[], config: Placement) {
    const columns = config.widths.map(() => [] as PR[])
    const heights = config.widths.map(() => 0)
    for (const item of items) {
        const lane = heights.indexOf(Math.min(...heights))
        columns[lane].push(item)
        heights[lane] += estimate(item, lane, config)
    }
    return columns
}
