/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useEffect, useRef, useState } from "react"

// Only the latest result owns the visible feedback. This covers rapid clicks
// as well as a delayed clipboard response arriving after a dialog was closed.
export function useFeedback() {
    const [message, setMessage] = useState("")
    const timer = useRef(0)
    const sequence = useRef(0)
    useEffect(
        () => () => {
            sequence.current++
            window.clearTimeout(timer.current)
        },
        [],
    )
    function begin() {
        const id = ++sequence.current
        window.clearTimeout(timer.current)
        return (value: string) => {
            if (id !== sequence.current) return false
            setMessage(value)
            timer.current = window.setTimeout(() => setMessage(""), 1600)
            return true
        }
    }
    async function copy(value: string, fallback: () => void, success = "已复制") {
        const done = begin()
        try {
            await navigator.clipboard.writeText(value)
            done(success)
        } catch {
            if (done("复制失败")) fallback()
        }
    }
    return { message, begin, copy }
}
