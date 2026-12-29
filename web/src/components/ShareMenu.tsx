/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import {
    useCallback,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type ReactNode,
    type KeyboardEvent,
    type RefObject,
} from "react"
import { ChevronDown, X } from "lucide-react"
import { useLocale } from "../app/preferences"
import { motionAllowed } from "../lib/motion"

type Anchor = RefObject<HTMLButtonElement | null>
type Action = { label: string; title?: string; disabled?: boolean; icon: ReactNode; run: () => void }

function positionMenu(el: HTMLDivElement, button: HTMLButtonElement, frame: VisualViewport | null) {
    const box = button.getBoundingClientRect()
    const left = (frame?.offsetLeft ?? 0) + 8,
        top = (frame?.offsetTop ?? 0) + 8
    const right = left + (frame?.width ?? innerWidth) - 16,
        bottom = top + (frame?.height ?? innerHeight) - 16
    const below = bottom - box.bottom - 7,
        above = box.top - top - 7
    const flip = below < el.scrollHeight + 2 && above > below
    el.style.maxHeight = Math.max(52, flip ? above : below) + "px"
    el.style.maxWidth = Math.max(1, right - left) + "px"
    el.style.left = Math.round(Math.max(left, Math.min(box.right, right) - el.offsetWidth)) + "px"
    el.style.top =
        Math.round(
            Math.max(
                top,
                Math.min(flip ? box.top - 7 - el.offsetHeight : box.bottom + 7, bottom - el.offsetHeight),
            ),
        ) + "px"
    el.dataset.side = flip ? "top" : "bottom"
}

// Native popovers share the dialog's top layer. Position them in viewport
// coordinates so neither the scrolling sheet nor a short screen cuts them off.
function usePlacement(panel: RefObject<HTMLDivElement | null>, anchor: Anchor, visible: boolean) {
    useLayoutEffect(() => {
        const el = panel.current,
            button = anchor.current
        if (!el || !button) return
        if (!visible) {
            el.hidePopover?.()
            return
        }
        el.showPopover?.()
        const frame = window.visualViewport
        const position = () => positionMenu(el, button, frame)
        position()
        let frameID = 0
        function align() {
            if (!frameID)
                frameID = requestAnimationFrame(() => {
                    frameID = 0
                    position()
                })
        }
        window.addEventListener("scroll", align, true)
        window.addEventListener("resize", align)
        frame?.addEventListener("resize", align)
        frame?.addEventListener("scroll", align)
        return () => {
            cancelAnimationFrame(frameID)
            window.removeEventListener("scroll", align, true)
            window.removeEventListener("resize", align)
            frame?.removeEventListener("resize", align)
            frame?.removeEventListener("scroll", align)
        }
    }, [panel, anchor, visible])
}

function useDismiss(
    panel: RefObject<HTMLDivElement | null>,
    anchor: Anchor,
    open: boolean,
    dismiss: (restore: boolean) => void,
) {
    useLayoutEffect(() => {
        if (!open) return
        const outside = (e: Event) => {
            const target = e.target as Node
            if (!panel.current?.contains(target) && !anchor.current?.contains(target)) dismiss(false)
        }
        const escape = (e: globalThis.KeyboardEvent) => {
            if (e.key !== "Escape") return
            e.preventDefault()
            e.stopPropagation()
            dismiss(true)
        }
        document.addEventListener("pointerdown", outside, true)
        document.addEventListener("focusin", outside, true)
        document.addEventListener("keydown", escape, true)
        return () => {
            document.removeEventListener("pointerdown", outside, true)
            document.removeEventListener("focusin", outside, true)
            document.removeEventListener("keydown", escape, true)
        }
    }, [open, dismiss, panel, anchor])
}

export function ShareMenu({
    anchor,
    label,
    icon,
    primary = false,
    disabled,
    items,
}: {
    anchor: Anchor
    label: string
    icon: ReactNode
    primary?: boolean
    disabled?: boolean
    items: Action[]
}) {
    const id = useId()
    const menu = useRef<HTMLDivElement>(null)
    const [state, set] = useState<"open" | "closing" | "closed">("closed")
    const open = state === "open" && !disabled
    const visible = state === "closing" || open
    const last = useRef(false)
    const dismiss = useCallback(
        (restore: boolean) => {
            set(motionAllowed() ? "closing" : "closed")
            if (restore) anchor.current?.focus({ preventScroll: true })
        },
        [anchor],
    )
    usePlacement(menu, anchor, visible)
    useDismiss(menu, anchor, open, dismiss)
    const enabled = () =>
        Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])
    useLayoutEffect(() => {
        if (state === "closing") {
            const timer = window.setTimeout(() => set("closed"), 130)
            return () => window.clearTimeout(timer)
        }
        if (open)
            enabled()
                .at(last.current ? -1 : 0)
                ?.focus({ preventScroll: true })
    }, [state, open])
    function move(e: KeyboardEvent) {
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return
        e.preventDefault()
        const buttons = enabled()
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const target =
            e.key === "Home"
                ? 0
                : e.key === "End"
                  ? buttons.length - 1
                  : (i + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length
        buttons[target]?.focus()
    }
    return (
        <>
            <button
                ref={anchor}
                className={primary ? "primary" : "control"}
                disabled={disabled}
                aria-haspopup="menu"
                aria-controls={id}
                aria-expanded={open}
                title={label}
                onClick={() => {
                    last.current = false
                    if (open) dismiss(false)
                    else set("open")
                }}
                onKeyDown={(e) => {
                    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                        e.preventDefault()
                        last.current = e.key === "ArrowUp"
                        set("open")
                    }
                }}
            >
                {icon}
                {label}
                <ChevronDown size={13} className="share-caret" />
            </button>
            <div
                ref={menu}
                id={id}
                role="menu"
                aria-label={label}
                popover="manual"
                className="share-popover"
                hidden={!visible}
                inert={!open}
                data-closing={state === "closing" || undefined}
                onKeyDown={move}
            >
                {items.map((item) => (
                    <button
                        type="button"
                        key={item.label}
                        role="menuitem"
                        tabIndex={-1}
                        title={item.title ?? item.label}
                        aria-label={item.title ?? item.label}
                        disabled={item.disabled}
                        onClick={() => {
                            dismiss(true)
                            item.run()
                        }}
                    >
                        {item.icon}
                        {item.label}
                    </button>
                ))}
            </div>
        </>
    )
}

export function ManualCopy({ anchor, text, close }: { anchor: Anchor; text: string; close: () => void }) {
    const panel = useRef<HTMLDivElement>(null)
    const input = useRef<HTMLTextAreaElement>(null)
    const { t } = useLocale()
    usePlacement(panel, anchor, true)
    useDismiss(panel, anchor, true, (restore) => {
        close()
        if (restore) anchor.current?.focus({ preventScroll: true })
    })
    useLayoutEffect(() => {
        input.current?.focus({ preventScroll: true })
        input.current?.select()
    }, [text])
    return (
        <div ref={panel} popover="manual" className="share-popover manual-copy">
            <div>
                {t("请手动复制")}
                <button onClick={close} aria-label={t("关闭")}>
                    <X size={15} />
                </button>
            </div>
            <textarea
                readOnly
                aria-label={t("请手动复制")}
                ref={input}
                value={text}
                rows={text.includes("\n") ? 5 : 2}
                onFocus={(e) => e.currentTarget.select()}
            />
        </div>
    )
}
