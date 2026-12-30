/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { memo, useLayoutEffect, useRef } from "react"
import { useDesign } from "../features/appearance/appearance"
import { motionAllowed } from "../lib/motion"
import { typingPlan } from "../lib/typing"

// The real text stays selectable and reserves its final line breaks. Only
// the decorative layer changes, without rerendering the profile or feed.
export const Biography = memo(function Biography({ text, animate }: { text: string; animate: boolean }) {
    const overlay = useRef<HTMLSpanElement>(null)
    const played = useRef(false)
    const enabled = useDesign((s) => s.active?.design.motion !== false)
    useLayoutEffect(() => {
        const el = overlay.current
        if (!el || !animate || played.current) return
        played.current = true
        if (!enabled || !motionAllowed()) return
        const plan = typingPlan(text)
        if (plan.length < 2) return
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
        let timer = 0,
            next = 0
        const start = performance.now() + 80
        const finish = () => {
            window.clearTimeout(timer)
            document.removeEventListener("visibilitychange", finish)
            reduced.removeEventListener("change", finish)
            delete el.dataset.typed
            delete el.dataset.done
        }
        const advance = () => {
            const elapsed = performance.now() - start
            while (next < plan.length && plan[next].at <= elapsed + 1) next++
            const end = next === plan.length ? text.length : next ? plan[next - 1].end : 0
            el.dataset.typed = text.slice(0, end)
            if (next === plan.length) {
                el.dataset.done = ""
                timer = window.setTimeout(finish, 260)
            } else {
                timer = window.setTimeout(advance, Math.max(16, plan[next].at - elapsed))
            }
        }
        document.addEventListener("visibilitychange", finish)
        reduced.addEventListener("change", finish)
        advance()
        return finish
    }, [text, animate, enabled])
    return (
        <p className="bio">
            {text}
            <span className="bio-typing" ref={overlay} aria-hidden="true" />
        </p>
    )
})
