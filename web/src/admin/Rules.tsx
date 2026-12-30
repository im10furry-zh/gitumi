/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useState } from "react"
import {
    Bell,
    Bot,
    ChevronRight,
    CircleCheck,
    CircleDot,
    GitFork,
    GitMerge,
    GitPullRequest,
    Pencil,
    Plus,
    Search,
    Star,
    UserRound,
} from "lucide-react"
import type { AdminState, Delivery, EventKind, Robot, Rule } from "../../../shared/admin"
import { targetPath } from "../../../shared/source"
import { Modal, Toggle } from "./Controls"
import type { Message } from "./messages"
import { botName, project, selectRules } from "./model"
import { useText } from "./preferences"
import { TestButton } from "./Robots"
import { clearError, run, useAdmin } from "./session"

export const eventStyles = {
    open: { icon: GitPullRequest, color: "mint" },
    merge: { icon: GitMerge, color: "sky" },
    close: { icon: GitFork, color: "red" },
    issue: { icon: CircleDot, color: "mint" },
    resolve: { icon: CircleCheck, color: "sky" },
    star: { icon: Star, color: "gold" },
}

const names: Record<Delivery["kind"], Message> = {
    open: "新建 PR",
    merge: "PR 已合并",
    close: "PR 已关闭",
    issue: "新建 Issue",
    resolve: "Issue 已关闭",
    star: "Star 里程碑",
    test: "测试连接",
    daily: "每日汇总",
    sync: "同步",
}

export function useEventLabel() {
    const { t } = useText()
    return (event: Delivery["kind"], source?: string) => t(names[event]).replace("PR", source ? "MR" : "PR")
}

export function Preview({ data, rule }: { data: AdminState; rule: Rule }) {
    const { t } = useText()
    const label = useEventLabel()
    const [active, pick] = useState<EventKind>(rule.events[0])
    const selected = rule.events.includes(active) ? active : rule.events[0]
    const available = !!selected && !!rule.subject.trim()
    const issue = selected === "issue" || selected === "resolve"
    const star = selected === "star"
    const repo = project(rule) ? rule.subject.trim() : "‹" + t("仓库") + "›"
    const base = project(rule)
        ? targetPath(repo, { id: rule.source, name: "", url: "" })
        : (rule.source ? "/s/" + rule.source : "") + "/r/" + repo
    const path = rule.daily ? base : base + (star ? "/stars" : issue ? "/issues/…" : "/pr/…")
    const mark = rule.source && !issue ? "!" : "#"
    return (
        <>
            <div className="sectionTitle">
                <h2>{t("消息预览")}</h2>
            </div>
            {rule.events.length > 1 && !rule.daily && (
                <div className="miniTabs">
                    {rule.events.map((key) => (
                        <button
                            type="button"
                            key={key}
                            aria-pressed={selected === key}
                            onClick={() => pick(key)}
                        >
                            {label(key, rule.source)}
                        </button>
                    ))}
                </div>
            )}
            <div className="sample">
                <div className="chat">
                    <span className="botIcon">
                        <Bot size={19} />
                    </span>
                    <b>Gitumi</b>
                    {rule.daily && <small>09:00 UTC+8</small>}
                </div>
                {available ? (
                    <div className="message fade" key={selected}>
                        <strong>Gitumi · {rule.daily ? t("每日汇总") : label(selected, rule.source)}</strong>
                        <div>
                            {repo}
                            {rule.daily
                                ? " · " + rule.events.map((key) => label(key, rule.source) + " …").join(" · ")
                                : star
                                  ? " · … Stars"
                                  : " " + mark + "… · ‹" + t("标题") + "›"}
                        </div>
                        <span className="messageLink" aria-label={t("消息链接")}>
                            {location.origin + path}
                        </span>
                    </div>
                ) : (
                    <div className="muted">
                        {t(rule.subject.trim() ? "选择接收类型" : "用户名或 owner/repo")}
                    </div>
                )}
            </div>
            <div className="facts">
                <div>
                    <span>{t("机器人备注")}</span>
                    <b>{botName(data, rule.bot)}</b>
                </div>
                <div>
                    <span>{t("发送方式")}</span>
                    <b>{t(rule.daily ? "每日汇总" : "发现后发送")}</b>
                </div>
                <div>
                    <span>{t("数据源")}</span>
                    <b>{data.sources.find((source) => source.id === rule.source)?.name ?? "—"}</b>
                </div>
            </div>
        </>
    )
}

interface ListProps {
    data: AdminState
    selected?: string
    choose: (id: string) => void
    edit: (rule?: Rule) => void
    connect: () => void
    test: (bot: Robot) => void
    viewLogs: () => void
}

const filters = { all: "全部", active: "启用中", paused: "已暂停" } as const
const sections = ["all", "active", "paused"] as const

