/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { memo, useMemo, useRef, useState, useLayoutEffect, type PointerEvent } from "react"
import { Monitor, Smartphone, Move, GitPullRequest, GitMerge } from "lucide-react"
import { useUI } from "../../app/store"
import { Avatar } from "../../components/Shell"
import { useLocale, useTheme } from "../../app/preferences"
import { designVars } from "./appearance"
import { Landscape } from "./Landscape"
import { PictureLayer } from "./Picture"
import { PullArtwork } from "../../components/PullArtwork"
import { description, summary, type PR } from "../../lib/model"
import type { Design, DesignTab, PictureSlot } from "./design"
import { Fade } from "../../components/Fade"
import { excerpt } from "../feed/masonry"

const MiniCard = memo(function MiniCard({
    p,
    card,
    desc,
    tags,
    spread,
}: {
    p: PR
    card: Design["card"]
    desc: boolean
    tags: boolean
    spread: number
}) {
    return (
        <div className="sample-card">
            {card === "classic" ? (
                <div className="sample-plain">
                    <span>
                        {p.repo} · #{p.number}
                    </span>
                    <strong>{p.title}</strong>
                </div>
            ) : (
                <PullArtwork p={p} depth={excerpt(p).depth} spread={spread} dark={card === "ink"} sample />
            )}
            <div className="sample-body">
                {desc && <p>{description(p.body)}</p>}
                {tags && p.labels.length > 0 && (
                    <div>
                        {p.labels.slice(0, 2).map((label) => (
                            <span key={label}>{label}</span>
                        ))}
                    </div>
                )}
                <div className={"sample-state " + p.state}>
                    {p.state === "merged" ? <GitMerge /> : <GitPullRequest />} #{p.number}
                </div>
            </div>
        </div>
    )
})

export function DesignPreview({
    design,
    tab,
    onPosition,
}: {
    design: Design
    tab: DesignTab
    onPosition: (slot: PictureSlot, x: number, y: number) => void
}) {
    const feed = useUI((s) => s.feed)
    const login = useUI((s) => s.login)
    const stats = useMemo(() => summary(feed?.items ?? []), [feed])
    const [mobile, change] = useState(false)
    const hero = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const banner = document.querySelector<HTMLElement>(".profile")
        if (!banner || !hero.current) return
        const preview = hero.current
        function fit() {
            if (!banner?.clientHeight) return
            const ratio =
                innerWidth < 730 === mobile ? banner.clientWidth / banner.clientHeight : mobile ? 1.98 : 5.58
            preview.style.setProperty("--banner-ratio", String(ratio))
        }
        fit()
        const observer = new ResizeObserver(fit)
        observer.observe(banner)
        return () => observer.disconnect()
    }, [mobile])
    const { t } = useLocale()
    const theme = useTheme(design.theme)
    const drag = useRef<{
        id: number
        left: number
        top: number
        x: number
        y: number
        w: number
        h: number
    } | null>(null)
    const slot = tab === "wallpaper" ? "wallpaper" : "cover"
    const image = tab === "cover" || tab === "wallpaper" ? design[slot] : null
    function down(e: PointerEvent<HTMLDivElement>) {
        if (!image || e.button !== 0) return
        const rect =
            slot === "cover"
                ? e.currentTarget.querySelector(".sample-hero")?.getBoundingClientRect()
                : e.currentTarget.getBoundingClientRect()
        if (!rect) return
        drag.current = {
            id: e.pointerId,
            x: image.x,
            y: image.y,
            left: e.clientX,
            top: e.clientY,
            w: rect.width,
            h: rect.height,
        }
        e.currentTarget.setPointerCapture(e.pointerId)
    }
    function move(e: PointerEvent<HTMLDivElement>) {
        const start = drag.current
        if (!start || start.id !== e.pointerId || !image) return
        const adjust = (p: number) => Math.round(Math.max(0, Math.min(100, p)))
        onPosition(
            slot,
            adjust(start.x - ((e.clientX - start.left) * 100) / start.w),
            adjust(start.y - ((e.clientY - start.top) * 100) / start.h),
        )
    }
    const card = design.layout === "list" ? "classic" : design.card
    return (
        <div className="preview-column">
            <div className="preview-label">
                <span>{t("实时预览")}</span>
                <div>
                    {(
                        [
                            [false, Monitor, "桌面预览"],
                            [true, Smartphone, "手机预览"],
                        ] as const
                    ).map(([isMobile, Icon, label]) => {
                        return (
                            <button
                                key={label}
                                aria-label={t(label)}
                                title={t(label)}
                                aria-pressed={mobile === isMobile}
                                onClick={() => change(isMobile)}
                            >
                                <Icon size={16} />
                            </button>
                        )
                    })}
                </div>
            </div>
            <div className="preview-space">
                <div className={"sample-container" + (mobile ? " phone" : "")}>
                    <div
                        className={"app design-sample" + (image ? " draggable" : "")}
                        data-theme={theme}
                        style={designVars(design, theme)}
                        onPointerDown={down}
                        onPointerMove={move}
                        onLostPointerCapture={() => {
                            drag.current = null
                        }}
                    >
                        {design.wallpaper && <PictureLayer slot="wallpaper" value={design.wallpaper} />}
                        <div className="sample-nav">
                            <b>{t("动态流")}</b>
                            <span>{t("统计分析")}</span>
                            <span>{t("Star 图")}</span>
                            <span>{t("时间轴")}</span>
                        </div>
                        <div ref={hero} className="sample-hero">
                            <Fade className="sample-scenery" value={design.cover ? "custom" : theme}>
                                {design.cover ? (
                                    <PictureLayer slot="cover" value={design.cover} />
                                ) : (
                                    <Landscape theme={theme} />
                                )}
                            </Fade>
                            <div className="sample-user">
                                <Avatar login={login} />
                                <div>
                                    <b>{login}</b>
                                    <small>{feed?.user.bio || t("GitHub 公开贡献")}</small>
                                </div>
                            </div>
                            <div className="sample-counts">
                                {[
                                    [t("PR 总数"), stats.all],
                                    [t("进行中"), stats.open],
                                    [t("已合并"), stats.merged],
                                    [t("合并率"), stats.ratio],
                                ].map(([key, value]) => (
                                    <div key={key}>
                                        {key}
                                        <b>{value}</b>
                                    </div>
                                ))}
                            </div>
                        </div>
                        <div className="sample-filter">
                            <strong>
                                {t("全部")} {stats.all}
                            </strong>
                            <span>{t("进行中")}</span>
                            <span>{t("已合并")}</span>
                        </div>
                        <div
                            className={"sample-results " + design.layout}
                            style={
                                !mobile && design.layout === "grid"
                                    ? {
                                          gridTemplateColumns: `minmax(0,${1 + 0.0017 * design.spread}fr) minmax(0,${1 - 0.0017 * design.spread}fr)`,
                                          alignItems: "start",
                                      }
                                    : undefined
                            }
                        >
                            {feed?.items.slice(0, 2).map((p) => (
                                <MiniCard
                                    key={p.repo + p.number}
                                    p={p}
                                    card={card}
                                    desc={design.descriptions}
                                    tags={design.labels}
                                    spread={design.layout === "grid" ? design.spread : 0}
                                />
                            ))}
                            {!feed?.items.length && <p>{t("当前范围内没有公开 PR")}</p>}
                        </div>
                    </div>
                </div>
            </div>
            <div className="preview-hint">
                {image ? (
                    <>
                        <Move size={14} />
                        {t("拖动预览图调整位置")}
                    </>
                ) : (
                    t("保存前不会改变当前页面")
                )}
            </div>
        </div>
    )
}
