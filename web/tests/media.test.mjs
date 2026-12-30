/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import assert from "node:assert/strict"
import test from "node:test"
import { unzipSync } from "fflate"
import { packFiles, raster, saveFile } from "../src/lib/media.ts"
import { exportDesign, preparePicture } from "../src/features/appearance/themeIO.ts"
import { defaults, pictureDefaults } from "../src/features/appearance/design.ts"

function install(t, name, value) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
        if (original) Object.defineProperty(globalThis, name, original)
        else delete globalThis[name]
    })
}

test("the source image closes before encoding and the backing store is released on every exit", async (t) => {
    let closed = 0
    const bitmap = { close: () => closed++ }
    const canvas = {
        getContext: () => ({ drawImage() {} }),
        toBlob(done, mime, quality) {
            assert.equal(closed, 1)
            assert.equal(this.width, 2560)
            assert.equal(this.height, 1600)
            assert.equal(quality, 0.9)
            done(new Blob(["pixels"], { type: mime }))
        },
    }
    install(t, "document", { createElement: () => canvas })
    const encode = () => raster(bitmap, 2560, 1600, "image/webp")
    assert.equal((await encode()).type, "image/webp")
    assert.deepEqual([canvas.width, canvas.height], [0, 0])
    canvas.toBlob = (done) => done(null)
    await assert.rejects(encode())
    assert.equal(closed, 2)
    assert.deepEqual([canvas.width, canvas.height], [0, 0])
    canvas.getContext = () => null
    await assert.rejects(encode())
    assert.equal(closed, 3)
    assert.deepEqual([canvas.width, canvas.height], [0, 0])
})

test("a canceled PNG export discards late encoder output and clears its image", async (t) => {
    const controller = new AbortController()
    const image = { removeAttribute: t.mock.fn() }
    const canvas = {
        getContext: () => ({ drawImage() {} }),
        toBlob(done) {
            assert.deepEqual(image.removeAttribute.mock.calls[0].arguments, ["src"])
            controller.abort()
            done(new Blob(["png"]))
        },
    }
    install(t, "document", { createElement: () => canvas })
    await assert.rejects(raster(image, 2400, 1200, "image/png", controller.signal), { name: "AbortError" })
    assert.deepEqual([canvas.width, canvas.height], [0, 0])
})

test("oversized PNGs fail before decoding regardless of compressed size", async (t) => {
    const decode = t.mock.fn()
    install(t, "createImageBitmap", decode)
    const header = Buffer.from("89504e470d0a1a0a0000000d494844520000200000002000", "hex")
    await assert.rejects(preparePicture(new Blob([header])), /分辨率/)
    assert.equal(decode.mock.callCount(), 0)
})

test("ZIP export reads bounded slices and preserves file bytes and names", async () => {
    const bytes = new Uint8Array(1024 * 1024 + 13).map((_, i) => i % 251)
    const input = new Blob([bytes])
    const sizes = []
    const picture = {
        size: input.size,
        slice(start, end) {
            sizes.push(end - start)
            return input.slice(start, end)
        },
    }
    const result = await packFiles({
        "README.md": new Blob(["封面"]),
        "cover.webp": picture,
        empty: new Blob(),
    })
    assert.ok(sizes.length > 1 && Math.max(...sizes) <= 256 * 1024)
    const files = unzipSync(new Uint8Array(await result.arrayBuffer()))
    assert.deepEqual(files["cover.webp"], bytes)
    assert.equal(new TextDecoder().decode(files["README.md"]), "封面")
    assert.equal(files.empty.length, 0)
    const job = new AbortController()
    job.abort()
    await assert.rejects(packFiles({ picture }, job.signal), { name: "AbortError" })
})

test("a failed download revokes the Blob URL immediately", (t) => {
    const revoke = t.mock.method(URL, "revokeObjectURL", () => {})
    t.mock.method(URL, "createObjectURL", () => "blob:local")
    install(t, "document", {
        createElement: () => ({
            click() {
                throw new Error("blocked")
            },
        }),
    })
    assert.throws(() => saveFile(new Blob(), "demo.png"), /blocked/)
    assert.deepEqual(revoke.mock.calls[0].arguments, ["blob:local"])
})

test("theme export keeps binary images intact across base64 chunk boundaries", async (t) => {
    let download
    install(t, "window", { setTimeout: (callback) => callback() })
    install(t, "document", { createElement: () => ({ click() {} }) })
    t.mock.method(URL, "revokeObjectURL", () => {})
    t.mock.method(URL, "createObjectURL", (blob) => {
        download = blob
        return "blob:local"
    })
    const bytes = Buffer.alloc(512 * 1024 + 17, "Gitumi")
    const cover = pictureDefaults("cover", "data:image/webp;base64," + bytes.toString("base64"))
    const design = { ...defaults, name: "Blue", cover }
    await exportDesign(design, true)
    const files = unzipSync(new Uint8Array(await download.arrayBuffer()))
    assert.deepEqual(Object.keys(files).sort(), ["cover.webp", "theme.yaml"])
    assert.ok(bytes.equals(files["cover.webp"]))
    await exportDesign(design, false)
    assert.ok(download.type.startsWith("application/yaml"))
    assert.ok(!(await download.text()).includes("cover.webp"))
})
