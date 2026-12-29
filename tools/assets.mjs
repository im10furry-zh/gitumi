/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { readFile, writeFile } from "node:fs/promises"
const files = await Promise.all(
    ["LICENSE", "THIRD_PARTY_NOTICES.txt"].map((f) => readFile(new URL("../" + f, import.meta.url), "utf8")),
)
await writeFile(new URL("../web/dist/licenses.txt", import.meta.url), files.join("\n\n"))
