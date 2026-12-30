/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useSyncExternalStore } from "react"
import { useUI } from "./store"
import { detectLocale, localeTools, type Locale } from "../i18n"
import type { Theme } from "../lib/model"

const media = window.matchMedia("(prefers-color-scheme: dark)")
const systemTheme = (): Theme => (media.matches ? "night" : "day")
const browserLanguage = () =>
    detectLocale(navigator.languages.length ? navigator.languages : [navigator.language])
let currentLanguage = browserLanguage()
const languageListeners = new Set<() => void>()
const languageSnapshot = () => currentLanguage
const toolsByLanguage = new Map<Locale, ReturnType<typeof localeTools>>()

function languageChanged() {
    currentLanguage = browserLanguage()
    for (const notify of languageListeners) notify()
}

function subscribeTheme(fn: () => void) {
    media.addEventListener("change", fn)
    return () => media.removeEventListener("change", fn)
}
function subscribeLocale(fn: () => void) {
    if (!languageListeners.size) {
        currentLanguage = browserLanguage()
        window.addEventListener("languagechange", languageChanged)
    }
    languageListeners.add(fn)
    return () => {
        languageListeners.delete(fn)
        if (!languageListeners.size) window.removeEventListener("languagechange", languageChanged)
    }
}
export function useTheme(override?: Theme | "system") {
    const pref = useUI((s) => s.theme)
    const system = useSyncExternalStore(subscribeTheme, systemTheme)
    const theme = override ?? pref
    return theme === "system" ? system : theme
}

export function useLocale() {
    const pref = useUI((s) => s.language)
    const system = useSyncExternalStore(subscribeLocale, languageSnapshot)
    const locale = pref === "auto" ? system : pref
    let tools = toolsByLanguage.get(locale)
    if (!tools) {
        tools = localeTools(locale)
        toolsByLanguage.set(locale, tools)
    }
    return tools
}
