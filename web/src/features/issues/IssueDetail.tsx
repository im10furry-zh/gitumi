/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { ArrowUpRight, Check, CircleCheck, CircleDot, Copy, LoaderCircle, X } from "lucide-react"
import type { Issue, IssuePage } from "../../../../shared/api.ts"
import { useLocale } from "../../app/preferences"
import { Avatar, Github } from "../../components/Shell"
import { ManualCopy } from "../../components/ShareMenu"
import { api, MemoryCache, onRequestReset, RequestError } from "../../lib/requests"
import { useFeedback } from "../../lib/clipboard"
import { dismissDialog } from "../../lib/motion"
import { remote } from "../../lib/source"
import { statuses } from "../../lib/model"
import { belongsTo, issueApi, issueKey, issuePath, issueURL, type Reference } from "./model"

const cache = new MemoryCache<Issue>(6, 60000)
onRequestReset(() => cache.clear())

const Markdown = lazy(() => import("../../components/Markdown"))

export function IssueDetail({
    login,
    target,
    summary,
    close,
}: {
    login: string
    target: Reference
    summary?: Issue
    close: () => void
}) {
    const ref = useRef<HTMLDialogElement>(null)
    const copyButton = useRef<HTMLButtonElement>(null)
    const [manual, showManual] = useState(false)
    const { copy, message } = useFeedback()
    const { t, date, unit, issue: translate } = useLocale()
    const path = issueApi(login, target)
    const [details, set] = useState<Issue | undefined>(() => {
        const cached = cache.get(path)
        return !summary || (cached && Date.parse(cached.updated) >= Date.parse(summary.updated))
            ? cached
            : undefined
    })
    const [error, fail] = useState("")
    const [attempt, retry] = useState(0)
    const selected = details ?? summary
    const dismiss = () => dismissDialog(ref.current, close)
    const key = issueKey(target)
    const needs = (!summary || !!summary.long) && !details
    const url = location.origin + issuePath(login, target)
    useEffect(() => {
        const el = ref.current!
        el.showModal()
        return () => el.close()
    }, [])
    useEffect(() => {
        if (!needs) return
        const controller = new AbortController()
        void api<IssuePage>(path, controller.signal)
            .then((data) => {
                if (controller.signal.aborted) return
                const row = data.items.find((p) => issueKey(p) === key && belongsTo(login, p))
                if (row) {
                    if (!row.long && !data.warning) cache.set(path, row)
                    set(row)
                } else fail(data.warning || "未找到此 Issue")
            })
            .catch((e) => {
                if (!controller.signal.aborted) fail(e instanceof RequestError ? e.message : "未能加载 Issue")
            })
        return () => controller.abort()
    }, [needs, path, key, login, attempt])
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
                {error && (
                    <aside>
                        {translate(error)}
                        <button
                            onClick={() => {
                                fail("")
                                retry((n) => n + 1)
                            }}
                        >
                            {t("重试")}
                        </button>
                    </aside>
                )}
                {needs && !error ? (
                    <div className="issue-loading" role="status">
                        <LoaderCircle className="spin" size={17} />
                        {t("正在加载…")}
                    </div>
                ) : (
                    selected && (
                        <Suspense fallback={<div className="body">{selected.body}</div>}>
                            <Markdown
                                anchor={issueURL(target.repo, target.number)}
                                p={{ ...selected, merged: "", draft: false, long: false }}
                            />
                        </Suspense>
                    )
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
