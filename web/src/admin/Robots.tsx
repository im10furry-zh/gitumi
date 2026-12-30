/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useState, type FormEvent } from "react"
import { AlertCircle, Bot, Check, KeyRound, Plus, Send, Trash2 } from "lucide-react"
import type { AdminState, Challenge, Robot } from "../../../shared/admin"
import { ErrorAlert, Modal, Spinner, mmss, useSeconds } from "./Controls"
import { connectedBot } from "./model"
import { useText } from "./preferences"
import { clearError, run, useAdmin } from "./session"

type OpenBot = (bot: Robot) => void

export function TestButton({ bot, test }: { bot: Robot; test: OpenBot }) {
    const { t } = useText()
    const { action, data, cooldowns } = useAdmin()
    const wait = useSeconds(cooldowns[bot.id])
    return (
        <button
            className="secondary"
            disabled={!!action || !data || data.paused || !!wait}
            onClick={() => test(bot)}
            title={data?.paused ? t("恢复发送后才能测试新连接。") : undefined}
        >
            <Send size={15} />
            {wait ? mmss(wait) : t("测试连接")}
        </button>
    )
}

export function Robots({
    data,
    edit,
    test,
    remove,
}: {
    data: AdminState
    edit: (bot?: Robot) => void
    test: OpenBot
    remove: OpenBot
}) {
    const { t, date } = useText()
    const busy = useAdmin((s) => !!s.action)
    return (
        <>
            <div className="bar">
                <span className="muted">{t("已接入 {n} 个", { n: data.bots.length })}</span>
                <button
                    className="primary"
                    disabled={busy || data.paused || data.bots.length >= 8}
                    title={
                        data.paused
                            ? t("恢复发送后才能测试新连接。")
                            : data.bots.length >= 8
                              ? t("最多 8 个机器人")
                              : undefined
                    }
                    onClick={() => edit()}
                >
                    <Plus size={16} />
                    {t("接入机器人")}
                </button>
            </div>
            {!data.bots.length && (
                <section className="panel empty">
                    <Bot size={30} />
                    {t("还没有机器人")}
                </section>
            )}
            <div className="bots">
                {data.bots.map((bot) => {
                    const count = data.rules.filter((rule) => rule.bot === bot.id).length
                    return (
                        <section className="panel bot" key={bot.id}>
                            <div className="titleRow">
                                <span className="botIcon">
                                    <Bot size={21} />
                                </span>
                                <div className="actions">
                                    <span className="status mint">
                                        <i />
                                        {t(bot.managed ? "部署配置" : "已配置")}
                                    </span>
                                    <button
                                        className="ico remove"
                                        disabled={busy || !!bot.managed || !!count}
                                        title={
                                            bot.managed
                                                ? t("请在部署端管理此机器人。")
                                                : count
                                                  ? t("请先移除关联的规则。")
                                                  : t("删除机器人")
                                        }
                                        aria-label={t("删除机器人") + " " + bot.name}
                                        onClick={() => remove(bot)}
                                    >
                                        <Trash2 size={16} />
                                    </button>
                                </div>
                            </div>
                            <h2>{bot.name}</h2>
                            <div className="facts">
                                <div>
                                    <span>{t("签名密钥")}</span>
                                    <b className={bot.signed === false ? "unsigned" : undefined}>
                                        {t(bot.signed === false ? "未配置" : "已配置")}
                                    </b>
                                </div>
                                <div>
                                    <span>{t("上次测试")}</span>
                                    <b>{date(bot.testedAt)}</b>
                                </div>
                                <div>
                                    <span>{t("关联规则")}</span>
                                    <b>{count}</b>
                                </div>
                            </div>
                            <div className="previewFoot">
                                <TestButton bot={bot} test={test} />
                                <button className="primary" disabled={busy} onClick={() => edit(bot)}>
                                    {t("编辑机器人")}
                                </button>
                            </div>
                        </section>
                    )
                })}
            </div>
        </>
    )
}

interface EditorProps {
    data: AdminState
    bot?: Robot
    close: () => void
    done: (created?: Robot) => void
}

const webhook =
    /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

