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
    const rows = text.split("\n")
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
        for (let j = i + 1; j < Math.min(rows.length, i + 5); j++) {
            const row = rows[j]
            if (!row.trim() || row.includes("\\|")) break
            const values = cells(row)
            if (values.length !== head.length || values.some((c) => c.length > 48)) break
            data.push(values)
        }
        if (data.length) return { head, rows: data }
    }
}

function cleanBody(body: string) {
    let text = body
    if (text.includes("\r")) text = text.replaceAll("\r", "")
    if (text.includes("<")) {
        text = text
            .replace(/<!--[\s\S]*?-->/g, "")
            .replace(
                /<\/?(?:img|source|picture|video|a|div|span|br|summary|details|code|p|hr|pre|kbd|sup|sub|strong|em|b)\b[^>]*>/gi,
                " ",
            )
    }
    if (text.includes(">"))
        text = text.replace(/^\s*>\s*(?:\[!(?:NOTE|IMPORTANT|WARNING|TIP|CAUTION)\]\s*)?/gim, "")
    if (text.includes("---") || text.includes("___")) text = text.replace(/^\s*(?:---+|___+)\s*$/gm, "")
    if (text.includes("](")) {
        text = text.replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    }
    if (text.includes("#")) text = text.replace(/^#{1,6}\s+.*$/gm, "")
    if (text.includes("**")) text = text.replaceAll("**", "")
    return text.trim()
}

export function excerpt(p: PR): Excerpt {
    const text = cleanBody(p.body)
    const fenced = text.includes("```")
    const plain = fenced ? text.replace(/```[\s\S]*?```/g, "") : text
    const table = plain.includes("|") && plain.includes("---") ? tableIn(plain) : undefined
    const unterminated = fenced ? plain.indexOf("```") : -1
    const prose = unterminated >= 0 ? plain.slice(0, unterminated) : plain
    const paragraphs: string[] = []
    const threshold = p.comments >= 3 ? 0 : text.includes("`") ? 385 : 510
    let size = 0

    // Once the depth is known, later blocks cannot change the card or its height.
    const split = /\n\s*\n/g
    let start = 0
    while (start < prose.length) {
        const separator = split.exec(prose)
        const block = prose.slice(start, separator?.index).trim()
        start = separator ? split.lastIndex : prose.length
        if (!block || block.startsWith("|") || /\n[ :|-]*---[ :|-]*\n/.test(block)) continue
        const part = block.replace(/\s\s+|[^\S ]/g, " ")
        size += part.length + (size ? 1 : 0)
        if (paragraphs.length < 2) paragraphs.push(part.slice(0, 700))
        if (table || (paragraphs.length === 2 && size >= threshold)) break
    }
    const depth: Depth = table
        ? "report"
        : size >= threshold && paragraphs.length === 2
          ? "long"
          : size < 235 || (!p.comments && !p.labels.length && size < 340)
            ? "brief"
            : "normal"
    const maxLines = depth === "brief" ? 2 : depth === "normal" ? 5 : depth === "report" ? 4 : 6
    if (depth !== "long" && paragraphs.length > 1) paragraphs.length = 1
    if (depth === "brief" && paragraphs[0]) {
        const sentence = paragraphs[0].match(/^.{24,105}?[.!?。！？](?=\s|$)/u)
        if (sentence) paragraphs[0] = sentence[0]
    }
    return { depth, paragraphs, table, maxLines }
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
    if (!/[\u0300-\uffff]/.test(text)) return text.length
    let weight = 0
    for (let i = 0; i < text.length; i++) {
        const code = text.codePointAt(i)!
        weight += code > 0x2ff ? 1.85 : 1
        if (code > 0xffff) i++
    }
    return weight
}
export function lineLimit(x: Pick<Excerpt, "maxLines">, index: number, spread: number) {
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

// The feed outlives the virtual rows. Cache only the measurements needed to
// repack it after a filter or resize, so unmounted cards release their text.
type Measurements = {
    title: number
    brief: boolean
    first: number
    second: number
    maxLines: number
    tableRows: number
}
const measurements = new WeakMap<PR, Measurements>()

function measure(p: PR, body: boolean) {
    let m = measurements.get(p)
    if (!m) {
        m = { title: textUnits(p.title), brief: false, first: 0, second: 0, maxLines: 0, tableRows: 0 }
        measurements.set(p, m)
    }
    if (body && !m.maxLines) {
        const data = excerpt(p)
        m.brief = data.depth === "brief"
        m.first = textUnits(data.paragraphs[0] ?? "")
        m.second = textUnits(data.paragraphs[1] ?? "")
        m.maxLines = data.maxLines
        m.tableRows = data.table?.rows.length ?? 0
    }
    return m
}

// The first rows are independent of later placements. Warm only the
// remaining measurements, in short tasks, before appending the full list.
export const initialRows = 60
export function needsWarmup(items: PR[], descriptions: boolean, compact: boolean) {
    if (items.length <= 160 || (!descriptions && !compact)) return false
    let unseen = 0
    for (const p of items) {
        if ((descriptions || !p.author) && !measurements.get(p)?.maxLines && ++unseen > 100) return true
    }
    return false
}

export function warmMeasurements(items: PR[], descriptions: boolean, compact: boolean, done: () => void) {
    let index = initialRows
    let timer: ReturnType<typeof setTimeout>
    const step = () => {
        const deadline = performance.now() + 5
        while (index < items.length) {
            const p = items[index++]
            measure(p, descriptions || (compact && !p.author))
            if (index % 8 === 0 && performance.now() >= deadline) break
        }
        if (index < items.length) timer = setTimeout(step, 0)
        else done()
    }
    timer = setTimeout(step, 0)
    return () => clearTimeout(timer)
}

export function estimate(p: PR, lane: number, config: Placement) {
    const { widths, preview, descriptions, labels, spread, fontSize } = config
    const w = widths[lane]
    const compact = preview && !p.author && spread >= 50
    const m = measure(p, descriptions || compact)
    const titleLines = Math.max(1, Math.ceil(m.title / (w / 10)))
    const rows = Math.min(3 + Math.ceil(spread * 0.03), Math.max(1, Math.ceil((m.title + 6) / 22)))
    const shift = (rows - 3) * 73 * (rows > 3 ? 1 : spread / 100)
    const art = 600 + shift - (compact && m.brief ? 120 : 0)
    let h = preview ? (art * w) / 1200 + 58 : 135 + titleLines * 25
    if (descriptions && m.first) {
        h += preview ? 29 : 9
        const content = Math.max(1, w - 39)
        const first = Math.ceil((m.first * fontSize * 0.54) / content)
        h += Math.min(first, lineLimit(m, 0, spread)) * (fontSize * 1.6)
        if (m.second && showsExtra(spread)) {
            const second = Math.ceil((m.second * fontSize * 0.54) / content)
            h += Math.min(second, lineLimit(m, 1, spread)) * (fontSize * 1.6) + 10
        }
    }
    if (m.tableRows && descriptions && showsExtra(spread)) h += 14 + (m.tableRows + 1) * 28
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
