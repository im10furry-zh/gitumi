/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useSyncExternalStore } from "react"
import { useUI } from "./store"
import { detectLocale, toolsByLanguage } from "../i18n"
import type { Theme } from "../lib/model"

const media = window.matchMedia("(prefers-color-scheme: dark)")
const systemTheme = (): Theme => (media.matches ? "night" : "day")
const browserLanguage = () =>
    detectLocale(navigator.languages.length ? navigator.languages : [navigator.language])

function subscribeTheme(fn: () => void) {
    media.addEventListener("change", fn)
    return () => media.removeEventListener("change", fn)
}
function subscribeLocale(fn: () => void) {
    window.addEventListener("languagechange", fn)
    return () => window.removeEventListener("languagechange", fn)
}
export function useTheme(override?: Theme | "system") {
    const pref = useUI((s) => s.theme)
    const system = useSyncExternalStore(subscribeTheme, systemTheme)
    const theme = override ?? pref
    return theme === "system" ? system : theme
}

export function useLocale() {
    const pref = useUI((s) => s.language)
    const system = useSyncExternalStore(subscribeLocale, browserLanguage)
    return toolsByLanguage[pref === "auto" ? system : pref]
}
