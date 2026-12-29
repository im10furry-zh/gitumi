/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useMemo, type ReactNode, useRef } from "react"
import { ChevronUp, ChevronDown } from "lucide-react"
import { periodsIn, type Period } from "./calendar"
import { useLocale } from "../../app/preferences"
import { motionAllowed, switchView } from "../../lib/motion"

type Props = {
    stamps: number[]
    filter: Period | null
    onFilter: (p: Period | null) => void
    children: ReactNode
}

export function MonthRail({ stamps, filter, onFilter, children }: Props) {
    const { locale, t } = useLocale()
    const wrap = useRef<HTMLDivElement>(null)
    const groups = useMemo(() => periodsIn(stamps), [stamps])
    const years = [...groups.keys()].sort((a, b) => a - b)
    const year = filter?.year ?? years.at(-1)
    if (!year || !groups.size) return <>{children}</>
    const counts = groups.get(year) ?? Array.from({ length: 12 }, () => 0)
    const yearIndex = years.indexOf(year)
    const monthName = new Intl.DateTimeFormat(locale, { month: "short" })
    const choose = (p: Period | null) => {
        const root = wrap.current
        const scrolled = !!root && root.getBoundingClientRect().top < 0
        switchView(() => {
            onFilter(p)
            if (scrolled)
                root?.scrollIntoView({ block: "start", behavior: motionAllowed() ? "smooth" : "instant" })
        }, "dashboard")
    }
    return (
        <div ref={wrap} className="calendar-view">
            <div className="calendar-main">{children}</div>
            <div className="month-rail" role="group" aria-label={t("按月查看")}>
                <button className="axis-reset" aria-pressed={!filter} onClick={() => choose(null)}>
                    {t("全部")}
                </button>
                <div className="month-track">
                    <div className="month-ticks">
                        {counts.map((count, i) => {
                            const month = i + 1
                            const active = filter?.month === month
                            const text = monthName.format(new Date(year, i, 1))
                            return (
                                <button
                                    key={month}
                                    className={(i % 3 === 0 ? "major " : "") + (count ? "occupied" : "")}
                                    disabled={!count}
                                    aria-pressed={active}
                                    title={year + " · " + text + " (" + count + ")"}
                                    aria-label={year + " " + text}
                                    onClick={() => choose(active ? null : { year, month })}
                                >
                                    <span>{text}</span>
                                    <i />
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
                            >
                                <ChevronUp size={16} />
                            </button>
                        )}
                        <button
                            className="rail-year-label"
                            aria-pressed={!!filter && filter.month === 0}
                            onClick={() => choose(filter?.month === 0 ? null : { year, month: 0 })}
                        >
                            {year}
                        </button>
                        {years.length > 1 && (
                            <button
                                disabled={yearIndex >= years.length - 1}
                                onClick={() => choose({ year: years[yearIndex + 1], month: 0 })}
                                title={t("下一年")}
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
