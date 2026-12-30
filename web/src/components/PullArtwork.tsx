/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { memo, useEffect, useId, useMemo, useState, useSyncExternalStore, type Ref } from "react"
import { FileDiff, GitCommitHorizontal, MessageSquare, MessageSquareCode } from "lucide-react"
import { keyFor, type PR, type Diff } from "../lib/model"
import { useUI, useDiff, watchPreview } from "../app/store"
import { avatarURL, sign } from "../lib/source"
import { artFont } from "../i18n"
import type { Depth } from "../features/feed/masonry"
import { useLocale } from "../app/preferences"
import { Github } from "./Shell"

const languageColors: Record<string, string> = {
    C: "#555555",
    "C++": "#f34b7d",
    "C#": "#178600",
    QML: "#44a51c",
    CMake: "#da3434",
    JavaScript: "#f1e05a",
    TypeScript: "#3178c6",
    Python: "#3572a5",
    Go: "#00add8",
    Rust: "#dea584",
    Kotlin: "#a97bff",
    "Objective-C++": "#6866fb",
    "Objective-C": "#438eff",
    Java: "#b07219",
    Shell: "#89e051",
    Ruby: "#701516",
    Swift: "#f05138",
    "Inno Setup": "#264b99",
    Makefile: "#427819",
    HTML: "#e34c26",
    CSS: "#663399",
    Dart: "#00b4ab",
    Vue: "#41b883",
    Lua: "#000080",
    PHP: "#4f5d95",
    Assembly: "#6e4c13",
    Scala: "#c22d40",
    Dockerfile: "#384d54",
    PowerShell: "#012456",
}

const fontFamily = artFont("en")
const canvas = document.createElement("canvas")
canvas.width = canvas.height = 1
const measuring = canvas.getContext("2d")!
let lastFont = ""
const inter = '700 64px "Inter Variable"'
let ready = document.fonts.check(inter, "Aa123")
const waiting = new Set<() => void>()

// All visible cards share one font request. Checking document.fonts for
// each mounted SVG can trigger style recalculation during scroll.
if (!ready) {
    void document.fonts.load(inter, "Aa123").then(
        () => {
            ready = true
            for (const notify of waiting) notify()
            waiting.clear()
        },
        () => waiting.clear(),
    )
}
const listenToFonts = (fn: () => void) => {
    if (!ready) waiting.add(fn)
    return () => {
        waiting.delete(fn)
    }
}
const fontStatus = () => ready

export function width(text: string, size: number, bold = false) {
    const font = (bold ? "700 " : "400 ") + size + "px " + fontFamily
    if (font !== lastFont) {
        measuring.font = font
        lastFont = font
    }
    return measuring.measureText(text).width
}

export function clip(text: string, limit: number, size: number, bold = false) {
    if (width(text, size, bold) <= limit) return text
    const chars = Array.from(text)
    let low = 0,
        high = chars.length
    while (low + 1 < high) {
        const mid = Math.floor((low + high) / 2)
        if (width(chars.slice(0, mid).join("") + "…", size, bold) <= limit) low = mid
        else high = mid
    }
    return chars.slice(0, low).join("").trimEnd() + "…"
}

function titleLines(p: PR, ready: boolean, limit: number) {
    const prefix = sign + p.number
    const prefixWidth = width(prefix, 62) + 20
    let text = p.title.trim().replace(/\s+/g, " ")
    const rows: string[] = []
    for (let i = 0; i < limit && text; i++) {
        const available = (ready ? 812 : 754) + (i >= 2 && limit > 3 ? 225 : 0) - (i === 0 ? prefixWidth : 0)
        if (width(text, 64, true) <= available) {
            rows.push(text)
            break
        }
        if (i === limit - 1) {
            rows.push(clip(text, available, 64, true))
            break
        }
        let line = clip(text, available + width("…", 64, true), 64, true).replace(/…$/, "")
        const space = line.lastIndexOf(" ")
        if (space > line.length * 0.48 && text.charAt(line.length) !== " ") line = line.slice(0, space)
        rows.push(line)
        text = text.slice(line.length).trimStart()
    }
    return { prefix, rows }
}

