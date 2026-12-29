/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useMemo, useState } from "react"
import {
    ArrowUpRight,
    CalendarDays,
    ChevronDown,
    GitMerge,
    GitPullRequest,
    GitPullRequestClosed,
    History,
    RefreshCw,
} from "lucide-react"
import { api, useUI } from "../../app/store"
import { keyFor, statuses, urlFor, type Feed } from "../../lib/model"
import { inPeriod, type Period, visibleStops } from "./calendar"
import { MonthRail } from "./MonthRail"
import { sign, noun } from "../../lib/source"
import { useLocale } from "../../app/preferences"

type Snapshot = { id: number; at: string; count: number; open: number; merged: number; partial: boolean }

function SyncContents({ entry, previous }: { entry: Snapshot; previous?: Snapshot }) {
    const { t } = useLocale()
    const login = useUI((s) => s.login)
    const [page, show] = useState(12)
    const [all, mode] = useState(false)
    const [pair, store] = useState<[Feed, Feed | undefined]>()
    const [error, fail] = useState(false)
    useEffect(() => {
        const controller = new AbortController()
        const read = (id: number) =>
            api<Feed>(`feed/${encodeURIComponent(login)}?at=${id}`, controller.signal)
        void Promise.all([read(entry.id), previous ? read(previous.id) : undefined])
            .then((data) => {
                if (!controller.signal.aborted) store(data)
            })
            .catch(() => {
                if (!controller.signal.aborted) fail(true)
            })
        return () => controller.abort()
    }, [entry, previous, login])
    const changes = useMemo(() => {
        if (!pair) return []
        const [current, prior] = pair
        const tag = (p: Feed["items"][number]) => p.repo + "#" + p.number
        const last = new Map(prior?.items.map((p) => [tag(p), p]))
        return current.items.flatMap((p) => {
            const old = last.get(tag(p))
            if (!old) return [{ p, note: "新增" }]
            if (old.state !== p.state) return [{ p, note: statuses[p.state] }]
            if (
                old.title !== p.title ||
                old.body.trim() !== p.body.trim() ||
                old.comments !== p.comments ||
                p.updated !== old.updated ||
                old.labels.join() !== p.labels.join()
            )
                return [{ p, note: "更新" }]
            return []
        })
    }, [pair])
    if (!pair) return <div className="sync-inner">{t(error ? "读取快照失败" : "正在加载…")}</div>
    const rows =
        all || !previous || !changes.length
            ? pair[0].items.map((p) => ({ p, note: statuses[p.state] }))
            : changes
    return (
        <div className="sync-inner">
            {previous && changes.length > 0 && (
                <div className="sync-filter">
                    <button aria-pressed={!all} onClick={() => mode(false)}>
                        {t("有变化")} {changes.length}
                    </button>
                    <button aria-pressed={all} onClick={() => mode(true)}>
                        {t("全部")} {entry.count}
                    </button>
                </div>
            )}
            {rows.slice(0, page).map(({ p, note }) => (
                <a key={keyFor(p)} href={urlFor(p)} target="_blank" rel="noreferrer">
                    <span className={p.state}>{t(note)}</span>
                    <span>
                        <b>
                            {p.repo} {sign}
                            {p.number}
                        </b>
                        {p.title}
                    </span>
                    <ArrowUpRight size={14} />
                </a>
            ))}
            {!rows.length && <span>{t("暂无记录")}</span>}
            {page < rows.length && (
                <button className="sync-more" onClick={() => show((n) => n + 20)}>
                    {t("加载更多")}
                </button>
            )}
        </div>
    )
}

export function SyncTimeline() {
    const { t, locale, date } = useLocale()
    const live = useUI((s) => s.feed)!
    const [rows, store] = useState<Snapshot[]>()
    const [error, fail] = useState(false)
    const [expanded, expand] = useState<number>()
    const [period, choose] = useState<Period | null>(null)
    const [retry, again] = useState(0)
    useEffect(() => {
        const controller = new AbortController()
        void api<Snapshot[]>("history/" + encodeURIComponent(live.user.login), controller.signal)
            .then((result) => {
                if (!controller.signal.aborted) store(result)
            })
            .catch(() => {
                if (!controller.signal.aborted) fail(true)
            })
        return () => controller.abort()
    }, [live, retry])
    const stamps = useMemo(() => rows?.map((r) => Date.parse(r.at)) ?? [], [rows])
    const current = period && stamps.some((stamp) => inPeriod(stamp, period)) ? period : null
    const stops = useMemo(() => visibleStops(stamps, current), [stamps, current])
    if (!rows)
        return (
            <div className="empty">
                {error ? (
                    <button
                        onClick={() => {
                            fail(false)
                            again((i) => i + 1)
                        }}
                    >
                        {t("重试")}
                    </button>
                ) : (
                    t("正在加载…")
                )}
            </div>
        )
    const calendar = new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "long",
        day: "numeric",
        weekday: "short",
    })
    const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false })
    return (
        <MonthRail stamps={stamps} filter={current} onFilter={choose}>
            <div className="sync-axis">
                {stops.map(({ index: i, last, previous: prior }) => {
                    const entry = rows[i]
                    const day = calendar.format(stamps[i])
                    const first = prior === undefined || day !== calendar.format(stamps[prior])
                    const previous = rows[i + 1]
                    const delta =
                        previous && !entry.partial && !previous.partial ? entry.count - previous.count : 0
                    const closed = entry.count - entry.open - entry.merged
                    const open = expanded === entry.id
                    return (
                        <div key={entry.id} className={"sync-stop" + (!i ? " current" : "")}>
                            {first && (
                                <div className="event-day">
                                    <CalendarDays size={15} />
                                    {day}
                                </div>
                            )}
                            <div className="event-line" data-last={last || undefined}>
                                <time dateTime={entry.at} title={date(entry.at)}>
                                    {time.format(stamps[i])}
                                </time>
                                <div className="event-dot">
                                    {i ? <History size={15} /> : <RefreshCw size={15} />}
                                </div>
                                <div className="sync-card">
                                    <button
                                        className="sync-toggle"
                                        aria-expanded={open}
                                        onClick={() => expand(open ? undefined : entry.id)}
                                    >
                                        <span className="sync-total">
                                            <strong>{entry.count}</strong> {noun}
                                            {!!delta && (
                                                <em className={delta > 0 ? "open" : "closed"}>
                                                    {delta > 0 ? "+" : ""}
                                                    {delta}
                                                </em>
                                            )}
                                            {!i && <i>{t("最新")}</i>}
                                            {entry.partial && <i>{t("数据不完整")}</i>}
                                        </span>
                                        <span className="sync-counts">
                                            <span className="open">
                                                <GitPullRequest size={14} />
                                                {entry.open} {t("进行中")}
                                            </span>
                                            <span className="merged">
                                                <GitMerge size={14} />
                                                {entry.merged} {t("已合并")}
                                            </span>
                                            <span className="closed">
                                                <GitPullRequestClosed size={14} />
                                                {closed} {t("已关闭")}
                                            </span>
                                        </span>
                                        <span className="sync-ratio" aria-hidden="true">
                                            <i className="open" style={{ flex: entry.open }} />
                                            <i className="merged" style={{ flex: entry.merged }} />
                                            <i className="closed" style={{ flex: closed }} />
                                        </span>
                                        <ChevronDown size={17} className="sync-chevron" />
                                    </button>
                                    {open && <SyncContents entry={entry} previous={previous} />}
                                </div>
                            </div>
                        </div>
                    )
                })}
            </div>
        </MonthRail>
    )
}
