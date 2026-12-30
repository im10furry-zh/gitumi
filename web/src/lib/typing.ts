/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

let segmenter: Intl.Segmenter | undefined

// Each position ends on a complete grapheme, including joined emoji. Long
// bios share a fixed time budget even when the last line is clamped.
export function typingPlan(text: string) {
    if (!text || typeof Intl.Segmenter !== "function") return []
    segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" })
    const steps: { end: number; at: number }[] = []
    let time = 0
    for (const { segment, index } of segmenter.segment(text)) {
        const end = index + segment.length
        steps.push({ end, at: time })
        time += /\s/u.test(segment)
            ? 18
            : /[.!?;,:，。！？、；：|]/u.test(segment)
              ? 108
              : segment.charCodeAt(0) > 127
                ? 72
                : 37
        if (steps.length === 160) break
    }
    const scale = Math.min(1, 2350 / Math.max(1, time))
    for (const step of steps) step.at = Math.round(step.at * scale)
    return steps
}