export function RoundAvatar({ login, x, y, size }: { login: string; x: number; y: number; size: number }) {
    const [failure, fail] = useState("")
    const id = useId().replace(/[^a-z0-9]/gi, "")
    const r = size / 2
    return (
        <g>
            <defs>
                <clipPath id={id}>
                    <circle cx={x + r} cy={y + r} r={r} />
                </clipPath>
            </defs>
            <circle cx={x + r} cy={y + r} r={r} fill="#e2e7ed" />
            <text
                x={x + r}
                y={y + size * 0.66}
                textAnchor="middle"
                fill="#677384"
                fontSize={size * 0.47}
                fontWeight="bold"
            >
                {login[0]?.toUpperCase()}
            </text>
            {login !== failure && (
                <image
                    onError={() => fail(login)}
                    clipPath={"url(#" + id + ")"}
                    x={x}
                    y={y}
                    width={size}
                    height={size}
                    href={avatarURL(login)}
                    preserveAspectRatio="xMidYMid slice"
                />
            )}
        </g>
    )
}

export function Languages({ languages, muted }: { languages?: Record<string, number>; muted: string }) {
    const parts = Object.entries(languages ?? {})
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1])
    const total = parts.reduce((sum, [, n]) => sum + n, 0)
    if (!total) return <rect y="576" width="1200" height="24" fill={muted} />
    return (
        <g>
            {parts.map(([lang, n], index) => {
                const offset = parts.slice(0, index).reduce((sum, [, bytes]) => sum + bytes, 0)
                const start = Math.round((offset / total) * 1200)
                const share = Math.round(((offset + n) / total) * 1200) - start
                return (
                    <rect
                        key={lang}
                        x={start}
                        y={576}
                        width={share}
                        height={24}
                        fill={Object.hasOwn(languageColors, lang) ? languageColors[lang] : "#94a3b8"}
                    >
                        <title>{lang + " " + ((100 * n) / total).toFixed(1) + "%"}</title>
                    </rect>
                )
            })}
        </g>
    )
}

function ArtCounts({ p, d, dark }: { p: PR; d?: Diff; dark: boolean }) {
    const { unit } = useLocale()
    const add = "+" + (d?.additions ?? "—")
    const del = "−" + (d?.deletions ?? "—")
    const counts = [{ icon: MessageSquare, label: unit(p.comments, "comment") }]
    if (d?.review_count != null)
        counts.push({ icon: MessageSquareCode, label: unit(d.review_count, "review") })
    if (d) counts.push({ icon: FileDiff, label: unit(d.changed_files, "file") })
    const values = counts.map((c) => c.label)
    const icons = counts.map((c) => c.icon)
    const sizes = values.map((label) => width(label, 30) + 66)
    const addedX = sizes.reduce((a, b) => a + b, 0)
    const removedX = addedX + width(add, 30, true) + 15
    const blocksX = removedX + width(del, 30, true) + 14
    const green = dark ? "#50d598" : "#188545",
        red = dark ? "#fb7a8a" : "#d42d45"
    const total = d ? d.additions + d.deletions : 0
    const filled = Math.min(5, total)
    const greens = total && d ? Math.round((d.additions / total) * filled) : 0
    return (
        <g transform={`translate(72 416) scale(${Math.min(1, 1056 / (blocksX + 108))})`} fontSize="30">
            {icons.map((Icon, i) => (
                <g key={values[i]} transform={`translate(${sizes.slice(0, i).reduce((a, b) => a + b, 0)} 0)`}>
                    <Icon y={-25} x={0} size={31} strokeWidth={1.8} color="currentColor" />
                    <text x={39}>{values[i]}</text>
                </g>
            ))}
            {d && (
                <g fontWeight="bold">
                    <text x={addedX} fill={green}>
                        {add}
                    </text>
                    <text x={removedX} fill={red}>
                        {del}
                    </text>
                    {[0, 1, 2, 3, 4].map((i) => (
                        <rect
                            key={i}
                            x={blocksX + 22 * i}
                            y={-21}
                            rx="2"
                            width={17}
                            height={19}
                            fill={i < greens ? green : i < filled ? red : dark ? "#465062" : "#d8dee4"}
                        />
                    ))}
                </g>
            )}
        </g>
    )
}

