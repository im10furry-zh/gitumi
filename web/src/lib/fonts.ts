/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import interURL from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url"
import sc from "../assets/fonts/NotoSansSC-UI.woff2?url"
import tc from "../assets/fonts/NotoSansTC-UI.woff2?url"
import jp from "../assets/fonts/NotoSansJP-UI.woff2?url"
import interLicense from "../assets/fonts/OFL-Inter.txt?raw"
import notoLicense from "../assets/fonts/OFL-Noto.txt?raw"
import { dataURL } from "./media"

const noto = { SC: sc, TC: tc, JP: jp }
// The browser already caches hashed font assets. Keep the larger base64
// representation only for the lifetime of the standalone SVG.
async function face(name: string, file: string, signal?: AbortSignal) {
    try {
        const res = await fetch(file, { signal, cache: "force-cache" })
        if (!res.ok) return ""
        const blob = await res.blob()
        const data = await dataURL(blob.slice(0, blob.size, "font/woff2"), signal)
        return `@font-face{font-family:'${name}';font-weight:100 900;src:url('${data}') format('woff2')}`
    } catch {
        signal?.throwIfAborted()
        return ""
    }
}

// Keep exported artwork portable. Only embed the regional subset used by this SVG.
export async function embedFonts(svg: SVGSVGElement, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const family = svg.getAttribute("font-family") || ""
    const cjk = family.includes("UI TC") ? "TC" : family.includes("UI JP") ? "JP" : "SC"
    const needed = /[\u3000-\u9fff\uff00-\uffef]/.test(svg.textContent ?? "")
    const rules = await Promise.all([
        face("Inter Variable", interURL, signal),
        needed ? face("Noto UI " + cjk, noto[cjk], signal) : "",
    ])
    const style = document.createElementNS(svg.namespaceURI, "style")
    style.textContent = rules.join("\n")
    const notice = document.createElementNS(svg.namespaceURI, "metadata")
    notice.textContent = interLicense + (needed ? "\n" + notoLicense : "")
    svg.prepend(notice, style)
}
