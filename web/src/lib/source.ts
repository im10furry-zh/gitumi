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

export function parseTarget(value: string, fallback = source, instances = sources) {
    let input = value
        .trim()
        .replace(/^@/, "")
        .replace(/^github\.com\//i, "https://github.com/")
    let instance = fallback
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
            input = decodeURIComponent(url.pathname.slice(base.length + 1)).split("/-/")[0]
            if (!instance.id) input = input.split("/").slice(0, 2).join("/")
        } catch {
            return null
        }
    }
    const name = input.replace(/\/+$/, "").replace(/\.git$/i, "")
    const project = name.includes("/")
    const ok = project ? validProject(name, !!instance.id) : validAccount(name, !!instance.id)
    return ok ? { name, instance, project } : null
}
