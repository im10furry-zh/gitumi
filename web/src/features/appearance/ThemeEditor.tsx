/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useRef, useState, type ChangeEvent } from "react"
import {
    Check,
    ChevronDown,
    Download,
    FileCode2,
    ImagePlus,
    Image as ImageIcon,
    Import,
    LayoutDashboard,
    Paintbrush,
    RotateCcw,
    Trash2,
    Wallpaper,
    X,
} from "lucide-react"
import { useDebouncedValue } from "@tanstack/react-pacer"
import { DesignPreview } from "./DesignPreview"
import { currentDesign, saveDesign, useDesign } from "./appearance"
import {
    accents,
    defaults,
    pictureDefaults,
    type Design,
    type DesignTab,
    type Picture,
    type PictureSlot,
} from "./design"
import { accepted, exportDesign, importDesign, preparePicture } from "./themeIO"
import { assetsFor, asYaml, readYaml } from "./themeYaml"
import { useLocale } from "../../app/preferences"
import { dismissDialog } from "../../lib/motion"
import { Fade } from "../../components/Fade"
import { themes, layouts } from "../../lib/model"
import { Landscape } from "./Landscape"
import "./editor.css"

const panels = [
    ["general", "主题", Paintbrush],
    ["cover", "封面", ImageIcon],
    ["wallpaper", "背景", Wallpaper],
    ["cards", "卡片", LayoutDashboard],
    ["yaml", "YAML", FileCode2],
] as const
type Panel = (typeof panels)[number][0]

function Slider({
    label,
    value,
    min = 0,
    max = 100,
    unit = "%",
    set,
}: {
    label: string
    value: number
    min?: number
    max?: number
    unit?: string
    set: (v: number) => void
}) {
    return (
        <label className="design-slider">
            <span>{label}</span>
            <input
                type="range"
                min={min}
                max={max}
                aria-label={label}
                value={value}
                onChange={(e) => set(+e.target.value)}
            />
            <output>
                {value}
                {unit}
            </output>
        </label>
    )
}
function Toggle({ label, checked, set }: { label: string; checked: boolean; set: (v: boolean) => void }) {
    return (
        <button className="option" role="switch" aria-checked={checked} onClick={() => set(!checked)}>
            {label}
            <i />
        </button>
    )
}

function PicturePanel({
    slot,
    image,
    onFile,
    change,
}: {
    slot: PictureSlot
    image: Picture | null
    onFile: (f: File) => void
    change: (p: Picture | null) => void
}) {
    const picker = useRef<HTMLInputElement>(null)
    const { t } = useLocale()
    const [drag, over] = useState(false)
    return (
        <>
            <input
                hidden
                ref={picker}
                type="file"
                accept={accepted}
                aria-label={t(slot === "cover" ? "上传封面" : "上传背景")}
                onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) onFile(file)
                    e.target.value = ""
                }}
            />
            <button
                className={"drop-target" + (drag ? " over" : "") + (image ? " has-image" : "")}
                onClick={() => picker.current?.click()}
                onDragOver={(e) => {
                    e.preventDefault()
                    over(true)
                }}
                onDragLeave={() => over(false)}
                onDrop={(e) => {
                    e.preventDefault()
                    over(false)
                    const file = e.dataTransfer.files[0]
                    if (file) onFile(file)
                }}
            >
                {image ? <img alt="" src={image.src} /> : <ImagePlus size={27} />}
                <span>
                    <b>{t(image ? "替换图片" : "选择图片或拖放到此处")}</b>
                    <small>PNG · JPEG · WebP · AVIF ⩽ 10 MB</small>
                </span>
            </button>
            {image ? (
                <div className="picture-settings">
                    <Slider label={t("水平位置")} value={image.x} set={(x) => change({ ...image, x })} />
                    <Slider label={t("垂直位置")} value={image.y} set={(y) => change({ ...image, y })} />
                    <Slider
                        label={t("缩放")}
                        min={100}
                        max={220}
                        value={image.zoom}
                        set={(zoom) => change({ ...image, zoom })}
                    />
                    <Slider
                        label={t("遮罩")}
                        max={95}
                        value={image.shade}
                        set={(shade) => change({ ...image, shade })}
                    />
                    <Slider
                        label={t("模糊")}
                        unit="px"
                        max={24}
                        value={image.blur}
                        set={(blur) => change({ ...image, blur })}
                    />
                    <div className="image-actions">
                        <button onClick={() => change(pictureDefaults(slot, image.src))}>
                            <RotateCcw size={14} />
                            {t("重置")}
                        </button>
                        <button onClick={() => change(null)}>
                            <Trash2 size={14} />
                            {t("移除图片")}
                        </button>
                    </div>
                </div>
            ) : (
                <p className="editor-note">
                    {t(slot === "cover" ? "封面会显示在个人资料区域。" : "背景会显示在卡片和图表后方。")}
                </p>
            )}
            <p className="editor-note">{t("图片在本机处理，仅保存在当前浏览器。")}</p>
        </>
    )
}

