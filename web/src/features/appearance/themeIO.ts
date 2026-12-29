/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { parseDesign, type Design } from "./design"

export const fileLimit = 10 * 1024 * 1024
export const accepted = "image/png,image/jpeg,image/webp,image/avif"

function toDataURL(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob)
    })
}
async function decode(src: Blob) {
    if (src.size > fileLimit) throw new Error("图片不能超过 10 MB")
    const header = Array.from(new Uint8Array(await src.slice(0, 20).arrayBuffer()))
        .map((v) => v.toString(16).padStart(2, "0"))
        .join("")
    const supported =
        header.startsWith("89504e470d0a1a0a") ||
        header.startsWith("ffd8ff") ||
        (header.startsWith("52494646") && header.slice(16, 24) === "57454250") ||
        header.slice(8, 24) === "6674797061766966"
    if (!supported) throw new Error("请选择 PNG、JPEG、WebP 或 AVIF 图片")
    const img = await createImageBitmap(src).catch(() => null)
    if (!img) throw new Error("图片无法读取，请换一张")
    if (!img.width || !img.height || img.width * img.height > 48_000_000) {
        img.close()
        throw new Error("图片分辨率过高")
    }
    return img
}

// Decode locally and keep a bounded, static raster with no source metadata.
export async function preparePicture(src: Blob) {
    const original = await decode(src)
    const canvas = document.createElement("canvas")
    try {
        const scale = Math.min(1, 2560 / original.width, 1600 / original.height)
        canvas.width = Math.max(1, Math.round(original.width * scale))
        canvas.height = Math.max(1, Math.round(original.height * scale))
        const c = canvas.getContext("2d")
        if (!c) throw new Error("图片无法读取，请换一张")
        c.imageSmoothingQuality = "high"
        c.drawImage(original, 0, 0, canvas.width, canvas.height)
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9))
        if (!blob || blob.size > fileLimit) throw new Error("图片无法读取，请换一张")
        return await toDataURL(blob)
    } finally {
        original.close()
        canvas.width = 0
        canvas.height = 0
    }
}

async function importJson(file: File) {
    let data: unknown
    try {
        data = JSON.parse(await file.text())
    } catch {
        throw new Error("主题文件格式无效")
    }
    const design = parseDesign(data)
    for (const slot of ["cover", "wallpaper"] as const) {
        const image = design[slot]
        if (image) image.src = await preparePicture(await (await fetch(image.src)).blob())
    }
    return design
}

export async function importDesign(selected: File[]) {
    const file = selected.find((f) => /\.(ya?ml|json|zip)$/i.test(f.name))
    if (!file) throw new Error("主题文件格式无效")
    if (file.size > 28 * 1024 * 1024) throw new Error("主题文件过大")
    if (/\.json$/i.test(file.name)) return importJson(file)
    const { readYaml } = await import("./themeYaml")
    let contents = selected
    if (/\.zip$/i.test(file.name)) {
        const { unzipSync } = await import("fflate")
        let bytes = 0,
            count = 0
        try {
            const raw = unzipSync(new Uint8Array(await file.arrayBuffer()), {
                filter: (entry) => {
                    if (!/^[^/\\]+\.(ya?ml|png|jpe?g|webp|avif)$/i.test(entry.name)) return false
                    bytes += entry.originalSize
                    if (++count > 3 || bytes > 21 * 1024 * 1024 || entry.originalSize > fileLimit)
                        throw new Error()
                    return true
                },
            })
            contents = Object.entries(raw).map(([name, data]) => new File([new Uint8Array(data)], name))
        } catch {
            throw new Error("主题文件格式无效")
        }
    }
    const source = contents.find((item) => /\.ya?ml$/i.test(item.name))
    if (!source) throw new Error("主题文件格式无效")
    if (source.size > 262144) throw new Error("主题文件过大")
    const images = contents.filter((item) => /\.(png|jpe?g|webp|avif)$/i.test(item.name))
    if (images.length > 2) throw new Error("请最多选择两张图片")
    const files: Record<string, string> = {}
    for (const image of images) files[image.name] = await preparePicture(image)
    return readYaml(await source.text(), files)
}

export async function exportDesign(design: Design, includeImages: boolean) {
    const { asYaml, assetsFor } = await import("./themeYaml")
    const data = parseDesign(includeImages ? design : { ...design, cover: null, wallpaper: null })
    const yaml = asYaml(data)
    const assets = Object.entries(assetsFor(data))
    const link = document.createElement("a")
    let blob = new Blob([yaml], { type: "application/yaml;charset=utf-8" })
    if (assets.length) {
        const { zipSync, strToU8 } = await import("fflate")
        const parts: Record<string, Uint8Array> = { "theme.yaml": strToU8(yaml) }
        for (const [name, src] of assets) parts[name] = new Uint8Array(await (await fetch(src)).arrayBuffer())
        blob = new Blob([new Uint8Array(zipSync(parts, { level: 0 }))], { type: "application/zip" })
    }
    link.href = URL.createObjectURL(blob)
    link.download =
        (data.name.replace(/[^\p{L}\p{N}\-_. ]/gu, "").trim() || "appearance") +
        (assets.length ? ".theme.zip" : ".theme.yaml")
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 3000)
}
