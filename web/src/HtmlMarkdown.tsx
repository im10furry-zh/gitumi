/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import Markdown, { type Options } from "react-markdown"
import raw from "rehype-raw"
import sanitize, { defaultSchema } from "rehype-sanitize"

// GitHub READMEs often wrap links, images and headings in HTML. Parse these
// lazily and apply a fixed GitHub-style allowlist before rendering JSX.
const schema = {
    ...defaultSchema,
    tagNames: defaultSchema.tagNames?.filter((tag) => !["source", "video", "audio", "picture"].includes(tag)),
    strip: ["script", "style", "iframe", "object", "embed", "svg", "math", "template", "textarea"],
    attributes: { ...defaultSchema.attributes, img: ["src", "alt", "title"] },
}
export default function HtmlMarkdown(props: Options) {
    return <Markdown {...props} rehypePlugins={[raw, [sanitize, schema]]} />
}
