/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import assert from "node:assert/strict"
import test, { after, before } from "node:test"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import worker from "../src/index.ts"
import { Store } from "../src/store.ts"

const runtime = new Miniflare(
    convertV4MiniflareOptions({
        modules: true,
        script: "export default { fetch(){return new Response('ok')} }",
        d1Databases: ["DB"],
        compatibilityDate: "2026-03-01",
    }),
)
const origin = "https://public.example"
const env = {
    GITUMI_USER: "alice",
    GITUMI_PUBLIC_URL: origin + "/",
    GITUMI_GITLAB_URL: "https://lab.example/git",
    GITUMI_GITLAB_DEFAULT: "org/group/tool",
    ASSETS: {
        fetch: async () =>
            new Response(
                '<html lang="zh-CN"><head><title>Gitumi</title></head><body><div id="root"></div></body></html>',
            ),
    },
}
const stamp = "2026-03-21T07:11:35Z"
const repo = "org/app"
const pr = {
    number: 14,
    title: "Change title & polish",
    repo,
    body: "## **Release** [notes](https://example.test)",
    state: "merged",
    merged: stamp,
    closed: stamp,
    updated: stamp,
    created: stamp,
}
const issue = {
    number: 18,
    title: "Keyboard support",
    author: "alice",
    repo,
    body: "Better focus",
    created: stamp,
    updated: stamp,
    state: "open",
    labels: [],
    comments: 1,
}
const feed = (login, items) => ({
    items,
    user: { login, name: "", bio: "Read **public** activity." },
    total: items.length,
    partial: false,
})
const get = (path, config = env, language = "en", method = "GET") =>
    worker.fetch(
        new Request("https://preview.example" + path, { method, headers: { "Accept-Language": language } }),
        config,
    )
const script = (html, id) =>
    JSON.parse(
        html
            .split('id="' + id + '"')[1]
            .split("</script>")[0]
            .replace(/^[^>]*>/, ""),
    )

let store
before(async () => {
    env.DB = await runtime.getD1Database("DB")
    store = new Store(env.DB, "https://github.com")
    await store.initialize()
    await store.save("alice", feed("Alice", [pr]))
    await store.save("other", feed("other", [{ ...pr, title: "Other result" }]))
    const nested = new Store(env.DB, env.GITUMI_GITLAB_URL)
    await nested.initialize()
    const user = env.GITUMI_GITLAB_DEFAULT
    await nested.save(user, {
        ...feed(user, [{ ...pr, repo: user, author: "alice" }]),
        project: { full_name: user, stargazers_count: 21 },
    })
})
after(async () => runtime.dispose())

test("direct responses render the localized Gitumi title and consistent metadata without JavaScript", async () => {
    for (const [path, title, type] of [
        ["", "Alice · Gitumi", "ProfilePage"],
        ["/stats", "Alice · 統計分析 · Gitumi", "CollectionPage"],
        ["/stars", "Alice · Star 圖 · Gitumi", "CollectionPage"],
        ["/timeline", "Alice · 時間軸 · Gitumi", "CollectionPage"],
        ["/issues", "Alice · Issues · Gitumi", "CollectionPage"],
        ["/pr/org/app/14", "Change title & polish · org/app #14 · Gitumi", "WebPage"],
    ]) {
        const response = await get("/u/alice" + path + "?ref=test", env, "en;q=0.1,zh-TW;q=0.9")
        assert.equal(response.status, 200)
        const html = await response.text()
        const data = script(html, "structured-data")
        assert.equal(data["@type"], type)
        assert.equal(data.name, title)
        assert.equal(data.url, origin + "/u/Alice" + path)
        assert.equal(data.isPartOf.name, "Gitumi")
        assert.equal(data.isPartOf.url, origin + "/")
        assert.ok(html.includes('<html lang="zh-TW">'))
        assert.equal(html.match(/<title>/g).length, 1)
        assert.ok(html.includes("<title>" + title.replaceAll("&", "&amp;") + "</title>"))
        assert.ok(html.includes('property="og:site_name" content="Gitumi"'))
        assert.ok(html.includes('property="og:locale" content="zh_TW"'))
        assert.ok(html.includes('rel="canonical" href="' + data.url + '"'))
        assert.ok(!data.description.includes("**"))
        assert.ok(html.includes('name="twitter:image:alt" content="Alice"'))
    }
    const head = await get("/u/alice", env, "ja", "HEAD")
    assert.equal(head.status, 200)
    assert.equal(head.headers.get("vary"), "Accept-Language")
    assert.equal(await head.text(), "")
})

