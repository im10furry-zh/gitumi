/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { createContext, lazy, useContext, useEffect, useState, useRef, type ReactNode } from "react"
import Markdown, { defaultUrlTransform } from "react-markdown"
import remarkGfm from "remark-gfm"
import { Copy, Check, Image as ImageIcon } from "lucide-react"
import { keyFor, urlFor, type PR } from "../lib/model"
import { api, useUI } from "../app/store"
import { useLocale } from "../app/preferences"
import { remote, gitlab, source as instance } from "../lib/source"
import "../styles/markdown.css"
import { Fade } from "./Fade"

const HtmlMarkdown = lazy(() => import("./HtmlMarkdown"))
const withinLink = createContext(false)
const remoteImages = createContext(false)

function Media({ src, alt }: { src?: string | Blob; alt?: string }) {
    const link = useContext(withinLink)
    const external = useContext(remoteImages)
    const { t } = useLocale()
    const [failed, fail] = useState(false)

    if (typeof src !== "string" || !src) return <>{alt}</>
    const url = new URL(src)
    const registered = gitlab && url.origin === new URL(instance.url).origin
    if (
        failed ||
        url.protocol !== "https:" ||
        (!external && !trustedImages.has(url.hostname) && !registered)
    ) {
        if (link)
            return (
                <span className="md-image-link">
                    <ImageIcon size={14} />
                    {alt || t("图片")}
                </span>
            )
        return (
            <a target="_blank" rel="noopener noreferrer" href={src}>
                <ImageIcon size={14} />
                {alt || t("图片")}
            </a>
        )
    }
    if (url.hostname === "github.com" && url.pathname.includes("/blob/"))
        url.pathname = url.pathname.replace("/blob/", "/raw/")
    if (registered) url.pathname = url.pathname.replace("/-/blob/", "/-/raw/")
    return (
        <img
            loading="lazy"
            onError={() => fail(true)}
            decoding="async"
            referrerPolicy="no-referrer"
            src={url.href}
            alt={alt || t("图片")}
        />
    )
}
const plugins = [remarkGfm]
const trustedImages = new Set([
    "github.com",
    "user-images.githubusercontent.com",
    "raw.githubusercontent.com",
    "private-user-images.githubusercontent.com",
    "camo.githubusercontent.com",
    "avatars.githubusercontent.com",
])

function resolveUrl(src: string, p: PR) {
    const value = defaultUrlTransform(src)
    if (!value) return ""
    try {
        const base = value.startsWith("#")
            ? p.number
                ? urlFor(p)
                : remote(p.repo)
            : remote(p.repo) + (gitlab ? "/-/blob/HEAD/" : "/blob/HEAD/")
        const url = new URL(value, base)
        if (!url.username && !url.password && ["https:", "http:", "mailto:"].includes(url.protocol))
            return url.href
    } catch {
        return ""
    }
    return ""
}

function Code({ children }: { children: ReactNode }) {
    const { t } = useLocale()
    const block = useRef<HTMLPreElement>(null)
    const [done, update] = useState(false)
    return (
        <div className="code-block">
            <pre ref={block}>{children}</pre>
            <button
                title={t("复制代码")}
                onClick={async () => {
                    if (!block.current) return
                    try {
                        await navigator.clipboard.writeText(block.current.textContent || "")
                        update(true)
                        window.setTimeout(() => update(false), 1700)
                    } catch {
                        window.getSelection()?.selectAllChildren(block.current)
                    }
                }}
            >
                {done ? <Check size={14} /> : <Copy size={14} />}
            </button>
        </div>
    )
}

export default function Description({ p }: { p: PR }) {
    const { t } = useLocale()
    const feed = useUI((s) => s.feed)!
    const [full, save] = useState<string | null>()
    useEffect(() => {
        if (!p.long) return
        const controller = new AbortController()
        void api<{ body: string }>(
            "body/" +
                encodeURIComponent(feed.user.login) +
                "/" +
                feed.id +
                "?key=" +
                encodeURIComponent(keyFor(p)),
            controller.signal,
        )
            .then((data) => save(data.body))
            .catch(() => {
                if (!controller.signal.aborted) save(null)
            })
        return () => controller.abort()
    }, [p, feed])
    const text = full ?? p.body
    const [source, show] = useState(false)
    const [external, allow] = useState(false)
    const [copied, mark] = useState(false)
    const raw = useRef<HTMLPreElement>(null)
    if (!p.body) return <div className="body">{t("未填写描述")}</div>
    const showImages = /(?:<img\b[^>]*?\bsrc=["']|!\[[^\]]*\]\()https:\/\//i.test(text)
    const Renderer = /<\/?[a-z][^>]*>/i.test(text) ? HtmlMarkdown : Markdown
    const cut = !full && (p.long || Array.from(p.body).length === 4097) && p.body.endsWith("…")
    if (p.long && full === undefined) return <div className="body">{t("正在加载…")}</div>
    return (
        <div className="readme">
            <div className="md-head">
                <button aria-pressed={!source} onClick={() => show(false)}>
                    {t("预览")}
                </button>
                <button aria-pressed={source} onClick={() => show(true)}>
                    {t("原文")}
                </button>
                {!source && showImages && (
                    <button
                        className="md-images"
                        aria-pressed={external}
                        title={t("向原网站请求外部图片")}
                        aria-label={t("外部图片")}
                        onClick={() => allow(!external)}
                    >
                        <ImageIcon size={15} />
                        <span>{t("外部图片")}</span>
                    </button>
                )}
                <button
                    onClick={async () => {
                        try {
                            await navigator.clipboard.writeText(text)
                            mark(true)
                            window.setTimeout(() => mark(false), 1800)
                        } catch {
                            show(true)
                            window.requestAnimationFrame(() => {
                                if (raw.current) window.getSelection()?.selectAllChildren(raw.current)
                            })
                        }
                    }}
                >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                    {t(copied ? "已复制" : "复制原文")}
                </button>
            </div>
            <Fade value={source ? "source" : "preview"}>
                {source ? (
                    <pre className="md-raw" ref={raw}>
                        {text}
                    </pre>
                ) : (
                    <div className="markdown">
                        <remoteImages.Provider value={external}>
                            <Renderer
                                remarkPlugins={plugins}
                                urlTransform={(src) => resolveUrl(src, p)}
                                components={{
                                    a: ({ href, children }) =>
                                        href ? (
                                            <a href={href} target="_blank" rel="noopener noreferrer">
                                                <withinLink.Provider value={true}>
                                                    {children}
                                                </withinLink.Provider>
                                            </a>
                                        ) : (
                                            <>{children}</>
                                        ),
                                    pre: ({ children }) => <Code>{children}</Code>,
                                    table: ({ children }) => (
                                        <div className="md-table">
                                            <table>{children}</table>
                                        </div>
                                    ),
                                    img: Media,
                                }}
                            >
                                {text}
                            </Renderer>
                        </remoteImages.Provider>
                    </div>
                )}
            </Fade>
            {cut && <small>{t("此快照仅有正文节选，请在 GitHub 上查看全文。")}</small>}
        </div>
    )
}
