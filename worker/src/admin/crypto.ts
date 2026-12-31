/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { Env } from "../platform.ts"

const encoder = new TextEncoder()
const keyFormat = /^[0-9a-f]{64}$/

// Normalize only the admin credential. A configured digest is never a second
// valid password, and the original Worker bindings must stay unchanged.
export async function adminEnvironment(env: Env): Promise<Env> {
    const value = env.GITUMI_ADMIN_TOKEN_HASH
    if (!value || keyFormat.test(value)) return env
    const trimmed = value.trim()
    if (/^[0-9a-f]{64}$/i.test(trimmed)) return { ...env, GITUMI_ADMIN_TOKEN_HASH: trimmed.toLowerCase() }
    if (Array.from(trimmed).length < 8 || Array.from(value).length > 256 || /[\r\n\0]/.test(value))
        return { ...env, GITUMI_ADMIN_TOKEN_HASH: undefined }
    return { ...env, GITUMI_ADMIN_TOKEN_HASH: await digest(value) }
}

export function adminOrigin(env: Env) {
    if (
        env.GITUMI_ADMIN_ENABLED !== "true" ||
        !keyFormat.test(env.GITUMI_ADMIN_TOKEN_HASH ?? "") ||
        !keyFormat.test(env.GITUMI_NOTIFY_KEY ?? "") ||
        env.GITUMI_ADMIN_TOKEN_HASH === env.GITUMI_NOTIFY_KEY ||
        (env.GITUMI_NOTIFY_PREVIOUS_KEY && !keyFormat.test(env.GITUMI_NOTIFY_PREVIOUS_KEY))
    )
        return ""
    try {
        const url = new URL(env.GITUMI_PUBLIC_URL ?? "")
        if (
            url.protocol !== "https:" ||
            url.pathname !== "/" ||
            url.username ||
            url.password ||
            url.search ||
            url.hash
        )
            return ""
        return url.origin
    } catch {
        return ""
    }
}

function hex(bytes: Uint8Array) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

function unhex(text: string) {
    if (!keyFormat.test(text)) throw new Error("Invalid key")
    return Uint8Array.from(text.match(/../g)!, (part) => parseInt(part, 16))
}

export function random(bytes = 32) {
    return hex(crypto.getRandomValues(new Uint8Array(bytes)))
}

export function confirmationCode() {
    // Reject the incomplete range so each six-digit code is equally likely.
    const n = new Uint32Array(1)
    do {
        crypto.getRandomValues(n)
    } while (n[0] >= 4294000000)
    return (n[0] % 1000000).toString().padStart(6, "0")
}

export async function digest(text: string) {
    return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))))
}

export function equal(a: string, b: string) {
    if (!keyFormat.test(a) || !keyFormat.test(b)) return false
    const left = unhex(a),
        right = unhex(b)
    if (crypto.subtle.timingSafeEqual) return crypto.subtle.timingSafeEqual(left, right)
    // The local Node test runner exposes standard Web Crypto only.
    let difference = 0
    for (let i = 0; i < left.length; i++) difference |= left[i] ^ right[i]
    return difference === 0
}

export async function mac(env: Env, purpose: string, value: string) {
    const key = await crypto.subtle.importKey(
        "raw",
        unhex(env.GITUMI_NOTIFY_KEY!),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    )
    const body = encoder.encode(JSON.stringify(["gitumi", adminOrigin(env), purpose, value]))
    return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, body)))
}

export interface Credentials {
    hook: string
    secret: string
}

const additional = (env: Env, id: string, revision: string) =>
    encoder.encode(JSON.stringify(["gitumi/feishu/v1", adminOrigin(env), id, revision]))

function cipher(key: string) {
    return crypto.subtle.importKey("raw", unhex(key), "AES-GCM", false, ["encrypt", "decrypt"])
}

export async function seal(env: Env, id: string, revision: string, credentials: Credentials) {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const encrypted = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: additional(env, id, revision) },
        await cipher(env.GITUMI_NOTIFY_KEY!),
        encoder.encode(JSON.stringify(credentials)),
    )
    return "v1." + btoa(String.fromCharCode(...iv, ...new Uint8Array(encrypted)))
}

export async function unseal(
    env: Env,
    id: string,
    revision: string,
    sealed: string,
    key = env.GITUMI_NOTIFY_KEY!,
) {
    if (!sealed.startsWith("v1.")) throw new Error("Unsupported encryption version")
    const bytes = Uint8Array.from(atob(sealed.slice(3)), (c) => c.charCodeAt(0))
    const result = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: additional(env, id, revision) },
        await cipher(key),
        bytes.slice(12),
    )
    return JSON.parse(new TextDecoder().decode(result)) as Credentials
}
