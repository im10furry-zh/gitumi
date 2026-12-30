/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { create } from "zustand"
import type { AdminActions, AdminState } from "../../../shared/admin.ts"
import { AdminError, request, type Action, type ResponseFor } from "./api.ts"

interface Session {
    data?: AdminState | null
    action?: Action
    error?: AdminError
    cooldowns: Record<string, number>
}

export const useAdmin = create<Session>(() => ({ cooldowns: {} }))
export const clearError = () => useAdmin.setState({ error: undefined })

export async function run<A extends Action>(
    action: A,
    body: (AdminActions & { state: undefined })[A],
): Promise<ResponseFor<A> | undefined> {
    const { action: pending, data, cooldowns } = useAdmin.getState()
    if (pending) return
    useAdmin.setState({ action, error: undefined })
    try {
        const response = await request(action, body, data?.csrf)
        if (!response) {
            useAdmin.setState({ data: null, cooldowns: {} })
        } else if ("csrf" in response) {
            const id = action === "test" && body && "id" in body ? body.id : undefined
            useAdmin.setState({
                data: response,
                cooldowns: id ? { ...cooldowns, [id]: Date.now() / 1000 + 60 } : cooldowns,
            })
        }
        return response
    } catch (reason) {
        const error = reason instanceof AdminError ? reason : new AdminError(0)
        if (error.status === 401) {
            useAdmin.setState({
                data: null,
                error: (action === "state" && !data) || action === "logout" ? undefined : error,
                cooldowns: {},
            })
        } else {
            useAdmin.setState({ error })
        }
    } finally {
        useAdmin.setState({ action: undefined })
    }
}
