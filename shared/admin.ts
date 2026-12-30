/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

export const events = ["open", "merge", "close", "issue", "resolve", "star"] as const
export type EventKind = (typeof events)[number]

export interface Rule {
    id: string
    name: string
    source: string
    subject: string
    bot: string
    events: EventKind[]
    daily: boolean
    enabled: boolean
}

export interface Robot {
    id: string
    name: string
    testedAt: number
    signed?: boolean
    managed?: boolean
}

export interface Delivery {
    at: number
    bot: string
    title: string
    kind: EventKind | "test" | "daily" | "sync"
    result: "success" | "failed" | "skipped" | "unknown"
    detail: string
}

export interface AdminState {
    csrf: string
    version: number
    paused: boolean
    sources: { id: string; name: string }[]
    bots: Robot[]
    rules: Rule[]
    logs: Delivery[]
}

export interface Challenge {
    challenge: string
    expiresAt: number
}

// GET state and successful writes return AdminState, except connect (Challenge) and logout (204).
// POST requests other than login carry X-CSRF-Token. Configuration writes are versioned.
export interface AdminActions {
    login: { token: string }
    logout: Record<string, never>
    connect: { version: number; id: string; name: string; webhook: string; secret: string }
    verify: { version: number; challenge: string; code: string }
    test: { id: string }
    rename: { version: number; id: string; name: string }
    removeBot: { version: number; id: string }
    rule: { version: number; rule: Rule }
    removeRule: { version: number; id: string }
    pause: { version: number; paused: boolean }
}
