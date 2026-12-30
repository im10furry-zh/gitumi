/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"

const server = "http://127.0.0.1:8787"
export default defineConfig({
    build: { rolldownOptions: { input: ["index.html", "admin.html"] } },
    plugins: [
        react(),
        {
            name: "local-source-list",
            apply: "serve",
            async transformIndexHtml(_html, { path }) {
                if (path === "/admin.html") return
                try {
                    const response = await fetch(server + "/api/sources", {
                        signal: AbortSignal.timeout(1000),
                    })
                    if (!response.ok) return
                    const data = await response.json()
                    if (!Array.isArray(data)) return
                    return [
                        {
                            tag: "script",
                            attrs: { id: "instances", type: "application/json" },
                            children: JSON.stringify(data).replaceAll("<", "\\u003c"),
                            injectTo: "head",
                        },
                    ]
                } catch {
                    // Vite can start before the Go service.
                    return
                }
            },
        },
    ],
    server: { proxy: { "/api": server, "/licenses": server, "^/s/[a-z0-9-]+/api/": server } },
})
