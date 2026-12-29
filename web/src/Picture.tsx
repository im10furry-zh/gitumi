/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { memo, type CSSProperties } from "react"
import type { Picture, PictureSlot } from "./design"

export const PictureLayer = memo(function PictureLayer({
    value,
    slot,
}: {
    value: Picture
    slot: PictureSlot
}) {
    const { x, y, zoom, shade, blur } = value
    const style: CSSProperties = {
        objectPosition: `${x}% ${y}%`,
        transformOrigin: `${x}% ${y}%`,
        transform: `scale(${zoom / 100})`,
        filter: blur ? `blur(${blur}px)` : "none",
        inset: -blur * 2,
        width: `calc(100% + ${blur * 4}px)`,
        height: `calc(100% + ${blur * 4}px)`,
        opacity: 1 - shade / 100,
    }
    return (
        <div className={"custom-image " + slot} aria-hidden="true">
            <img alt="" src={value.src} style={style} draggable={false} />
        </div>
    )
})
