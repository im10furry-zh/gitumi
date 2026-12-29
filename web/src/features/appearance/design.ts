/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { CardStyle, Layout, Theme } from "../../lib/model.ts"

export type DesignTab = "general" | "cover" | "wallpaper" | "cards"
export type PictureSlot = "cover" | "wallpaper"
export type Picture = {
    src: string
    x: number
    y: number
    zoom: number
    shade: number
    blur: number
}
export type Design = {
    version: 1
    name: string
    theme: Theme | "system"
    accent: string
    card: CardStyle
    layout: Layout
    labels: boolean
    descriptions: boolean
    motion: boolean
    radius: number
    gap: number
    spread: number
    fontSize: number
    cover: Picture | null
    wallpaper: Picture | null
}
export type SavedDesign = { id: string; updated: number; design: Design }
export const accents = ["#27b7ce", "#408beb", "#0eb886", "#e8a331", "#ea7556", "#d95f8e"]
export const defaults: Design = {
    version: 1,
    name: "",
    theme: "night",
    accent: "",
    card: "paper",
    layout: "grid",
    labels: true,
    descriptions: true,
    motion: true,
    radius: 15,
    gap: 18,
    spread: 100,
    fontSize: 14,
    cover: null,
    wallpaper: null,
}
export const pictureDefaults = (slot: PictureSlot, src: string): Picture => ({
    src,
    x: 50,
    y: 50,
    zoom: 100,
    shade: slot === "cover" ? 10 : 72,
    blur: slot === "cover" ? 0 : 4,
})
export const accentValid = (text: string) => /^#[0-9a-f]{6}$/i.test(text)

function record(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v != null && !Array.isArray(v)
}
function invalid(): never {
    throw new Error("主题文件格式无效")
}
function numberIn(value: unknown, base: number, min: number, max: number) {
    if (value === undefined) return base
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) return invalid()
    return Math.round(value)
}
function oneOf<T extends string>(value: unknown, base: T, allowed: T[]): T {
    if (value === undefined) return base
    if (typeof value !== "string" || !allowed.includes(value as T)) return invalid()
    return value as T
}
function bool(v: unknown, base: boolean) {
    if (v === undefined) return base
    if (typeof v !== "boolean") return invalid()
    return v
}
function readPicture(value: unknown, slot: PictureSlot) {
    if (value == null) return null
    if (
        !record(value) ||
        typeof value.src !== "string" ||
        value.src.length > 14 * 1024 * 1024 ||
        !/^data:image\/(?:png|jpeg|webp|avif);base64,[A-Za-z0-9+/]+={0,2}$/.test(value.src)
    )
        return invalid()
    const base = pictureDefaults(slot, value.src)
    return {
        src: base.src,
        x: numberIn(value.x, 50, 0, 100),
        y: numberIn(value.y, 50, 0, 100),
        zoom: numberIn(value.zoom, 100, 100, 220),
        shade: numberIn(value.shade, base.shade, 0, 95),
        blur: numberIn(value.blur, base.blur, 0, 24),
    }
}

// Parse a small allow-list. A theme never contains runtime CSS or external URLs.
export function parseDesign(value: unknown): Design {
    if (
        !record(value) ||
        value.version !== 1 ||
        typeof value.name !== "string" ||
        !value.name.trim() ||
        value.name.length > 48
    )
        return invalid()
    const accent = value.accent ?? ""
    if (typeof accent !== "string" || (accent !== "" && !accentValid(accent))) return invalid()
    return {
        version: 1,
        name: value.name.trim(),
        accent,
        theme: oneOf(value.theme, defaults.theme, ["night", "sunset", "day", "system"]),
        card: oneOf(value.card, defaults.card, ["paper", "ink", "classic"]),
        layout: oneOf(value.layout, defaults.layout, ["grid", "list", "stream"]),
        descriptions: bool(value.descriptions, true),
        labels: bool(value.labels, true),
        motion: bool(value.motion, true),
        radius: numberIn(value.radius, 15, 0, 28),
        gap: numberIn(value.gap, 18, 8, 32),
        spread: numberIn(value.spread, 100, 0, 100),
        fontSize: numberIn(value.fontSize, 14, 12, 18),
        cover: readPicture(value.cover, "cover"),
        wallpaper: readPicture(value.wallpaper, "wallpaper"),
    }
}

export function accentColors(accent: string, light: boolean) {
    if (!accentValid(accent)) return {}
    const rgb = [1, 3, 5].map((i) => Number.parseInt(accent.slice(i, i + 2), 16))
    const luminance = (channels: number[]) =>
        channels.reduce((sum, c, i) => {
            const x = c / 255
            return (
                sum + [0.2126, 0.7152, 0.0722][i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
            )
        }, 0)
    function shade(darker: boolean) {
        let channels = rgb
        for (let i = 1; i <= 20; i++) {
            const lightness = luminance(channels)
            if (darker ? lightness <= 0.15 : lightness >= 0.37) break
            channels = rgb.map((c) => Math.round(c + (Number(!darker) * 255 - c) * (i / 20)))
        }
        return "rgb(" + channels.join(",") + ")"
    }
    return { "--accent": shade(light), "--action": shade(true) }
}
