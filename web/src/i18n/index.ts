/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { gitlab } from "../lib/source.ts"
import { messages } from "./messages.ts"

export const languages = {
    auto: "跟随浏览器",
    "zh-CN": "简体中文",
    "zh-TW": "繁體中文",
    en: "English",
    ja: "日本語",
} as const
export type Preference = keyof typeof languages
export type Locale = Exclude<Preference, "auto">
const indices = { en: 0, "zh-TW": 1, ja: 2 } as const

export function detectLocale(values: readonly string[]): Locale {
    for (const entry of values) {
        const language = entry.toLowerCase().replaceAll("_", "-")
        const base = language.split("-")[0]
        if (base === "zh" || base === "yue") {
            if (language.includes("hans")) return "zh-CN"
            return base === "yue" || /-(hant|hk|tw|mo)(-|$)/.test(language) ? "zh-TW" : "zh-CN"
        }
        if (base === "en" || base === "ja") return base
    }
    return "en"
}

const nouns = {
    comment: ["条评论", "則留言", "コメント"],
    review: ["次评审", "次審查", "レビュー"],
    file: ["个文件", "個檔案", "ファイル"],
    commit: ["次提交", "次提交", "コミット"],
    inline: ["条行内评论", "則行內留言", "行コメント"],
    fork: ["个分叉", "個分支", "フォーク"],
} as const

export function localeTools(locale: Locale) {
    const number = new Intl.NumberFormat(locale)
    const precise = new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
        hour12: false,
    })
    const calendar = new Intl.DateTimeFormat(locale, { dateStyle: "short" })
    const utc = new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "long",
        day: "numeric",
        timeZone: "UTC",
    })
    const ago = new Intl.RelativeTimeFormat(locale, { style: "short" })
    function t(key: string, vars?: Record<string, string | number>) {
        let text = locale === "zh-CN" || !Object.hasOwn(messages, key) ? key : messages[key][indices[locale]]
        if (gitlab)
            text = text
                .replaceAll("GitHub", "GitLab")
                .replace(/(?<![A-Z_])PR(?=[^A-Z_]|$)/g, "MR")
                .replace(/#(?=编号|編號|番号|ID)/g, "!")
        return vars ? text.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? "")) : text
    }
    function issue(key: string) {
        return key
            .split("，正在显示本地快照")
            .map((part, i) => (i ? t("正在显示本地快照") : t(part)))
            .join(" ")
    }
    function relative(value: string, now = Date.now()) {
        const minutes = Math.floor((now - Date.parse(value)) / 60000)
        if (minutes < 1) return t("刚刚")
        if (minutes < 60) return ago.format(-minutes, "minute")
        if (minutes < 1440) return ago.format(-Math.floor(minutes / 60), "hour")
        if (minutes < 43200) return ago.format(-Math.floor(minutes / 1440), "day")
        return calendar.format(new Date(value))
    }
    function unit(n: number | undefined, key: keyof typeof nouns) {
        const count = n == null ? "—" : number.format(n)
        if (locale === "en")
            return count + " " + (key === "inline" ? "inline comment" : key) + (n === 1 ? "" : "s")
        const label = nouns[key][locale === "zh-CN" ? 0 : locale === "zh-TW" ? 1 : 2]
        return count + " " + label
    }
    return {
        t,
        locale,
        issue,
        unit,
        relative,
        num: (n: number) => number.format(n),
        date: (v: string) => precise.format(new Date(v)),
        day: (v: number) => calendar.format(v),
        artDate: (v: string) => utc.format(new Date(v)),
    }
}

export const toolsByLanguage = Object.fromEntries(
    (["en", "zh-CN", "zh-TW", "ja"] as const).map((key) => [key, localeTools(key)]),
) as Record<Locale, ReturnType<typeof localeTools>>

const region = (locale: Locale) => (locale === "zh-TW" ? "TC" : locale === "ja" ? "JP" : "SC")
export const artFont = (locale: Locale) =>
    `'Inter Variable', 'Noto UI ${region(locale)}', Arial, 'Microsoft YaHei', sans-serif`
