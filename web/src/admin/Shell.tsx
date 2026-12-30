/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import {
    ArrowLeft,
    ArrowUpRight,
    Bell,
    Bot,
    ChevronDown,
    KeyRound,
    LogOut,
    Menu,
    PanelLeft,
    Pause,
    Play,
    RefreshCw,
    ScrollText,
    UserRound,
} from "lucide-react"
import { Modal } from "./Controls"
import { Appearance, useText } from "./preferences"
import { run, useAdmin } from "./session"

const screens = {
    rules: { label: "通知规则", icon: Bell },
    bots: { label: "群机器人", icon: Bot },
    logs: { label: "发送记录", icon: ScrollText },
} as const
export type Screen = keyof typeof screens
const links = Object.keys(screens) as Screen[]

interface ShellProps {
    children: ReactNode
    screen: Screen
    editorTitle?: string
    paused: boolean
    navigate: (screen: Screen) => void
    pause: () => void
    help: () => void
}

function Account({ help }: { help: () => void }) {
    const { t } = useText()
    const [expanded, expand] = useState(false)
    const account = useRef<HTMLDivElement>(null)
    const busy = useAdmin((s) => !!s.action)
    useEffect(() => {
        if (!expanded) return
        const outside = (event: PointerEvent) => {
            if (!account.current?.contains(event.target as Node)) expand(false)
        }
        const escape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return
            expand(false)
            account.current?.querySelector("button")?.focus()
        }
        window.addEventListener("pointerdown", outside)
        window.addEventListener("keydown", escape)
        return () => {
            window.removeEventListener("pointerdown", outside)
            window.removeEventListener("keydown", escape)
        }
    }, [expanded])
    return (
        <div
            className="account"
            ref={account}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) expand(false)
            }}
        >
            <button
                className="auth"
                aria-label={t("管理员菜单")}
                aria-expanded={expanded}
                disabled={busy}
                onClick={() => expand(!expanded)}
            >
                <span className="roundAvatar">
                    <UserRound size={15} />
                </span>
                <span className="who">{t("站长")}</span>
                <ChevronDown size={14} />
            </button>
            {expanded && (
                <div className="popMenu fade">
                    <a href="/">
                        <ArrowUpRight size={15} />
                        {t("返回首页")}
                    </a>
                    <button
                        onClick={() => {
                            expand(false)
                            help()
                        }}
                    >
                        <KeyRound size={15} />
                        {t("登录与部署")}
                    </button>
                    <button
                        onClick={() => {
                            expand(false)
                            void run("logout", {})
                        }}
                    >
                        <LogOut size={15} />
                        {t("退出登录")}
                    </button>
                </div>
            )}
        </div>
    )
}

export function Shell({ children, screen, editorTitle, paused, navigate, pause, help }: ShellProps) {
    const { t } = useText()
    const [compact, fold] = useState(false)
    const [drawer, open] = useState(false)
    const action = useAdmin((s) => s.action)
    const heading = editorTitle ?? t(screens[screen].label)
    const expandLabel = t(compact ? "展开菜单" : "收起菜单")
    const toggleLabel = t(paused ? "恢复发送" : "暂停全部发送")
    useEffect(() => {
        document.title = heading + " · Gitumi"
    }, [heading])
    const linksAndPause = (
        <>
            <nav aria-label={t("管理后台")}>
                {links.map((key) => {
                    const { label, icon: Icon } = screens[key]
                    return (
                        <button
                            key={key}
                            aria-label={t(label)}
                            title={t(label)}
                            aria-current={key === screen ? "page" : undefined}
                            disabled={!!action && action !== "state"}
                            onClick={() => {
                                open(false)
                                navigate(key)
                            }}
                        >
                            <Icon size={17} />
                            <span>{t(label)}</span>
                        </button>
                    )
                })}
            </nav>
            <div className="sideEnd">
                <button
                    className={"allStop" + (paused ? " resume" : "")}
                    aria-label={toggleLabel}
                    title={toggleLabel}
                    disabled={!!action}
                    onClick={() => {
                        open(false)
                        pause()
                    }}
                >
                    {paused ? <Play size={16} /> : <Pause size={16} />}
                    <span>{toggleLabel}</span>
                </button>
            </div>
        </>
    )
    return (
        <div className={"workspace" + (compact ? " compact" : "")}>
            <aside className="sidenav">
                <div className="sideHead">
                    <strong>{t("管理后台")}</strong>
                    <button
                        className="ico"
                        aria-label={expandLabel}
                        title={expandLabel}
                        onClick={() => fold(!compact)}
                    >
                        <PanelLeft size={18} />
                    </button>
                </div>
                {linksAndPause}
            </aside>
            <div className="desk">
                <header className="top">
                    <div className="topLeft">
                        <button
                            className="ico hamburger"
                            aria-label={t("打开菜单")}
                            disabled={!!action}
                            onClick={() => open(true)}
                        >
                            <Menu size={19} />
                        </button>
                        {editorTitle && (
                            <button
                                aria-label={t("返回")}
                                className="ico"
                                disabled={!!action}
                                onClick={() => navigate("rules")}
                            >
                                <ArrowLeft size={18} />
                            </button>
                        )}
                        <h1>{heading}</h1>
                        {paused && (
                            <button
                                className="holdPill"
                                aria-label={toggleLabel}
                                title={toggleLabel}
                                disabled={!!action}
                                onClick={pause}
                            >
                                <Pause size={13} />
                                <span>{t("已暂停")}</span>
                            </button>
                        )}
                    </div>
                    <div className="actions">
                        {!editorTitle && (
                            <button
                                className="ico"
                                title={t("刷新")}
                                aria-label={t("刷新")}
                                disabled={!!action}
                                onClick={() => void run("state", undefined)}
                            >
                                <RefreshCw size={17} className={action === "state" ? "spinner" : undefined} />
                            </button>
                        )}
                        <Appearance />
                        <div className="divider" />
                        <Account help={help} />
                    </div>
                </header>
                <main className="page">{children}</main>
            </div>
            {drawer && (
                <Modal title={t("管理后台")} close={() => open(false)}>
                    {linksAndPause}
                </Modal>
            )}
        </div>
    )
}
