/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { lazy, Suspense, useEffect, useMemo, memo } from "react"
import { createRoot } from "react-dom/client"
import { useDebouncedValue } from "@tanstack/react-pacer"
import { RefreshCw } from "lucide-react"
import { useUI, useDiff, useFields } from "./app/store"
import {
    filter,
    summary,
    byRange,
    byChanges,
    changeSort,
    keyFor,
    rangeDefaults,
    periods,
    type Feed,
} from "./lib/model"
import { Details, Controls, Waterfall, Empty } from "./features/feed/Flow"
import { Header, Profile, Notice } from "./components/Shell"
import { useRoutes } from "./app/router"
import { bootFeed, useMetadata } from "./app/seo"
import { routeLogin } from "./lib/links"
import { gitlab } from "./lib/source"
import { useLocale, useTheme } from "./app/preferences"
import { Stats } from "./features/stats/Stats"
import { Timeline } from "./features/timeline/Timeline"
import "@fontsource-variable/inter/index.css"
import "./styles/base.css"
import "./styles/responsive.css"
import "./styles/art.css"
import "./styles/fonts.css"
import "./styles/motion.css"
import "./features/appearance/personal.css"
import "./features/feed/masonry.css"
import "./features/timeline/axis.css"
import "./features/stats/contributions.css"
import { designVars, restoreDesigns, useDesign } from "./features/appearance/appearance"
import { PictureLayer } from "./features/appearance/Picture"
const ThemeEditor = lazy(() => import("./features/appearance/ThemeEditor"))
const StarStudio = lazy(() => import("./features/stars/StarStudio"))

const Dashboard = memo(function Dashboard({ feed }: { feed: Feed }) {
    const { tab, sort, query, days, repo, status, range, set, busy, load } = useFields(
        "tab",
        "sort",
        "query",
        "days",
        "repo",
        "status",
        "range",
        "set",
        "busy",
        "load",
    )
    const snapshots = useUI((s) => s.tab === "timeline" && s.syncView)
    const { t } = useLocale()
    const [search] = useDebouncedValue(query, { wait: 160 })
    const now = Date.parse(feed.at)
    const repos = useMemo(
        () => [...new Set(feed.items.map((p) => (feed.project ? p.author || "ghost" : p.repo)))].sort(),
        [feed],
    )
    const base = useMemo(
        () => byRange(filter(feed.items, repo, 0, search, sort, now), range, days, now),
        [feed.items, repo, days, range, search, sort, now],
    )
    const needs = !snapshots && !!(range.minLines || range.maxLines || (tab === "flow" && changeSort(sort)))
    const changes = useDiff((s) => (needs ? s.data : null))
    const paused = useDiff((s) => s.paused)
    const all = useMemo(
        () => (snapshots ? feed.items : changes ? byChanges(base, changes, sort, range) : base),
        [base, sort, changes, range, snapshots, feed.items],
    )
    const missing = changes ? base.filter((p) => !changes[keyFor(p)]) : []
    useEffect(() => {
        if (needs) for (const p of base.slice(0, 30)) useDiff.getState().fetch(p, feed)
    }, [needs, base, feed])
    const dateLabel = days
        ? t(periods[days as keyof typeof periods])
        : [range.start || t("不限"), range.end || t("不限")].join(" – ")
    const axes = { created: "创建时间", updated: "更新时间", merged: "合并时间" }
    const counts = useMemo(() => summary(all), [all])
    const timelineMode = tab === "timeline"
    const items = useMemo(
        () => (status === "all" || timelineMode ? all : all.filter((p) => p.state === status)),
        [all, status, timelineMode],
    )
    const stats = useMemo(() => (items === all ? counts : summary(items)), [items, all, counts])
    return (
        <>
            <Profile feed={feed} stats={stats} />
            {feed.partial && tab !== "stars" && !snapshots && (
                <aside className="criteria sample-size">
                    <span>
                        {t(
                            feed.total > feed.items.length
                                ? "最近 {count} / {total} 条 PR"
                                : "已加载 {count} 条 PR",
                            { count: feed.items.length, total: feed.total },
                        )}
                    </span>
                    {!gitlab &&
                        feed.project &&
                        (feed.pages ?? 0) < 10 &&
                        feed.items.length < Math.min(feed.limit ?? 1000, feed.total) && (
                            <button disabled={busy} onClick={() => void load(feed.user.login, "more")}>
                                {t("加载更多")}
                            </button>
                        )}
                </aside>
            )}
            <div className="page-pane">
                {tab === "stars" ? (
                    <Suspense fallback={<div className="empty">{t("正在读取 Star 数据…")}</div>}>
                        <StarStudio key={feed.user.login} feed={feed} />
                    </Suspense>
                ) : (
                    <>
                        <Controls counts={counts} repos={repos} />
                        {!snapshots &&
                        (days || range.minLines || range.maxLines || range.start || range.end) ? (
                            <aside className="criteria">
                                {days || range.start || range.end ? (
                                    <span>
                                        {t(axes[range.axis])} · {dateLabel}
                                    </span>
                                ) : null}
                                {(range.minLines || range.maxLines) && (
                                    <span>
                                        {t("改动量 · {min} 至 {max} 行", {
                                            min: range.minLines || 0,
                                            max: range.maxLines || t("不限"),
                                        })}
                                    </span>
                                )}
                                <button onClick={() => set({ range: rangeDefaults, days: 0 })}>
                                    {t("清除条件")}
                                </button>
                            </aside>
                        ) : null}
                        {missing.length > 0 && (
                            <aside>
                                {t(
                                    range.minLines || range.maxLines
                                        ? "缺少明细的 PR 暂未计入 · {n}"
                                        : "缺少明细的 PR 排在末尾 · {n}",
                                    { n: missing.length },
                                )}
                                {paused ? t("GitHub 请求额度暂时用完，请稍后再同步") : null}
                                <button
                                    disabled={paused}
                                    onClick={() =>
                                        missing.slice(0, 30).forEach((p) => useDiff.getState().fetch(p, feed))
                                    }
                                >
                                    {t("补全明细")}
                                </button>
                            </aside>
                        )}
                        <div className="result-pane">
                            {tab === "flow" ? (
                                <Waterfall key={feed.user.login + "-" + feed.id} items={items} />
                            ) : tab === "timeline" ? (
                                <Timeline items={items} />
                            ) : items.length ? (
                                <Stats items={items} stats={stats} now={now} />
                            ) : (
                                <Empty />
                            )}
                        </div>
                    </>
                )}
            </div>
        </>
    )
})

