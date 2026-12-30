/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react"
import { useDebouncedValue } from "@tanstack/react-pacer"
import { Virtuoso } from "react-virtuoso"
import {
    ArrowDownWideNarrow,
    ArrowUpRight,
    BookMarked,
    ChevronDown,
    CircleDot,
    CircleCheck,
    Inbox,
    LoaderCircle,
    MessageSquare,
    Plus,
    Search,
    Tag,
    Users,
    X,
} from "lucide-react"
import type { Feed, Issue, IssuePage } from "../../../../shared/api.ts"
import { useUI } from "../../app/store"
import { openIssues } from "../../app/router"
import { useLocale } from "../../app/preferences"
import { Avatar, Option, Popup } from "../../components/Shell"
import { FilterOptions, longList, caption, type Choice } from "../../components/FilterOptions"
import { pagePath } from "../../lib/links"
import { api, MemoryCache, cacheBudget, onRequestReset, RequestError } from "../../lib/requests"
import { sorts, statuses } from "../../lib/model"
import { switchView } from "../../lib/motion"
import {
    choices,
    defaults,
    issueApi,
    issueKey,
    issuePath,
    issueReference,
    issueURL,
    joinPages,
    selectIssues,
    type IssueOrder,
    type Reference,
    type Selection,
} from "./model"
import { IssueDetail } from "./IssueDetail"
import "./issues.css"

const cache = new MemoryCache<IssuePage>(3, 60_000, cacheBudget(3))
onRequestReset(() => cache.clear())
const orders: IssueOrder[] = ["updated", "created", "oldest", "comments"]
const states = ["all", "open", "closed"] as const
const empty: Issue[] = []

type Progress = { version: string; page?: IssuePage; request: number; error?: string; retryAt?: number }
function useIssues(feed: Feed) {
    const login = feed.user.login
    const refresh = useUI((s) => s.issueRefresh)
    // A direct issue link can recreate the profile without loading a PR
    // snapshot. Its timestamp has no bearing on the cached issue list.
    const version = login.toLowerCase() + ":" + refresh
    const [progress, set] = useState<Progress>(() => {
        const page = cache.get(version)
        return { version, page, request: page ? 0 : 1 }
    })
    const next = version !== progress.version ? 1 : progress.request
    useEffect(() => {
        if (!next) return
        const controller = new AbortController()
        void api<IssuePage>(issueApi(login, next), controller.signal)
            .then((result) => {
                if (controller.signal.aborted) return
                const page = joinPages(login, progress.page, result)
                if (!page.warning && !page.retryAt && page.items.length) cache.set(version, page)
                set({ version, page, request: 0 })
            })
            .catch((e) => {
                if (controller.signal.aborted) return
                set({
                    version,
                    page: progress.page,
                    request: 0,
                    error: e instanceof RequestError ? e.message : "未能加载 Issue",
                    retryAt: e instanceof RequestError ? e.retryAt : undefined,
                })
            })
        return () => controller.abort()
    }, [version, login, next, progress.page])
    return {
        page: progress.page,
        loading: !!next,
        error: progress.error,
        retryAt: progress.retryAt,
        request: (n: number) => set({ version, page: progress.page, request: n }),
    }
}

function Select({
    icon,
    label,
    value,
    title,
    change,
    items,
    all,
    children,
}: {
    icon: ReactNode
    label: string
    value: string
    title: string
    change: (s: string) => void
    items?: Choice[]
    all?: string
    children?: ReactNode
}) {
    if (items && items.length > longList)
        return (
            <Popup
                label={label}
                className="issue-choice"
                button={
                    <>
                        {icon}
                        <span>{title}</span>
                        <ChevronDown size={14} />
                    </>
                }
            >
                <Option chosen={!value} onClick={() => change("")}>
                    {all}
                </Option>
                <FilterOptions items={items} value={value} change={change} />
            </Popup>
        )
    return (
        <label className="control issue-select">
            {icon}
            <span>{title}</span>
            <ChevronDown size={14} />
            <select aria-label={label} value={value} onChange={(e) => change(e.currentTarget.value)}>
                {items && <option value="">{all}</option>}
                {items?.map((item) => {
                    const name = typeof item === "string" ? item : item[0]
                    return (
                        <option key={name} value={name}>
                            {caption(item)}
                        </option>
                    )
                })}
                {children}
            </select>
        </label>
    )
}

