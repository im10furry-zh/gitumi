/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import { AlertCircle, LoaderCircle, X } from "lucide-react"
import { secondsLeft } from "./api"
import { useText } from "./preferences"
import { useAdmin } from "./session"

export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
    const { t } = useText()
    const ref = useRef<HTMLDialogElement>(null)
    const busy = useAdmin((s) => !!s.action)
    useEffect(() => {
        const node = ref.current!
        node.showModal()
        return () => node.close()
    }, [])
    return (
        <dialog
            ref={ref}
            aria-labelledby="modal-heading"
            onCancel={(event) => {
                event.preventDefault()
                if (!busy) close()
            }}
            onClick={(event) => {
                if (!busy && event.target === ref.current) close()
            }}
        >
            <section>
                <div className="dialogTitle">
                    <h2 id="modal-heading">{title}</h2>
                    <button className="ico" aria-label={t("关闭")} disabled={busy} onClick={close}>
                        <X size={19} />
                    </button>
                </div>
                {children}
            </section>
        </dialog>
    )
}

export function Toggle({
    label,
    on,
    change,
    disabled,
}: {
    label: string
    on: boolean
    change: () => void
    disabled?: boolean
}) {
    return (
        <button
            type="button"
            className="switch"
            role="switch"
            aria-label={label}
            aria-checked={on}
            disabled={disabled}
            onClick={change}
        >
            <i />
        </button>
    )
}

export function useSeconds(until = 0) {
    const [, update] = useState(0)
    useEffect(() => {
        if (!secondsLeft(until)) return
        const handle = window.setInterval(() => {
            update((value) => value + 1)
            if (!secondsLeft(until)) clearInterval(handle)
        }, 1000)
        return () => clearInterval(handle)
    }, [until])
    return secondsLeft(until)
}

export function mmss(seconds: number) {
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
}

export function Spinner() {
    return <LoaderCircle aria-hidden size={16} className="spinner" />
}

export function ErrorAlert({ login = false }: { login?: boolean }) {
    const { t, text } = useText()
    const error = useAdmin((s) => s.error)
    const remaining = useSeconds(error?.retryAt)
    if (!error) return null
    if (error.status === 429 && !remaining) return null
    const conflict = error.status === 409
    const message =
        error.status === 429
            ? ""
            : error.status === 401
              ? t(login ? "管理密码或令牌无效" : "登录已过期，请重新登录。")
              : conflict
                ? t("配置已变更，请刷新后重试。")
                : text(error.message) || t("操作未完成，请重试。")
    return (
        <div className="warning" role="alert">
            <AlertCircle size={16} />
            <span>
                {message}
                {remaining ? " " + t("请在 {time} 后重试", { time: mmss(remaining) }) : ""}
            </span>
            {conflict && (
                <button type="button" className="link" onClick={() => location.reload()}>
                    {t("刷新")}
                </button>
            )}
        </div>
    )
}
