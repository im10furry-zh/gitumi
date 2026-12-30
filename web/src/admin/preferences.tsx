/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { create } from "zustand"
import { Languages, Moon, Sun } from "lucide-react"
import { detectLocale, type Locale } from "../../../shared/locale"
import { messages, type Message } from "./messages"

const languages = { "zh-CN": "简体中文", "zh-TW": "繁體中文", en: "English", ja: "日本語" }
const indices = { en: 0, "zh-TW": 1, ja: 2 } as const
const browser = () => detectLocale(navigator.languages.length ? navigator.languages : [navigator.language])
const colors = matchMedia("(prefers-color-scheme: dark)")

type Language = "auto" | Locale
interface Preferences {
    language: Language
    locale: Locale
    theme: "day" | "night" | "system"
    light: boolean
}

function initial(): Preferences {
    let saved
    try {
        saved = JSON.parse(localStorage.getItem("gitumi-settings") || "null")?.state
    } catch {
        // Preferences are optional in browsers with storage disabled.
    }
    const language = Object.hasOwn(languages, saved?.language) ? saved.language : "auto"
    const theme = ["day", "night", "system"].includes(saved?.theme) ? saved.theme : "system"
    return {
        language,
        locale: language === "auto" ? browser() : language,
        theme,
        light: theme === "system" ? !colors.matches : theme === "day",
    }
}

export const usePreferences = create<Preferences>(initial)
window.addEventListener("languagechange", () => {
    if (usePreferences.getState().language === "auto") usePreferences.setState({ locale: browser() })
})
colors.addEventListener("change", () => {
    if (usePreferences.getState().theme === "system") usePreferences.setState({ light: !colors.matches })
})

const translators = new Map<Locale, ReturnType<typeof tools>>()
function tools(locale: Locale) {
    const clock = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", hour12: false })
    function t(key: Message, vars?: Record<string, string | number>) {
        const value = locale === "zh-CN" ? key : messages[key][indices[locale]]
        return vars ? value.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? "")) : value
    }
    function text(value: string) {
        if (Object.hasOwn(messages, value)) return t(value as Message)
        const count = value.match(/^飞书已确认接收 (\d+) 条动态。$/)
        return count ? t("飞书已确认接收 {n} 条动态。", { n: count[1] }) : value
    }
    return { locale, t, text, date: (at: number) => (at ? clock.format(at * 1000) : "—") }
}

export function useText() {
    const locale = usePreferences((s) => s.locale)
    let cached = translators.get(locale)
    if (!cached) {
        cached = tools(locale)
        translators.set(locale, cached)
    }
    return cached
}

export function Appearance() {
    const { t } = useText()
    const { light, language } = usePreferences()
    const label = t(light ? "深色" : "浅色")
    return (
        <div className="actions">
            <label className="ico language" title={t("界面语言")}>
                <Languages size={18} />
                <select
                    aria-label={t("界面语言")}
                    value={language}
                    onChange={(e) => {
                        const value = e.target.value as Language
                        usePreferences.setState({
                            language: value,
                            locale: value === "auto" ? browser() : value,
                        })
                    }}
                >
                    <option value="auto">{t("跟随浏览器")}</option>
                    {Object.entries(languages).map(([code, text]) => (
                        <option key={code} value={code}>
                            {text}
                        </option>
                    ))}
                </select>
            </label>
            <button
                type="button"
                className="ico"
                aria-label={label}
                title={label}
                onClick={() => usePreferences.setState({ theme: light ? "night" : "day", light: !light })}
            >
                {light ? <Moon size={18} /> : <Sun size={18} />}
            </button>
        </div>
    )
}