const Item = memo(function Item({
    row,
    login,
    project,
    open,
    filter,
}: {
    row: Issue
    login: string
    project: boolean
    open: (row: Issue) => void
    filter: (v: Partial<Selection>) => void
}) {
    const { t, unit, num, date, relative } = useLocale()
    const author = project ? "@" + row.author : row.repo
    const Icon = row.state === "open" ? CircleDot : CircleCheck
    return (
        <div className="issue-row">
            <Icon size={18} className={"issue-icon " + row.state} aria-label={t(statuses[row.state])} />
            <div className="issue-summary">
                <div className="issue-title">
                    <a
                        href={issuePath(login, row)}
                        title={row.title}
                        onClick={(e) => {
                            if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return
                            e.preventDefault()
                            open(row)
                        }}
                    >
                        {row.title}
                    </a>
                    {row.labels.length > 0 && (
                        <div className="issue-labels">
                            {row.labels.slice(0, 3).map((tag) => (
                                <button
                                    key={tag}
                                    type="button"
                                    onClick={() => filter({ label: tag })}
                                    title={tag}
                                >
                                    {tag}
                                </button>
                            ))}
                            {row.labels.length > 3 && (
                                <span title={row.labels.slice(3).join(", ")}>+{row.labels.length - 3}</span>
                            )}
                        </div>
                    )}
                </div>
                <div className="issue-meta">
                    <button onClick={() => filter({ group: project ? row.author : row.repo })} title={author}>
                        <Avatar login={project ? row.author : row.repo} />
                        <span>{author}</span>
                    </button>
                    <span>#{row.number}</span>
                    <time dateTime={row.updated} title={t("更新于 {time}", { time: date(row.updated) })}>
                        {relative(row.updated)}
                    </time>
                </div>
            </div>
            <span className="issue-comments" title={unit(row.comments, "comment")}>
                <MessageSquare size={15} />
                {num(row.comments)}
            </span>
            <a
                className="issue-external"
                href={issueURL(row.repo, row.number)}
                target="_blank"
                rel="noreferrer"
                title={t("在 GitHub 上打开")}
                aria-label={t("在 GitHub 上打开")}
            >
                <ArrowUpRight size={17} />
            </a>
        </div>
    )
})

