/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { lazy, Suspense, memo, useEffect, useMemo, useRef, useState } from "react"
import {
    excerpt,
    pack,
    trackCount,
    trackWidths,
    lineLimit,
    showsExtra,
    initialRows,
    needsWarmup,
    warmMeasurements,
    type Excerpt,
} from "./masonry"
import { useDesign } from "../appearance/appearance"
import { Virtuoso } from "react-virtuoso"
import {
    ArrowUpRight,
    ArrowDownWideNarrow,
    BookMarked,
    Users,
    Check,
    ChevronDown,
    Clock3,
    Copy,
    FileDiff,
    GitCommitHorizontal,
    GitMerge,
    GitPullRequest,
    GitPullRequestClosed,
    LayoutGrid,
    List,
    MessageSquare,
    PanelsTopLeft,
    Search,
    X,
    Inbox,
    SlidersHorizontal,
} from "lucide-react"
import { Avatar, Github, Popup, Option } from "../../components/Shell"
import { FilterOptions } from "../../components/FilterOptions"
import { useUI, useDiff, watchPreview, useFields } from "../../app/store"
import { PullArtwork } from "../../components/PullArtwork"
import { closePull, openPull, selectTimeline } from "../../app/router"
import { noun, repoLeaf, projectOwner, sign, gitlab } from "../../lib/source"
import { useLocale } from "../../app/preferences"
import { shareUrl, prHash, routeFor, prPath } from "../../lib/links"
import { switchView, switchArtwork, dismissDialog } from "../../lib/motion"
import { Fade } from "../../components/Fade"
import { ShareTools } from "../../components/ShareTools"
import { ManualCopy } from "../../components/ShareMenu"
import { useFeedback } from "../../lib/clipboard"
import {
    excludeBots,
    matchesSelection,
    isBot,
    rangeDefaults,
    lines,
    type RangeOptions,
    description,
    keyFor,
    layouts,
    periods,
    sorts,
    statuses,
    urlFor,
    type PR,
    type Sort,
    type Status,
} from "../../lib/model"

const icons = { open: GitPullRequest, merged: GitMerge, closed: GitPullRequestClosed }
const modes = { grid: LayoutGrid, list: List, stream: PanelsTopLeft }
const Description = lazy(() => import("../../components/Markdown"))

function RangeForm() {
    const { t } = useLocale()
    const { range, days, set } = useFields("range", "days", "set")
    const [values, edit] = useState(range)
    const [period, choose] = useState(days)
    const bad = !!(
        (values.start && values.end && values.start > values.end) ||
        (values.maxLines && Number(values.maxLines) < Number(values.minLines))
    )
    const apply = () => switchView(() => set({ range: values, days: period }), "dashboard")
    const field = (k: "start" | "end" | "minLines" | "maxLines", type: string, label: string) => (
        <label>
            {t(label)}
            <input
                type={type}
                min={type === "number" ? 0 : undefined}
                value={values[k]}
                placeholder={t("不限")}
                onChange={(e) => {
                    if (type === "date") choose(0)
                    const val = e.target.value
                    edit({
                        ...values,
                        [k]: type === "number" && val ? String(Math.max(0, Math.floor(+val))) : val,
                    })
                }}
            />
        </label>
    )
    return (
        <div className="range-form">
            <strong>{t("时间范围")}</strong>
            <div className="ranges">
                <select
                    aria-label={t("时间类型")}
                    value={values.axis}
                    onChange={(e) => edit({ ...values, axis: e.target.value as RangeOptions["axis"] })}
                >
                    <option value="created">{t("创建时间")}</option>
                    <option value="updated">{t("更新时间")}</option>
                    <option value="merged">{t("合并时间")}</option>
                </select>
                <select
                    aria-label={t("时间范围")}
                    value={period}
                    onChange={(e) => {
                        choose(+e.target.value)
                        edit({ ...values, start: "", end: "" })
                    }}
                >
                    {Object.entries(periods).map(([v, label]) => (
                        <option key={v} value={v}>
                            {t(label)}
                        </option>
                    ))}
                </select>
            </div>
            <div className="ranges">
                {field("start", "date", "开始日期")}
                {field("end", "date", "结束日期")}
            </div>
            <strong>{t("改动量 · 新增行数 + 删除行数")}</strong>
            <div className="ranges">
                {field("minLines", "number", "最少行数")}
                {field("maxLines", "number", "最多行数")}
            </div>
            {bad && <span className="closed">{t("起始值不能超过结束值")}</span>}
            <div className="ranges">
                <button
                    data-close
                    onClick={() => switchView(() => set({ range: rangeDefaults, days: 0 }), "dashboard")}
                >
                    {t("重置")}
                </button>
                <button data-close disabled={bad} onClick={apply} className="primary">
                    {t("应用筛选")}
                </button>
            </div>
        </div>
    )
}

