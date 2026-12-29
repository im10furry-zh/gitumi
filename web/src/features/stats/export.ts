/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import type { ContributionRow } from "./contribution.ts"
import { noun } from "../../lib/source.ts"

export function contributionCSV(rows: ContributionRow[]) {
    const data = rows.map(({ key, all, open, merged, closed }) => [key, all, open, merged, closed].join(","))
    return ["name," + noun + ",open,merged,closed", ...data, ""].join("\r\n")
}
