/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

export function dataURL(blob: Blob, signal?: AbortSignal) {
    signal?.throwIfAborted()
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        const cancel = () => reader.abort()
        reader.onloadend = () => {
            signal?.removeEventListener("abort", cancel)
            if (signal?.aborted || typeof reader.result !== "string") reject(signal?.reason ?? reader.error)
            else resolve(reader.result)
        }
        reader.readAsDataURL(blob)
        signal?.addEventListener("abort", cancel, { once: true })
    })
}

// The caller hands off the decoded image. Release it as soon as the pixels
// have been copied, before allocating the encoded output.
export async function raster(
    image: ImageBitmap | HTMLImageElement,
    width: number,
    height: number,
    type: "image/png" | "image/webp",
    signal?: AbortSignal,
) {
    const canvas = document.createElement("canvas")
    try {
        try {
            signal?.throwIfAborted()
            canvas.width = width
            canvas.height = height
            const ctx = canvas.getContext("2d")
            if (!ctx) throw new Error("图片无法读取，请换一张")
            if (type === "image/webp") ctx.imageSmoothingQuality = "high"
            ctx.drawImage(image, 0, 0, width, height)
        } finally {
            if ("close" in image) image.close()
            else image.removeAttribute("src")
        }
        const file = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, type, type === "image/webp" ? 0.9 : undefined),
        )
        signal?.throwIfAborted()
        if (!file) throw new Error("图片无法读取，请换一张")
        return file
    } finally {
        canvas.width = 0
        canvas.height = 0
    }
}

// PNG and WebP files are already compressed. Feed the ZIP writer in small
// slices so the checksum and temporary input buffers stay bounded.
export async function packFiles(files: Record<string, Blob>, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const { Zip, ZipPassThrough } = await import("fflate")
    const parts: Blob[] = []
    const zip = new Zip((error, chunk) => {
        if (error) throw error
        parts.push(new Blob([chunk]))
    })
    const size = 256 * 1024
    try {
        for (const [name, blob] of Object.entries(files)) {
            signal?.throwIfAborted()
            const entry = new ZipPassThrough(name)
            zip.add(entry)
            for (let offset = 0; offset < blob.size; offset += size) {
                const bytes = await blob.slice(offset, offset + size).arrayBuffer()
                signal?.throwIfAborted()
                entry.push(new Uint8Array(bytes), offset + size >= blob.size)
            }
            if (!blob.size) entry.push(new Uint8Array(), true)
        }
        zip.end()
        return new Blob(parts, { type: "application/zip" })
    } finally {
        zip.terminate()
    }
}

export function saveFile(blob: Blob, name: string) {
    const link = document.createElement("a")
    const href = URL.createObjectURL(blob)
    try {
        link.href = href
        link.download = name.replaceAll("/", "-")
        link.click()
    } catch (error) {
        URL.revokeObjectURL(href)
        throw error
    }
    // Let the browser consume the download before revoking its URL.
    window.setTimeout(() => URL.revokeObjectURL(href), 3000)
}
