/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useMemo, useRef, useState } from "react"
import {
    ChartBar,
    ChartColumn,
    ChartPie,
    ChartSpline,
    ChartArea,
    PanelsTopLeft,
    Plus,
    X,
    Star,
    RotateCcw,
    ArrowUpRight,
    Check,
    ChartNoAxesCombined,
    GitFork,
    FolderGit2,
    ListFilter,
    FileDown,
} from "lucide-react"
import { useDiff, useUI } from "../../app/store"
import {
    cachedCatalog,
    readCatalog,
    cachedStar,
    samples,
    loadStars,
    starFailure,
    type StarEntry,
} from "../../lib/starRequests"
import { summary, periods, type Feed } from "../../lib/model"
import {
    chartNames,
    chartPalettes,
    repoLimit,
    shareUrl,
    starHash,
    defaultChart,
    uniqueRepos,
    type ChartKind,
    type Palette,
    scopeNames,
    type Scope,
} from "../../lib/links"
import { remote } from "../../lib/source"
import { setChart } from "../../app/router"
import {
    palette,
    ranked,
    timeline,
    sumStars,
    type Row,
    repositoryGroups,
    kindName,
    type Catalog,
} from "./charts"
import { StarArt } from "./StarArt"
import { ShareTools, saveFile } from "../../components/ShareTools"
import { starCSV } from "./charts"
import { useLocale } from "../../app/preferences"
import { Avatar } from "../../components/Shell"
import "./stars.css"
import { Fade } from "../../components/Fade"

const chartIcons = {
    bar: ChartBar,
    column: ChartColumn,
    donut: ChartPie,
    line: ChartSpline,
    area: ChartArea,
    card: PanelsTopLeft,
}
const scopeIcons = { original: FolderGit2, fork: GitFork, custom: ListFilter }
type Selection = Record<string, StarEntry>
function useStars(
    feed: Feed,
    catalog: Catalog | null | undefined,
    names: string[],
    days: number | null,
    wait: boolean,
) {
    const login = feed.user.login
    const [request, ask] = useState(() => ({ name: "", time: Date.now() }))
    const [current, update] = useState<{ source: Selection; state: Selection }>()
    const group = names.join(",")
    const known = useMemo(() => samples(feed, catalog, useDiff.getState().data), [feed, catalog])
    const baseline = useMemo(() => {
        const initial: Selection = {}
        for (const name of group.split(",").filter(Boolean)) {
            const saved = cachedStar(login, name, days)
            const item = days === null ? known.get(name.toLowerCase()) : undefined
            if (saved && (!item || saved.checked >= item.checked)) {
                initial[name] = { value: saved }
            } else if (item) {
                const value = { ...item, repo: name }
                const fresh = request.time / 1000 - item.checked < 3600
                const lookupParent = !!item.info?.fork && !item.info.parent
                initial[name] = {
                    value,
                    pending: !fresh || (lookupParent && name === request.name),
                    lookupParent,
                }
            } else initial[name] = { pending: true }
        }
        return initial
    }, [known, login, group, days, request])

    useEffect(() => {
        if (wait) return
        const batch = group.split(",").filter((name) => {
            const seed = baseline[name]
            return name && seed?.pending
        })
        if (!batch.length) return
        const controller = new AbortController()
        const state = { ...baseline }
        void loadStars(login, batch, days, controller.signal, (name, entry) => {
            if (controller.signal.aborted) return
            state[name] = entry.value ? entry : { value: state[name].value, ...entry }
            update({ source: baseline, state: { ...state } })
        })
        return () => controller.abort()
    }, [login, group, baseline, days, wait, request])
    return {
        entry: (name: string) => (current?.source === baseline ? current.state[name] : baseline[name]),
        retry: (name = "") => ask({ name, time: Date.now() }),
    }
}

