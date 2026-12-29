/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ArrowUpRight, BookOpen, LoaderCircle, X } from "lucide-react"
import { api } from "../app/store"
import { remote } from "../lib/source"
import { useLocale } from "../app/preferences"
import { dismissDialog } from "../lib/motion"

const Description = lazy(() => import("./Markdown"))

export function Sheet({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
    const ref = useRef<HTMLDialogElement>(null)
    const { t } = useLocale()
    useEffect(() => {
        const el = ref.current!
        el.showModal()
        return () => el.close()
    }, [])
    const dismiss = () => dismissDialog(ref.current, close)
    return createPortal(
        <dialog
            className="info-sheet"
            ref={ref}
            aria-label={title}
            onCancel={(e) => {
                e.preventDefault()
                dismiss()
            }}
            onClick={(e) => {
                if (e.target === ref.current) dismiss()
            }}
        >
            <div className="sheet-content">
                <div className="sheet-head">
                    <strong>{title}</strong>
                    <button title={t("关闭")} onClick={dismiss}>
                        <X size={19} />
                    </button>
                </div>
                {children}
            </div>
        </dialog>,
        document.querySelector("#root > .app") ?? document.body,
    )
}

type Data = { repo: string; body: string; error?: string }
function Readme({ target }: { target: string }) {
    const { t, issue } = useLocale()
    const [data, save] = useState<Data>()
    useEffect(() => {
        const controller = new AbortController()
        void api<Data>("readme/" + encodeURIComponent(target), controller.signal)
            .then((v) => {
                if (!controller.signal.aborted) save(v)
            })
            .catch(() => {
                if (!controller.signal.aborted) save({ repo: target, body: "", error: "未能加载仓库数据" })
            })
        return () => controller.abort()
    }, [target])
    if (!data) return <LoaderCircle className="spin" />
    return (
        <>
            <a
                className="sheet-url"
                href={remote(target) + (target.includes("/") ? "#readme" : "")}
                target="_blank"
                rel="noreferrer"
            >
                {remote(target)}
                <ArrowUpRight size={14} />
            </a>
            {data.body ? (
                <Suspense fallback={<LoaderCircle className="spin" />}>
                    <Description
                        p={{
                            repo: data.repo,
                            number: 0,
                            title: "README",
                            body: data.body,
                            comments: 0,
                            state: "open",
                            labels: [],
                            draft: false,
                            created: "",
                            updated: "",
                            merged: "",
                            closed: "",
                        }}
                    />
                </Suspense>
            ) : (
                <p className="sheet-empty">{data.error ? issue(data.error) : t("未找到公开 README")}</p>
            )}
        </>
    )
}

export function ReadmeButton({ target }: { target: string }) {
    const [open, show] = useState(false)
    return (
        <>
            <button className="readme-button" title={target + " README"} onClick={() => show(true)}>
                <BookOpen size={14} />
                <span>README</span>
            </button>
            {open && (
                <Sheet title={target + " · README"} close={() => show(false)}>
                    <Readme target={target} />
                </Sheet>
            )}
        </>
    )
}
