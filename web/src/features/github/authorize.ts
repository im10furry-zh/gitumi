/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

const callback = "/oauth/github/callback"
const prefix = "gitumi-github-"
const base64url = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "")
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)))

export async function challenge(verifier: string) {
    const hashed = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
    return base64url(new Uint8Array(hashed))
}

export function relay() {
    const query = new URLSearchParams(location.search)
    history.replaceState(null, "", callback)
    const state = query.get("state")
    if (state && /^[\w-]{43}$/.test(state)) {
        const channel = new BroadcastChannel(prefix + state)
        channel.postMessage({ state, code: query.get("code"), error: !!query.get("error") })
        channel.close()
    }
    window.close()
    document.body.style.color = "white"
    document.body.textContent = "Gitumi · GitHub"
}

export async function authorize(popup: Window, clientId: string, signal: AbortSignal) {
    const state = random(),
        verifier = random()
    const url = new URL("https://github.com/login/oauth/authorize")
    url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: location.origin + callback,
        state,
        scope: "",
        code_challenge_method: "S256",
        code_challenge: await challenge(verifier),
    }).toString()
    signal.throwIfAborted()
    const code = await new Promise<string>((resolve, reject) => {
        const channel = new BroadcastChannel(prefix + state)
        const abort = () => {
            done()
            reject(new Error("cancelled"))
        }
        function done() {
            channel.close()
            signal.removeEventListener("abort", abort)
        }
        signal.addEventListener("abort", abort, { once: true })
        channel.onmessage = ({ data }) => {
            if (data?.state !== state) return
            if (data.error || typeof data.code !== "string" || !data.code) return abort()
            done()
            resolve(data.code)
        }
        popup.location.replace(url.href)
    })
    const response = await fetch("/api/github/oauth/token", {
        method: "POST",
        body: JSON.stringify({ code, verifier }),
        headers: { "Content-Type": "application/json" },
        signal,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
    })
    if (!response.ok) throw new Error("OAuth")
    const data = await response.json()
    if (typeof data.token !== "string" || !data.token) throw new Error("OAuth")
    return data.token as string
}
