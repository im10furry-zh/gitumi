/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { memo, useMemo, useState } from "react"
import { Virtuoso } from "react-virtuoso"
import {
    ArrowDownWideNarrow,
    ArrowUpWideNarrow,
    GitMerge,
    GitPullRequest,
    GitPullRequestClosed,
    ArrowUpRight,
    CalendarDays,
} from "lucide-react"
import { type PR, keyFor, urlFor } from "../../lib/model"
import { type EventKind, type Activity, activities } from "./activity"
import { useLocale } from "../../app/preferences"
import { openPull } from "../../app/router"
import { switchView } from "../../lib/motion"
import { useDiff, useUI } from "../../app/store"
import { MonthRail } from "./MonthRail"
import { SyncTimeline } from "./SyncTimeline"
import { inPeriod, periodKey, type Period, visibleStops } from "./calendar"
import { sign } from "../../lib/source"
import { Avatar } from "../../components/Shell"
import { Empty } from "../feed/Flow"
import "./timeline.css"

const labels = { created: "创建 PR", merged: "合并 PR", closed: "关闭 PR" } as const
const icons = { created: GitPullRequest, merged: GitMerge, closed: GitPullRequestClosed }
const filters = ["all", "created", "merged", "closed"] as const

const Event = memo(function Event({
    row,
    date,
    first,
    last,
    time,
}: {
    row: Activity
    date: string
    first: boolean
    last: boolean
    time: string
}) {
    const { p, at, kind } = row
    const { t } = useLocale()
    const Icon = icons[kind]
    const style = kind === "created" ? "open" : kind
    const diff = useDiff((s) => s.data[keyFor(p)])
    return (
        <div className="event-block">
            {first && (
                <div className="event-day">
                    <CalendarDays size={15} />
                    {date}
                </div>
            )}
            <div className="event-line" data-last={last || undefined}>
                <time dateTime={at}>{time}</time>
                <div className={"event-dot " + style}>
                    <Icon size={16} />
                </div>
                <div className="event-content">
                    <div className="event-meta">
                        <b className={style}>{t(labels[kind])}</b>
                        <Avatar login={p.author || p.repo} />
                        <span>{p.repo}</span>
                        <em>
                            {sign}
                            {p.number}
                        </em>
                        {p.author && <span>@{p.author}</span>}
                        {diff && (
                            <div className="event-diff">
                                <span className="open">+{diff.additions}</span>
                                <span className="closed">−{diff.deletions}</span>
                            </div>
                        )}
                    </div>
                    <button onClick={() => openPull(p)}>{p.title}</button>
                    <a
                        aria-label={t("在 GitHub 上打开")}
                        title={t("在 GitHub 上打开")}
                        target="_blank"
                        rel="noreferrer"
                        href={urlFor(p)}
                    >
                        <ArrowUpRight size={17} />
                    </a>
                </div>
            </div>
        </div>
    )
})

export function Timeline({ items }: { items: PR[] }) {
    const sync = useUI((s) => s.syncView)
    const login = useUI((s) => s.login)
    return sync ? <SyncTimeline key={login} /> : <Activities key={login} items={items} />
}
function Activities({ items }: { items: PR[] }) {
    const { locale, t } = useLocale()
    const [kind, pick] = useState<EventKind | "all">("all")
    const [ascending, sort] = useState(false)
    const all = useMemo(() => activities(items), [items])
    const ordered = useMemo(() => {
        const data = all.filter((row) => kind === "all" || row.kind === kind)
        if (ascending) data.reverse()
        return data
    }, [all, ascending, kind])
    const stamps = useMemo(() => ordered.map((ev) => ev.stamp), [ordered])
    const [period, choose] = useState<Period | null>(null)
    const current = period && stamps.some((stamp) => inPeriod(stamp, period)) ? period : null
    const visible = useMemo(
        () => (current ? all.filter((row) => inPeriod(row.stamp, current)) : all),
        [current, all],
    )
    const rows = useMemo(() => {
        const day = new Intl.DateTimeFormat(locale, {
            year: "numeric",
            month: "long",
            day: "numeric",
            weekday: "short",
        })
        const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false })
        let prev = ""
        return visibleStops(stamps, current).map(({ index, last }) => {
            const row = ordered[index]
            const date = day.format(row.stamp)
            const item = { date, row, first: date !== prev, last, time: time.format(row.stamp) }
            prev = date
            return item
        })
    }, [ordered, stamps, current, locale])
    return (
        <MonthRail stamps={stamps} filter={current} onFilter={choose} ascending={ascending}>
            <div className="event-controls">
                <div className="tabs">
                    {filters.map((k) => (
                        <button
                            key={k}
                            aria-pressed={kind === k}
                            onClick={() =>
                                switchView(() => {
                                    if (!visible.some((row) => k === "all" || k === row.kind)) choose(null)
                                    pick(k)
                                }, "dashboard")
                            }
                        >
                            {t(k === "all" ? "全部" : labels[k])}
                            <span>
                                {k === "all" ? visible.length : visible.filter((ev) => ev.kind === k).length}
                            </span>
                        </button>
                    ))}
                </div>
                <button
                    className="control"
                    onClick={() => switchView(() => sort(!ascending), "dashboard")}
                    aria-label={t("排序")}
                >
                    {ascending ? <ArrowUpWideNarrow size={16} /> : <ArrowDownWideNarrow size={16} />}{" "}
                    <span>{t(ascending ? "最早在前" : "最新在前")}</span>
                </button>
            </div>
            {!items.length ? (
                <Empty />
            ) : rows.length ? (
                <div className="timeline">
                    <Virtuoso
                        key={kind + String(ascending) + periodKey(current)}
                        useWindowScroll
                        defaultItemHeight={125}
                        increaseViewportBy={260}
                        data={rows}
                        computeItemKey={(_, item) => keyFor(item.row.p) + item.row.kind}
                        itemContent={(_, item) => <Event {...item} />}
                    />
                </div>
            ) : (
                <div className="empty">
                    {t("暂无记录")}
                    <button onClick={() => pick("all")}>{t("全部")}</button>
                </div>
            )}
        </MonthRail>
    )
}
