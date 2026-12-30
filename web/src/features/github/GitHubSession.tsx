/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useSyncExternalStore } from "react"
import { LogIn, LogOut, LoaderCircle } from "lucide-react"
import { useUI } from "../../app/store"
import { prepareIssuePage } from "../../app/seo"
import { useLocale } from "../../app/preferences"
import { clearRequestCache } from "../../lib/requests"
import { clientID, sessionState, subscribeSession, signIn, disconnect } from "./session"
import { Popup } from "../../components/Shell"

export function GitHubSession() {
    const { t } = useLocale()
    const { login, pending, error } = useSyncExternalStore(subscribeSession, sessionState)
    useEffect(() => {
        let old = sessionState().login
        let leaving = false
        const stop = subscribeSession(() => {
            const next = sessionState()
            if (old === next.login) return
            old = next.login
            clearRequestCache()
            const ui = useUI.getState()
            ui.set({
                selected: null,
                selectedIssue: undefined,
                issueTarget: undefined,
                busy: false,
                error: "",
                retryAt: undefined,
                feed: null,
                issueRefresh: ui.issueRefresh + 1,
            })
            if (!leaving) {
                if (ui.tab === "issues") prepareIssuePage()
                else void ui.load(ui.failedSubject || ui.login, next.login ? "sync" : "cache")
            }
        })
        const leave = () => {
            if (sessionState().login || sessionState().pending) {
                leaving = true
                disconnect()
            }
        }
        const restore = () => {
            if (leaving) {
                leaving = false
                const ui = useUI.getState()
                if (ui.tab === "issues") prepareIssuePage()
                else void ui.load(ui.login, "cache")
            }
        }
        window.addEventListener("pageshow", restore)
        window.addEventListener("pagehide", leave)
        return () => {
            stop()
            window.removeEventListener("pagehide", leave)
            window.removeEventListener("pageshow", restore)
        }
    }, [])
    useEffect(() => {
        if (error) useUI.getState().set({ error })
    }, [error])
    if (!clientID()) return null
    if (!login) {
        const label = t(pending ? "取消 GitHub 登录" : "使用 GitHub 登录")
        return (
            <button
                className="control github-signin"
                title={label}
                aria-label={label}
                onClick={() => (pending ? disconnect() : void signIn())}
            >
                {pending ? <LoaderCircle className="spin" size={18} /> : <LogIn size={18} />}
            </button>
        )
    }
    return (
        <Popup
            label={"@" + login}
            className="github-session"
            button={<span className="git-user">{login[0].toUpperCase()}</span>}
        >
            <strong>@{login}</strong>
            <p>{t("只读公开数据，授权仅在本标签页生效")}</p>
            <button className="option" onClick={() => disconnect()}>
                <LogOut size={15} />
                {t("退出登录")}
            </button>
            <a
                className="option"
                href="https://github.com/settings/applications"
                rel="noopener noreferrer"
                target="_blank"
            >
                {t("管理 GitHub 授权")}
            </a>
        </Popup>
    )
}
