/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { memo, useId, useMemo, type Ref } from "react"
import { Star, GitFork } from "lucide-react"
import { artFont } from "../../i18n"
import { clip, width, RoundAvatar, Languages } from "../../components/PullArtwork"
import { repoLeaf, projectOwner, gitlab } from "../../lib/source"
import { Github } from "../../components/Shell"
import { ChartTip, useChartCursor } from "../../components/ChartTip"
import {
    kindName,
    lineDomain,
    nearestDay,
    percent,
    sumStars,
    tickStep,
    timeline,
    type Row,
    type Paint,
} from "./charts"
import { useLocale } from "../../app/preferences"
import type { StarChart } from "../../lib/links"

type ChartProps = { rows: Row[]; paint: Paint; active: string; chart: StarChart }
const faded = (row: Row, active: string) => (active && row.repo !== active ? 0.3 : 1)
const centerY = (index: number, total: number, spacing: number) => 355 + (index - (total - 1) / 2) * spacing

function Stripe({ rows, paint }: ChartProps) {
    const sum = sumStars(rows)
    if (!sum) return <rect y={658} width={1200} height={22} fill={paint.track} />
    return (
        <g>
            {rows.map((r, i) => {
                const offset = sumStars(rows.slice(0, i))
                const x = Math.round((1200 * offset) / sum)
                return (
                    <rect
                        key={r.repo}
                        x={x}
                        y={658}
                        width={Math.round((1200 * (offset + r.total)) / sum) - x}
                        height={22}
                        fill={r.color}
                    />
                )
            })}
        </g>
    )
}

function Bars({ rows, paint, active }: ChartProps) {
    const { num, t } = useLocale()
    const max = Math.max(1, ...rows.map((r) => r.total))
    const rowHeight = Math.min(145, 453 / rows.length)
    const compact = rows.length > 4
    return (
        <g>
            {rows.map((r, i) => {
                const y = centerY(i, rows.length, rowHeight)
                const height = compact ? 12 : 22
                const avatar = compact ? 36 : 50
                const textY = compact ? -3 : -8
                return (
                    <g key={r.repo} transform={`translate(68 ${y})`} opacity={faded(r, active)}>
                        <RoundAvatar
                            x={0}
                            y={textY - avatar * 0.78}
                            size={avatar}
                            login={gitlab ? r.repo : r.repo.split("/")[0]}
                        />
                        <text x={avatar + 16} y={textY} fontSize={compact ? 29 : 34} fontWeight="bold">
                            {clip(r.repo, 585, compact ? 29 : 34, true)}
                            <tspan dx="22" fontWeight="400" fill={paint.secondary} fontSize="24">
                                {t(kindName(r))}
                            </tspan>
                        </text>
                        <text
                            x={1064}
                            y={textY}
                            textAnchor="end"
                            fontSize={compact ? 29 : 36}
                            fontWeight="bold"
                        >
                            {num(r.total)}
                        </text>
                        <rect y={13} width={1064} height={height} rx={height / 2} fill={paint.track} />
                        <rect
                            y={13}
                            width={(1064 * r.total) / max}
                            height={height}
                            rx={height / 2}
                            fill={r.color}
                        />
                    </g>
                )
            })}
        </g>
    )
}

function Columns({ rows, paint, active }: ChartProps) {
    const { num, t } = useLocale()
    const stride = 1000 / rows.length
    const bar = Math.min(156, stride * 0.55)
    const step = tickStep(Math.max(...rows.map((r) => r.total)))
    const y = (value: number) => 524 - (318 * value) / (4 * step)
    return (
        <g>
            {[0, 1, 2, 3, 4].map((tick) => (
                <g key={tick}>
                    <line
                        x1={142}
                        x2={1147}
                        y1={y(tick * step)}
                        y2={y(tick * step)}
                        stroke={paint.track}
                        strokeWidth={2}
                    />
                    <text
                        x={124}
                        y={y(tick * step) + 7}
                        textAnchor="end"
                        fontSize={22}
                        fill={paint.secondary}
                    >
                        {num(tick * step)}
                    </text>
                </g>
            ))}
            {rows.map((r, i) => {
                const x = 143 + stride * (i + 0.5),
                    top = y(r.total)
                const owner = projectOwner(r.repo),
                    name = repoLeaf(r.repo)
                return (
                    <g key={r.repo} opacity={faded(r, active)}>
                        <rect
                            x={x - bar / 2}
                            y={top}
                            width={bar}
                            height={524 - top}
                            rx={Math.min(14, (524 - top) / 3)}
                            fill={r.color}
                        />
                        <text x={x} y={top - 16} textAnchor="middle" fontWeight={700} fontSize={31}>
                            {num(r.total)}
                        </text>
                        <text x={x} y={567} textAnchor="middle" fontWeight={700} fontSize={27}>
                            {clip(name, stride - 10, 27, true)}
                        </text>
                        <text x={x} y={598} textAnchor="middle" fontSize={22} fill={paint.secondary}>
                            {clip(owner, stride - 10, 22)}
                        </text>
                        <text x={x} y={628} textAnchor="middle" fontSize={21} fill={paint.secondary}>
                            {t(kindName(r))}
                        </text>
                    </g>
                )
            })}
        </g>
    )
}

