/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { dataURL, packFiles, raster, saveFile } from "../../lib/media.ts"
import { parseDesign, type Design } from "./design.ts"

export const fileLimit = 10 * 1024 * 1024
export const accepted = "image/png,image/jpeg,image/webp,image/avif"
const pixelLimit = 48_000_000

// parseDesign validates the image MIME type and base64 alphabet. Decoding
// locally avoids handing a multi-megabyte data URL to the browser's URL parser.
async function imageBlob(src: string, signal?: AbortSignal) {
    const parts: Blob[] = []
    const size = 256 * 1024
    let start = performance.now()
    for (let offset = src.indexOf(",") + 1; offset < src.length; offset += size) {
        signal?.throwIfAborted()
        const raw = atob(src.slice(offset, offset + size))
        const bytes = new Uint8Array(raw.length)
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
        parts.push(new Blob([bytes]))
        if (performance.now() - start > 8) {
            await new Promise((resolve) => setTimeout(resolve, 0))
            start = performance.now()
        }
    }
    return new Blob(parts, { type: src.slice(5, src.indexOf(";")) })
}

async function decode(src: Blob, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (src.size > fileLimit) throw new Error("图片不能超过 10 MB")
    const bytes = await src.slice(0, 24).arrayBuffer()
    const header = Array.from(new Uint8Array(bytes))
        .map((v) => v.toString(16).padStart(2, "0"))
        .join("")
    const supported =
        header.startsWith("89504e470d0a1a0a") ||
        header.startsWith("ffd8ff") ||
        (header.startsWith("52494646") && header.slice(16, 24) === "57454250") ||
        header.slice(8, 24) === "6674797061766966"
    if (!supported) throw new Error("请选择 PNG、JPEG、WebP 或 AVIF 图片")
    // A highly compressed PNG may have a small file and a very large raster.
    if (header.startsWith("89504e470d0a1a0a0000000d49484452") && bytes.byteLength === 24) {
        const view = new DataView(bytes)
        if (view.getUint32(16) * view.getUint32(20) > pixelLimit) throw new Error("图片分辨率过高")
    }
    signal?.throwIfAborted()
    const img = await createImageBitmap(src).catch(() => null)
    if (!img) throw new Error("图片无法读取，请换一张")
    if (!img.width || !img.height || img.width * img.height > pixelLimit) {
        img.close()
        throw new Error("图片分辨率过高")
    }
    return img
}

// Decode locally and keep a bounded, static raster with no source metadata.
export async function preparePicture(src: Blob, signal?: AbortSignal) {
    const original = await decode(src, signal)
    const scale = Math.min(1, 2560 / original.width, 1600 / original.height)
    const width = Math.max(1, Math.round(original.width * scale))
    const height = Math.max(1, Math.round(original.height * scale))
    const blob = await raster(original, width, height, "image/webp", signal)
    if (blob.size > fileLimit) throw new Error("图片无法读取，请换一张")
    return dataURL(blob, signal)
}

async function importJson(file: File, signal?: AbortSignal) {
    let data: unknown
    try {
        data = JSON.parse(await file.text())
    } catch {
        throw new Error("主题文件格式无效")
    }
    const design = parseDesign(data)
    const picture = async (src: string) => preparePicture(await imageBlob(src, signal), signal)
    const { cover, wallpaper } = design
    const same = cover?.src === wallpaper?.src
    if (cover) cover.src = await picture(cover.src)
    if (wallpaper) wallpaper.src = same && cover ? cover.src : await picture(wallpaper.src)
    return design
}

export async function importDesign(selected: File[], signal?: AbortSignal) {
    signal?.throwIfAborted()
    const file = selected.find((f) => /\.(ya?ml|json|zip)$/i.test(f.name))
    if (!file) throw new Error("主题文件格式无效")
    if (file.size > 28 * 1024 * 1024) throw new Error("主题文件过大")
    if (/\.json$/i.test(file.name)) return importJson(file, signal)
    const { readYaml } = await import("./themeYaml.ts")
    let contents = selected
    if (/\.zip$/i.test(file.name)) {
        const { unzipSync } = await import("fflate")
        let bytes = 0,
            count = 0
        try {
            const input = new Uint8Array(await file.arrayBuffer())
            signal?.throwIfAborted()
            const raw = unzipSync(input, {
                filter: (entry) => {
                    if (!/^[^/\\]+\.(ya?ml|png|jpe?g|webp|avif)$/i.test(entry.name)) return false
                    bytes += entry.originalSize
                    if (++count > 3 || bytes > 21 * 1024 * 1024 || entry.originalSize > fileLimit)
                        throw new Error()
                    return true
                },
            })
            contents = Object.entries(raw).map(([name, data]) => new File([data], name))
        } catch {
            signal?.throwIfAborted()
            throw new Error("主题文件格式无效")
        }
    }
    const source = contents.find((item) => /\.ya?ml$/i.test(item.name))
    if (!source) throw new Error("主题文件格式无效")
    if (source.size > 262144) throw new Error("主题文件过大")
    const images = contents.filter((item) => /\.(png|jpe?g|webp|avif)$/i.test(item.name))
    if (images.length > 2) throw new Error("请最多选择两张图片")
    const files: Record<string, string> = {}
    for (const image of images) files[image.name] = await preparePicture(image, signal)
    const text = await source.text()
    signal?.throwIfAborted()
    return readYaml(text, files)
}

export async function exportDesign(design: Design, includeImages: boolean, signal?: AbortSignal) {
    const { asYaml, assetsFor } = await import("./themeYaml.ts")
    signal?.throwIfAborted()
    const data = includeImages ? design : { ...design, cover: null, wallpaper: null }
    const yaml = asYaml(data)
    const assets = Object.entries(assetsFor(data))
    let blob = new Blob([yaml], { type: "application/yaml;charset=utf-8" })
    if (assets.length) {
        const parts: Record<string, Blob> = { "theme.yaml": blob }
        for (const [name, src] of assets) parts[name] = await imageBlob(src, signal)
        blob = await packFiles(parts, signal)
    }
    signal?.throwIfAborted()
    const name =
        (data.name.replace(/[^\p{L}\p{N}\-_. ]/gu, "").trim() || "appearance") +
        (assets.length ? ".theme.zip" : ".theme.yaml")
    saveFile(blob, name)
}
