/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useState, type FormEvent } from "react"
import { ArrowUpRight, ChevronRight, KeyRound } from "lucide-react"
import { ErrorAlert, Modal, Spinner, useSeconds } from "./Controls"
import { Appearance, useText } from "./preferences"
import { run, useAdmin } from "./session"

export function Access({ close }: { close: () => void }) {
    const { t, locale } = useText()
    const [docker, setDocker] = useState(false)
    return (
        <Modal title={t("登录与部署")} close={close}>
            <div className="tabs">
                <button aria-pressed={!docker} onClick={() => setDocker(false)}>
                    Cloudflare
                </button>
                <button aria-pressed={docker} onClick={() => setDocker(true)}>
                    Docker
                </button>
            </div>
            <p>{t("在部署主机上运行一次初始化命令，保存生成的管理令牌。")}</p>
            <code>
                node tools/admin.mjs {docker ? "docker" : "cloudflare"} {location.origin}
                {docker ? " --proxy=<IP>" : ""}
            </code>
            <p>
                {t(
                    "可直接在 GITUMI_ADMIN_TOKEN_HASH 中填写 8 至 256 个字符的密码，部署后用同一密码登录。64 位十六进制值会按 SHA-256 哈希处理。",
                )}
            </p>
            <p>{t("令牌遗失时，请在部署端重置。")}</p>
            <div className="dialogFoot">
                <a
                    className="link"
                    href={
                        "https://github.com/im10furry-zh/gitumi/blob/main/README" +
                        (locale.startsWith("zh") ? ".zh-CN" : "") +
                        ".md#feishu"
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                >
                    {t("部署文档")} <ArrowUpRight size={14} />
                </a>
            </div>
        </Modal>
    )
}

export function Login() {
    const { t } = useText()
    const { action, error, data } = useAdmin()
    const remaining = useSeconds(error?.retryAt)
    const [help, show] = useState(false)
    const [attempted, attempt] = useState(false)
    function login(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        const input = event.currentTarget.elements.namedItem("token") as HTMLInputElement
        if (remaining || !input.value.trim() || action) return
        attempt(true)
        void run("login", { token: input.value })
        input.value = ""
    }
    const waiting = data === undefined && !error
    return (
        <main className="login">
            {waiting ? (
                <Spinner />
            ) : (
                <section className="panel loginPanel">
                    <div className="loginHead">
                        <h1>{t(data === undefined ? "无法访问管理服务" : "登录管理后台")}</h1>
                        <Appearance />
                    </div>
                    {data === undefined ? (
                        <button
                            className="primary full"
                            disabled={!!remaining}
                            onClick={() => void run("state", undefined)}
                        >
                            {t("刷新")}
                        </button>
                    ) : (
                        <form method="post" autoComplete="off" onSubmit={login}>
                            <div className="secretLabel">
                                <label htmlFor="admin-token">{t("管理密码或令牌")}</label>
                                <button
                                    type="button"
                                    className="link"
                                    disabled={!!action}
                                    onClick={() => show(true)}
                                >
                                    {t("如何获取？")}
                                </button>
                            </div>
                            <div className="password">
                                <KeyRound size={16} />
                                <input
                                    id="admin-token"
                                    type="password"
                                    autoComplete="current-password"
                                    name="token"
                                    disabled={!!action || !!remaining}
                                    required
                                    maxLength={512}
                                    spellCheck={false}
                                    autoCapitalize="off"
                                />
                            </div>
                            <ErrorAlert login={attempted} />
                            <button className="primary full" disabled={!!action || !!remaining}>
                                {t("登录")}
                                {action ? <Spinner /> : <ChevronRight size={16} />}
                            </button>
                        </form>
                    )}
                </section>
            )}
            {help && <Access close={() => show(false)} />}
        </main>
    )
}
