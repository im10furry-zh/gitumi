/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Feed } from "../api.ts"
import { validAccount, validProject } from "../source.ts"
import { ApiError, parseNumber, type Platform } from "./client.ts"
import { feed, catalog } from "./providers.ts"
import { issues } from "./issues.ts"
import { stars } from "./stars.ts"
import { body, changes, readme } from "./details.ts"

type ReadOptions = {
    load?: (name: string, refresh: boolean, id?: number, more?: boolean, from?: number) => Promise<Feed>
    invalidate?: (name: string) => void
}

export async function query(
    api: Platform,
    parts: string[],
    params: URLSearchParams,
    options: ReadOptions = {},
): Promise<unknown> {
    const [method, name, version] = parts
    if (!name || parts.length !== (method === "body" || method === "diff" ? 3 : 2))
        throw new ApiError("Not Found", 404)
    if (!validAccount(name, api.lab) && !validProject(name, api.lab))
        throw new ApiError("请输入用户名或 owner/repo", 400)
    switch (method) {
        case "feed": {
            const at = params.has("at") ? parseNumber(params.get("at")!) : undefined
            const more = params.get("more") === "1"
            const from = more && params.has("from") ? parseNumber(params.get("from")!) : undefined
            if (from && from > 10) throw new ApiError("快照编号无效", 400)
            const refresh = params.get("refresh") === "1"
            return options.load
                ? options.load(name, refresh, at, more, from)
                : feed(api, name, refresh, at, more, from)
        }
        case "issues":
            return issues(api, name, params)
        case "history":
            return api.store.history(name)
        case "repos":
            return catalog(api, name)
        case "stars":
            return stars(api, name, params)
        case "readme":
            return readme(api, name)
        case "body":
        case "diff": {
            const key = params.get("key") ?? ""
            if (!key || key.length > 1200) throw new ApiError("未找到对应的 PR", 404)
            const item = await api.store.item(name, parseNumber(version), key)
            if (!item) throw new ApiError("未找到对应的 PR", 404)
            if (method === "body") return api.cached("body:" + key, () => body(api, item.p), 3600)
            const full = params.get("preview") === "1"
            const result = await changes(api, item.p, full, item.d)
            if (result && result !== item.d) options.invalidate?.(name)
            return result
        }
        default:
            throw new ApiError("Not Found", 404)
    }
}
