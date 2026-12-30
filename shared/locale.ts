/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

export type Locale = "en" | "zh-CN" | "zh-TW" | "ja"

export function detectLocale(values: readonly string[]): Locale {
    for (const entry of values) {
        const language = entry.trim().toLowerCase().replaceAll("_", "-")
        const base = language.split("-")[0]
        if (base === "zh" || base === "yue") {
            if (language.includes("hans")) return "zh-CN"
            return base === "yue" || /-(hant|hk|tw|mo)(-|$)/.test(language) ? "zh-TW" : "zh-CN"
        }
        if (base === "en" || base === "ja") return base
    }
    return "en"
}

export function headerLocale(value: string | null) {
    const languages = (value || "").split(",").map((part) => {
        const [language, param] = part.trim().split(";")
        const weight = param ? Number(param.trim().replace(/^q=/i, "")) : 1
        return { language, weight }
    })
    return detectLocale(
        languages
            .filter((item) => item.weight > 0 && item.weight <= 1)
            .sort((a, b) => b.weight - a.weight)
            .map((item) => item.language),
    )
}