function Donut({ rows, paint, active }: ChartProps) {
    const { t, num } = useLocale()
    const sum = sumStars(rows)
    const focus = rows.find((r) => r.repo === active)
    const widest = Math.max(1, ...rows.map((row) => width(row.repo, 30, true)))
    const size = Math.max(23, Math.min(rows.length > 4 ? 25 : 30, Math.floor((30 * 398) / widest)))
    return (
        <g>
            <circle cx="305" cy="359" r="175" fill="none" stroke={paint.track} strokeWidth="66" />
            {sum > 0 &&
                rows.map((r, i) => {
                    const offset = sumStars(rows.slice(0, i)) / sum
                    const portion = r.total / sum
                    const gap = portion < 1 ? Math.min(0.004, portion / 6) : 0
                    return (
                        <circle
                            key={r.repo}
                            cx="305"
                            cy="359"
                            r="175"
                            fill="none"
                            opacity={faded(r, active)}
                            stroke={r.color}
                            strokeWidth={active === r.repo ? 76 : 66}
                            transform="rotate(-90 305 359)"
                            pathLength={1}
                            strokeDasharray={`${portion - gap} 1`}
                            strokeDashoffset={-offset - gap / 2}
                        />
                    )
                })}
            <text
                x={305}
                y={351}
                textAnchor="middle"
                fontSize={num(focus?.total ?? sum).length > 7 ? 37 : 52}
                fontWeight={700}
            >
                {num(focus?.total ?? sum)}
            </text>
            <text x={305} y={398} textAnchor="middle" fontSize={26} fill={paint.secondary}>
                {focus ? clip(repoLeaf(focus.repo), 230, 26) : sum ? t("合计") + " Stars" : t("尚无 Star")}
            </text>
            {rows.map((r, i) => (
                <g
                    key={r.repo}
                    opacity={faded(r, active)}
                    transform={`translate(580 ${centerY(i, rows.length, Math.min(114, 445 / rows.length))})`}
                >
                    <rect width="22" height="22" y="-19" rx="6" fill={r.color} />
                    <text x="40" y="0" fontSize={size} fontWeight={700}>
                        {clip(r.repo, 407, size, true)}
                    </text>
                    <text x="40" y="31" fontSize="24" fill={paint.secondary}>
                        {num(r.total)} Stars · {t(kindName(r))}
                    </text>
                    <text x="556" y="10" textAnchor="end" fontSize="30" fontWeight="bold">
                        {percent(r.total, sum)}
                    </text>
                </g>
            ))}
        </g>
    )
}

