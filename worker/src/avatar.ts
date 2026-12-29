/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { validAccount } from "../../shared/source.ts"
import { validBot, type Platform } from "./platform.ts"

export async function avatar(api: Platform, name: string) {
    let src = ""
    if (!api.lab && (validAccount(name, false) || validBot(name)))
        src = "https://avatars.githubusercontent.com/" + encodeURIComponent(name) + "?s=160"
    if (api.lab && api.valid(name)) {
        src = (await api.store.get<string>("image:" + name)) ?? ""
        if (!src.startsWith(api.source.url + "/")) {
            if (name.includes("/")) return new Response(null, { status: 204 })
            try {
                const u = await api.cached(
                    "avatar:" + name,
                    async () => {
                        const rows = await api.json<
                            { username: string; avatar_url?: string; private_profile?: boolean }[]
                        >("/users?username=" + encodeURIComponent(name))
                        return (
                            rows.find(
                                (u) => u.username.toLowerCase() === name.toLowerCase() && !u.private_profile,
                            )?.avatar_url || ""
                        )
                    },
                    86400,
                )
                if (
                    u.startsWith(api.source.url + "/") &&
                    new URL(u).origin === new URL(api.source.url).origin
                )
                    src = u
            } catch {
                /* The UI has an initials fallback. */
            }
        }
    }
    if (!src) return new Response(null, { status: 204 })
    const r = await fetch(src, { redirect: "manual", signal: AbortSignal.timeout(7000) }).catch(() => null)
    const type = r?.headers.get("content-type")?.split(";")[0] ?? ""
    if (
        !r?.ok ||
        !/^image\/(png|jpeg|webp|gif)$/.test(type) ||
        Number(r.headers.get("content-length")) > 1024 * 1024
    )
        return new Response(null, { status: 204 })
    return new Response(r.body, {
        headers: {
            "Content-Type": type,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "public,max-age=86400",
        },
    })
}
