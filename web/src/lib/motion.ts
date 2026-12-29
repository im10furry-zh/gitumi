/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { flushSync } from "react-dom"

let pending: ViewTransition | undefined
let fallback: Animation | undefined
let queued: (() => void) | undefined
const reduced = matchMedia("(prefers-reduced-motion: reduce)")
export const motionAllowed = () =>
    !document.hidden &&
    !reduced.matches &&
    document.querySelector(".app")?.getAttribute("data-motion") !== "off"

// Without snapshot support, fade to the base color before replacing the content.
export type TransitionScope = "theme" | "dashboard" | "page" | "cards"
function fadeThrough(update: () => void, scope: TransitionScope) {
    const target = document.querySelector<HTMLElement>(
        scope === "theme" ? ".app" : scope === "page" ? ".page-pane" : ".result-pane",
    )
    if (!target?.animate) {
        update()
        return
    }
    const start = Number(getComputedStyle(target).opacity)
    fallback?.cancel()
    queued?.()
    queued = update
    const out = target.animate([{ opacity: start }, { opacity: 0 }], {
        duration: 145,
        easing: "ease-in",
        fill: "forwards",
    })
    fallback = out
    out.onfinish = () => {
        if (fallback !== out) return
        queued = undefined
        flushSync(update)
        out.cancel()
        const incoming = target.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 195,
            easing: "ease-out",
        })
        fallback = incoming
        incoming.onfinish = () => {
            if (fallback === incoming) fallback = undefined
        }
    }
}

// Transitions only run for deliberate UI changes. No animation on virtual row mounts.
export function switchView(update: () => void, scope: TransitionScope = "theme") {
    if (!motionAllowed()) {
        pending?.skipTransition()
        if (fallback) {
            fallback.cancel()
            fallback = undefined
            queued?.()
            queued = undefined
        }
        update()
        return
    }
    if (!document.startViewTransition) {
        fadeThrough(update, scope)
        return
    }
    pending?.skipTransition()
    document.documentElement.dataset.swap = scope
    const transition = document.startViewTransition(() => flushSync(update))
    pending = transition
    void transition.ready.catch(() => undefined)
    void transition.finished.then(() => {
        if (pending === transition) {
            pending = undefined
            delete document.documentElement.dataset.swap
        }
    })
}

// Update the real SVG immediately. A visual snapshot fades independently of downloads.
export function switchArtwork(update: () => void) {
    flushSync(update)
}

export function dismissDialog(dialog: HTMLDialogElement | null, close: () => void) {
    if (!dialog?.open || !motionAllowed() || !dialog.animate) {
        close()
        return
    }
    if (dialog.dataset.closing) return
    dialog.dataset.closing = "true"
    const animation = dialog.animate([{ opacity: getComputedStyle(dialog).opacity }, { opacity: 0 }], {
        duration: 160,
        easing: "ease-in",
        fill: "forwards",
    })
    animation.onfinish = () => {
        if (dialog.isConnected && dialog.open) close()
    }
}
