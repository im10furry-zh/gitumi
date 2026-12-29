/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useMemo } from "react"
import { ChartColumn } from "lucide-react"
import { trend, statuses, type PR, type summary } from "../../lib/model"
import { useFields } from "../../app/store"
import { useLocale } from "../../app/preferences"
import { ChartTip, useChartCursor } from "../../components/ChartTip"
import { Contributions } from "./Contributions"

export function Stats({
    items,
    stats,
    now,
}: {
    items: PR[]
    stats: ReturnType<typeof summary>
    now: number
}) {
    const { t, day } = useLocale()
    const { days: period, range } = useFields("days", "range")
    const days = range.axis === "created" ? period : 0
    const { buckets, step } = useMemo(() => trend(items, now, days), [items, now, days])
    const peak = Math.max(1, ...buckets.map((b) => b.total))
    const { mark, bind } = useChartCursor(buckets.length, t("PR 创建趋势"), true)
    const b = mark ? buckets[mark.index] : undefined
    const types = ["open", "merged", "closed"] as const
    const colors = { open: "var(--green)", merged: "var(--merged)", closed: "var(--red)" }
    return (
        <div className="stats">
            <section className="panel">
                <h3>
                    <ChartColumn size={18} />
                    {t("PR 创建趋势")}
                </h3>
                <div className="chart" {...bind}>
                    {mark && b && (
                        <>
                            <i className="guide" style={{ left: mark.fraction * 100 + "%" }} />
                            <ChartTip
                                mark={mark}
                                heading={
                                    step === 1
                                        ? day(b.start)
                                        : day(b.start) +
                                          " – " +
                                          day((buckets[mark.index + 1]?.start ?? now + 1) - 1)
                                }
                                rows={types.map((k) => ({
                                    label: t(statuses[k]),
                                    color: colors[k],
                                    value: String(b[k]),
                                }))}
                            />
                        </>
                    )}
                    {buckets.map((v) => (
                        <div key={v.start}>
                            {types.map((s) => (
                                <i className={s} key={s} style={{ height: (v[s] / peak) * 100 + "%" }} />
                            ))}
                        </div>
                    ))}
                </div>
                <div className="axis">
                    <span>{day(buckets[0].start)}</span>
                    <span>{day(now)}</span>
                </div>
                <div className="legend">
                    <span className="open">
                        {t("进行中")} {stats.open}
                    </span>
                    <span className="merged">
                        {t("已合并")} {stats.merged}
                    </span>
                    <span className="closed">
                        {t("已关闭")} {stats.closed}
                    </span>
                </div>
            </section>
            <Contributions items={items} />
        </div>
    )
}
