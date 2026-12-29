/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { ApiError, nowSeconds } from "./client.ts"

const quota = "GitHub 请求额度暂时用完，请稍后再同步"
export class Budget {
    private core = 0
    private search = 0
    private shared = 0
    private reserve = 0
    get low() {
        return Math.max(this.reserve, this.core, this.shared) > nowSeconds()
    }
    check(path: string) {
        const until = Math.max(this.shared, path.startsWith("/search/") ? this.search : this.core)
        if (until > nowSeconds()) throw new ApiError(quota, 429, until)
        // Preserve the last few core requests for opening profiles and projects.
        if (this.reserve > nowSeconds() && /\/pulls\/\d+(?:\/reviews\?|$)/.test(path))
            throw new ApiError(quota, 429, this.reserve)
    }
    async record(path: string, response: Response) {
        const headers = response.headers,
            now = nowSeconds()
        const remaining = headers.get("x-ratelimit-remaining") ?? headers.get("ratelimit-remaining")
        const reset = Number(headers.get("x-ratelimit-reset") ?? headers.get("ratelimit-reset"))
        const retry = headers.get("retry-after")
        const wait =
            retry && /^\d+$/.test(retry) ? now + Number(retry) : Math.ceil(Date.parse(retry ?? "") / 1000)
        const search = path.startsWith("/search/")
        const primary = remaining === "0"
        const denied = response.status === 403 || response.status === 429
        if (!search && remaining !== null && Number(remaining) <= 6 && reset > now) this.reserve = reset
        if (primary) {
            const until = reset > now ? reset : now + 60
            if (search) this.search = until
            else this.core = until
        }
        if (!denied) return
        let limited = primary || response.status === 429 || wait > now
        if (!limited && response.status === 403) {
            const data = (await response.json().catch(() => null)) as { message?: string } | null
            limited = /rate limit/i.test(data?.message ?? "")
        }
        if (!limited) return
        if (!primary || wait > now) this.shared = wait > now ? wait : now + 60
        this.check(path)
    }
}
