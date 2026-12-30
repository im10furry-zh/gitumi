/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { Component, createRef, type ReactNode } from "react"
import { motionAllowed } from "../lib/motion"

type Props = { value: string; children: ReactNode; className?: string }
type Snapshot = { copy: HTMLElement; height: number }

// Keep only a visual copy of the outgoing panel. It cannot receive focus,
// make another data request, or become the source for clipboard / file exports.
export class Fade extends Component<Props, object, Snapshot | null> {
    private live = createRef<HTMLDivElement>()
    private old = createRef<HTMLDivElement>()
    private active: Animation[] = []

    getSnapshotBeforeUpdate(prev: Props): Snapshot | null {
        const element = this.live.current
        if (prev.value === this.props.value || !element?.animate || !motionAllowed()) return null
        const rect = element.getBoundingClientRect()
        if (!rect.height || rect.bottom < 0 || rect.top > innerHeight) return null
        const copy = element.cloneNode(true) as HTMLElement
        const canvas = element.querySelectorAll("canvas")
        copy.querySelectorAll("canvas").forEach((item, index) =>
            item.getContext("2d")?.drawImage(canvas[index], 0, 0),
        )
        // SVG clip paths and gradients are document-global, including inside the old frame.
        const refs = new Map<string, string>()
        for (const node of copy.querySelectorAll<HTMLElement>("[id]")) {
            refs.set(node.id, "past-" + node.id)
            node.id = "past-" + node.id
        }
        for (const node of copy.querySelectorAll("[clip-path],[fill],[mask]")) {
            for (const attr of ["clip-path", "fill", "mask"]) {
                const value = node.getAttribute(attr)
                const id = value?.match(/^url\(#(.+)\)$/)?.[1]
                if (id && refs.has(id)) node.setAttribute(attr, "url(#" + refs.get(id) + ")")
            }
        }
        return { copy, height: rect.height }
    }

    private clear() {
        for (const animation of this.active) {
            animation.onfinish = animation.oncancel = null
            animation.cancel()
        }
        this.active = []
        const old = this.old.current
        if (!old) return
        for (const canvas of old.querySelectorAll("canvas")) canvas.width = canvas.height = 0
        old.replaceChildren()
    }

    componentDidUpdate(prev: Props, _state: object, frame: Snapshot | null) {
        if (prev.value === this.props.value) return
        this.clear()
        const old = this.old.current,
            live = this.live.current
        if (!frame || !old || !live) return
        old.append(frame.copy)
        const timing = { duration: 320, easing: "cubic-bezier(.36,0,.24,1)", fill: "both" as const }
        const before = old.animate([{ opacity: 1 }, { opacity: 0 }], timing)
        const after = live.animate([{ opacity: 0 }, { opacity: 1 }], timing)
        this.active = [before, after]
        const height = live.offsetHeight
        if (live.parentElement && Math.abs(frame.height - height) > 1) {
            this.active.push(
                live.parentElement.animate(
                    [{ height: frame.height + "px" }, { height: height + "px" }],
                    timing,
                ),
            )
        }
        after.onfinish = after.oncancel = () => {
            if (this.active.includes(after)) this.clear()
        }
    }

    componentWillUnmount() {
        this.clear()
    }

    render() {
        return (
            <div className={"fade-stack " + (this.props.className || "")}>
                <div className="fade-now" ref={this.live}>
                    {this.props.children}
                </div>
                <div className="fade-past" ref={this.old} aria-hidden="true" inert />
            </div>
        )
    }
}
