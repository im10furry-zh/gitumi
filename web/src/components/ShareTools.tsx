/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useRef, useState, type RefObject } from "react"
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
import { ManualCopy, ShareMenu } from "./ShareMenu"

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
    const { message, begin, copy } = useFeedback()
    const [manual, setManual] = useState("")
    const copyButton = useRef<HTMLButtonElement>(null)
    const downloadButton = useRef<HTMLButtonElement>(null)
    const snippet = markdown.replaceAll("{image}", "./" + name + ".png")
    async function save(as: "svg" | "png" | "copy") {
        if (!art.current || busy) return
        const note = begin()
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
        const note = begin()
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
                        run: () => void bundle(),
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
