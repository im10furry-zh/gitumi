/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { parseDocument, stringify } from "yaml"
import { parseDesign, defaults, type Design, type PictureSlot } from "./design.ts"

export type LocalImages = Record<string, string>
export const slots: PictureSlot[] = ["cover", "wallpaper"]

export function assetsFor(value: Design) {
    const files: LocalImages = {}
    for (const slot of slots) {
        const src = value[slot]?.src
        if (src) files[slot + ".webp"] = src
    }
    return files
}

// Map only sibling files explicitly provided by the user. Never resolve a
// filesystem path or make network requests from a theme.
export function readYaml(text: string, files: LocalImages = {}) {
    if (text.length > 262144) throw new Error("主题文件过大")
    const doc = parseDocument(text, { schema: "core", strict: true, uniqueKeys: true })
    if (doc.errors.length || doc.warnings.length) {
        const problem = doc.errors[0] ?? doc.warnings[0]
        throw new Error("YAML:" + String(problem.linePos?.[0]?.line ?? 1))
    }
    let raw: Record<string, unknown>
    try {
        raw = doc.toJS({ maxAliasCount: 0 })
    } catch {
        throw new Error("主题文件格式无效")
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("主题文件格式无效")
    if (Object.hasOwn(raw, "accent") && raw.accent === null) throw new Error("颜色值需要用引号包裹")
    for (const key of Object.keys(raw)) {
        if (!Object.hasOwn(defaults, key)) throw new Error("未知主题选项")
    }
    for (const slot of slots) {
        const item = raw[slot]
        if (item == null) continue
        const options = typeof item === "string" ? { src: item } : (item as Record<string, unknown>)
        if (typeof options.src !== "string" || !Object.hasOwn(files, options.src))
            throw new Error("请同时选择主题中引用的图片")
        raw[slot] = { ...options, src: files[options.src] }
    }
    return parseDesign(raw)
}

export function asYaml(value: Design) {
    const design = parseDesign(value)
    for (const slot of slots) {
        const item = design[slot]
        if (item) item.src = slot + ".webp"
    }
    return (
        "# theme: night | day | sunset | system\n# card: paper | ink | classic   layout: grid | list | stream\n" +
        stringify(design, { lineWidth: 0, singleQuote: false })
    )
}
