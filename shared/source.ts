/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

export type Instance = { id: string; name: string; url: string; default?: string }
export const github: Instance = { id: "", name: "GitHub", url: "https://github.com" }

export function validAccount(name: string, lab = false) {
    return lab
        ? /^[a-z0-9_][a-z0-9_.-]{0,254}$/i.test(name)
        : /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(name) && !name.includes("--")
}
export function validProject(value: string, lab = false) {
    const parts = value.split("/")
    return lab
        ? parts.length >= 2 &&
              parts.length <= 21 &&
              value.length <= 1024 &&
              parts.every((x) => validAccount(x, true))
        : parts.length === 2 &&
              validAccount(parts[0], false) &&
              /^[a-z0-9_.-]{1,100}$/i.test(parts[1]) &&
              !/^\.{1,2}$/.test(parts[1])
}
export function targetPath(name: string, instance = github) {
    const prefix = instance.id ? "/s/" + instance.id : ""
    if (!name.includes("/")) return prefix + "/u/" + encodeURIComponent(name)
    const [user, ...tail] = name.split("/")
    return prefix + "/r/" + encodeURIComponent(user) + "/" + encodeURIComponent(tail.join("/"))
}

export function entryPath(
    name: string,
    kind: "pr" | "issues",
    p: { repo: string; number: number },
    instance: Instance = github,
) {
    const base = targetPath(name, instance) + "/" + kind + "/"
    if (name.includes("/")) return base + p.number
    const [owner, ...tail] = p.repo.split("/")
    return base + encodeURIComponent(owner) + "/" + encodeURIComponent(tail.join("/")) + "/" + p.number
}