function HistoryLine({ rows, paint, chart, active }: ChartProps) {
    const { num, t } = useLocale()
    const g = useId().replace(/[^a-z0-9]/gi, "")
    const { from, to, low, high, step, items } = useMemo(() => lineDomain(rows, chart), [rows, chart])
    const { x, y, paths, totals } = useMemo(() => {
        const x = (day: number) => (from === to ? 637 : 145 + (990 * (day - from)) / (to - from))
        const y = (n: number) => 495 - (319 * (n - low)) / (high - low)
        const paths = items.map((data) =>
            data.map((item) => x(item.time).toFixed(2) + "," + y(item.count).toFixed(2)).join(" "),
        )
        return { x, y, paths, totals: items.map((data) => data.reduce((sum, p) => sum + p.count, 0)) }
    }, [items, from, to, high, low])
    const timeLabel = (v: number) =>
        chart.axis === "elapsed"
            ? t("第 {n} 天", { n: Math.round(v) + 1 })
            : new Date(v * 86400000).toISOString().slice(0, 10)
    const dates = Array.from({ length: Math.min(5, to - from + 1) }, (_, i) =>
        Math.round(from + (i * (to - from)) / Math.max(1, Math.min(4, to - from))),
    )
    const { mark, bind } = useChartCursor(to - from + 1, t("Star 趋势"))
    const focus = mark ? from + mark.index : to
    const cursor = x(focus)
    const single = items.every((list) => list.length < 2)
    if (items.every((list) => !list.length)) {
        return (
            <text x="600" y="350" fill={paint.secondary} fontSize={34} textAnchor="middle">
                {t("暂无记录")}
            </text>
        )
    }
    return (
        <g>
            {Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + i * step).map(
                (v) => (
                    <g key={v}>
                        <line x1={145} x2={1135} y1={y(v)} y2={y(v)} stroke={paint.track} strokeWidth="2" />
                        <text x={125} y={y(v) + 8} textAnchor="end" fontSize="22" fill={paint.secondary}>
                            {num(v)}
                        </text>
                    </g>
                ),
            )}
            {dates.map((day, i) => (
                <text
                    key={day}
                    x={x(day)}
                    textAnchor={
                        dates.length === 1
                            ? "middle"
                            : i === 0
                              ? "start"
                              : i === dates.length - 1
                                ? "end"
                                : "middle"
                    }
                    y={538}
                    fontSize="23"
                    fill={paint.secondary}
                >
                    {timeLabel(day)}
                </text>
            ))}
            {rows.map((r, i) => {
                const data = items[i]
                const nearest = nearestDay(data, focus)
                return (
                    <g key={r.repo} opacity={faded(r, active)}>
                        {data.length > 1 && (
                            <>
                                <defs>
                                    <linearGradient id={g + i} x2="0" y2="1">
                                        <stop stopColor={r.color} stopOpacity=".4" />
                                        <stop offset="1" stopColor={r.color} stopOpacity=".04" />
                                    </linearGradient>
                                </defs>
                                <polygon
                                    className="history-fill"
                                    fillOpacity={chart.type === "area" ? 1 : 0}
                                    points={
                                        x(data[0].time) +
                                        ",495 " +
                                        paths[i] +
                                        " " +
                                        x(data[data.length - 1].time) +
                                        ",495"
                                    }
                                    fill={`url(#${g + i})`}
                                />
                                <polyline
                                    fill="none"
                                    stroke={r.color}
                                    strokeLinejoin="round"
                                    strokeLinecap="round"
                                    strokeWidth="5"
                                    points={paths[i]}
                                />
                            </>
                        )}
                        {nearest && (
                            <circle
                                cx={x(nearest.time)}
                                cy={y(nearest.count)}
                                r={10}
                                stroke={paint.bg}
                                strokeWidth="3"
                                fill={r.color}
                            />
                        )}
                        {nearest &&
                            single &&
                            !items
                                .slice(0, i)
                                .some(
                                    (points) =>
                                        points[0] && Math.abs(y(points[0].count) - y(nearest.count)) < 27,
                                ) && (
                                <text
                                    x={x(nearest.time) + (x(nearest.time) > 1040 ? -16 : 16)}
                                    textAnchor={x(nearest.time) > 1040 ? "end" : "start"}
                                    y={y(nearest.count) + 7}
                                    fontSize="23"
                                    fill={paint.text}
                                >
                                    {num(nearest.count)}
                                </text>
                            )}
                        <g
                            transform={`translate(${70 + (i % 3) * 362} ${rows.length > 3 ? 586 + Math.floor(i / 3) * 40 : 601})`}
                        >
                            <circle cx="9" cy="-7" r="9" fill={r.color} />
                            <text x="28" fontSize="21">
                                {clip(repoLeaf(r.repo) + " · " + t(kindName(r)), 210, 21)}
                            </text>
                            <text x={319} textAnchor="end" fontSize={23} fontWeight="bold">
                                {nearest
                                    ? chart.daily
                                        ? "+" + num(totals[i])
                                        : num(data.at(-1)?.count ?? 0)
                                    : "—"}
                            </text>
                        </g>
                    </g>
                )
            })}
            {mark && (
                <g data-interactive="">
                    <line
                        x1={cursor}
                        x2={cursor}
                        y1={163}
                        y2={495}
                        stroke={paint.secondary}
                        strokeDasharray="4 4"
                        vectorEffect="non-scaling-stroke"
                    />
                    <ChartTip
                        mark={mark}
                        heading={timeLabel(focus).replaceAll("-", "/")}
                        rows={rows.map((r, i) => {
                            const point = nearestDay(items[i], focus)
                            return {
                                color: r.color,
                                label: r.repo,
                                value: point?.time === focus ? num(point.count) : "—",
                            }
                        })}
                    />
                </g>
            )}
            <rect data-interactive="" x={145} y={156} width={990} height={340} fill="transparent" {...bind} />
        </g>
    )
}