export default function StarStudio({
    feed,
    onRepos,
}: {
    feed: Feed
    onRepos: (repos?: Catalog["repos"]) => void
}) {
    const { t, issue, num, locale } = useLocale()
    const chart = useUI((s) => s.chart)
    const login = feed.user.login
    const available = useMemo(() => summary(feed.items).repos.map(([name]) => name), [feed.items])
    const [catalog, store] = useState<Catalog | null | undefined>(() => cachedCatalog(login))
    useEffect(() => {
        if (!catalog?.repos.length) return
        onRepos(catalog.repos)
        return () => onRepos()
    }, [catalog, onRepos])
    const [version, refresh] = useState(0)
    const [catalogError, markCatalogError] = useState<StarEntry>()
    const skipCatalog = !!feed.project || (chart.scope === "custom" && chart.repos.length > 0)
    useEffect(() => {
        if (skipCatalog) return
        const controller = new AbortController()
        void readCatalog(login, controller.signal)
            .then((result) => {
                if (!controller.signal.aborted) {
                    store(result)
                    markCatalogError(undefined)
                }
            })
            .catch((e) => {
                if (!controller.signal.aborted) {
                    store(null)
                    markCatalogError(starFailure(e))
                }
            })
        return () => controller.abort()
    }, [login, version, skipCatalog])
    const reason = (entry: StarEntry) =>
        entry.retryAt
            ? t("本次请求受限，可在 {time} 后重试", {
                  time: new Date(entry.retryAt * 1000).toLocaleTimeString(locale, { hour12: false }),
              })
            : issue(entry.error || "未能加载仓库数据")
    const groups = useMemo(
        () => repositoryGroups(login, catalog?.repos ?? [], available),
        [login, catalog, available],
    )
    const defaultGroup = groups.original.length ? "original" : groups.fork.length ? "fork" : "custom"
    const requested = feed.project
        ? "custom"
        : chart.scope === "auto"
          ? chart.repos.length
              ? "custom"
              : defaultGroup
          : chart.scope
    const scope: Scope =
        catalog !== undefined &&
        requested !== "custom" &&
        chart.repos.some((name) => !groups[requested].includes(name))
            ? "custom"
            : requested
    const loading = !skipCatalog && catalog === undefined && !chart.repos.length
    const selected = chart.repos.length
        ? chart.repos
        : feed.project && chart.scope !== "custom"
          ? [login]
          : loading || scope === "custom"
            ? []
            : groups[scope].slice(0, repoLimit)
    const repoSet = new Set(selected.map((name) => name.toLowerCase()))
    const history = timeline(chart.type)
    const { entry, retry } = useStars(
        feed,
        catalog,
        selected,
        history ? chart.days : null,
        !skipCatalog && catalog === undefined,
    )
    const art = useRef<SVGSVGElement>(null)
    const [text, change] = useState("")
    const [error, warn] = useState("")
    const [active, focus] = useState("")
    const paint = palette[chart.style]
    const rows: Row[] = selected.flatMap((name, i) => {
        const value = entry(name)?.value
        return value ? [{ ...value, color: paint.series[i] }] : []
    })
    const pending = loading || selected.some((name) => !entry(name) || entry(name)?.pending)
    const failed = selected.some((name) => entry(name)?.error)
    const card = chart.type === "card"
    const visible = card ? rows.filter((r) => r.repo === selected[0]) : history ? rows : ranked(rows)
    const official = !!visible.length && visible.every((r) => r.source !== "local")
    const daily = !!chart.daily && official
    const partial = visible.some((r) => r.partial || r.more)
    const share = shareUrl(login, starHash({ ...chart, scope, repos: selected }))
    const markdown = [
        `![${t("Star 图")}]({image})`,
        ...visible
            .filter((r) => r.metric === "retained_visible")
            .map((r) => `\n${r.repo} · ${t("有日期的 Star")} ${r.sampled} / ${r.total}`),
        "",
        `| ${t("仓库")} | ${t("类型")} | Stars | ${t("日期")} |`,
        "| --- | --- | ---: | --- |",
        ...visible.map(
            (r) =>
                `| [${r.repo}](${remote(r.repo)}) | ${t(kindName(r))} | ${r.total} | ${new Date(r.checked * 1000).toISOString().slice(0, 10)} |`,
        ),
    ].join("\n")
    const candidates = (feed.project ? [login] : groups[scope]).filter(
        (name) => !repoSet.has(name.toLowerCase()) && name.toLowerCase().includes(text.toLowerCase()),
    )
    function choose(names: string[]) {
        warn("")
        focus("")
        const mixed = names.some((name) => !groups[scope].includes(name))
        setChart({ ...chart, scope: mixed ? "custom" : scope, repos: names })
    }
    function add(value: string) {
        const name = uniqueRepos([value])[0]
        if (!name) return warn("请输入 owner/repo 或 GitHub 仓库链接")
        if (repoSet.has(name.toLowerCase())) return warn("仓库已在列表中")
        if (selected.length >= repoLimit) return warn("最多可同时对比 6 个仓库")
        if (feed.project && card && selected.length === 1) {
            warn("")
            focus("")
            setChart({ ...chart, type: "bar", scope: "custom", repos: [...selected, name] })
        } else choose(card ? [name, ...selected] : [...selected, name])
        change("")
    }
    return (
        <section className="studio">
            <div className="studio-title">
                <div>
                    <h1>{t("Star 图")}</h1>
                    <p>
                        {t("所选合计")} {pending ? "…" : num(sumStars(visible))} Stars
                    </p>
                </div>
                <ShareTools
                    art={art}
                    url={share}
                    name={(card ? selected[0] || login : login).replaceAll("/", "-") + "-stars-" + chart.type}
                    disabled={pending || !visible.length}
                    markdown={markdown}
                />
            </div>
            {!feed.project && (
                <div className="source-bar">
                    <div className="sources">
                        {(Object.keys(scopeNames) as Scope[]).map((group) => {
                            const Icon = scopeIcons[group]
                            return (
                                <button
                                    key={group}
                                    aria-pressed={!loading && group === scope}
                                    onClick={() => {
                                        if (scope === group) return
                                        change("")
                                        warn("")
                                        focus("")
                                        setChart({
                                            ...chart,
                                            scope: group,
                                            repos: [],
                                        })
                                    }}
                                >
                                    <Icon size={16} />
                                    {t(scopeNames[group])}
                                    {group !== "custom" && (
                                        <b>
                                            {catalog === undefined
                                                ? "…"
                                                : catalog === null
                                                  ? "—"
                                                  : groups[group].length}
                                        </b>
                                    )}
                                </button>
                            )
                        })}
                    </div>
                </div>
            )}
            {!skipCatalog && catalog === null && (
                <aside>
                    {catalogError?.retryAt ? reason(catalogError) : t("未能读取名下仓库")}
                    <button onClick={() => refresh(version + 1)}>{t("重试")}</button>
                </aside>
            )}
            {(catalog?.partial || catalog?.warning) && (
                <aside>
                    {catalog.partial
                        ? t("公开仓库列表未完全加载，统计仅包含已加载部分。")
                        : t(catalog.warning || "")}
                </aside>
            )}
            <div className="studio-grid">
                <section className="studio-drawing panel">
                    <div className="chart-kinds" aria-label={t("图表类型")}>
                        {(Object.keys(chartNames) as ChartKind[]).map((type) => {
                            const Icon = chartIcons[type]
                            return (
                                <button
                                    key={type}
                                    onClick={() =>
                                        setChart({
                                            ...chart,
                                            type,
                                            days: timeline(type) && !history && !chart.days ? 90 : chart.days,
                                        })
                                    }
                                    aria-pressed={chart.type === type}
                                >
                                    <Icon size={16} />
                                    {t(chartNames[type])}
                                </button>
                            )
                        })}
                    </div>
                    {history && (
                        <div className="time-picks">
                            <div className="trend-metric">
                                <button
                                    aria-pressed={!daily}
                                    onClick={() => setChart({ ...chart, daily: false })}
                                >
                                    {t("累计趋势")}
                                </button>
                                <button
                                    aria-pressed={daily}
                                    disabled={!official}
                                    onClick={() => setChart({ ...chart, daily: true })}
                                >
                                    {t("每日新增")}
                                </button>
                            </div>
                            <select
                                aria-label={t("时间轴")}
                                value={chart.axis}
                                onChange={(e) =>
                                    setChart({
                                        ...chart,
                                        axis: e.target.value === "elapsed" ? "elapsed" : "date",
                                    })
                                }
                            >
                                <option value="date">{t("日期")}</option>
                                <option value="elapsed">{t("相对天数")}</option>
                            </select>
                            <select
                                aria-label={t("时间范围")}
                                value={chart.days}
                                onChange={(e) => setChart({ ...chart, days: Number(e.target.value) })}
                            >
                                {Object.entries(periods).map(([v, label]) => (
                                    <option key={v} value={v}>
                                        {t(label)}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                    {card && selected.length > 1 && (
                        <div className="time-picks">
                            <label>{t("显示仓库")}</label>
                            <select
                                aria-label={t("显示仓库")}
                                value={selected[0]}
                                onChange={(e) =>
                                    choose([e.target.value, ...selected.filter((v) => v !== e.target.value)])
                                }
                            >
                                {selected.map((name) => (
                                    <option key={name}>{name}</option>
                                ))}
                            </select>
                        </div>
                    )}
                    <div className="studio-frame" aria-label={t("图表预览")}>
                        <Fade
                            value={
                                share.replace("#stars/area", "#stars/line") +
                                (visible.length ? "-chart" : "-loading")
                            }
                        >
                            {visible.length ? (
                                <StarArt
                                    ref={art}
                                    rows={visible}
                                    chart={chart.daily && !daily ? { ...chart, daily: false } : chart}
                                    paint={paint}
                                    active={active}
                                />
                            ) : (
                                <div className="empty">
                                    <ChartNoAxesCombined size={32} />
                                    {pending
                                        ? t("正在读取 Star 数据…")
                                        : failed
                                          ? t("未能加载仓库数据")
                                          : t(
                                                scope === "custom"
                                                    ? "请选择仓库或输入公开仓库地址"
                                                    : "此分组暂无仓库",
                                            )}
                                    {!pending && !failed && scope !== "custom" && (
                                        <button
                                            onClick={() => setChart({ ...chart, repos: [], scope: "custom" })}
                                        >
                                            {t("选择其他项目")}
                                        </button>
                                    )}
                                </div>
                            )}
                        </Fade>
                    </div>
                    <div className="studio-appearance">
                        <div className="chart-swatches" aria-label={t("图表配色")}>
                            {(Object.keys(palette) as Palette[]).map((k) => (
                                <button
                                    key={k}
                                    aria-pressed={chart.style === k}
                                    onClick={() => setChart({ ...chart, style: k })}
                                >
                                    <i style={{ background: palette[k].bg, color: palette[k].text }}>
                                        {k === chart.style && <Check size={13} />}
                                    </i>
                                    {t(chartPalettes[k])}
                                </button>
                            ))}
                        </div>
                        <div className="graph-info">
                            {pending ? (
                                <small>{t("正在读取 Star 数据…")}</small>
                            ) : failed ? (
                                <small>{t("数据不完整")}</small>
                            ) : null}
                            {partial && (
                                <button className="retry-history" disabled={pending} onClick={() => retry()}>
                                    {t("继续加载历史")}
                                </button>
                            )}
                            {history && visible.length > 0 && (
                                <button
                                    className="save-history"
                                    title={t("下载历史数据")}
                                    disabled={pending}
                                    onClick={() => {
                                        saveFile(
                                            new Blob([starCSV(visible)], { type: "text/csv;charset=utf-8" }),
                                            login.replaceAll("/", "-") + "-star-history.csv",
                                        )
                                    }}
                                >
                                    <FileDown size={15} />
                                    CSV
                                </button>
                            )}
                        </div>
                    </div>
                </section>
                <section className="panel repo-editor">
                    <h3>
                        {t("对比仓库")}
                        <span>
                            {selected.length}/{repoLimit}
                        </span>
                        <button
                            aria-label={t("恢复默认")}
                            title={t("恢复默认")}
                            onClick={() => {
                                warn("")
                                focus("")
                                setChart(defaultChart(login))
                                change("")
                            }}
                        >
                            <RotateCcw size={16} />
                        </button>
                    </h3>
                    <form
                        onSubmit={(e) => {
                            e.preventDefault()
                            add(text)
                        }}
                    >
                        <input
                            type="text"
                            spellCheck={false}
                            aria-label={t("添加仓库")}
                            placeholder={t("所有者/仓库名")}
                            value={text}
                            onChange={(e) => {
                                change(e.target.value)
                                warn("")
                            }}
                        />
                        <button className="primary" aria-label={t("添加仓库")}>
                            <Plus size={19} />
                        </button>
                    </form>
                    {error && (
                        <small role="alert" className="closed">
                            {t(error)}
                        </small>
                    )}
                    <div className="repo-series" aria-label={t("已选仓库")} onMouseLeave={() => focus("")}>
                        {selected.map((name, i) => {
                            const state = entry(name)
                            const parent = state?.value?.info?.parent?.full_name
                            return (
                                <div
                                    key={name}
                                    onMouseEnter={() => focus(name)}
                                    className={"series-row" + (card && i === 0 ? " primary-repo" : "")}
                                >
                                    <i style={{ background: paint.series[i] }} />
                                    <div>
                                        <a href={remote(name)} target="_blank" rel="noreferrer" title={name}>
                                            <span>{name}</span>
                                            <ArrowUpRight size={13} />
                                        </a>
                                        {state?.error ? (
                                            <button className="repo-retry" onClick={() => retry(name)}>
                                                {reason(state)} · {t("重试")}
                                            </button>
                                        ) : (
                                            <span>
                                                <Star size={13} />
                                                {state?.value ? num(state.value.total) : "…"}
                                                {history && state?.value?.source === "github" && (
                                                    <span className="open" title={t("本次新增")}>
                                                        +
                                                        {num(
                                                            state.value.points.reduce(
                                                                (n, p) => n + (p.added ?? 0),
                                                                0,
                                                            ),
                                                        )}
                                                    </span>
                                                )}
                                                {state?.value && (
                                                    <small className="kind-label">
                                                        {t(kindName(state.value))}
                                                    </small>
                                                )}
                                                {state?.value && history && (
                                                    <small>
                                                        {t(
                                                            state.value.source === "github"
                                                                ? "GitHub"
                                                                : state.value.source === "gitlab"
                                                                  ? state.value.metric === "retained_visible"
                                                                      ? "有日期的 Star"
                                                                      : "当前保留的 Star"
                                                                  : "本地记录",
                                                        )}
                                                    </small>
                                                )}
                                                {!!state?.value?.sampled && (
                                                    <small>
                                                        {num(state.value.sampled)}/{num(state.value.total)}
                                                    </small>
                                                )}
                                            </span>
                                        )}
                                        {state?.lookupParent && !state.pending && (
                                            <button className="fork-parent" onClick={() => retry(name)}>
                                                <GitFork size={13} />
                                                {t("来源")}
                                            </button>
                                        )}
                                        {parent && (
                                            <button
                                                className="fork-parent"
                                                title={t("对比上游")}
                                                onClick={() => {
                                                    setChart({
                                                        ...chart,
                                                        type: "bar",
                                                        scope: "custom",
                                                        repos: [name, parent],
                                                    })
                                                    focus("")
                                                }}
                                            >
                                                <GitFork size={13} />
                                                <span>
                                                    {t("来源")} · {parent}
                                                </span>
                                            </button>
                                        )}
                                        {state?.value?.warning && <small>{issue(state.value.warning)}</small>}
                                    </div>
                                    <button
                                        disabled={
                                            selected.length === 1 &&
                                            ((!feed.project && scope !== "custom") ||
                                                (!!feed.project && chart.scope !== "custom"))
                                        }
                                        title={t("移除 {repo}", { repo: name })}
                                        onClick={() => choose(selected.filter((v) => v !== name))}
                                    >
                                        <X size={15} />
                                    </button>
                                </div>
                            )
                        })}
                    </div>
                    {selected.length < repoLimit && candidates.length > 0 && (
                        <div className="suggested">
                            <small>{t("选择其他项目")}</small>
                            {candidates.slice(0, 6).map((r) => (
                                <button key={r} onClick={() => add(r)}>
                                    <Avatar login={r} />
                                    <span>{r}</span>
                                    <Plus size={14} />
                                </button>
                            ))}
                        </div>
                    )}
                </section>
            </div>
        </section>
    )
}
