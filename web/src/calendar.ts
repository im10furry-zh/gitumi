/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

export type Period = { year: number; month: number }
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
    const date = localPeriod(stamp)
    return date.year === period.year && (!period.month || date.month === period.month)
}
