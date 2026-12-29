/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useLayoutEffect } from "react"
import { motionAllowed } from "../../lib/motion"
import "./entrance.css"

// Keep this hook on the persistent dashboard. Virtual rows, pagination and
// background updates must never start another entrance for the same subject.
export function useFeedEntrance(subject: string) {
    useLayoutEffect(() => {
        const main = document.querySelector<HTMLElement>("#root > .app > main")
        if (!main || !motionAllowed()) return
        const cards = main.querySelector<HTMLElement>(".result-pane > .waterfall")
        const nodes = new Set<HTMLElement>()
        const top = window.scrollY
        const enter = (node: HTMLElement, role: string, delay: number) => {
            if (nodes.has(node)) return
            nodes.add(node)
            node.style.setProperty("--entry-delay", Math.round(delay) + "ms")
            node.dataset.entrance = role
        }
        const identity = main.querySelector<HTMLElement>(":scope > .profile .identity")
        const metrics = main.querySelector<HTMLElement>(":scope > .profile .metrics")
        if (identity) enter(identity, "profile", 0)
        if (metrics) enter(metrics, "profile", 36)

        // Virtuoso inserts measured rows after the dashboard commit. Observe
        // only that short initial mount, before a fully opaque frame can paint.
        let first = 0
        const reveal = () => {
            if (
                !cards?.isConnected ||
                !motionAllowed() ||
                window.scrollY !== top ||
                document.documentElement.dataset.swap
            )
                return
            const fresh = [...cards.querySelectorAll<HTMLElement>("article")].filter(
                (node) => !nodes.has(node),
            )
            if (!fresh.length) return
            const bounds = cards.getBoundingClientRect()
            const visible = fresh
                .map((node) => ({ node, rect: node.getBoundingClientRect() }))
                .filter(({ rect }) => rect.height > 0 && rect.top < window.innerHeight && rect.bottom > 0)
            if (!visible.length) return
            const now = Number(document.timeline.currentTime ?? performance.now())
            first ||= now
            const elapsed = now - first
            for (const { node, rect } of visible) {
                const x = (rect.left - bounds.left) / Math.max(1, bounds.width)
                const y = (rect.top - bounds.top) / Math.max(1, window.innerHeight - bounds.top)
                enter(node, "card", Math.max(0, Math.min(145, 12 + 82 * x + 112 * y) - elapsed))
            }
        }
        const observer = new MutationObserver(reveal)
        if (cards) {
            observer.observe(cards, { childList: true, subtree: true })
            reveal()
        }
        const stop = window.setTimeout(() => observer.disconnect(), 180)
        const cleanup = () => {
            observer.disconnect()
            window.clearTimeout(stop)
            nodes.forEach((node) => {
                delete node.dataset.entrance
                node.style.removeProperty("--entry-delay")
            })
            nodes.clear()
        }
        const timer = window.setTimeout(cleanup, 730)
        return () => {
            window.clearTimeout(timer)
            cleanup()
        }
    }, [subject])
}