export const PullArtwork = memo(function PullArtwork({
    p,
    dark = false,
    sample = false,
    detail = false,
    depth,
    spread = 0,
    ref,
}: {
    p: PR
    dark?: boolean
    sample?: boolean
    detail?: boolean
    depth?: Depth
    spread?: number
    ref?: Ref<SVGSVGElement>
}) {
    const { unit, artDate, locale } = useLocale()
    const feed = useUI((s) => s.feed)!
    const login = p.author || feed.user.login
    const d = useDiff((s) => s.data[keyFor(p)]) ?? feed.changes[keyFor(p)]
    const paused = useDiff((s) => detail && !!s.pausedUntil)
    useEffect(() => {
        if (!sample && !paused) return watchPreview(p, feed, detail)
    }, [p, feed, sample, detail, paused])
    const ready = useSyncExternalStore(listenToFonts, fontStatus)
    const limit = 3 + Math.ceil(spread * 0.03)
    const { prefix, rows } = useMemo(() => titleLines(p, ready, limit), [p, ready, limit])
    // The full-size download retains the 1200 x 600 frame. In the waterfall
    // move metadata with the last title line, without cropping the artwork.
    const compact = !p.author && depth === "brief" && spread >= 50
    const shift = (rows.length - 3) * 73 * (rows.length > 3 ? 1 : spread / 100)
    const height = 600 + shift - (compact ? 120 : 0)
    const bg = dark ? "#111b22" : "#fff",
        fg = dark ? "#f3f5fa" : "#24292f",
        secondary = dark ? "#b5bece" : "#58616c"
    const date = artDate(p.created)
    const name = clip(login, 330, 28, true)
    const next = 135 + width(name, 28, true)
    const dateX = next + 29
    const gitX = dateX + width(date, 28) + 23
    const footerWidth = gitX + 49 + width(unit(d?.commits, "commit"), 28) - 72
    return (
        <svg
            ref={ref}
            xmlns="http://www.w3.org/2000/svg"
            width={1200}
            height={height}
            viewBox={`0 0 1200 ${height}`}
            style={spread ? { aspectRatio: `1200 / ${height}` } : undefined}
            className="pull-art"
            fontFamily={artFont(locale)}
            role="img"
            aria-label={p.repo + " " + prefix + " " + p.title}
            fill={secondary}
            color={secondary}
        >
            <rect width="1200" height={height} fill={bg} />
            <text x="72" y="95" fontSize="32">
                {clip(p.repo, 810, 32)}
            </text>
            <RoundAvatar x={964} y={72} size={164} login={login} />
            {rows.map((row, i) => (
                <text
                    key={i}
                    x={70}
                    y={183 + i * 73}
                    fontWeight="700"
                    fontSize="64"
                    letterSpacing="-1.7"
                    fill={fg}
                >
                    {i === 0 && (
                        <tspan
                            fontSize="62"
                            fontWeight={400}
                            letterSpacing="-1"
                            fill={dark ? "#909eb2" : "#8a949e"}
                        >
                            {prefix}
                        </tspan>
                    )}
                    <tspan dx={i === 0 ? 18 : 0}>{row}</tspan>
                </text>
            ))}
            <g transform={`translate(0 ${shift})`}>
                <ArtCounts p={p} d={d} dark={dark} />
                {!compact && (
                    <>
                        <RoundAvatar login={login} x={72} y={482} size={48} />
                        <g
                            transform={`translate(72 0) scale(${Math.min(1, 976 / footerWidth)} 1) translate(-72 0)`}
                            fontSize="28"
                        >
                            <text x="135" y="516" fontWeight="700" fill={fg}>
                                {name}
                            </text>
                            <text x={next + 8} y="516">
                                ·
                            </text>
                            <text x={dateX} y="516">
                                {date}
                            </text>
                            {d && (
                                <>
                                    <GitCommitHorizontal x={gitX} y={487} size={38} strokeWidth={2} />
                                    <text x={gitX + 46} y={516}>
                                        {unit(d.commits, "commit")}
                                    </text>
                                </>
                            )}
                        </g>
                        <g transform="translate(1080 483) scale(2.5)" color={dark ? "#97a5bc" : "#808ca1"}>
                            <Github />
                        </g>
                    </>
                )}
            </g>
            <g transform={`translate(0 ${height - 600})`}>
                <Languages languages={d?.languages} muted={dark ? "#303b4f" : "#d8dee4"} />
            </g>
        </svg>
    )
})