test("robots and sitemaps discover only configured subjects and verified public details", async (t) => {
    t.mock.method(globalThis, "fetch", async () => assert.fail("no upstream reads for discovery"))
    const robots = await (await get("/robots.txt")).text()
    for (const prefix of ["", "/s/gitlab", "/s/team"]) {
        assert.ok(robots.includes("Sitemap: " + origin + prefix + "/sitemap.xml"))
        assert.ok(robots.includes("Disallow: " + prefix + "/api/"))
        assert.ok(robots.includes("Allow: " + prefix + "/api/avatar/"))
    }
    assert.ok(robots.includes("Disallow: /oauth/"))
    await store.put(
        "issues:v2:alice:page:1",
        {
            page: 1,
            items: [issue, { ...issue, author: "visitor", number: 11 }],
            at: new Date().toISOString(),
        },
        300,
    )
    const xml = await (await get("/sitemap.xml")).text()
    assert.ok(xml.includes("<loc>" + origin + "/u/Alice/pr/org/app/14</loc><lastmod>" + stamp + "</lastmod>"))
    assert.ok(
        xml.includes("<loc>" + origin + "/u/Alice/issues/org/app/18</loc><lastmod>" + stamp + "</lastmod>"),
    )
    assert.doesNotMatch(xml, /visitor|other|\/11<|<loc>[^<]*[?#]/u)
    const lab = await (await get("/s/team/sitemap.xml")).text()
    assert.ok(lab.includes(origin + "/s/team/r/org/group%2Ftool/pr/14"))
    const html = await (await get("/s/team/r/org/group%2Ftool/pr/14")).text()
    assert.ok(html.includes("org/group/tool !14 · Gitumi"))
    assert.equal(
        script(html, "structured-data").mainEntity.url,
        env.GITUMI_GITLAB_URL + "/org/group/tool/-/merge_requests/14",
    )
    const fallback = await (
        await get("/robots.txt", { ...env, GITUMI_PUBLIC_URL: "https://public.example/extra" })
    ).text()
    assert.ok(fallback.includes("Sitemap: https://preview.example/sitemap.xml"))
})

test("issue SSR shares validated list text, emits live links and escapes custom markup", async (t) => {
    let reads = 0
    const title = "Keyboard & </script><script>hidden</script> $&"
    const body = "Try **Tab** to focus. " + "👋".repeat(1450)
    t.mock.method(globalThis, "fetch", async (path) => {
        const url = new URL(path)
        reads++
        assert.equal(url.pathname, "/search/issues")
        return Response.json({
            total_count: 1,
            items: [
                {
                    ...issue,
                    title,
                    body,
                    user: { login: "alice" },
                    created_at: stamp,
                    updated_at: stamp,
                    repository_url: "https://api.github.com/repos/" + repo,
                },
            ],
        })
    })
    await (await get("/api/issues/org%2Fapp")).json()
    const index = await (await get("/r/org/app/issues")).text()
    assert.ok(index.includes('href="/r/org/app/issues/18"'))
    assert.ok(index.includes("org%2Fapp?type=issues"))
    assert.equal(
        script(index, "structured-data").mainEntity.itemListElement[0].url,
        origin + "/r/org/app/issues/18",
    )
    const html = await (await get("/r/org/app/issues/18")).text()
    assert.equal(reads, 1)
    assert.equal(script(html, "initial-issue").body, body)
    const schema = script(html, "structured-data")
    assert.equal(schema.name, title + " · org/app #18 · Gitumi")
    assert.equal(schema.url, origin + "/r/org/app/issues/18")
    assert.equal(schema.mainEntity.url, "https://github.com/org/app/issues/18")
    assert.ok(schema.description.startsWith("org/app #18 · @alice · Try Tab to focus."))
    assert.equal(html.includes("<script>hidden"), false)
    assert.equal(html.includes('id="initial-feed"'), false)
})

test("invalid or missing detail URLs cannot inherit an indexable listing", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }))
    for (const path of [
        "/u/alice/pr/org/app/00014",
        "/u/alice/pr/org/app/99",
        "/r/org/app/issues/0",
        "/r/org/app/issues/99999999999",
        "/r/org/app/issues/1/test",
        "/r/org/app/issues/2",
    ]) {
        const response = await get(path)
        assert.equal(response.status, 404, path)
        assert.match(response.headers.get("X-Robots-Tag"), /noindex/)
        assert.doesNotMatch(await response.text(), /rel="canonical"|id="structured-data"/)
    }
    assert.equal(fetch.mock.callCount(), 1)
})