function RepoCard({ row: r, paint }: { row: Row; paint: Paint }) {
    const { num, unit, artDate, t } = useLocale()
    const owner = projectOwner(r.repo),
        name = repoLeaf(r.repo)
    return (
        <>
            <RoundAvatar x={942} y={74} size={182} login={gitlab ? r.repo : owner} />
            <text x={71} y={110} fontSize={39} fill={paint.secondary}>
                {clip(owner + " /", 564, 39)}
                <tspan dx="22" fontSize="26">
                    {t(kindName(r))}
                </tspan>
            </text>
            <text x={67} y={208} fontSize={82} fontWeight="bold" letterSpacing="-2">
                {clip(name, 816, 82, true)}
            </text>
            <text x={72} y={295} fontSize={31} fill={paint.secondary}>
                {clip(
                    r.info?.parent
                        ? t("来源") + " · " + r.info.parent.full_name
                        : r.info?.description || r.repo,
                    1050,
                    31,
                )}
            </text>
            <Star x={70} y={368} size={78} color={paint.gold} fill={paint.gold} strokeWidth={1.5} />
            <text x={174} y={446} fontSize={109} fontWeight="bold" letterSpacing="-3">
                {num(r.total)}
                <tspan fontSize={44} fill={paint.secondary} fontWeight={400} letterSpacing="0" dx={22}>
                    Stars
                </tspan>
            </text>
            <g transform="translate(73 548)" fontSize={29} fill={paint.secondary}>
                {r.info?.language && (
                    <>
                        <circle cx={13} cy={-9} r={13} fill={r.color} />
                        <text x={42}>{clip(r.info.language, 220, 29)}</text>
                    </>
                )}
                {r.info && (
                    <>
                        <GitFork x={282} y={-30} size={35} color={paint.secondary} />
                        <text x={326}>{unit(r.info.forks_count, "fork")}</text>
                    </>
                )}
                <text x={990} textAnchor="end">
                    {artDate(new Date(r.checked * 1000).toISOString())}
                </text>
                <g transform="translate(1010 -34) scale(2.4)" color={paint.secondary}>
                    <Github />
                </g>
            </g>
            <Languages languages={r.languages} muted={r.color} />
        </>
    )
}

export const StarArt = memo(function StarArt(props: ChartProps & { ref?: Ref<SVGSVGElement> }) {
    const { paint, chart, rows, ref } = props
    const { t, artDate, locale } = useLocale()
    const card = chart.type === "card"
    const height = card ? 600 : 680
    const title = t(
        chart.type === "donut"
            ? "仓库 Star 占比"
            : timeline(chart.type)
              ? gitlab && rows.some((r) => r.metric === "retained_visible")
                  ? chart.daily
                      ? "可见 Star · 按加星日"
                      : "可见 Star · 累计趋势"
                  : gitlab && rows.every((r) => r.metric === "retained")
                    ? chart.daily
                        ? "现存 Star · 按加星日"
                        : "现存 Star · 累计趋势"
                    : chart.daily
                      ? "每日新增 Star"
                      : "Star 趋势"
              : "仓库 Star 对比",
    )
    const updated = new Date(Math.max(...rows.map((r) => r.observed ?? r.checked)) * 1000)
    return (
        <svg
            ref={ref}
            className="star-art"
            xmlns="http://www.w3.org/2000/svg"
            width={1200}
            height={height}
            viewBox={`0 0 1200 ${height}`}
            fontFamily={artFont(locale)}
            role="img"
            aria-label={title}
            fill={paint.text}
        >
            <rect width={1200} height={height} fill={paint.bg} />
            {card ? (
                <RepoCard row={rows[0]} paint={paint} />
            ) : (
                <>
                    <g transform="translate(68 58) scale(2.45)" color={paint.text}>
                        <Github />
                    </g>
                    <text x={132} y={98} fontSize={42} fontWeight="bold" letterSpacing="-1">
                        {title}
                    </text>
                    {timeline(chart.type) &&
                        !chart.daily &&
                        rows.some((r) => r.metric === "anchored" || r.metric === "window") && (
                            <text x={132} y={130} fontSize={21} fill={paint.secondary}>
                                {t("估算")}
                            </text>
                        )}
                    {timeline(chart.type) && rows.some((r) => r.metric === "retained_visible") && (
                        <text x={132} y={130} fontSize={21} fill={paint.secondary}>
                            {clip(
                                t("有日期的 Star") +
                                    " " +
                                    rows
                                        .filter((r) => r.metric === "retained_visible")
                                        .map(
                                            (r) =>
                                                (rows.length > 1 ? repoLeaf(r.repo) + " " : "") +
                                                r.sampled +
                                                " / " +
                                                r.total,
                                        )
                                        .join(" · "),
                                980,
                                21,
                            )}
                        </text>
                    )}
                    <text x={1132} y={93} fontSize={26} textAnchor="end" fill={paint.secondary}>
                        {artDate(updated.toISOString())}
                    </text>
                    {chart.type === "bar" ? (
                        <Bars {...props} />
                    ) : chart.type === "column" ? (
                        <Columns {...props} />
                    ) : chart.type === "donut" ? (
                        <Donut {...props} />
                    ) : (
                        <HistoryLine {...props} />
                    )}
                    <Stripe {...props} />
                </>
            )}
        </svg>
    )
})
