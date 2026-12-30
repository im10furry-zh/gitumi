/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useState, type FormEvent } from "react"
import { Check, Clock3, Radio, Trash2 } from "lucide-react"
import { events, type AdminState, type EventKind, type Rule } from "../../../shared/admin"
import { validAccount } from "../../../shared/source"
import { ErrorAlert, Spinner, Toggle, useSeconds } from "./Controls"
import { canSubscribe, normalizedRule, pastedTarget, project } from "./model"
import { useText } from "./preferences"
import { eventStyles, Preview, useEventLabel } from "./Rules"
import { run, useAdmin } from "./session"

interface EditorProps {
    data: AdminState
    initial: Rule
    cancel: () => void
    remove: (rule: Rule) => void
    done: (id?: string) => void
}

export function RuleEditor({ data, initial, cancel, remove, done }: EditorProps) {
    const { t } = useText()
    const label = useEventLabel()
    const [rule, setRule] = useState(initial)
    const { action, error } = useAdmin()
    const wait = useSeconds(error?.retryAt)
    const draft = normalizedRule(rule)
    const valid = canSubscribe(data, draft)
    const invalid = !!draft.subject && !project(draft) && !validAccount(draft.subject, !!draft.source)
    function change(patch: Partial<Rule>) {
        setRule((value) => ({ ...value, ...patch }))
    }
    function toggle(key: EventKind) {
        change({
            events: rule.events.includes(key)
                ? rule.events.filter((value) => value !== key)
                : [...rule.events, key],
        })
    }
    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (!valid || action || wait) return
        const updated = await run("rule", { version: data.version, rule: draft })
        if (!updated) return
        const id =
            rule.id || updated.rules.find((item) => !data.rules.some((prev) => prev.id === item.id))?.id
        done(id)
    }
    return (
        <div className="split isEditing">
            <form className="panel editor" method="post" autoComplete="off" inert={!!action} onSubmit={save}>
                <div className="fields">
                    <label>
                        {t("规则名称")}
                        <input
                            placeholder={t("默认使用订阅对象")}
                            maxLength={40}
                            value={rule.name}
                            onChange={(event) => change({ name: event.target.value })}
                        />
                    </label>
                    <label>
                        {t("机器人备注")}
                        <select
                            aria-label={t("机器人备注")}
                            value={rule.bot}
                            onChange={(event) => change({ bot: event.target.value })}
                        >
                            {data.bots.map((bot) => (
                                <option key={bot.id} value={bot.id}>
                                    {bot.name}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        {t("数据源")}
                        <select
                            aria-label={t("数据源")}
                            value={rule.source}
                            onChange={(event) => change({ source: event.target.value })}
                        >
                            {data.sources.map((source) => (
                                <option value={source.id} key={source.id}>
                                    {source.name}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        {t("订阅对象")}
                        <input
                            required
                            placeholder={t("用户名或 owner/repo")}
                            maxLength={1024}
                            value={rule.subject}
                            autoCapitalize="off"
                            spellCheck={false}
                            aria-invalid={invalid}
                            onChange={(event) => change({ subject: event.target.value })}
                            onPaste={(event) => {
                                const target = pastedTarget(
                                    event.clipboardData.getData("text/plain"),
                                    data.sources,
                                )
                                if (target) {
                                    event.preventDefault()
                                    change(target)
                                }
                            }}
                        />
                    </label>
                </div>
                {invalid && <p className="warning">{t("请检查用户名或仓库路径。")}</p>}
                <h3>{t("接收类型")}</h3>
                <div className="events">
                    {events
                        .filter((key) => key !== "star" || project(draft))
                        .map((key) => {
                            const Icon = eventStyles[key].icon
                            const selected = draft.events.includes(key)
                            return (
                                <button
                                    type="button"
                                    key={key}
                                    aria-pressed={selected}
                                    onClick={() => toggle(key)}
                                >
                                    <Icon size={16} />
                                    {label(key, draft.source)}
                                    {selected && <Check size={14} />}
                                </button>
                            )
                        })}
                </div>
                {draft.events.includes("star") && (
                    <small>{t("每新增 100 个 Star 提醒一次。Fork 单独计算。")}</small>
                )}
                <h3>{t("发送方式")}</h3>
                <div className="times">
                    <button
                        type="button"
                        aria-pressed={!draft.daily}
                        onClick={() => change({ daily: false })}
                    >
                        <Radio size={16} />
                        {t("发现后发送")}
                    </button>
                    <button type="button" aria-pressed={draft.daily} onClick={() => change({ daily: true })}>
                        <Clock3 size={16} />
                        {t("每日汇总")} · 09:00 UTC+8
                    </button>
                </div>
                <ErrorAlert />
                <div className="formFoot">
                    <div className="actions">
                        <Toggle
                            on={draft.enabled}
                            label={t("启用规则")}
                            change={() => change({ enabled: !draft.enabled })}
                        />
                        {t("启用规则")}
                        {rule.id && (
                            <button
                                className="ico remove"
                                type="button"
                                title={t("删除规则")}
                                aria-label={t("删除规则")}
                                disabled={!!action}
                                onClick={() => remove(initial)}
                            >
                                <Trash2 size={16} />
                            </button>
                        )}
                    </div>
                    <div className="actions">
                        <button className="secondary" type="button" disabled={!!action} onClick={cancel}>
                            {t("取消")}
                        </button>
                        <button className="primary" disabled={!valid || !!action || !!wait}>
                            {action === "rule" ? <Spinner /> : <Check size={15} />}
                            {t("保存规则")}
                        </button>
                    </div>
                </div>
            </form>
            <aside className="panel preview">
                <Preview data={data} rule={draft} />
            </aside>
        </div>
    )
}
