/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useRef, useState, type RefObject } from "react"
import { apiURL } from "../lib/source"
import { useLocale } from "../app/preferences"
import {
    Check,
    Copy,
    Download,
    ImageDown,
    Link2,
    FileArchive,
    FileCode2,
    Image as ImageIcon,
    FileText,
    AlertCircle,
    LoaderCircle,
} from "lucide-react"
import { useFeedback } from "../lib/clipboard"
import { dataURL, packFiles, raster, saveFile } from "../lib/media"
import { ManualCopy, ShareMenu } from "./ShareMenu"
export { saveFile }

async function localImage(src: string, signal: AbortSignal) {
    const url = new URL(src, location.href)
    if (url.origin !== location.origin || !url.pathname.startsWith(apiURL("avatar/"))) return null
    const response = await fetch(url, { signal })
    if (!response.ok) return null
    const blob = await response.blob()
    if (!blob.size || !blob.type.startsWith("image/")) return null
    return dataURL(blob, signal)
}

// Standalone SVGs must not depend on the local server, DOM classes, or CSS variables.
export async function svgFile(svg: SVGSVGElement, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const clone = svg.cloneNode(true) as SVGSVGElement
    clone.querySelectorAll("[data-interactive]").forEach((node) => node.remove())
    const timeout = AbortSignal.timeout(8000)
    const assets = signal ? AbortSignal.any([signal, timeout]) : timeout
    const fonts = import("../lib/fonts").then((m) => m.embedFonts(clone, signal))
    const cache = new Map<string, Promise<string | null>>()
    await Promise.all([
        fonts,
        ...[...clone.querySelectorAll("image")].map(async (image) => {
            const src = image.getAttribute("href") || ""
            if (!cache.has(src))
                cache.set(
                    src,
                    localImage(src, assets).catch(() => null),
                )
            const uri = await cache.get(src)
            if (uri) image.setAttribute("href", uri)
            else image.remove()
        }),
    ])
    signal?.throwIfAborted()
    return new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" })
}

export async function pngFile(svg: Blob, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const image = new Image()
    const listeners = new AbortController()
    const src = URL.createObjectURL(svg)
    try {
        // For an SVG, decode() can resolve before its embedded fonts load.
        // Wait for the full image so text is present even on the first export.
        await new Promise<void>((resolve, reject) => {
            const options = { signal: listeners.signal }
            image.addEventListener("load", () => resolve(), options)
            image.addEventListener("error", () => reject(new Error("保存失败")), options)
            signal?.addEventListener("abort", () => reject(signal.reason), options)
            image.src = src
        })
        return raster(image, image.naturalWidth * 2, image.naturalHeight * 2, "image/png", signal)
    } finally {
        listeners.abort()
        image.removeAttribute("src")
        URL.revokeObjectURL(src)
    }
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
    const active = useRef<AbortController | null>(null)
    useEffect(
        () => () => {
            active.current?.abort()
            active.current = null
        },
        [],
    )
    const { message, begin, copy } = useFeedback()
    const [manual, setManual] = useState("")
    const copyButton = useRef<HTMLButtonElement>(null)
    const downloadButton = useRef<HTMLButtonElement>(null)
    const snippet = markdown.replaceAll("{image}", "./" + name + ".png")
    async function save(as: "svg" | "png" | "copy" | "markdown") {
        if (!art.current || active.current) return
        const job = new AbortController()
        active.current = job
        const signal = job.signal
        const note = begin()
        setBusy(true)
        try {
            const svg = svgFile(art.current, signal)
            if (as === "copy") {
                const png = svg.then((file) => pngFile(file, signal))
                // Clipboard access can fail before the browser consumes the image promise.
                try {
                    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })])
                } catch (error) {
                    void png.catch(() => {})
                    throw error
                }
                note("图片已复制")
            } else {
                let blob = as === "svg" ? await svg : await pngFile(await svg, signal)
                if (as === "markdown") {
                    blob = await packFiles(
                        {
                            "README.md": new Blob([snippet + "\n"]),
                            [name + ".png"]: blob,
                        },
                        signal,
                    )
                }
                signal.throwIfAborted()
                saveFile(blob, name + (as === "markdown" ? "-markdown.zip" : "." + as))
                note(t("已导出 {format}", { format: as === "markdown" ? "Markdown" : as.toUpperCase() }))
            }
        } catch {
            if (!signal.aborted) note(as === "copy" ? "无法访问剪贴板，可下载 PNG" : "导出失败，请重试")
        } finally {
            job.abort()
            if (active.current === job) {
                active.current = null
                setBusy(false)
            }
        }
    }
    const locked = busy || disabled
    const copyImage = typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function"
    const problem = message === "导出失败，请重试" || message === "无法访问剪贴板，可下载 PNG"
    return (
        <div className="share-tools">
            <ShareMenu
                anchor={copyButton}
                label={t("复制")}
                icon={<Copy size={15} />}
                items={[
                    {
                        label: t("复制链接"),
                        icon: <Link2 size={16} />,
                        run: () => void copy(url, () => setManual(url), "链接已复制"),
                    },
                    {
                        label: t("复制图片"),
                        icon: <ImageIcon size={16} />,
                        disabled: locked || !copyImage,
                        run: () => void save("copy"),
                    },
                    {
                        label: t("复制 Markdown"),
                        icon: <FileText size={16} />,
                        disabled: locked,
                        run: () => void copy(snippet, () => setManual(snippet)),
                    },
                ]}
            />
            <ShareMenu
                anchor={downloadButton}
                label={t("下载")}
                primary
                disabled={locked}
                icon={busy ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />}
                items={[
                    {
                        label: "PNG",
                        title: t("下载 PNG"),
                        icon: <ImageDown size={16} />,
                        run: () => void save("png"),
                    },
                    {
                        label: "SVG",
                        title: t("导出 SVG"),
                        icon: <FileCode2 size={16} />,
                        run: () => void save("svg"),
                    },
                    {
                        label: t("Markdown 图文包"),
                        title: t("下载 Markdown 和配图"),
                        icon: <FileArchive size={16} />,
                        run: () => void save("markdown"),
                    },
                ]}
            />
            {manual && <ManualCopy anchor={copyButton} text={manual} close={() => setManual("")} />}
            {message && !manual && (
                <span className="share-status" role="status">
                    {problem ? <AlertCircle size={14} /> : <Check size={14} />}
                    {t(message)}
                </span>
            )}
        </div>
    )
}