export function RobotEditor({ data, bot, close, done }: EditorProps) {
    const { t } = useText()
    const [name, rename] = useState(bot?.name ?? "")
    const [replace, setReplace] = useState(!bot)
    const [invalid, warn] = useState(false)
    const [challenge, sent] = useState<Challenge>()
    const { action, error, cooldowns } = useAdmin()
    const remaining = useSeconds(Math.max(error?.retryAt || 0, replace && bot ? cooldowns[bot.id] || 0 : 0))
    const blocked = !!action || !!remaining || (replace && data.paused)
    const id = bot?.id ?? ""
    const version = data.version
    function update(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (blocked || !name.trim()) return
        const base = { id, version, name: name.trim() }
        if (!replace) {
            void run("rename", base).then((result) => {
                if (result) done()
            })
            return
        }
        const address = event.currentTarget.elements.namedItem("webhook") as HTMLInputElement
        const key = event.currentTarget.elements.namedItem("secret") as HTMLInputElement
        if (!webhook.test(address.value.trim())) {
            warn(true)
            address.focus()
            return
        }
        if (!key.value.trim()) {
            key.focus()
            return
        }
        void run("connect", { ...base, webhook: address.value.trim(), secret: key.value.trim() }).then(
            (result) => {
                if (result) sent(result)
            },
        )
        address.value = ""
        key.value = ""
    }
    if (challenge)
        return (
            <Verification
                data={data}
                name={name.trim()}
                bot={bot}
                challenge={challenge}
                close={close}
                done={done}
            />
        )
    return (
        <Modal title={t(bot ? "编辑机器人" : "接入飞书机器人")} close={close}>
            <form autoComplete="off" method="post" onSubmit={update}>
                <label className="groupField">
                    {t("机器人备注")}
                    <input
                        autoComplete="off"
                        required
                        maxLength={26}
                        value={name}
                        disabled={!!action}
                        onChange={(event) => rename(event.target.value)}
                    />
                </label>
                {bot && (
                    <div className="secretLabel">
                        <span>Webhook · {t("已配置")}</span>
                        <button
                            type="button"
                            className="link"
                            disabled={!!action || data.paused}
                            onClick={() => {
                                setReplace(!replace)
                                clearError()
                                warn(false)
                            }}
                        >
                            <KeyRound size={14} />
                            {t(replace ? "取消" : "更换凭据")}
                        </button>
                    </div>
                )}
                {replace && (
                    <>
                        <label className="groupField">
                            {t("Webhook 地址")}
                            <input
                                type="password"
                                autoComplete="off"
                                autoCapitalize="off"
                                spellCheck={false}
                                required
                                name="webhook"
                                maxLength={256}
                                disabled={!!action}
                                aria-invalid={invalid}
                                onChange={() => warn(false)}
                            />
                        </label>
                        {invalid && (
                            <div className="warning" role="alert">
                                <AlertCircle size={16} />
                                {t("请输入飞书官方机器人 Webhook 地址。")}
                            </div>
                        )}
                        <label className="groupField">
                            {t("签名密钥")}
                            <input
                                type="password"
                                autoComplete="off"
                                autoCapitalize="off"
                                spellCheck={false}
                                required
                                name="secret"
                                minLength={16}
                                maxLength={128}
                                pattern="[!-~]{16,128}"
                                disabled={!!action}
                            />
                        </label>
                    </>
                )}
                {data.paused && <p className="hint">{t("恢复发送后才能测试新连接。")}</p>}
                <ErrorAlert />
                <div className="dialogFoot">
                    <button type="button" className="secondary" disabled={!!action} onClick={close}>
                        {t("取消")}
                    </button>
                    <button
                        className="primary"
                        disabled={blocked || !name.trim() || (!replace && name.trim() === bot?.name)}
                    >
                        {action ? <Spinner /> : replace ? <Send size={15} /> : <Check size={15} />}
                        {remaining ? mmss(remaining) : t(replace ? "保存并测试" : "保存备注")}
                    </button>
                </div>
            </form>
        </Modal>
    )
}

function Verification({
    data,
    bot,
    name,
    challenge,
    close,
    done,
}: EditorProps & { name: string; challenge: Challenge }) {
    const { t } = useText()
    const { action, error } = useAdmin()
    const [complete, setComplete] = useState(false)
    const remaining = useSeconds(challenge.expiresAt)
    const wait = useSeconds(error?.retryAt)
    const blocked = !remaining || !!wait || !!action
    function verify(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        const input = event.currentTarget.elements.namedItem("code") as HTMLInputElement
        if (blocked || !/^\d{6}$/.test(input.value)) return
        void run("verify", { version: data.version, challenge: challenge.challenge, code: input.value }).then(
            (result) => {
                if (!result) return
                const current = connectedBot(data.bots, result.bots, bot?.id ?? "")
                if (current) {
                    useAdmin.setState((s) => ({
                        cooldowns: { ...s.cooldowns, [current.id]: Date.now() / 1000 + 60 },
                    }))
                }
                done(current)
            },
        )
        input.value = ""
        setComplete(false)
    }
    return (
        <Modal title={t("验证机器人")} close={close}>
            <form autoComplete="off" method="post" onSubmit={verify}>
                <div className="secretLabel">
                    {t("机器人备注")} <b>{name}</b>
                </div>
                <div className="secretLabel">
                    <label htmlFor="verification">{t("飞书群验证码")}</label>
                    <span>{mmss(remaining)}</span>
                </div>
                <input
                    id="verification"
                    name="code"
                    className="pin"
                    type="password"
                    autoComplete="one-time-code"
                    required
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    onChange={(event) => setComplete(/^\d{6}$/.test(event.currentTarget.value))}
                    disabled={blocked}
                />
                {!remaining ? <p className="warning">{t("验证码已过期")}</p> : <ErrorAlert />}
                <div className="dialogFoot">
                    <button type="button" className="secondary" disabled={!!action} onClick={close}>
                        {t("取消")}
                    </button>
                    <button className="primary" disabled={blocked || !complete}>
                        {action && <Spinner />}
                        {t(!data.rules.length && !bot ? "确认并选择事件" : "确认启用")}
                    </button>
                </div>
            </form>
        </Modal>
    )
}
