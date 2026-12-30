/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { AdminActions, AdminState, Challenge } from "../../../shared/admin.ts"

type Requests = AdminActions & { state: undefined }
export type Action = keyof Requests
export type ResponseFor<A extends Action> = A extends "connect"
    ? Challenge
    : A extends "logout"
      ? null
      : AdminState

export class AdminError extends Error {
    readonly status: number
    readonly retryAt: number

    constructor(status: number, message = "", retryAt = 0) {
        super(message)
        this.status = status
        this.retryAt = retryAt
    }
}

export function secondsLeft(until: number) {
    return Math.max(0, Math.ceil(until - Date.now() / 1000))
}

export async function request<A extends Action>(
    action: A,
    body: Requests[A],
    csrf?: string,
): Promise<ResponseFor<A>> {
    const headers = new Headers({ Accept: "application/json" })
    if (action !== "state") headers.set("Content-Type", "application/json")
    if (action !== "state" && action !== "login") {
        if (!csrf) throw new AdminError(401)
        headers.set("X-CSRF-Token", csrf)
    }
    const response = await fetch("/api/admin/" + action, {
        method: action === "state" ? "GET" : "POST",
        headers,
        body: JSON.stringify(body),
        credentials: "same-origin",
        mode: "same-origin",
        redirect: "error",
        referrerPolicy: "same-origin",
        cache: "no-store",
        signal: AbortSignal.timeout(20000),
    }).catch(() => {
        throw new AdminError(0)
    })
    if (response.status === 204 && action === "logout") return null as ResponseFor<A>
    const value = response.headers.get("content-type")?.includes("application/json")
        ? await response.json().catch(() => null)
        : null
    if (!response.ok) {
        const retry = Number(response.headers.get("Retry-After")) || (response.status === 429 ? 60 : 0)
        const retryAt = Number.isFinite(retry) && retry > 0 ? Date.now() / 1000 + retry : 0
        throw new AdminError(response.status, typeof value?.error === "string" ? value.error : "", retryAt)
    }
    if (action === "connect") {
        if (!value?.challenge || !Number.isFinite(value.expiresAt)) throw new AdminError(502)
    } else if (
        !value?.csrf ||
        !Number.isInteger(value.version) ||
        !Array.isArray(value.sources) ||
        !Array.isArray(value.rules) ||
        !Array.isArray(value.bots) ||
        !Array.isArray(value.logs)
    ) {
        throw new AdminError(502)
    }
    return value
}
