/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { lazy, Suspense, useEffect, useMemo, memo, useState } from "react"
import type { Issue, RepoInfo } from "../../shared/api"
import { createRoot } from "react-dom/client"
import { useDebouncedValue } from "@tanstack/react-pacer"
import { RefreshCw } from "lucide-react"
import { useUI, useDiff, useFields, loadDetails, cancelNavigation } from "./app/store"
import {
    filter,
    summary,
    statusCounts,
    byRange,
    byChanges,
    changeSort,
    keyFor,
    rangeDefaults,
    periods,
    type Feed,
} from "./lib/model"
import { Details, Controls, Waterfall, Empty } from "./features/feed/Flow"
import { useFeedEntrance } from "./features/feed/entrance"
import { Header, Profile, Notice } from "./components/Shell"
import { useRoutes } from "./app/router"
import { bootFeed, useMetadata } from "./app/seo"
import { routeLogin } from "./lib/links"
import { hasNextPage } from "./lib/requests"
import { detailBatch } from "./lib/changes"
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
const Issues = lazy(() => import("./features/issues/Issues").then((module) => ({ default: module.Issues })))
const ThemeEditor = lazy(() => import("./features/appearance/ThemeEditor"))
const StarStudio = lazy(() => import("./features/stars/StarStudio"))

const Dashboard = memo(function Dashboard({ feed }: { feed: Feed }) {
    useFeedEntrance(feed.user.login.toLowerCase())
    const [issueItems, setIssueItems] = useState<Issue[]>([])
    const [starRepos, setStarRepos] = useState<RepoInfo[]>()
    useMetadata(feed, issueItems, starRepos)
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
    const { t, locale } = useLocale()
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
    const needs =
        !snapshots &&
        tab !== "issues" &&
        tab !== "stars" &&
        !!(range.minLines || range.maxLines || (tab === "flow" && changeSort(sort)))
    const changes = useDiff((s) => (needs ? s.data : null))
    const until = useDiff((s) => (needs ? s.pausedUntil : 0))
    const loading = useDiff((s) => needs && s.loading)
    const all = useMemo(
        () => (snapshots ? feed.items : changes ? byChanges(base, changes, sort, range) : base),
        [base, sort, changes, range, snapshots, feed.items],
    )
    const missing = changes ? base.filter((p) => !changes[keyFor(p)]) : []
    useEffect(() => {
        if (!needs) return
        const known = useDiff.getState().data
        let current = true
        loadDetails(
            feed,
            base.filter((p) => !known[keyFor(p)]),
            () => current,
        )
        return () => {
            current = false
        }
    }, [needs, base, feed])
    const dateLabel = days
        ? t(periods[days as keyof typeof periods])
        : [range.start || t("不限"), range.end || t("不限")].join(" – ")
    const axes = { created: "创建时间", updated: "更新时间", merged: "合并时间" }
    // The profile describes the loaded feed. Filters only affect the results below it.
    const overview = useMemo(() => summary(feed.items), [feed.items])
    const counts = useMemo(() => statusCounts(all), [all])
    const timelineMode = tab === "timeline"
    const items = useMemo(
        () => (status === "all" || timelineMode ? all : all.filter((p) => p.state === status)),
        [all, status, timelineMode],
    )
    return (
        <>
            {tab === "issues" ? (
                <Profile feed={feed} issues={issueItems} />
            ) : (
                <Profile feed={feed} stats={overview} />
            )}
            {feed.partial && tab !== "stars" && tab !== "issues" && !snapshots && (
                <aside className="criteria sample-size">
                    <span>
                        {t(
                            feed.total > feed.items.length
                                ? "最近 {count} / {total} 条 PR"
                                : "已加载 {count} 条 PR",
                            { count: feed.items.length, total: feed.total },
                        )}
                    </span>
                    {hasNextPage(feed) && (
                        <button disabled={busy} onClick={() => void load(feed.user.login, "more")}>
                            {t("加载更多")}
                        </button>
                    )}
                </aside>
            )}
            <div className="page-pane">
                {tab === "issues" ? (
                    <Suspense fallback={<div className="empty">{t("正在加载…")}</div>}>
                        <Issues
                            key={feed.user.login + "-" + (feed.id === 0 ? "summary" : "feed")}
                            feed={feed}
                            onItems={setIssueItems}
                        />
                    </Suspense>
                ) : tab === "stars" ? (
                    <Suspense fallback={<div className="empty">{t("正在读取 Star 数据…")}</div>}>
                        <StarStudio key={feed.user.login} feed={feed} onRepos={setStarRepos} />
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
                                {until
                                    ? t("改动明细暂缓，可在 {time} 后重试", {
                                          time: new Date(until * 1000).toLocaleTimeString(locale, {
                                              hour12: false,
                                          }),
                                      })
                                    : null}
                                <button
                                    disabled={!!until || loading}
                                    onClick={() => loadDetails(feed, missing)}
                                >
                                    {loading
                                        ? t("正在加载…")
                                        : t("补全 {count} 条明细", {
                                              count: Math.min(detailBatch, missing.length),
                                          })}
                                </button>
                            </aside>
                        )}
                        <div className="result-pane">
                            {tab === "flow" ? (
                                <Waterfall key={feed.user.login} items={items} />
                            ) : tab === "timeline" ? (
                                <Timeline items={items} />
                            ) : items.length ? (
                                <Stats items={items} now={now} />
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
    const issueView = useUI((s) => s.tab === "issues")
    const theme = useTheme()
    const design = useDesign((s) => s.active?.design)
    const editing = useDesign((s) => s.editing)
    const { t, locale } = useLocale()
    useEffect(() => {
        document.documentElement.lang = locale
    }, [locale])
    useEffect(() => {
        window.addEventListener("popstate", cancelNavigation)
        return () => window.removeEventListener("popstate", cancelNavigation)
    }, [])
    useRoutes()
    useEffect(() => {
        if (issueView) return
        const current = useUI.getState()
        const user = routeLogin(new URL(location.href)) || current.login
        if (!current.feed?.id) void load(user)
        else if (
            !current.feed.retryAt &&
            !current.feed.warning &&
            Date.now() - Date.parse(current.feed.at) > 900000
        )
            void load(user, "sync")
    }, [load, issueView])
    useEffect(() => {
        if (!feed || feed.retryAt) return
        const interval = window.setInterval(() => {
            if (document.visibilityState !== "visible" || useUI.getState().busy) return
            if (issueView) useUI.setState((s) => ({ issueRefresh: s.issueRefresh + 1 }))
            else void load(login, "sync")
        }, 900000)
        return () => clearInterval(interval)
    }, [login, feed, load, issueView])
    useEffect(() => {
        if (issueView || !feed?.retryAt) return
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
    }, [feed, login, load, issueView])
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
                {feed && (feed.id || issueView) ? (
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
if (location.pathname === "/oauth/github/callback") {
    void import("./features/github/authorize").then(({ relay }) => relay())
} else {
    bootFeed()
    void restoreDesigns()
    createRoot(document.getElementById("root")!).render(<App />)
}
