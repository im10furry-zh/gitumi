/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { AdminState, Robot, Rule } from "../../../shared/admin.ts"
import { validAccount, validProject } from "../../../shared/source.ts"
import { github, parseTarget } from "../lib/source.ts"

// Keep self-hosted GitLab paths explicit. A server name alone cannot tell us its URL prefix.
export function pastedTarget(value: string, sources: AdminState["sources"]) {
    const raw = value.trim()
    if (!/^(?:https?:\/\/|(?:github|gitlab)\.com\/)/i.test(raw)) return
    const known = [github, { id: "gitlab", name: "GitLab.com", url: "https://gitlab.com" }].filter((site) =>
        sources.some((source) => source.id === site.id && source.name === site.name),
    )
    const target = parseTarget(raw.replace(/^gitlab\.com\//i, "https://gitlab.com/"), github, known)
    if (target) return { subject: target.name, source: target.instance.id }
}

export function newRule(bot: string): Rule {
    return {
        id: "",
        name: "",
        source: "",
        subject: "",
        bot,
        events: ["merge", "issue"],
        daily: false,
        enabled: true,
    }
}

// A display name is editable. Only a verified ID may be used for a subscription.
export function connectedBot(before: Robot[], after: Robot[], id: string) {
    return after.find((bot) => (id ? bot.id === id : !before.some((old) => old.id === bot.id)))
}

export function project(rule: Rule) {
    return validProject(rule.subject.trim(), !!rule.source)
}

export function normalizedRule(rule: Rule): Rule {
    const subject = rule.subject.trim()
    return {
        ...rule,
        subject,
        name: rule.name.trim() || Array.from(subject).slice(0, 40).join(""),
        events: rule.events.filter((key) => key !== "star" || project(rule)),
    }
}

export function canSubscribe(state: AdminState, rule: Rule) {
    return (
        (project(rule) || validAccount(rule.subject.trim(), !!rule.source)) &&
        state.sources.some((source) => source.id === rule.source) &&
        state.bots.some((bot) => bot.id === rule.bot) &&
        normalizedRule(rule).events.length > 0
    )
}

export function botName(state: AdminState, id: string) {
    return state.bots.find((bot) => bot.id === id)?.name ?? "—"
}

export function selectRules(state: AdminState, status: "all" | "active" | "paused", query: string) {
    const term = query.trim().toLowerCase()
    return state.rules.filter(
        (rule) =>
            (status === "all" || (status === "active") === rule.enabled) &&
            (!term ||
                [rule.name, rule.subject, botName(state, rule.bot)].some((value) =>
                    value.toLowerCase().includes(term),
                )),
    )
}
