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

        // Use the order of the first virtual rows instead of reading their
        // geometry. A layout read here forces every new SVG to be measured
        // again before Virtuoso's ResizeObserver runs.
        let first = 0
        const reveal = () => {
            if (!cards?.isConnected || document.documentElement.dataset.swap) return
            const now = performance.now()
            const columns = cards.children
            for (let lane = 0; lane < columns.length; lane++) {
                const rows = columns[lane].querySelectorAll<HTMLElement>("article")
                for (let index = 0; index < Math.min(rows.length, 4); index++) {
                    if (nodes.has(rows[index])) continue
                    first ||= now
                    const delay = 12 + (82 * lane) / columns.length + 58 * index
                    enter(rows[index], "card", Math.max(0, Math.min(145, delay) - (now - first)))
                }
            }
        }
        const observer = new MutationObserver(reveal)
        function stop() {
            observer.disconnect()
            window.removeEventListener("scroll", stop)
        }
        if (cards) {
            observer.observe(cards, { childList: true, subtree: true })
            window.addEventListener("scroll", stop, { passive: true })
            reveal()
        }
        const limit = window.setTimeout(stop, 200)
        const cleanup = () => {
            stop()
            window.clearTimeout(limit)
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
