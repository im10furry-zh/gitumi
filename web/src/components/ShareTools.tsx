/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useRef, useState, type RefObject } from "react"
import { apiURL } from "../lib/source"
import { useLocale } from "../app/preferences"
import { Check, Copy, Download, ImageDown, Link2, X } from "lucide-react"

async function localImage(src: string) {
    const url = new URL(src, location.href)
    if (url.origin !== location.origin || !url.pathname.startsWith(apiURL("avatar/"))) return null
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!response.ok) return null
    const blob = await response.blob()
    if (!blob.size || !blob.type.startsWith("image/")) return null
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob)
    })
}

// Standalone SVGs must not depend on the local server, DOM classes, or CSS variables.
export async function svgFile(svg: SVGSVGElement) {
    const clone = svg.cloneNode(true) as SVGSVGElement
    clone.querySelectorAll("[data-interactive]").forEach((node) => node.remove())
    const fonts = import("../lib/fonts").then((m) => m.embedFonts(clone))
    const cache = new Map<string, Promise<string | null>>()
    await Promise.all(
        [...clone.querySelectorAll("image")].map(async (image) => {
            const src = image.getAttribute("href") || ""
            if (!cache.has(src))
                cache.set(
                    src,
                    localImage(src).catch(() => null),
                )
            const uri = await cache.get(src)
            if (uri) image.setAttribute("href", uri)
            else image.remove()
        }),
    )
    await fonts
    return new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" })
}

export async function pngFile(svg: Blob) {
    const src = URL.createObjectURL(svg)
    try {
        const image = new Image()
        image.src = src
        await image.decode()
        const canvas = document.createElement("canvas")
        canvas.width = image.naturalWidth * 2
        canvas.height = image.naturalHeight * 2
        const ctx = canvas.getContext("2d")
        if (!ctx) throw new Error("浏览器不支持 PNG 导出")
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
        return await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("保存失败"))), "image/png"),
        )
    } finally {
        URL.revokeObjectURL(src)
    }
}

export function saveFile(blob: Blob, name: string) {
    const link = document.createElement("a")
    link.href = URL.createObjectURL(blob)
    link.download = name.replaceAll("/", "-")
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 3000)
}

export function ShareTools({
    art,
    name,
    url,
    disabled = false,
    markdown,
}: {
    art: RefObject<SVGSVGElement | null>
    name: string
    url: string
    disabled?: boolean
    markdown: string
}) {
    const { t } = useLocale()
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState("")
    const [manual, setManual] = useState(false)
    const [expanded, expand] = useState(false)
    const code = useRef<HTMLTextAreaElement>(null)
    const snippet = markdown.replaceAll("{image}", "./" + name + ".png")
    const timer = useRef<number>(0)
    useEffect(() => () => window.clearTimeout(timer.current), [])
    function note(value: string) {
        setMessage(value)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setMessage(""), 2300)
    }
    async function save(as: "svg" | "png" | "copy") {
        if (!art.current || busy) return
        setBusy(true)
        try {
            const svg = svgFile(art.current)
            if (as === "copy") {
                await navigator.clipboard.write([new ClipboardItem({ "image/png": svg.then(pngFile) })])
                note("图片已复制")
            } else {
                saveFile(as === "svg" ? await svg : await pngFile(await svg), name + "." + as)
                note(t("已导出 {format}", { format: as.toUpperCase() }))
            }
        } catch {
            note(as === "copy" ? "无法访问剪贴板，可下载 PNG" : "导出失败，请重试")
        } finally {
            setBusy(false)
        }
    }
    async function bundle() {
        if (!art.current || busy) return
        setBusy(true)
        try {
            const [{ zipSync, strToU8 }, image] = await Promise.all([
                import("fflate"),
                svgFile(art.current).then(pngFile),
            ])
            const bytes = zipSync(
                {
                    "README.md": strToU8(snippet + "\n"),
                    [name + ".png"]: new Uint8Array(await image.arrayBuffer()),
                },
                { level: 0 },
            )
            saveFile(new Blob([new Uint8Array(bytes)], { type: "application/zip" }), name + "-markdown.zip")
            note(t("已导出 {format}", { format: "Markdown" }))
        } catch {
            note("导出失败，请重试")
        } finally {
            setBusy(false)
        }
    }
    return (
        <div className="share-tools">
            <button
                className="control"
                title={t("复制预览链接")}
                onClick={async () => {
                    try {
                        await navigator.clipboard.writeText(url)
                        note("链接已复制")
                    } catch {
                        setManual(true)
                    }
                }}
            >
                <Link2 size={15} />
                {t("复制链接")}
            </button>
            {typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function" && (
                <button
                    className="control"
                    disabled={busy || disabled}
                    onClick={() => void save("copy")}
                    title={t("复制图片")}
                >
                    <Copy size={15} />
                    <span>{t("复制图片")}</span>
                </button>
            )}
            <button
                className="control"
                title={t("导出 SVG")}
                disabled={busy || disabled}
                onClick={() => void save("svg")}
            >
                <Download size={15} />
                SVG
            </button>
            <button
                className="control"
                title="Markdown"
                aria-expanded={expanded}
                disabled={disabled}
                onClick={() => expand(!expanded)}
            >
                MD
            </button>
            <button
                className="primary"
                title={t("下载 PNG")}
                disabled={busy || disabled}
                onClick={() => void save("png")}
            >
                <ImageDown size={16} />
                PNG
            </button>
            {expanded && (
                <div className="md-bundle">
                    <textarea
                        aria-label="Markdown"
                        readOnly
                        value={snippet}
                        ref={code}
                        rows={4}
                        onFocus={(e) => e.target.select()}
                    />
                    <small>{t("使用相对路径，解压后将配图与 Markdown 放在同一目录。")}</small>
                    <div>
                        <button
                            className="control"
                            onClick={async () => {
                                try {
                                    await navigator.clipboard.writeText(snippet)
                                    note("已复制")
                                } catch {
                                    code.current?.select()
                                }
                            }}
                        >
                            <Copy size={14} />
                            {t("复制 Markdown")}
                        </button>
                        <button disabled={busy || disabled} className="primary" onClick={() => void bundle()}>
                            <Download size={14} />
                            {t("下载 Markdown 和配图")}
                        </button>
                    </div>
                </div>
            )}
            {manual && (
                <div className="manual-share">
                    <input
                        readOnly
                        aria-label={t("预览链接")}
                        value={url}
                        onFocus={(e) => e.target.select()}
                    />
                    <button aria-label={t("收起链接")} onClick={() => setManual(false)}>
                        <X size={15} />
                    </button>
                </div>
            )}
            {message && (
                <span className="share-status" role="status">
                    <Check size={14} />
                    {t(message)}
                </span>
            )}
        </div>
    )
}