function YamlPanel({
    initial,
    onDraft,
}: {
    initial: Design
    onDraft: (value: Design | null, message: string) => void
}) {
    const { t } = useLocale()
    const [text, change] = useState(() => asYaml(initial))
    const [sources] = useState(() => assetsFor(initial))
    const [pending] = useDebouncedValue(text, { wait: 180 })
    useEffect(() => {
        try {
            onDraft(readYaml(pending, sources), "")
        } catch (e) {
            onDraft(null, e instanceof Error ? e.message : "主题文件格式无效")
        }
    }, [pending, sources, onDraft])
    return (
        <>
            <textarea
                className="yaml"
                aria-label="YAML"
                value={text}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                onChange={(e) => {
                    change(e.target.value)
                    onDraft(null, "")
                }}
                onBlur={() => {
                    try {
                        onDraft(readYaml(text, sources), "")
                    } catch (e) {
                        onDraft(null, e instanceof Error ? e.message : "主题文件格式无效")
                    }
                }}
            />
            <small className="editor-note">{t("修改后自动预览。图片文件名对应当前上传的图片。")}</small>
        </>
    )
}

export default function ThemeEditor({ initialTab }: { initialTab: DesignTab }) {
    const { t } = useLocale()
    const active = useDesign((s) => s.active)
    const library = useDesign((s) => s.list)
    const dialog = useRef<HTMLDialogElement>(null)
    const fileInput = useRef<HTMLInputElement>(null)
    const operation = useRef<AbortController | null>(null)
    const [tab, select] = useState<Panel>(initialTab)
    const [draft, edit] = useState<Design>(() => {
        const initial = currentDesign()
        return { ...initial, name: initial.name || t("我的主题") + " " + (library.length + 1) }
    })
    const [id, identify] = useState(active?.id === "site" ? undefined : active?.id)
    const [error, warn] = useState("")
    const [busy, work] = useState(false)
    const [images, include] = useState(true)
    const [valid, validate] = useState(true)
    const [onDraft] = useState(() => (value: Design | null, message: string) => {
        validate(!!value)
        warn(message)
        if (value) edit(value)
    })
    const change = (patch: Partial<Design>) => {
        warn("")
        edit((v) => ({ ...v, ...patch }))
    }
    const close = () => {
        if (!busy) dismissDialog(dialog.current, () => useDesign.setState({ editing: null }))
    }
    useEffect(() => {
        const el = dialog.current!
        el.showModal()
        return () => {
            operation.current?.abort()
            operation.current = null
            el.close()
        }
    }, [])
    async function run(task: (signal: AbortSignal) => Promise<void>) {
        if (operation.current) return
        const job = new AbortController()
        operation.current = job
        work(true)
        warn("")
        try {
            await task(job.signal)
        } catch (e) {
            if (job.signal.aborted) return
            const msg = e instanceof Error ? e.message : ""
            warn(/[\u4e00-\u9fa5]/.test(msg) || msg.startsWith("YAML:") ? msg : "无法更新本地主题")
        } finally {
            if (operation.current === job) {
                operation.current = null
                work(false)
            }
        }
    }
    function load(e: ChangeEvent<HTMLInputElement>) {
        const files = Array.from(e.target.files ?? [])
        e.target.value = ""
        if (!files.length) return
        void run(async (signal) => {
            const imported = await importDesign(files, signal)
            signal.throwIfAborted()
            edit(imported)
            validate(true)
            identify(undefined)
            select("general")
        })
    }
    const position = (slot: PictureSlot, x: number, y: number) => {
        const image = draft[slot]
        if (image) change({ [slot]: { ...image, x, y } })
    }
    function choose(panel: Panel) {
        if (panel === "yaml" && !draft.name.trim()) {
            warn("请输入主题名称")
            return
        }
        if (panel === tab) return
        select(panel)
        warn("")
        validate(true)
    }
    const blocked = busy || !valid || !draft.name.trim()
    const msg = error.startsWith("YAML:") ? t("YAML 第 {line} 行有误", { line: error.slice(5) }) : t(error)
    return (
        <dialog
            ref={dialog}
            className="theme-editor"
            aria-label={t("自定义外观")}
            onCancel={(e) => {
                e.preventDefault()
                close()
            }}
            onClick={(e) => {
                if (e.target === dialog.current) close()
            }}
        >
            <div className="editor-shell">
                <div className="editor-header">
                    <h2>
                        <Paintbrush size={20} />
                        {t("自定义外观")}
                    </h2>
                    <input
                        hidden
                        ref={fileInput}
                        type="file"
                        multiple
                        accept=".yaml,.yml,.json,.zip,.png,.jpg,.jpeg,.webp,.avif"
                        aria-label={t("选择主题文件")}
                        onChange={load}
                    />
                    <button
                        className="control"
                        disabled={busy}
                        title={t("导入主题")}
                        onClick={() => fileInput.current?.click()}
                    >
                        <Import size={15} />
                        <span>{t("导入主题")}</span>
                    </button>
                    <button
                        className="control"
                        disabled={blocked}
                        title={t("导出主题")}
                        onClick={() => void run((signal) => exportDesign(draft, images, signal))}
                    >
                        <Download size={15} />
                        <span>{t("导出主题")}</span>
                    </button>
                    <button title={t("关闭")} disabled={busy} onClick={close}>
                        <X size={20} />
                    </button>
                </div>
                <div className="editor-grid">
                    <DesignPreview
                        design={draft}
                        tab={tab === "yaml" ? "general" : tab}
                        onPosition={position}
                    />
                    <div className="editor-settings">
                        <div className="editor-tabs">
                            {panels.map(([key, label, Icon]) => (
                                <button
                                    key={key}
                                    disabled={busy}
                                    aria-pressed={tab === key}
                                    onClick={() => choose(key)}
                                >
                                    <Icon size={15} />
                                    {t(label)}
                                </button>
                            ))}
                        </div>
                        <div className="editor-inputs">
                            <Fade value={tab}>
                                {tab === "general" ? (
                                    <>
                                        <label className="field-name">
                                            {t("主题名称")}
                                            <input
                                                type="text"
                                                maxLength={48}
                                                value={draft.name}
                                                onChange={(e) => change({ name: e.target.value })}
                                            />
                                        </label>
                                        <div className="editor-field">{t("主题风格")}</div>
                                        <div className="swatches">
                                            {(Object.keys(themes) as Array<keyof typeof themes>).map(
                                                (theme) => (
                                                    <button
                                                        key={theme}
                                                        aria-pressed={draft.theme === theme}
                                                        onClick={() => change({ theme })}
                                                    >
                                                        <Landscape theme={theme} />
                                                        {t(themes[theme])}
                                                    </button>
                                                ),
                                            )}
                                        </div>
                                        <div className="editor-field">
                                            {t("强调色")}
                                            <button className="link" onClick={() => change({ accent: "" })}>
                                                {t("自动")}
                                            </button>
                                        </div>
                                        <div className="editor-colors">
                                            {accents.map((c) => (
                                                <button
                                                    key={c}
                                                    title={c}
                                                    aria-label={c}
                                                    style={{ background: c }}
                                                    aria-pressed={draft.accent === c}
                                                    onClick={() => change({ accent: c })}
                                                >
                                                    {draft.accent === c && <Check size={16} />}
                                                </button>
                                            ))}
                                            <label className="color-input">
                                                <input
                                                    aria-label={t("自选颜色")}
                                                    type="color"
                                                    value={draft.accent || accents[0]}
                                                    onChange={(e) => change({ accent: e.target.value })}
                                                />
                                                {draft.accent || t("自选")}
                                                <ChevronDown size={12} />
                                            </label>
                                        </div>
                                        <Toggle
                                            label={t("跟随系统")}
                                            checked={draft.theme === "system"}
                                            set={(on) => change({ theme: on ? "system" : "night" })}
                                        />
                                        <Toggle
                                            label={t("淡入淡出")}
                                            checked={draft.motion}
                                            set={(motion) => change({ motion })}
                                        />
                                    </>
                                ) : tab === "cards" ? (
                                    <>
                                        <div className="editor-field">{t("卡片风格")}</div>
                                        <div className="card-options">
                                            {(
                                                [
                                                    ["paper", "白底预览"],
                                                    ["ink", "深色预览"],
                                                    ["classic", "文字卡片"],
                                                ] as const
                                            ).map(([v, label]) => (
                                                <button
                                                    key={v}
                                                    aria-pressed={draft.card === v}
                                                    onClick={() => change({ card: v })}
                                                >
                                                    {t(label)}
                                                </button>
                                            ))}
                                        </div>
                                        <div className="editor-field">{t("布局")}</div>
                                        <div className="card-options">
                                            {(Object.keys(layouts) as Array<keyof typeof layouts>).map(
                                                (layout) => (
                                                    <button
                                                        key={layout}
                                                        aria-pressed={draft.layout === layout}
                                                        onClick={() => change({ layout })}
                                                    >
                                                        {t(layouts[layout])}
                                                    </button>
                                                ),
                                            )}
                                        </div>
                                        {draft.layout === "grid" && (
                                            <Slider
                                                label={t("错落程度")}
                                                value={draft.spread}
                                                set={(spread) => change({ spread })}
                                            />
                                        )}
                                        <Slider
                                            label={t("圆角")}
                                            value={draft.radius}
                                            max={28}
                                            unit="px"
                                            set={(radius) => change({ radius })}
                                        />
                                        <Slider
                                            label={t("卡片间距")}
                                            value={draft.gap}
                                            min={8}
                                            max={32}
                                            unit="px"
                                            set={(gap) => change({ gap })}
                                        />
                                        <Slider
                                            label={t("正文字号")}
                                            value={draft.fontSize}
                                            min={12}
                                            max={18}
                                            unit="px"
                                            set={(fontSize) => change({ fontSize })}
                                        />
                                        <Toggle
                                            label={t("摘要")}
                                            checked={draft.descriptions}
                                            set={(descriptions) => change({ descriptions })}
                                        />
                                        <Toggle
                                            label={t("标签")}
                                            checked={draft.labels}
                                            set={(labels) => change({ labels })}
                                        />
                                    </>
                                ) : tab === "yaml" ? (
                                    <YamlPanel initial={draft} onDraft={onDraft} />
                                ) : (
                                    <PicturePanel
                                        slot={tab}
                                        image={draft[tab]}
                                        change={(value) => change({ [tab]: value })}
                                        onFile={(file) =>
                                            void run(async (signal) =>
                                                change({
                                                    [tab]: pictureDefaults(
                                                        tab,
                                                        await preparePicture(file, signal),
                                                    ),
                                                }),
                                            )
                                        }
                                    />
                                )}
                            </Fade>
                            {(draft.cover || draft.wallpaper) && (
                                <label className="include-images">
                                    <input
                                        type="checkbox"
                                        checked={images}
                                        onChange={(e) => include(e.target.checked)}
                                    />
                                    {t("导出时包含图片")}
                                </label>
                            )}
                            {tab === "general" && (
                                <p className="editor-note">
                                    {t("选择 YAML 或 ZIP，独立图片请与 YAML 一起选中。")}
                                </p>
                            )}
                            {tab === "yaml" && (
                                <p className="editor-note">{t("包含图片时导出 ZIP，内含 YAML 和图片。")}</p>
                            )}
                            {msg && (
                                <div className="editor-alert" role="alert">
                                    {msg}
                                </div>
                            )}
                            {busy && (
                                <div className="editor-note" role="status">
                                    {t("正在处理…")}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
                <div className="editor-footer">
                    <button
                        disabled={busy}
                        className="link"
                        title={t("恢复默认")}
                        onClick={() => {
                            edit({ ...defaults, name: t("我的主题") + " " + (library.length + 1) })
                            select("general")
                            identify(undefined)
                            validate(true)
                            warn("")
                        }}
                    >
                        <RotateCcw size={15} />
                        <span>{t("恢复默认")}</span>
                    </button>
                    <button disabled={busy} className="link" onClick={close}>
                        {t("取消")}
                    </button>
                    {id && (
                        <button
                            disabled={blocked}
                            className="control"
                            onClick={() =>
                                void run(() =>
                                    saveDesign({
                                        ...draft,
                                        name: (draft.name.slice(0, 40) + " " + t("副本")).trim(),
                                    }),
                                )
                            }
                        >
                            {t("另存为")}
                        </button>
                    )}
                    <button
                        disabled={blocked}
                        className="primary"
                        onClick={() => void run(() => saveDesign(draft, id))}
                    >
                        <Check size={17} />
                        {t("保存并应用")}
                    </button>
                </div>
            </div>
        </dialog>
    )
}