export function Rules({ data, selected, choose, edit, connect, test, viewLogs }: ListProps) {
    const { t } = useText()
    const label = useEventLabel()
    const [query, search] = useState("")
    const [filter, show] = useState<keyof typeof filters>("all")
    const [detail, expand] = useState(false)
    const busy = useAdmin((s) => !!s.action)
    const filtered = selectRules(data, filter, query)
    const current = filtered.find((rule) => rule.id === selected) ?? filtered[0]
    const bot = data.bots.find((item) => item.id === current?.bot)
    const canAdd = data.rules.length < 20
    const missing = !data.bots.length
    const add = () => (missing ? connect() : edit())
    const createLabel = t(missing ? "接入机器人" : "新建规则")
    const searchLabel = t("搜索规则、仓库或备注")
    const disabled = busy || !canAdd || (missing && data.paused)
    function toggle(rule: Rule) {
        choose(rule.id)
        void run("rule", { version: data.version, rule: { ...rule, enabled: !rule.enabled } })
    }
    function reset() {
        search("")
        show("all")
    }
    const preview = current && (
        <>
            <Preview data={data} rule={current} />
            <div className="previewFoot">
                {bot && (
                    <TestButton
                        bot={bot}
                        test={(value) => {
                            expand(false)
                            test(value)
                        }}
                    />
                )}
                <button className="primary" disabled={busy} onClick={() => edit(current)}>
                    <Pencil size={15} />
                    {t("编辑规则")}
                </button>
            </div>
        </>
    )
    return (
        <>
            <div className="bar">
                <div className="tabs">
                    {sections.map((key) => (
                        <button key={key} aria-pressed={filter === key} onClick={() => show(key)}>
                            {t(filters[key])}
                            <b>{selectRules(data, key, "").length}</b>
                        </button>
                    ))}
                </div>
                <div className="barEnd">
                    <label className="search">
                        <Search size={16} />
                        <input
                            type="search"
                            aria-label={searchLabel}
                            placeholder={searchLabel}
                            autoComplete="off"
                            maxLength={1024}
                            value={query}
                            onChange={(event) => search(event.target.value)}
                        />
                    </label>
                    <button
                        className="primary"
                        disabled={disabled}
                        title={!canAdd ? t("最多 20 条规则") : undefined}
                        onClick={add}
                    >
                        <Plus size={16} />
                        {createLabel}
                    </button>
                </div>
            </div>
            <div className={preview ? "split" : "single"}>
                <section className="panel list">
                    {!!filtered.length && (
                        <div className="ruleRow headings">
                            <span>{t("规则与来源")}</span>
                            <span>{t("接收类型")}</span>
                            <span>{t("机器人备注")}</span>
                            <span>{t("启用")}</span>
                        </div>
                    )}
                    {filtered.map((rule) => {
                        const account = !project(rule)
                        const issues = rule.events.every((key) => key === "issue" || key === "resolve")
                        const Icon = account ? UserRound : issues ? CircleDot : GitMerge
                        return (
                            <div
                                key={rule.id}
                                className={"ruleRow target " + (current?.id === rule.id ? "selected" : "")}
                            >
                                <button
                                    className="rowMain"
                                    aria-pressed={current?.id === rule.id}
                                    onClick={() => {
                                        choose(rule.id)
                                        if (matchMedia("(max-width: 900px)").matches) expand(true)
                                    }}
                                >
                                    <span
                                        className={"rowIcon " + (account ? "mint" : issues ? "gold" : "sky")}
                                    >
                                        <Icon size={19} />
                                    </span>
                                    <span className="identity">
                                        <b>{rule.name}</b>
                                        <small>{rule.subject}</small>
                                    </span>
                                </button>
                                <div className="tags">
                                    {rule.events.slice(0, 2).map((key) => (
                                        <span className={"tag " + eventStyles[key].color} key={key}>
                                            {label(key, rule.source)}
                                        </span>
                                    ))}
                                    {rule.events.length > 2 && <small>+{rule.events.length - 2}</small>}
                                </div>
                                <div className="to">
                                    <b>{botName(data, rule.bot)}</b>
                                    <small>{t(rule.daily ? "每日汇总" : "发现后发送")}</small>
                                </div>
                                <div className="rowSwitch">
                                    <Toggle
                                        label={rule.name}
                                        on={rule.enabled}
                                        disabled={busy}
                                        change={() => toggle(rule)}
                                    />
                                </div>
                            </div>
                        )
                    })}
                    {!data.rules.length ? (
                        <div className="empty">
                            <Bell size={30} />
                            {t("还没有通知规则")}
                            <button className="link" disabled={disabled} onClick={add}>
                                {createLabel}
                            </button>
                        </div>
                    ) : (
                        !filtered.length && (
                            <div className="empty">
                                <Search size={30} />
                                {t("没有匹配的规则")}
                                <button className="link" onClick={reset}>
                                    {t("清除筛选")}
                                </button>
                            </div>
                        )
                    )}
                    <div className="tableFoot">
                        <span>{t("共 {n} 条", { n: filtered.length })}</span>
                        <button className="link" onClick={viewLogs}>
                            {t("查看发送记录")}
                            <ChevronRight size={14} />
                        </button>
                    </div>
                </section>
                {preview && (
                    <aside key={current.id} className="panel preview">
                        {preview}
                    </aside>
                )}
            </div>
            {detail && current && (
                <Modal
                    title={current.name}
                    close={() => {
                        expand(false)
                        clearError()
                    }}
                >
                    {preview}
                </Modal>
            )}
        </>
    )
}
