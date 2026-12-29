/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

export type Period = { year: number; month: number; day?: number; hour?: number; minute?: number }
export function localPeriod(stamp: number): Period {
    const date = new Date(stamp)
    return { year: date.getFullYear(), month: date.getMonth() + 1 }
}
export function periodsIn(stamps: number[]) {
    const groups = new Map<number, number[]>()
    for (const stamp of stamps) {
        if (!Number.isFinite(stamp)) continue
        const { year, month } = localPeriod(stamp)
        const counts = groups.get(year) ?? Array.from({ length: 12 }, () => 0)
        counts[month - 1]++
        groups.set(year, counts)
    }
    return groups
}
export function inPeriod(stamp: number, period: Period | null) {
    if (!period) return true
    const d = new Date(stamp)
    return (
        d.getFullYear() === period.year &&
        (!period.month || d.getMonth() + 1 === period.month) &&
        (period.day === undefined || d.getDate() === period.day) &&
        (period.hour === undefined || d.getHours() === period.hour) &&
        (period.minute === undefined || d.getMinutes() === period.minute)
    )
}

export function periodKey(p: Period | null) {
    return p ? [p.year, p.month, p.day, p.hour, p.minute].join("/") : "all"
}

type Tick = { period: Period; count: number }
type Unit = "month" | "day" | "hour" | "minute"

// Only dates with activity produce ticks. Use actual local clock fields so
// midnight and the first minute of an hour are both valid filters.
export function railFor(stamps: number[], selectedYear?: number, ascending = false) {
    const groups = periodsIn(stamps)
    const years = [...groups.keys()].sort((a, b) => a - b)
    const year =
        selectedYear !== undefined && groups.has(selectedYear)
            ? selectedYear
            : ascending
              ? years[0]
              : years.at(-1)
    if (year === undefined) return null
    let unit: Unit = "month"
    let ticks: Tick[] = groups
        .get(year)!
        .flatMap((count, i) => (count ? [{ period: { year, month: i + 1 }, count }] : []))
    if (ticks.length === 1) {
        const month = ticks[0].period.month
        const dates = new Map<number, Tick>(),
            hours = new Map<number, Tick>(),
            minutes = new Map<number, Tick>()
        const add = (map: Map<number, Tick>, key: number, period: Period) => {
            const tick = map.get(key)
            if (tick) tick.count++
            else map.set(key, { period, count: 1 })
        }
        for (const stamp of stamps) {
            const date = new Date(stamp)
            if (date.getFullYear() !== year) continue
            const day = date.getDate(),
                hour = date.getHours(),
                minute = date.getMinutes()
            add(dates, day, { year, month, day })
            if (dates.size === 1) {
                add(hours, hour, { year, month, day, hour })
                add(minutes, hour * 60 + minute, { year, month, day, hour, minute })
            }
        }
        unit = dates.size > 1 ? "day" : minutes.size > 12 && hours.size > 1 ? "hour" : "minute"
        const grouped = unit === "day" ? dates : unit === "hour" ? hours : minutes
        ticks = [...grouped].sort(([a], [b]) => a - b).map(([, tick]) => tick)
    }
    if (!ascending) ticks.reverse()
    return { years, year, unit, ticks }
}

// The final row is defined by the filtered data, independently of the
// current window of mounted Virtuoso elements.
export function visibleStops(stamps: number[], period: Period | null) {
    const rows: { index: number; last: boolean; previous?: number }[] = []
    for (let index = 0; index < stamps.length; index++) {
        if (inPeriod(stamps[index], period)) rows.push({ index, last: false, previous: rows.at(-1)?.index })
    }
    if (rows.length) rows[rows.length - 1].last = true
    return rows
}
