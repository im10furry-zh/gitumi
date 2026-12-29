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

const noto = { SC: sc, TC: tc, JP: jp }
const cached = new Map<string, Promise<string>>()

async function fontData(file: string) {
    const res = await fetch(file)
    if (!res.ok) throw new Error("Font load failed")
    const blob = new Blob([await res.arrayBuffer()], { type: "font/woff2" })
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob)
    })
}
async function face(name: string, file: string) {
    if (!cached.has(file)) cached.set(file, fontData(file))
    try {
        const data = await cached.get(file)
        return `@font-face{font-family:'${name}';font-weight:100 900;src:url('${data}') format('woff2')}`
    } catch {
        cached.delete(file)
        return ""
    }
}

// Keep exported artwork portable. Only embed the regional subset used by this SVG.
export async function embedFonts(svg: SVGSVGElement) {
    const family = svg.getAttribute("font-family") || ""
    const cjk = family.includes("UI TC") ? "TC" : family.includes("UI JP") ? "JP" : "SC"
    const needed = /[\u3000-\u9fff\uff00-\uffef]/.test(svg.textContent ?? "")
    const rules = await Promise.all([
        face("Inter Variable", interURL),
        needed ? face("Noto UI " + cjk, noto[cjk]) : "",
    ])
    const style = document.createElementNS(svg.namespaceURI, "style")
    style.textContent = rules.join("\n")
    const notice = document.createElementNS(svg.namespaceURI, "metadata")
    notice.textContent = interLicense + (needed ? "\n" + notoLicense : "")
    svg.prepend(notice, style)
}