function App() {
    const { login, feed, busy, selected, load, failedSubject } = useFields(
        "login",
        "feed",
        "busy",
        "selected",
        "load",
        "failedSubject",
    )
    const theme = useTheme()
    const design = useDesign((s) => s.active?.design)
    const editing = useDesign((s) => s.editing)
    const { t, locale } = useLocale()
    useEffect(() => {
        document.documentElement.lang = locale
    }, [locale])
    useRoutes()
    useMetadata()
    useEffect(() => {
        const current = useUI.getState()
        const user = routeLogin(new URL(location.href)) || current.login
        if (!current.feed) void load(user)
        else if (Date.now() - Date.parse(current.feed.at) > 900000) void load(user, "sync")
    }, [load])
    useEffect(() => {
        if (!feed) return
        const interval = window.setInterval(() => {
            if (document.visibilityState === "visible" && !useUI.getState().busy) void load(login, "sync")
        }, 900000)
        return () => clearInterval(interval)
    }, [login, feed, load])
    useEffect(() => {
        if (!feed?.retryAt) return
        const due = feed.retryAt * 1000 + 1500
        const retry = () => {
            if (
                Date.now() >= due &&
                document.visibilityState === "visible" &&
                !useUI.getState().busy &&
                useUI.getState().feed === feed
            )
                void load(login, "sync")
        }
        const timer = window.setTimeout(retry, Math.max(1500, due - Date.now()))
        document.addEventListener("visibilitychange", retry)
        return () => {
            window.clearTimeout(timer)
            document.removeEventListener("visibilitychange", retry)
        }
    }, [feed, login, load])
    return (
        <div
            className="app"
            data-project={feed?.project ? "yes" : undefined}
            data-theme={theme}
            data-motion={design?.motion === false ? "off" : "on"}
            lang={locale}
            style={designVars(design, theme)}
            data-custom={design ? "yes" : undefined}
        >
            {design?.wallpaper && <PictureLayer slot="wallpaper" value={design.wallpaper} />}
            <Header />
            <main className="wrap">
                <Notice />
                {feed ? (
                    <Dashboard feed={feed} />
                ) : (
                    <div className="empty">
                        {busy ? (
                            <>
                                <RefreshCw className="spin" />
                                {t("正在获取 GitHub 公开 PR…")}
                            </>
                        ) : (
                            <button className="primary" onClick={() => void load(failedSubject || login)}>
                                {t("查看 {login} 的公开 PR", { login: failedSubject || login })}
                            </button>
                        )}
                    </div>
                )}
                {selected && <Details key={keyFor(selected) + location.hash} p={selected} />}
                {editing && (
                    <Suspense fallback={null}>
                        <ThemeEditor initialTab={editing} />
                    </Suspense>
                )}
            </main>
        </div>
    )
}
bootFeed()
void restoreDesigns()
createRoot(document.getElementById("root")!).render(<App />)