export function Controls({ counts, repos }: { counts: Record<Status, number>; repos: string[] }) {
    const { t } = useLocale()
    const { status, sort, days, query, repo, layout, tab, set, range, syncView } = useFields(
        "status",
        "sort",
        "days",
        "query",
        "repo",
        "layout",
        "tab",
        "set",
        "range",
        "syncView",
    )
    const project = useUI((s) => !!s.feed?.project)
    const hasBots = useUI((s) => !!s.feed?.project && s.feed.items.some(isBot))
    const active = days || range.minLines || range.maxLines || range.start || range.end
    return (
        <div className="controls">
            {tab !== "timeline" ? (
                <div className="tabs">
                    {(Object.keys(statuses) as Status[]).map((s) => (
                        <button
                            key={s}
                            onClick={() =>
                                status !== s &&
                                switchView(() => set({ status: s }), tab === "flow" ? "cards" : "dashboard")
                            }
                            aria-pressed={status === s}
                        >
                            {t(statuses[s])}
                            <span>{counts[s]}</span>
                        </button>
                    ))}
                </div>
            ) : (
                <div className="axis-controls">
                    <h2>{t("时间轴")}</h2>
                    <div className="axis-mode">
                        <button aria-pressed={!syncView} onClick={() => selectTimeline(false)}>
                            {t("PR 动态")}
                        </button>
                        <button aria-pressed={syncView} onClick={() => selectTimeline(true)}>
                            {t("同步记录")}
                        </button>
                    </div>
                </div>
            )}
            {!(tab === "timeline" && syncView) && (
                <div className="filters">
                    <label className="search">
                        <Search size={16} />
                        <input
                            aria-label={t("搜索 PR")}
                            value={query}
                            onChange={(e) => set({ query: e.target.value })}
                            placeholder={t("搜索 PR、#编号…")}
                            onKeyDown={(e) => {
                                if (e.key !== "Enter" || !/[#!]/.test(query)) return
                                const q = query
                                    .trim()
                                    .toLowerCase()
                                    .replace(/!(\d+)$/, "#$1")
                                const hits = useUI
                                    .getState()
                                    .feed?.items.filter(
                                        (p) =>
                                            matchesSelection(p, repo) &&
                                            (q === "#" + p.number ||
                                                q === p.repo.toLowerCase() + "#" + p.number),
                                    )
                                if (hits?.length === 1) openPull(hits[0])
                            }}
                        />
                        {query && (
                            <button aria-label={t("清空搜索")} onClick={() => set({ query: "" })}>
                                <X size={14} />
                            </button>
                        )}
                    </label>
                    <Popup
                        className="repos"
                        label={t(project ? "选择贡献者" : "选择仓库")}
                        button={
                            <>
                                {project ? <Users size={16} /> : <BookMarked size={16} />}
                                <span>
                                    {repo === excludeBots
                                        ? t("排除机器人")
                                        : project
                                          ? repo || t("全部贡献者")
                                          : repoLeaf(repo) || t("全部仓库")}
                                </span>
                                <ChevronDown size={14} />
                            </>
                        }
                    >
                        <Option
                            chosen={!repo}
                            onClick={() => switchView(() => set({ repo: "" }), "dashboard")}
                        >
                            {t(project ? "全部贡献者" : "全部仓库")}
                        </Option>
                        {hasBots && (
                            <Option
                                chosen={repo === excludeBots}
                                onClick={() => switchView(() => set({ repo: excludeBots }), "dashboard")}
                            >
                                {t("排除机器人")}
                            </Option>
                        )}
                        <FilterOptions
                            items={repos}
                            value={repo}
                            change={(name) => switchView(() => set({ repo: name }), "dashboard")}
                        />
                    </Popup>
                    <Popup
                        className={"range " + (active ? "filtered" : "")}
                        keep
                        label={t("时间与改动量筛选")}
                        button={<SlidersHorizontal size={16} />}
                    >
                        <RangeForm />
                    </Popup>
                    {tab === "flow" && (
                        <Popup
                            className="sort"
                            label={t("排序")}
                            button={
                                <>
                                    <ArrowDownWideNarrow size={16} />
                                    <span>{t(sorts[sort])}</span>
                                    <ChevronDown size={14} />
                                </>
                            }
                        >
                            {(Object.keys(sorts) as Sort[])

                                .map((s) => (
                                    <Option
                                        key={s}
                                        chosen={sort === s}
                                        onClick={() =>
                                            sort !== s && switchView(() => set({ sort: s }), "cards")
                                        }
                                    >
                                        {t(sorts[s])}
                                    </Option>
                                ))}
                        </Popup>
                    )}
                    {tab === "flow" && (
                        <div className="modes">
                            {(Object.keys(modes) as (keyof typeof modes)[]).map((k) => {
                                const Icon = modes[k]
                                return (
                                    <button
                                        key={k}
                                        title={t(layouts[k])}
                                        aria-label={t(layouts[k])}
                                        aria-pressed={layout === k}
                                        onClick={() =>
                                            layout !== k && switchView(() => set({ layout: k }), "cards")
                                        }
                                    >
                                        <Icon size={16} />
                                    </button>
                                )
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}

function Badge({ p }: { p: PR }) {
    const { t } = useLocale()
    const Icon = icons[p.state]
    return (
        <span className={"badge " + p.state}>
            <Icon size={14} />
            {t(p.draft && p.state === "open" ? "草稿" : statuses[p.state])}
        </span>
    )
}

function Repo({ p }: { p: PR }) {
    const owner = projectOwner(p.repo),
        name = repoLeaf(p.repo)
    return (
        <div className="repo-name">
            <Avatar login={gitlab ? p.repo : owner} />
            <span>
                {owner}
                <em>/</em>
                <b>{name}</b>
            </span>
            <i>
                {sign}
                {p.number}
            </i>
            {p.author && <i>@{p.author}</i>}
        </div>
    )
}

function DiffStats({ p, full = false }: { p: PR; full?: boolean }) {
    const { t, unit, locale } = useLocale()
    const feed = useUI((s) => s.feed)!
    const key = keyFor(p)
    const d = useDiff((s) => s.data[key]) ?? feed.changes[key]
    const until = useDiff((s) => (full && !d ? s.pausedUntil : 0))
    useEffect(() => {
        if (!d && !full) return watchPreview(p, feed)
    }, [p, d, feed, full])
    const greens = d ? Math.round((d.additions / Math.max(1, d.additions + d.deletions)) * 5) : 0
    return (
        <div className="numbers">
            {d && (
                <span className="diff" title={t("新增与删除行数")}>
                    <b>+{d.additions}</b>
                    <b>−{d.deletions}</b>
                    <span className="bars">
                        {[0, 1, 2, 3, 4].map((i) => (
                            <i
                                key={i}
                                className={
                                    d.additions + d.deletions === 0 ? "" : i < greens ? "open" : "closed"
                                }
                            />
                        ))}
                    </span>
                </span>
            )}
            {d && (
                <span title={t("变更文件")}>
                    <FileDiff size={14} />
                    {full ? unit(d.changed_files, "file") : d.changed_files}
                </span>
            )}
            {d && full && (
                <span>
                    <GitCommitHorizontal size={15} />
                    {unit(d.commits, "commit")}
                </span>
            )}
            <span title={t("讨论评论")}>
                <MessageSquare size={14} />
                {full ? unit(p.comments, "comment") : p.comments}
            </span>
            {!gitlab && full && d && <span>{unit(d.review_comments, "inline")}</span>}
            {!!until && (
                <span role="status">
                    <Clock3 size={14} />
                    {t("改动明细暂缓，可在 {time} 后重试", {
                        time: new Date(until * 1000).toLocaleTimeString(locale, { hour12: false }),
                    })}
                </span>
            )}
        </div>
    )
}

function Labels({ p }: { p: PR }) {
    return (
        <div className="tags">
            {p.labels.slice(0, 4).map((tag, i) => (
                <span key={tag} className={"color" + (tag === "bug" ? 3 : i % 3)}>
                    {tag}
                </span>
            ))}
        </div>
    )
}

function MasonryText({ data, spread }: { data: Excerpt; spread: number }) {
    const { table, paragraphs } = data
    const extra = showsExtra(spread)
    if (!paragraphs.length && !(table && extra)) return null
    return (
        <div className="story">
            {paragraphs.map(
                (text, index) =>
                    (index === 0 || extra) && (
                        <p key={index} style={{ WebkitLineClamp: lineLimit(data, index, spread) }}>
                            {text
                                .split(/(`[^`\n]+`)/g)
                                .map((part, i) => (i % 2 ? <code key={i}>{part.slice(1, -1)}</code> : part))}
                        </p>
                    ),
            )}
            {extra && table && (
                <div className="story-table">
                    <table>
                        <thead>
                            <tr>
                                {table.head.map((cell, i) => (
                                    <th key={i}>{cell}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {table.rows.map((row, i) => (
                                <tr key={i}>
                                    {row.map((cell, j) => (
                                        <td key={j}>{cell}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    )
}

const Card = memo(function Card({ p }: { p: PR }) {
    const { t, date, relative } = useLocale()
    const desc = useUI((s) => s.descriptions)
    const labels = useUI((s) => s.labels)
    const diff = useDiff((s) => s.data[keyFor(p)])
    const layout = useUI((s) => s.layout)
    const masonry = layout === "grid"
    const spread = useDesign((s) => s.active?.design.spread ?? 100)
    const body = desc && !masonry ? description(p.body) : ""
    const data = useMemo(() => (masonry ? excerpt(p) : undefined), [masonry, p])
    const depth = data?.depth
    const style = useUI((s) => (s.layout === "list" ? "classic" : s.card))
    const story =
        desc && data ? (
            <MasonryText data={data} spread={spread} />
        ) : body ? (
            <p style={{ WebkitLineClamp: lines(p, diff) }}>{body}</p>
        ) : null
    const login = useUI((s) => s.login)
    const open = (event: React.MouseEvent) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0) return
        event.preventDefault()
        openPull(p)
    }
    const motionID =
        "pr-" + p.repo.replaceAll(/[^a-zA-Z0-9-]/g, (v) => "_" + v.charCodeAt(0) + "_") + "-" + p.number
    const viewStyle = { "--pr-transition": motionID } as React.CSSProperties
    if (style !== "classic")
        return (
            <article style={viewStyle} data-depth={depth} className={"preview-card " + style}>
                <h3>
                    <a href={prPath(login, p)} aria-label={p.title} onClick={open}>
                        <PullArtwork
                            p={p}
                            dark={style === "ink"}
                            depth={depth}
                            spread={masonry ? spread : 0}
                        />
                    </a>
                </h3>
                <div className="preview-meta">
                    {story}
                    {labels && p.labels.length > 0 && <Labels p={p} />}
                    <div className="card-details">
                        <Badge p={p} />
                        <time dateTime={p.updated} title={t("更新于 {time}", { time: date(p.updated) })}>
                            <Clock3 size={13} />
                            {relative(p.updated)}
                        </time>
                        <a
                            href={urlFor(p)}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={t("在 GitHub 上打开")}
                            title={t("在 GitHub 上打开")}
                        >
                            <ArrowUpRight size={17} />
                        </a>
                    </div>
                </div>
            </article>
        )
    return (
        <article style={viewStyle} data-depth={depth}>
            <div className="card-title">
                <Repo p={p} />
                <Badge p={p} />
            </div>
            <h3>
                <a href={prPath(login, p)} onClick={open}>
                    {p.title}
                </a>
            </h3>
            {story}
            {labels && p.labels.length > 0 && <Labels p={p} />}
            <div className="card-details">
                <DiffStats p={p} />
                <time dateTime={p.updated} title={t("更新于 {time}", { time: date(p.updated) })}>
                    <Clock3 size={13} />
                    {relative(p.updated)}
                </time>
                <a
                    href={urlFor(p)}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={t("在 GitHub 上打开")}
                    title={t("在 GitHub 上打开")}
                >
                    <ArrowUpRight size={17} />
                </a>
            </div>
        </article>
    )
})

function viewport() {
    const size = document.documentElement.clientWidth
    return { size, width: Math.min(2640, Math.round(size * 0.94)) }
}
const render = (_: number, p: PR) => <Card p={p} />
const itemKey = (_: number, p: PR) => keyFor(p)

export function Empty() {
    const { t } = useLocale()
    const reset = useUI((s) => s.reset)
    return (
        <div className="empty">
            <Inbox size={29} />
            {t("当前范围内没有公开 PR")}
            <button onClick={reset}>{t("清除筛选")}</button>
        </div>
    )
}

export const Waterfall = memo(function Waterfall({ items }: { items: PR[] }) {
    const layout = useUI((s) => s.layout)
    const [{ size, width }, resize] = useState(viewport)
    const container = useRef<HTMLDivElement>(null)
    const empty = !items.length
    useEffect(() => {
        const host = container.current
        if (!host || empty || layout !== "grid") return
        let frame = 0
        const observer = new ResizeObserver(([entry]) => {
            const w = Math.round(entry.contentRect.width)
            if (!w) return
            cancelAnimationFrame(frame)
            frame = requestAnimationFrame(() => {
                const size = document.documentElement.clientWidth
                resize((last) => (w === last.width && last.size === size ? last : { size, width: w }))
            })
        })
        observer.observe(host)
        return () => {
            observer.disconnect()
            cancelAnimationFrame(frame)
        }
    }, [layout, empty])
    const desc = useUI((s) => s.descriptions)
    const tags = useUI((s) => s.labels)
    const preview = useUI((s) => s.card !== "classic" && s.layout !== "list")
    const appearance = useDesign((s) => s.active?.design)
    const spread = appearance?.spread ?? 100
    const gap = appearance?.gap ?? (size <= 870 ? 12 : size <= 1320 ? 15 : 18)
    const n = layout !== "grid" ? 1 : trackCount(width, gap)
    const fontSize = appearance?.fontSize ?? (size <= 870 ? 13 : 13.6)
    const widths = useMemo(() => trackWidths(width, gap, n, spread), [width, gap, n, spread])
    const compact = preview && spread >= 50
    // Only stage a new subject. Never shrink an already scrollable list
    // while filters, pagination or background refreshes are in progress.
    const [warming, setWarming] = useState(() => n > 1 && needsWarmup(items, desc, compact))
    useEffect(() => {
        if (!warming) return
        return warmMeasurements(items, desc, compact, () => setWarming(false))
    }, [items, desc, compact, warming])
    const columns = useMemo(
        () =>
            n === 1
                ? [items]
                : pack(warming ? items.slice(0, initialRows) : items, {
                      widths,
                      gap,
                      fontSize,
                      spread,
                      preview,
                      descriptions: desc,
                      labels: tags,
                  }),
        [n, items, widths, gap, fontSize, spread, preview, desc, tags, warming],
    )
    if (!items.length) return <Empty />
    return (
        <div
            ref={container}
            data-columns={n}
            className={"waterfall " + layout}
            style={
                n > 1 ? { gridTemplateColumns: widths.map((w) => `minmax(0,${w}fr)`).join(" ") } : undefined
            }
        >
            {columns.map((col, i) => (
                <Virtuoso
                    key={layout + n + "-" + i}
                    useWindowScroll
                    initialItemCount={Math.min(col.length, layout === "list" ? 9 : 1)}
                    data={col}
                    computeItemKey={itemKey}
                    defaultItemHeight={layout === "list" ? 90 : preview ? 380 : 290}
                    increaseViewportBy={n > 1 ? 128 : 260}
                    itemContent={render}
                />
            ))}
        </div>
    )
})

export function Details({ p }: { p: PR }) {
    const { t, date } = useLocale()
    const ref = useRef<HTMLDialogElement>(null)
    const art = useRef<SVGSVGElement>(null)
    const login = useUI((s) => s.login)
    const card = useUI((s) => s.card)
    const [dark, toggle] = useState(() => {
        const route = routeFor(new URL(location.href))
        return (route.tab === "flow" && route.card ? route.card : card) === "ink"
    })
    const { message, copy } = useFeedback()
    const [manual, showManual] = useState(false)
    const copyButton = useRef<HTMLButtonElement>(null)
    const close = () => dismissDialog(ref.current, closePull)
    useEffect(() => {
        const dialog = ref.current!
        dialog.showModal()
        return () => dialog.close()
    }, [])
    return (
        <dialog
            className="pull-dialog"
            ref={ref}
            onCancel={(e) => {
                e.preventDefault()
                close()
            }}
            onClick={(e) => {
                if (e.target === ref.current) close()
            }}
            aria-label={t("PR 详情")}
        >
            <section>
                <div className="card-title">
                    <Repo p={p} />
                    <button onClick={close} aria-label={t("关闭详情")}>
                        <X size={20} />
                    </button>
                </div>
                <Fade className="art-frame" value={dark ? "ink" : "paper"}>
                    <PullArtwork p={p} dark={dark} ref={art} detail />
                </Fade>
                <div className="art-actions">
                    <div className="art-palette">
                        <button
                            aria-pressed={!dark}
                            onClick={() => switchArtwork(() => toggle(false))}
                            title={t("白底预览")}
                        >
                            {t("浅色")}
                        </button>
                        <button
                            aria-pressed={dark}
                            onClick={() => switchArtwork(() => toggle(true))}
                            title={t("深色预览")}
                        >
                            {t("深色")}
                        </button>
                    </div>
                    <ShareTools
                        art={art}
                        url={shareUrl(login, prHash(p) + "?style=" + (dark ? "ink" : "paper"))}
                        name={p.repo.replaceAll("/", "-") + "-" + noun + "-" + p.number}
                        markdown={`[![${p.repo} ${sign}${p.number}]({image})](${urlFor(p)})\n\n[${p.repo}${sign}${p.number}](${urlFor(p)}) · ${t(statuses[p.state])} · @${p.author || login}`}
                    />
                </div>
                <h2>{p.title}</h2>
                <div className="byline">
                    <Badge p={p} />
                    <time>{t("创建于 {time}", { time: date(p.created) })}</time>
                </div>
                <DiffStats p={p} full />
                {p.labels.length > 0 && <Labels p={p} />}
                <Suspense fallback={<div className="body">{p.body}</div>}>
                    <Description p={p} />
                </Suspense>
                <div className="dialog-actions">
                    <button
                        className="control origin-copy"
                        ref={copyButton}
                        aria-live="polite"
                        aria-label={t(message || "复制 GitHub 链接")}
                        data-copied={message === "已复制" || undefined}
                        onClick={() => void copy(urlFor(p), () => showManual(true))}
                    >
                        <span>
                            <Copy size={16} />
                            {t("复制 GitHub 链接")}
                        </span>
                        <span>
                            <Check size={16} />
                            {t("已复制")}
                        </span>
                    </button>
                    {manual && (
                        <ManualCopy anchor={copyButton} text={urlFor(p)} close={() => showManual(false)} />
                    )}
                    <a className="primary" href={urlFor(p)} target="_blank" rel="noreferrer">
                        <Github />
                        {t("在 GitHub 查看")}
                        <ArrowUpRight size={15} />
                    </a>
                </div>
            </section>
        </dialog>
    )
}
