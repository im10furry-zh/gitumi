/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from "react"
import { createPortal } from "react-dom"
import "../styles/charts.css"

type Mark = { index: number; x: number; y: number; fraction: number; left: number; right: number }
type Item = { label: string; color: string; value: string }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

// Both bar and line charts snap to data coordinates, including the empty
// space between bars. A touch selection stays visible until the next tap.
export function useChartCursor(length: number, label: string, centered = false) {
    const [selection, select] = useState<Mark | null>(null)
    const element = useRef<Element | null>(null)
    const mark = selection && selection.index < length ? selection : null
    const active = !!mark
    useEffect(() => {
        if (!active) return
        const clear = () => select(null)
        const outside = (e: globalThis.PointerEvent) => {
            if (!element.current?.contains(e.target as Node)) clear()
        }
        window.addEventListener("scroll", clear, true)
        window.addEventListener("resize", clear)
        window.addEventListener("blur", clear)
        document.addEventListener("pointerdown", outside)
        return () => {
            window.removeEventListener("scroll", clear, true)
            window.removeEventListener("resize", clear)
            window.removeEventListener("blur", clear)
            document.removeEventListener("pointerdown", outside)
        }
    }, [active])
    function move(target: Element, requested: number, y?: number) {
        if (!length) return
        element.current = target
        const rect = target.getBoundingClientRect()
        const index = clamp(requested, 0, length - 1)
        const fraction = length === 1 ? 0.5 : centered ? (index + 0.5) / length : index / (length - 1)
        const x = rect.left + fraction * rect.width
        const top = y ?? rect.top + rect.height * 0.25
        select((last) =>
            last?.index === index && last.x === x && Math.abs(last.y - top) < 3
                ? last
                : { index, fraction, x, y: top, left: rect.left, right: rect.right },
        )
    }
    function pointer(e: PointerEvent<Element>) {
        const rect = e.currentTarget.getBoundingClientRect()
        if (!rect.width) return
        const f = (e.clientX - rect.left) / rect.width
        move(e.currentTarget, centered ? Math.floor(f * length) : Math.round(f * (length - 1)), e.clientY)
    }
    function key(e: KeyboardEvent<Element>) {
        if (e.key === "Escape") {
            select(null)
            return
        }
        if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return
        e.preventDefault()
        const index =
            e.key === "Home"
                ? 0
                : e.key === "End"
                  ? length - 1
                  : (mark?.index ?? 0) + (e.key === "ArrowRight" ? 1 : -1)
        move(e.currentTarget, index)
    }
    return {
        mark,
        bind: {
            tabIndex: 0,
            role: "group",
            "aria-label": label,
            onPointerMove: pointer,
            onPointerDown: pointer,
            onPointerLeave: (e: PointerEvent<Element>) => {
                if (e.pointerType !== "touch") select(null)
            },
            onKeyDown: key,
            onBlur: () => select(null),
        },
    }
}

export function ChartTip({ mark, heading, rows }: { mark: Mark; heading: string; rows: Item[] }) {
    const ref = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const el = ref.current
        if (!el) return
        const { width, height } = el.getBoundingClientRect()
        const flip =
            mark.x + width + 18 > Math.min(mark.right, innerWidth) &&
            mark.x - width - 14 > Math.max(0, mark.left)
        const left = flip || mark.x + width + 22 > innerWidth ? mark.x - width - 12 : mark.x + 12
        const top = mark.y + height + 14 > innerHeight ? mark.y - height - 9 : mark.y + 8
        el.style.left = clamp(left, 8, innerWidth - width - 8) + "px"
        el.style.top = clamp(top, 8, innerHeight - height - 8) + "px"
    }, [mark, heading, rows])
    return createPortal(
        <div ref={ref} role="tooltip" className="chart-tip">
            <time>{heading}</time>
            {rows.map((r) => (
                <div key={r.label}>
                    <i style={{ background: r.color }} />
                    <span>{r.label}</span>
                    <b>{r.value}</b>
                </div>
            ))}
        </div>,
        document.querySelector("#root > .app") ?? document.body,
    )
}
