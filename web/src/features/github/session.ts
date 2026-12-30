/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { apiURL, gitlab } from "../../lib/source.ts"
import type { connect, DirectResponse } from "./direct.ts"

type Client = Awaited<ReturnType<typeof connect>>
type State = { pending: boolean; login?: string; error?: string }
let client: Client | undefined
let attempt: AbortController | undefined
let state: State = { pending: false }
let timeout: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
export const sessionState = () => state
export function subscribeSession(fn: () => void) {
    listeners.add(fn)
    return () => {
        listeners.delete(fn)
    }
}
function update(value: State) {
    state = value
    for (const listener of listeners) listener()
}

export function clientID() {
    if (gitlab || typeof document === "undefined") return ""
    const id = document.querySelector<HTMLMetaElement>('meta[name="gitumi-oauth"]')?.content
    return id && /^[a-zA-Z0-9._-]{1,128}$/.test(id) ? id : ""
}

export function requestData(path: string, signal?: AbortSignal): Promise<DirectResponse> {
    if (client && !gitlab) return client.read(path, signal)
    return fetch(apiURL(path), { signal })
}

export function disconnect(error?: string) {
    attempt?.abort()
    attempt = undefined
    clearTimeout(timeout)
    client?.dispose()
    client = undefined
    update({ pending: false, error })
}

export async function signIn() {
    if (attempt || client || !clientID()) return
    const popup = window.open("about:blank", "_blank", "popup,width=560,height=740")
    if (!popup) {
        update({ pending: false, error: "请允许弹出 GitHub 登录窗口" })
        return
    }
    popup.opener = null
    const current = new AbortController()
    attempt = current
    update({ pending: true })
    const signal = AbortSignal.any([current.signal, AbortSignal.timeout(600000)])
    const close = () => {
        try {
            popup.close()
        } catch {
            /* The external page may already be detached. */
        }
    }
    signal.addEventListener("abort", close, { once: true })
    try {
        const { authorize } = await import("./authorize.ts")
        const token = await authorize(popup, clientID(), signal)
        const { connect } = await import("./direct.ts")
        signal.throwIfAborted()
        let connected = false
        const session = await connect(
            token,
            () => {
                if (connected && client === session) disconnect("GitHub 授权已失效")
            },
            signal,
        )
        if (signal.aborted || attempt !== current) {
            session.dispose()
            return
        }
        connected = true
        client = session
        attempt = undefined
        timeout = setTimeout(() => disconnect("GitHub 授权已失效"), 8 * 3600000)
        update({ pending: false, login: session.login })
    } catch {
        if (current === attempt) disconnect("GitHub 登录失败")
    } finally {
        signal.removeEventListener("abort", close)
        close()
    }
}
