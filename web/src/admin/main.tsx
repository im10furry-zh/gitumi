/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { CircleCheckBig } from "lucide-react"
import type { AdminState, Rule, Robot } from "../../../shared/admin"
import { ErrorAlert, Modal, Spinner, useSeconds } from "./Controls"
import { Access, Login } from "./Login"
import { Logs } from "./Logs"
import type { Message } from "./messages"
import { newRule } from "./model"
import { usePreferences, useText } from "./preferences"
import { RobotEditor, Robots } from "./Robots"
import { RuleEditor } from "./RuleEditor"
import { Rules } from "./Rules"
import { clearError, run, useAdmin } from "./session"
import { Shell, type Screen } from "./Shell"
import "@fontsource-variable/inter/index.css"
import "../styles/fonts.css"
import "./admin.css"

type Confirmation =
    | { kind: "pause" }
    | { kind: "test" | "removeBot"; bot: Robot }
    | { kind: "removeRule"; rule: Rule }
type Dialog = { kind: "help" } | { kind: "bot"; bot?: Robot } | Confirmation

function Confirm({ dialog, close, submit }: { dialog: Confirmation; close: () => void; submit: () => void }) {
    const { t } = useText()
    const { action, error } = useAdmin()
    const wait = useSeconds(error?.retryAt)
    const title = {
        pause: "暂停全部发送？",
        test: "测试连接",
        removeBot: "删除机器人",
        removeRule: "删除规则",
    } as const
    const text =
        dialog.kind === "pause"
            ? t("恢复后只发送新动态。")
            : dialog.kind === "test"
              ? t("向「{name}」发送一条连接测试消息？", { name: dialog.bot.name })
              : dialog.kind === "removeRule"
                ? dialog.rule.name
                : dialog.bot.name
    return (
        <Modal title={t(title[dialog.kind])} close={close}>
            <p>{text}</p>
            <ErrorAlert />
            <div className="dialogFoot">
                <button className="secondary" disabled={!!action} onClick={close}>
                    {t("取消")}
                </button>
                <button
                    className={dialog.kind === "test" ? "primary" : "danger"}
                    disabled={!!action || !!wait}
                    onClick={submit}
                >
                    {action && <Spinner />}
                    {t(
                        dialog.kind === "test"
                            ? "确认测试"
                            : dialog.kind === "pause"
                              ? "确认暂停"
                              : "确认删除",
                    )}
                </button>
            </div>
        </Modal>
    )
}

function Console({ data }: { data: AdminState }) {
    const { t } = useText()
    const [screen, setScreen] = useState<Screen>("rules")
    const [dialog, open] = useState<Dialog | null>(() =>
        !data.bots.length && !data.paused ? { kind: "bot" } : null,
    )
    const [draft, setDraft] = useState<Rule>()
    const [selected, choose] = useState<string>()
    const [message, notify] = useState<Message>()
    const version = data.version
    useEffect(() => {
        if (!message) return
        const handle = setTimeout(() => notify(undefined), 2400)
        return () => clearTimeout(handle)
    }, [message])
    function close() {
        clearError()
        open(null)
    }
    function navigate(next: Screen) {
        close()
        setDraft(undefined)
        setScreen(next)
        window.scrollTo({ top: 0 })
        if (next === "logs") void run("state", undefined)
    }
    function edit(rule?: Rule) {
        navigate("rules")
        setDraft(rule ?? newRule(data.bots[0].id))
    }
    function prompt(next: Dialog) {
        clearError()
        open(next)
    }
    function test(bot: Robot) {
        prompt({ kind: "test", bot })
    }
    function connected(bot?: Robot) {
        close()
        notify(bot ? "机器人已接入" : "备注已更新")
        if (bot && dialog?.kind === "bot" && !dialog.bot && !data.rules.length) edit(newRule(bot.id))
    }
    async function confirm(target: Confirmation) {
        switch (target.kind) {
            case "pause":
                if (!(await run("pause", { version, paused: true }))) return
                break
            case "test":
                if (!(await run("test", { id: target.bot.id }))) return
                notify("测试通过")
                break
            case "removeRule":
                if (!(await run("removeRule", { version, id: target.rule.id }))) return
                navigate("rules")
                notify("已删除")
                break
            case "removeBot":
                if (!(await run("removeBot", { version, id: target.bot.id }))) return
                notify("已删除")
                break
        }
        close()
    }
    return (
        <Shell
            screen={screen}
            paused={data.paused}
            navigate={navigate}
            pause={() =>
                data.paused ? void run("pause", { version, paused: false }) : prompt({ kind: "pause" })
            }
            help={() => prompt({ kind: "help" })}
            editorTitle={draft ? t(draft.id ? "编辑规则" : "新建规则") : undefined}
        >
            {!dialog && !draft && <ErrorAlert />}
            <div className="fade" key={draft ? "draft" : screen}>
                {draft ? (
                    <RuleEditor
                        data={data}
                        initial={draft}
                        cancel={() => navigate("rules")}
                        remove={(rule) => prompt({ kind: "removeRule", rule })}
                        done={(id) => {
                            choose(id)
                            navigate("rules")
                            notify("规则已保存")
                        }}
                    />
                ) : screen === "rules" ? (
                    <Rules
                        data={data}
                        selected={selected}
                        choose={choose}
                        edit={edit}
                        connect={() => prompt({ kind: "bot" })}
                        test={test}
                        viewLogs={() => navigate("logs")}
                    />
                ) : screen === "bots" ? (
                    <Robots
                        data={data}
                        edit={(bot) => prompt({ kind: "bot", bot })}
                        remove={(bot) => prompt({ kind: "removeBot", bot })}
                        test={test}
                    />
                ) : (
                    <Logs data={data} />
                )}
            </div>
            {dialog?.kind === "help" ? (
                <Access close={close} />
            ) : dialog?.kind === "bot" ? (
                <RobotEditor data={data} bot={dialog.bot} close={close} done={connected} />
            ) : (
                dialog && <Confirm dialog={dialog} close={close} submit={() => void confirm(dialog)} />
            )}
            {message && (
                <div role="status" className="toast">
                    <CircleCheckBig size={17} />
                    {t(message)}
                </div>
            )}
        </Shell>
    )
}

function App() {
    const data = useAdmin((s) => s.data)
    const { locale, t } = useText()
    const light = usePreferences((s) => s.light)
    useEffect(() => {
        document.documentElement.lang = locale
        if (!data) document.title = t("登录管理后台") + " · Gitumi"
    }, [locale, data, t])
    useEffect(() => {
        const restore = (event: PageTransitionEvent) => {
            if (event.persisted) location.reload()
        }
        const forget = () => {
            for (const input of document.querySelectorAll<HTMLInputElement>("input[type=password]"))
                input.value = ""
            useAdmin.setState({ data: undefined, cooldowns: {}, error: undefined })
        }
        window.addEventListener("pagehide", forget)
        window.addEventListener("pageshow", restore)
        void run("state", undefined)
        return () => {
            window.removeEventListener("pagehide", forget)
            window.removeEventListener("pageshow", restore)
        }
    }, [])
    return (
        <div className={"app " + (light ? "day" : "night")}>{data ? <Console data={data} /> : <Login />}</div>
    )
}

createRoot(document.getElementById("root")!).render(<App />)
