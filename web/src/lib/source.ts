/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import {
    github,
    type Instance,
    validAccount as account,
    validProject as project,
    targetPath as path,
} from "../../../shared/source.ts"

export { github, type Instance } from "../../../shared/source.ts"

const configured = typeof document === "undefined" ? "" : document.getElementById("instances")?.textContent
export const sources: Instance[] = [github, ...(configured ? JSON.parse(configured) : [])]
const alias = typeof location === "undefined" ? "" : location.pathname.match(/^\/s\/([a-z0-9-]+)\//)?.[1]
export const source = sources.find((s) => s.id === alias) ?? github
export const gitlab = !!source.id
export const sourcePrefix = gitlab ? "/s/" + source.id : ""
export const platform = gitlab ? "GitLab" : "GitHub"
export const noun = gitlab ? "MR" : "PR"
export const sign = gitlab ? "!" : "#"
export const storageSuffix = source.id ? "-" + source.id : ""
export const apiURL = (path: string) => sourcePrefix + "/api/" + path
export const avatarURL = (login: string) => apiURL("avatar/" + encodeURIComponent(login))
export const remote = (name: string) =>
    source.url + "/" + (!gitlab && name.endsWith("[bot]") ? "apps/" + name.slice(0, -5) : name)
export const repoLeaf = (name: string) => name.split("/").at(-1) ?? name
export const projectOwner = (name: string) => name.slice(0, name.lastIndexOf("/"))
export const requestURL = (repo: string, n: number) =>
    remote(repo) + (gitlab ? "/-/merge_requests/" : "/pull/") + n

export const validAccount = (name: string, lab = gitlab) => account(name, lab)
export const validProject = (name: string, lab = gitlab) => project(name, lab)
export const targetPath = (name: string, instance = source) => path(name, instance)

export function withoutRecent(recent: string[], name: string) {
    const key = name.toLowerCase()
    return recent.filter((entry) => entry.toLowerCase() !== key)
}

export function recentAfterVisit(recent: string[] | undefined, name: string, restoring?: string) {
    // An empty history can be intentional. Only the first visit starts without a saved list.
    if (recent && restoring?.toLowerCase() === name.toLowerCase()) return recent
    return [name, ...withoutRecent(recent ?? [], name)].slice(0, 6)
}

export function issueNumber(raw: string) {
    return /^[1-9]\d{0,9}$/.test(raw) && Number(raw) <= 2147483647 ? Number(raw) : null
}

export function parseTarget(value: string, fallback = source, instances = sources) {
    let input = value
        .trim()
        .replace(/^@/, "")
        .replace(/^github\.com\//i, "https://github.com/")
    let instance = fallback
    let issue: number | "list" | undefined
    if (/^https?:\/\//i.test(input)) {
        try {
            const url = new URL(input)
            const selected = instances.find((s) => {
                const server = new URL(s.url)
                return (
                    server.origin === url.origin &&
                    url.pathname.startsWith(server.pathname.replace(/\/$/, "") + "/")
                )
            })
            if (!selected || url.username || url.password) return null
            instance = selected
            const base = new URL(instance.url).pathname.replace(/\/$/, "")
            const route = decodeURIComponent(url.pathname.slice(base.length + 1)).replace(/\/+$/, "")
            const match = instance.id
                ? route.match(/^(.+)\/-\/(?:issues|work_items)(?:\/(\d+))?$/)
                : route.match(/^([^/]+\/[^/]+)\/issues(?:\/(\d+))?$/)
            if (match) {
                if (match[2] && !issueNumber(match[2])) return null
                issue = match[2] ? Number(match[2]) : "list"
            }
            input = route.split("/-/")[0]
            if (!instance.id) input = input.split("/").slice(0, 2).join("/")
        } catch {
            return null
        }
    } else if (input.includes("#")) {
        const index = input.indexOf("#")
        const id = issueNumber(input.slice(index + 1))
        if (!id) return null
        issue = id
        input = input.slice(0, index)
    }
    const name = input.replace(/\/+$/, "").replace(/\.git$/i, "")
    const project = name.includes("/")
    const ok = project ? validProject(name, !!instance.id) : validAccount(name, !!instance.id)
    if (!ok || (issue && !project)) return null
    return { name, instance, project, ...(issue && { issue }) }
}
