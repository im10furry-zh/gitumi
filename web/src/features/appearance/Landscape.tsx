/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { memo, useLayoutEffect, useRef } from "react"
import type { Theme } from "../../lib/model"

// Render at a fixed pixel resolution. Resizing the banner only scales the canvas.
const palettes = {
    night: [
        "#081e2f",
        "#064467",
        "#2897a9",
        "#ffcf99",
        "#49879a",
        "#285d76",
        "#17405a",
        "#0f3044",
        "#081b27",
        "#ffeac2",
        "#86f4ea",
    ],
    sunset: [
        "#262830",
        "#a04d33",
        "#fb9652",
        "#ffdb87",
        "#d68151",
        "#a44f35",
        "#753724",
        "#482921",
        "#231b19",
        "#fff6ca",
        "#ffbb78",
    ],
    day: [
        "#579ddd",
        "#89ccf8",
        "#d2efff",
        "#fff4d2",
        "#8fb7dd",
        "#6492c2",
        "#4172a1",
        "#265580",
        "#173b62",
        "#fff9df",
        "#ffffff",
    ],
}
function paint(el: HTMLCanvasElement, theme: Theme) {
    const c = el.getContext("2d")!
    const [top, sky, low, horizon, far, middle, near, wood, ink, light, glint] = palettes[theme]
    const W = 384,
        H = 104
    let seed = 43
    const random = () => {
        seed = (seed * 16807) % 2147483647
        return seed / 2147483647
    }
    const rect = (color: string, x: number, y: number, w = 1, h = 1) => {
        c.fillStyle = color
        c.fillRect(Math.floor(x), Math.floor(y), Math.ceil(w), Math.ceil(h))
    }
    const grad = c.createLinearGradient(0, 0, 0, 75)
    for (const [i, color] of [top, sky, low, horizon].entries())
        grad.addColorStop([0, 0.46, 0.78, 1][i], color)
    c.fillStyle = grad
    c.fillRect(0, 0, W, H)
    const mx = 264,
        my = 25
    const glow = c.createRadialGradient(mx, my, 2, mx, my, 65)
    glow.addColorStop(0, glint + "68")
    glow.addColorStop(1, glint + "00")
    c.fillStyle = glow
    c.fillRect(0, 0, W, H)
    for (let i = 0; i < 220; i++) {
        const x = random() * W,
            y = random() * 56
        c.globalAlpha = 0.28 + random() * 0.72
        if (theme !== "day") {
            rect("#fff", x, y)
            if (i % 19 === 0) {
                rect(light, x - 1, y, 3)
                rect(light, x, y - 2, 1, 5)
            }
        }
    }
    c.globalAlpha = 1
    for (let i = -12; i <= 12; i++)
        for (let j = -12; j <= 12; j++) {
            if (i * i + j * j <= 127 && (theme !== "night" || (i - 5) ** 2 + (j + 4) ** 2 > 103))
                rect(light, mx + i, my + j)
        }
    for (let i = 0; i < 32; i++) {
        const x = random() * W,
            y = 29 + random() * 32
        if (Math.abs(x - mx) < 24) continue
        c.globalAlpha = 0.12 + random() * 0.22
        for (let j = 0; j < 7; j++) rect(horizon, x + random() * 25, y + random() * 4, random() * 30, 1)
    }
    if (theme === "night") {
        for (const [a, b, len] of [
            [182, 23, 22],
            [310, 14, 13],
            [230, 38, 10],
        ]) {
            for (let i = 0; i < len; i++) {
                c.globalAlpha = 1 - i / len
                rect("#fff4f8", a + i, b - i * 0.5, 2)
            }
        }
    }
    c.globalAlpha = 1
    const pine = (x: number, y: number, h: number, color: string) => {
        rect(color, x, y - h, h > 30 ? 2 : 1, h + 1)
        for (let j = 2; j < h * 0.92; j++) {
            const size =
                ((j / h) * 0.15 + 0.012) *
                h *
                (0.6 + ((j % Math.max(3, Math.floor(h / 7))) / (h / 6)) * 0.7 + random() * 0.32)
            rect(color, x - size, y - h + j, size * 2 + 1)
        }
    }
    const ridge = (points: number[][], color: string, trees = 0, snow = false) => {
        let offset = 0
        for (let i = 1; i < points.length; i++) {
            const [x0, y0] = points[i - 1],
                [x1, y1] = points[i]
            for (let x = x0; x < x1; x++) {
                offset = offset * 0.83 + random() * 1.7 - 0.85
                const y = y0 + ((y1 - y0) * (x - x0)) / (x1 - x0) + offset
                rect(color, x, y, 1, H - y)
                if (snow && ((y1 < y0 && x < mx) || (y1 > y0 && x > mx))) {
                    rect(glint + "85", x, y, 1, 1 + random() * 3)
                    if (random() < 0.35) rect(glint + "65", x, y + random() * 6, 1, 2)
                }
                if (trees && random() < 0.58) pine(x, y + 1, 2 + Math.floor(random() * trees), color)
            }
        }
    }
    ridge(
        [
            [0, 56],
            [81, 38],
            [130, 55],
            [175, 38],
            [201, 57],
            [217, 49],
            [241, 65],
            [264, 59],
            [273, 63],
            [316, 41],
            [365, 67],
            [384, 53],
        ],
        far,
        0,
        true,
    )
    ridge(
        [
            [0, 37],
            [105, 32],
            [130, 48],
            [153, 39],
            [192, 67],
            [213, 61],
            [242, 73],
            [284, 64],
            [304, 55],
            [321, 59],
            [355, 31],
            [384, 48],
        ],
        middle,
        0,
        true,
    )
    ridge(
        [
            [0, 69],
            [113, 38],
            [170, 56],
            [207, 74],
            [239, 77],
            [296, 73],
            [319, 61],
            [345, 55],
            [384, 49],
        ],
        near,
        3,
    )
    const lake = c.createLinearGradient(0, 75, 0, H)
    lake.addColorStop(0, low)
    lake.addColorStop(1, wood)
    c.fillStyle = lake
    c.fillRect(0, 75, W, 29)
    for (let i = 0; i < 310; i++) {
        const y = random() * 28
        const x = i % 3 === 0 ? mx + (random() - 0.5) * (y + 14) : random() * W
        rect(Math.abs(x - mx) < 13 ? light + "ad" : glint + "76", x, 75 + y, random() * 8 + 1)
    }
    ridge(
        [
            [0, 66],
            [118, 46],
            [163, 68],
            [193, 74],
            [232, 83],
            [254, 86],
            [267, 107],
            [335, 77],
            [384, 68],
        ],
        wood,
        6,
    )
    ridge(
        [
            [0, 66],
            [143, 68],
            [182, 81],
            [218, 92],
            [241, 95],
            [258, 105],
            [294, 110],
            [309, 97],
            [326, 86],
            [354, 83],
            [384, 73],
        ],
        ink,
    )
    for (const [x, y, h] of [
        [122, 77, 39],
        [134, 77, 28],
        [145, 81, 56],
        [158, 79, 35],
        [167, 83, 27],
        [171, 81, 16],
        [180, 85, 32],
        [190, 88, 22],
        [198, 90, 16],
        [211, 95, 24],
        [216, 96, 12],
        [227, 97, 9],
        [307, 101, 16],
        [315, 98, 23],
        [322, 93, 13],
        [349, 90, 28],
        [362, 88, 52],
        [375, 86, 67],
        [383, 85, 48],
    ])
        pine(x, y, h, ink)
    // The cabin and warm windows sit on the foreground bank.
    rect(ink, 327, 76, 19, 12)
    rect(ink, 342, 68, 2, 7)
    for (let i = 0; i < 10; i++) rect(ink, 333 - i, 68 + i, 5 + i * 2)
    for (const x of [329, 333, 340]) rect("#ffbe6b", x, 78, 2, 4)
    rect(light, 334, 73, 2, 2)
    for (let i = 0; i < 11; i++) rect(horizon + "66", 343 + Math.sin(i * 0.65) * 2, 66 - i, 2, 1)
    for (let i = 0; i < 36; i++) rect(light + "aa", random() * W, 87 + random() * 17)
}
export const Landscape = memo(function Landscape({ theme }: { theme: Theme }) {
    const ref = useRef<HTMLCanvasElement>(null)
    useLayoutEffect(() => {
        if (ref.current) paint(ref.current, theme)
    }, [theme])
    return <canvas aria-hidden="true" ref={ref} width="384" height="104" />
})