export function Issues({ feed, onItems }: { feed: Feed; onItems: (items: Issue[]) => void }) {
    const { t, locale, issue: translate, num } = useLocale()
    const login = feed.user.login
    const project = login.includes("/")
    const { page, loading, error, retryAt, request } = useIssues(feed)
    const items = page?.items ?? empty
    useLayoutEffect(() => {
        onItems(items)
        return () => onItems(empty)
    }, [items, onItems])
    const [selected, select] = useState<Selection>(defaults)
    const [term] = useDebouncedValue(selected.term, { wait: 150 })
    const { status, label, group, order } = selected
    const { rows, counts } = useMemo(
        () => selectIssues(items, { status, label, group, order, term }, project),
        [items, status, label, group, order, term, project],
    )
    const { groups, labels } = useMemo(() => choices(items, project), [items, project])
    const target = useUI((s) => s.issueTarget)
    const visible = target ? items.find((row) => issueKey(row) === issueKey(target)) : undefined
    const open = useCallback((row: Reference) => openIssues(issuePath(login, row)), [login])
    const close = () => {
        if (useUI.getState().issueTarget !== target) return
        if (history.state?.fromIssueList) history.back()
        else {
            history.replaceState(null, "", pagePath(login, "issues"))
            useUI.setState({ issueTarget: undefined, selectedIssue: undefined })
        }
    }
    const change = useCallback(
        (patch: Partial<Selection>) =>
            switchView(() => select((prev) => ({ ...prev, ...patch })), "dashboard"),
        [],
    )
    const filtered = !!(selected.group || selected.label || selected.term || selected.status !== "all")
    const until = retryAt ?? page?.retryAt
    const notice = until
        ? t("本次请求受限，可在 {time} 后重试", {
              time: new Date(until * 1000).toLocaleTimeString(locale, { hour12: false }),
          })
        : translate(error || page?.warning || "")
    const groupLabel = project ? t("全部贡献者") : t("全部仓库")
    // GitLab issues use #, even though GitLab merge requests use !.
    const searchLabel = t("搜索 Issue、#编号…").replace("!", "#")
    return (
        <>
            <div className="issues">
                <div className="issues-controls">
                    <div className="tabs">
                        {states.map((k) => (
                            <button
                                key={k}
                                aria-pressed={selected.status === k}
                                onClick={() => change({ status: k })}
                            >
                                {t(statuses[k])}
                                <span>{num(counts[k])}</span>
                            </button>
                        ))}
                    </div>
                    <div className="issue-search">
                        <label className="search">
                            <Search size={16} />
                            <input
                                type="text"
                                aria-label={searchLabel}
                                placeholder={searchLabel}
                                value={selected.term}
                                onChange={(e) => select({ ...selected, term: e.currentTarget.value })}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                        const matches = selectIssues(items, selected, project)
                                        if (matches.rows.length === 1) open(matches.rows[0])
                                        else if (!matches.rows.length) {
                                            const ref = issueReference(selected.term, login)
                                            if (ref) open(ref)
                                        }
                                    }
                                }}
                            />
                            {selected.term && (
                                <button
                                    aria-label={t("清空搜索")}
                                    onClick={() => select({ ...selected, term: "" })}
                                >
                                    <X size={14} />
                                </button>
                            )}
                        </label>
                        <Select
                            value={selected.group}
                            icon={project ? <Users size={15} /> : <BookMarked size={15} />}
                            label={t(project ? "选择贡献者" : "选择仓库")}
                            title={selected.group || groupLabel}
                            change={(group) => change({ group })}
                            items={groups}
                            all={groupLabel}
                        />
                        <Select
                            value={selected.label}
                            icon={<Tag size={15} />}
                            label={t("选择标签")}
                            title={selected.label || t("全部标签")}
                            change={(label) => change({ label })}
                            items={labels}
                            all={t("全部标签")}
                        />
                        <Select
                            value={selected.order}
                            icon={<ArrowDownWideNarrow size={16} />}
                            label={t("排序")}
                            title={t(sorts[selected.order])}
                            change={(order) => change({ order: order as IssueOrder })}
                        >
                            {orders.map((order) => (
                                <option key={order} value={order}>
                                    {t(sorts[order])}
                                </option>
                            ))}
                        </Select>
                    </div>
                    {project && (
                        <a
                            className="primary issue-new"
                            href={issueURL(login, "new")}
                            target="_blank"
                            rel="noreferrer"
                        >
                            <Plus size={16} />
                            {t("新建 Issue")}
                        </a>
                    )}
                </div>
                <div className="result-pane">
                    {notice && (
                        <aside>
                            {notice}
                            {error && (
                                <button onClick={() => request(page ? page.page + 1 : 1)}>{t("重试")}</button>
                            )}
                        </aside>
                    )}
                    {rows.length > 0 ? (
                        <div className="issue-list">
                            <Virtuoso
                                useWindowScroll
                                defaultItemHeight={87}
                                increaseViewportBy={190}
                                data={rows}
                                computeItemKey={(_, row) => issueKey(row)}
                                itemContent={(_, row) => (
                                    <Item
                                        row={row}
                                        login={login}
                                        project={project}
                                        open={open}
                                        filter={change}
                                    />
                                )}
                            />
                        </div>
                    ) : loading ? (
                        <div className="issue-loading" role="status">
                            <LoaderCircle size={18} className="spin" />
                            {t("正在加载…")}
                        </div>
                    ) : (
                        !error && (
                            <div className="empty">
                                <Inbox size={28} />
                                {t("没有匹配的 Issue")}
                                {filtered && (
                                    <button onClick={() => change(defaults)}>{t("清除筛选")}</button>
                                )}
                            </div>
                        )
                    )}
                    {page && (page.hasMore || page.partial || (filtered && rows.length > 0)) && (
                        <div className="issue-footer">
                            {filtered && rows.length > 0 && (
                                <button onClick={() => change(defaults)}>{t("清除筛选")}</button>
                            )}
                            {page.hasMore || page.partial ? (
                                <span>
                                    {t(
                                        page.total && page.total > items.length
                                            ? "已加载 {count} / {total} 条 Issue"
                                            : "已加载 {count} 条 Issue",
                                        { count: num(items.length), total: num(page.total ?? items.length) },
                                    )}
                                </span>
                            ) : null}
                            {page.hasMore && !error && (
                                <button
                                    disabled={loading}
                                    className="control"
                                    onClick={() => request(page.page + 1)}
                                >
                                    {loading ? t("正在加载…") : t("加载更多")}
                                </button>
                            )}
                        </div>
                    )}
                </div>
            </div>
            {target && (
                <IssueDetail
                    key={issueKey(target)}
                    login={login}
                    target={target}
                    summary={visible}
                    waitingForPage={loading && !page}
                    close={close}
                />
            )}
        </>
    )
}
