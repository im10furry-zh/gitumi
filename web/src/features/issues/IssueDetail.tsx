/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react"
import { ArrowUpRight, Check, CircleCheck, CircleDot, Copy, LoaderCircle, X } from "lucide-react"
import type { Issue, IssuePage } from "../../../../shared/api.ts"
import { useLocale } from "../../app/preferences"
import { useUI } from "../../app/store"
import { Avatar, Github } from "../../components/Shell"
import { ManualCopy } from "../../components/ShareMenu"
import { api, MemoryCache, cacheBudget, onRequestReset, RequestError } from "../../lib/requests"
import { useFeedback } from "../../lib/clipboard"
import { dismissDialog } from "../../lib/motion"
import { remote } from "../../lib/source"
import { statuses } from "../../lib/model"
import { belongsTo, issueApi, issueKey, issuePath, issueURL, type ListedIssue, type Reference } from "./model"

const cache = new MemoryCache<Issue>(6, 60000, cacheBudget(0.75))
onRequestReset(() => cache.clear())

const Markdown = lazy(() => import("../../components/Markdown"))

export function IssueDetail({
    login,
    target,
    summary,
    waitingForPage,
    close,
}: {
    login: string
    target: Reference
    summary?: ListedIssue
    waitingForPage: boolean
    close: () => void
}) {
    const ref = useRef<HTMLDialogElement>(null)
    const copyButton = useRef<HTMLButtonElement>(null)
    const [manual, showManual] = useState(false)
    const { copy, message } = useFeedback()
    const { t, date, unit, locale, issue: translate } = useLocale()
    const key = issueKey(target)
    const path = issueApi(login, target, summary)
    const cacheKey = issueApi(login, target)
    const [saved, set] = useState<Issue | undefined>(() => {
        const seed = useUI.getState().selectedIssue
        if (seed && belongsTo(login, seed) && issueKey(seed) === key) return seed
        return cache.get(cacheKey)
    })
    const details =
        saved && summary && Date.parse(saved.updated) < Date.parse(summary.updated) ? undefined : saved
    const [failure, fail] = useState<{ path: string; message: string; retryAt?: number }>()
    const error = failure?.path === path ? failure.message : ""
    const retryAt = error ? failure?.retryAt : undefined
    const [attempt, retry] = useState(0)
    const selected = details?.long ? (summary ?? details) : (details ?? summary)
    const dismiss = () => dismissDialog(ref.current, close)
    const needs = !selected || !!selected.long
    const url = location.origin + issuePath(login, target)
    useLayoutEffect(() => {
        const ui = useUI.getState()
        if (ui.issueTarget === target && ui.selectedIssue !== selected) ui.set({ selectedIssue: selected })
    }, [target, selected])
    useEffect(() => {
        const el = ref.current!
        const seed = useUI.getState().selectedIssue
        if (seed && !seed.long && issueKey(seed) === key && belongsTo(login, seed)) cache.set(cacheKey, seed)
        el.showModal()
        return () => {
            el.close()
            const ui = useUI.getState()
            if (ui.issueTarget === target && ui.selectedIssue) ui.set({ selectedIssue: undefined })
        }
    }, [target, key, login, cacheKey])
    useEffect(() => {
        if (!needs || waitingForPage) return
        const controller = new AbortController()
        void api<IssuePage>(path, controller.signal)
            .then((data) => {
                if (controller.signal.aborted) return
                const row = data.items.find((p) => issueKey(p) === key && belongsTo(login, p))
                if (row && summary && Date.parse(row.updated) < Date.parse(summary.updated)) {
                    fail({ path, message: "未能加载 Issue" })
                } else if (row) {
                    if (!row.long && !data.warning) cache.set(cacheKey, row)
                    set(row)
                } else fail({ path, message: data.warning || "未找到此 Issue", retryAt: data.retryAt })
            })
            .catch((e) => {
                if (controller.signal.aborted) return
                fail(
                    e instanceof RequestError
                        ? { path, message: e.message, retryAt: e.retryAt }
                        : { path, message: "未能加载 Issue" },
                )
            })
        return () => controller.abort()
    }, [needs, path, key, login, attempt, waitingForPage, summary, cacheKey])
    useEffect(() => {
        if (!retryAt) return
        const timer = window.setTimeout(
            () => {
                fail((old) => (old && old.retryAt === retryAt ? { ...old, retryAt: undefined } : old))
            },
            Math.max(0, retryAt * 1000 - Date.now() + 500),
        )
        return () => window.clearTimeout(timer)
    }, [retryAt])
    const Icon = selected?.state === "closed" ? CircleCheck : CircleDot
    return (
        <dialog
            className="issue-dialog"
            ref={ref}
            aria-label={t("Issue 详情")}
            onClick={(e) => {
                if (e.target === ref.current) dismiss()
            }}
            onCancel={(e) => {
                e.preventDefault()
                dismiss()
            }}
        >
            <section>
                <div className="card-title">
                    <a className="issue-repo" href={remote(target.repo)} target="_blank" rel="noreferrer">
                        {target.repo}
                        <span>#{target.number}</span>
                    </a>
                    <button aria-label={t("关闭详情")} onClick={dismiss}>
                        <X size={20} />
                    </button>
                </div>
                {selected && (
                    <>
                        <h2>{selected.title}</h2>
                        <div className="byline">
                            <span className={"badge " + selected.state}>
                                <Icon size={15} />
                                {t(statuses[selected.state])}
                            </span>
                            <a href={remote(selected.author)} target="_blank" rel="noreferrer">
                                <Avatar login={selected.author} />@{selected.author}
                            </a>
                            <span>{unit(selected.comments, "comment")}</span>
                            <time dateTime={selected.created}>
                                {t("创建于 {time}", { time: date(selected.created) })}
                            </time>
                        </div>
                        {selected.labels.length > 0 && (
                            <div className="issue-labels">
                                {selected.labels.map((label) => (
                                    <span key={label}>{label}</span>
                                ))}
                            </div>
                        )}
                    </>
                )}
                {needs && error && (
                    <aside>
                        {retryAt
                            ? t("本次请求受限，可在 {time} 后重试", {
                                  time: new Date(retryAt * 1000).toLocaleTimeString(locale, {
                                      hour12: false,
                                  }),
                              })
                            : translate(error)}
                        <button
                            disabled={!!retryAt}
                            onClick={() => {
                                fail(undefined)
                                retry((n) => n + 1)
                            }}
                        >
                            {t("重试")}
                        </button>
                    </aside>
                )}
                {!selected && needs && !error && (
                    <div className="issue-loading" role="status">
                        <LoaderCircle className="spin" size={17} />
                        {t("正在加载…")}
                    </div>
                )}
                {selected && (
                    <div aria-busy={needs && !error}>
                        <Suspense fallback={<div className="body">{selected.body}</div>}>
                            <Markdown
                                anchor={issueURL(target.repo, target.number)}
                                p={{ ...selected, merged: "", draft: false, long: false }}
                                pending={needs && !error}
                            />
                        </Suspense>
                    </div>
                )}
                <div className="dialog-actions">
                    <button
                        ref={copyButton}
                        className="control origin-copy"
                        data-copied={message === "已复制" || undefined}
                        aria-live="polite"
                        aria-label={t(message || "复制链接")}
                        onClick={() => void copy(url, () => showManual(true))}
                    >
                        <span>
                            <Copy size={15} />
                            {t("复制链接")}
                        </span>
                        <span>
                            <Check size={15} />
                            {t("已复制")}
                        </span>
                    </button>
                    {manual && <ManualCopy anchor={copyButton} text={url} close={() => showManual(false)} />}
                    <a
                        className="primary"
                        href={issueURL(target.repo, target.number)}
                        target="_blank"
                        rel="noreferrer"
                    >
                        <Github />
                        {t("在 GitHub 查看")}
                        <ArrowUpRight size={15} />
                    </a>
                </div>
            </section>
        </dialog>
    )
}
