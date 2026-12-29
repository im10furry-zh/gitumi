/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useMemo, type ReactNode, useRef } from "react"
import { ChevronUp, ChevronDown } from "lucide-react"
import { periodKey, railFor, type Period } from "./calendar"
import { useLocale } from "../../app/preferences"
import { motionAllowed, switchView } from "../../lib/motion"

type Props = {
    stamps: number[]
    filter: Period | null
    onFilter: (p: Period | null) => void
    ascending?: boolean
    children: ReactNode
}

const labels = { month: "按月查看", day: "按日查看", hour: "按小时查看", minute: "按时间查看" }

export function MonthRail({ stamps, filter, onFilter, ascending = false, children }: Props) {
    const { locale, t } = useLocale()
    const wrap = useRef<HTMLDivElement>(null)
    const rail = useMemo(() => railFor(stamps, filter?.year, ascending), [stamps, filter?.year, ascending])
    if (!rail) return <>{children}</>
    const { years, year, unit, ticks } = rail
    const yearIndex = years.indexOf(year)
    const maximum = Math.max(...ticks.map((tick) => tick.count))
    const clock = unit === "minute" || unit === "hour"
    const compact = new Intl.DateTimeFormat(
        locale,
        clock
            ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
            : unit === "month"
              ? { month: "short" }
              : { day: "numeric" },
    )
    const detail = new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "short",
        ...(unit !== "month" ? { day: "numeric" } : {}),
        ...(clock ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}),
    })
    const { month, day } = ticks[0].period
    const context =
        unit === "month"
            ? ""
            : new Intl.DateTimeFormat(
                  locale,
                  clock ? { month: "numeric", day: "numeric" } : { month: "short" },
              ).format(new Date(year, month - 1, day ?? 1))
    const choose = (period: Period | null) => {
        const root = wrap.current
        const scrolled = !!root && root.getBoundingClientRect().top < 0
        switchView(() => {
            onFilter(period)
            if (scrolled)
                root?.scrollIntoView({ block: "start", behavior: motionAllowed() ? "smooth" : "instant" })
        }, "dashboard")
    }
    const label = t(labels[unit])
    return (
        <div ref={wrap} className="calendar-view">
            <div className="calendar-main">{children}</div>
            <div className="month-rail" role="group" aria-label={label} data-unit={unit}>
                <button className="axis-reset" aria-pressed={!filter} onClick={() => choose(null)}>
                    {t("全部")}
                </button>
                <div className="month-track">
                    <div className="month-ticks" key={year + unit + ascending}>
                        {ticks.map(({ period: p, count }) => {
                            const active = periodKey(p) === periodKey(filter)
                            const date = new Date(p.year, p.month - 1, p.day ?? 1, p.hour ?? 0, p.minute ?? 0)
                            const span =
                                unit === "hour"
                                    ? " – " + compact.format(new Date(p.year, p.month - 1, p.day, p.hour, 59))
                                    : ""
                            const title = detail.format(date) + span + " (" + count + ")"
                            return (
                                <button
                                    key={periodKey(p)}
                                    className="occupied"
                                    aria-pressed={active}
                                    title={title}
                                    aria-label={title}
                                    onClick={() => choose(active ? null : p)}
                                >
                                    <span>{compact.format(date)}</span>
                                    <i style={{ width: (active ? 55 : 20 + (23 * count) / maximum) + "%" }} />
                                </button>
                            )
                        })}
                    </div>
                    <div className="rail-year">
                        {years.length > 1 && (
                            <button
                                disabled={yearIndex <= 0}
                                onClick={() => choose({ year: years[yearIndex - 1], month: 0 })}
                                title={t("上一年")}
                                aria-label={t("上一年")}
                            >
                                <ChevronUp size={16} />
                            </button>
                        )}
                        <button
                            className="rail-year-label"
                            aria-pressed={filter?.month === 0}
                            onClick={() => choose(filter?.month === 0 ? null : { year, month: 0 })}
                        >
                            {year}
                            {context && <small>{context}</small>}
                        </button>
                        {years.length > 1 && (
                            <button
                                disabled={yearIndex >= years.length - 1}
                                onClick={() => choose({ year: years[yearIndex + 1], month: 0 })}
                                title={t("下一年")}
                                aria-label={t("下一年")}
                            >
                                <ChevronDown size={16} />
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    )
}
