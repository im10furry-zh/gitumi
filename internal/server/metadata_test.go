/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"encoding/json"
	"encoding/xml"
	"html"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"
)

func readPageJSON(t *testing.T, page, id string, value any) {
	t.Helper()
	_, rest, ok := strings.Cut(page, `id="`+id+`">`)
	data, _, closed := strings.Cut(rest, "</script>")
	if !ok || !closed || json.Unmarshal([]byte(data), value) != nil {
		t.Fatalf("invalid or absent script %s", id)
	}
}

func TestPageMetadata(t *testing.T) {
	const origin = "https://public.example"
	t.Setenv("GITUMI_PUBLIC_URL", origin+"/")
	db := testStore(t)
	f := feed{User: profile{Login: "Alice", Bio: "**Research** and [tools](https://example.test)."}, Items: []pull{
		{Number: 7, Repo: "team/demo", State: "merged", Title: "Update <table> & docs", Body: "<!-- note -->\n## **Merged** [fix](https://example.test) <span>today</span> 🚀", Created: "2026-02-01T04:05:06Z", Updated: "2026-02-02T03:04:05Z"},
		{Number: 8, Repo: "team/demo", State: "open", Title: "In progress"},
	}}
	if err := db.save("Alice", f, time.Now()); err != nil {
		t.Fatal(err)
	}
	f.User.Login = "team/demo"
	f.Project = &repositoryInfo{FullName: "team/demo", Count: 17, Description: "Private? **No**, public."}
	f.Partial = true
	if err := db.save("team/demo", f, time.Now()); err != nil {
		t.Fatal(err)
	}
	h := (&app{db: db}).routes()
	for _, test := range []struct {
		path, canonical, header, language, locale, title, description, kind string
	}{
		{"/u/alice?ref=public", "/u/Alice", "fr, zh-CN;q=0.9", "zh-CN", "zh_CN", "Alice · Gitumi", "@Alice · GitHub PR · 2 PR · 进行中 1 · 已合并 1 · 已关闭 0 · Research and tools.", "ProfilePage"},
		{"/u/Alice/stats?scope=owned", "/u/Alice/stats", "en;q=0.3,zh-TW;q=0.8", "zh-TW", "zh_TW", "Alice · 統計分析 · Gitumi", "GitHub PR · 統計分析", "CollectionPage"},
		{"/u/Alice/timeline?view=sync", "/u/Alice/timeline", "zh;q=0,ja-JP", "ja", "ja_JP", "Alice · タイムライン · Gitumi", "GitHub PR · タイムライン", "CollectionPage"},
		{"/r/team/demo", "/r/team/demo", "en", "en", "en_US", "team/demo · Gitumi", "2 PRs loaded", "CollectionPage"},
		{"/r/team/demo/stars", "/r/team/demo/stars", "en-GB", "en", "en_US", "team/demo · Star charts · Gitumi", "team/demo · GitHub · Star charts · 17 Stars", "CollectionPage"},
		{"/r/team/demo/issues", "/r/team/demo/issues", "zh-CN", "zh-CN", "zh_CN", "team/demo · Issues · Gitumi", "team/demo 的 GitHub 公开 Issues", "CollectionPage"},
		{"/u/Alice/pr/team/demo/7?style=ink", "/u/Alice/pr/team/demo/7", "en", "en", "en_US", "Update <table> & docs · team/demo #7 · Gitumi", "team/demo #7 · @Alice · Merged fix today 🚀", "WebPage"},
	} {
		t.Run(test.path, func(t *testing.T) {
			w := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, test.path, nil)
			req.Header.Set("Accept-Language", test.header)
			h.ServeHTTP(w, req)
			page := w.Body.String()
			if w.Code != 200 || strings.Count(page, "<title>") != 1 || !strings.Contains(html.UnescapeString(page), "<title>"+test.title+"</title>") {
				t.Fatal("wrong title", test.path, w.Code)
			}
			canonical := origin + test.canonical
			for _, part := range []string{
				`lang="` + test.language + `"`, `property="og:locale" content="` + test.locale + `"`,
				`property="og:site_name" content="Gitumi"`, `property="og:url" content="` + canonical + `"`,
				`rel="canonical" href="` + canonical + `"`, `name="twitter:image:alt"`, `property="og:image:alt"`,
			} {
				if !strings.Contains(page, part) {
					t.Errorf("missing %s", part)
				}
			}
			var meta struct {
				Type                               string `json:"@type"`
				Name, Description, URL, InLanguage string
				IsPartOf                           struct {
					Type      string `json:"@type"`
					Name, URL string
				}
			}
			readPageJSON(t, page, "structured-data", &meta)
			if meta.Name != test.title || meta.Type != test.kind || meta.URL != canonical || meta.InLanguage != test.language ||
				!strings.Contains(meta.Description, test.description) || meta.IsPartOf.Name != "Gitumi" || meta.IsPartOf.URL != origin+"/" || meta.IsPartOf.Type != "WebSite" {
				t.Errorf("wrong schema: %+v", meta)
			}
			for _, prop := range []string{"description", "og:description", "twitter:description"} {
				if !strings.Contains(html.UnescapeString(page), `"`+prop+`" content="`+meta.Description+`"`) {
					t.Errorf("description mismatch: %s", prop)
				}
			}
		})
	}
}

func TestSearchSnippets(t *testing.T) {
	raw := "<!-- ignore -->\n### Notes\n~~~sh\nskip\n~~~\n* **First** [steps](https://example.test).\n\n<script>omit</script>![omit](https://example.test/img)\n&lt;b&gt;New&lt;/b&gt; &amp; improved"
	if got := excerpt(raw); got != "Notes First steps. New & improved" {
		t.Fatal(got)
	}
	title := strings.Repeat("🐱", 120)
	page := webPage{}
	page.detail(pageDetail{label: "team/repo #123", title: title, body: strings.Repeat("🍣", 180), author: "Alice"})
	if !utf8.ValidString(page.Title) || !strings.HasSuffix(page.Title, "… · team/repo #123 · Gitumi") ||
		!utf8.ValidString(page.Description) || utf8.RuneCountInString(page.Description) != 160 || !strings.HasSuffix(page.Description, "…") {
		t.Fatal("incorrect Unicode truncation", page.Title, page.Description)
	}
}

func TestCachedIssuePageMetadata(t *testing.T) {
	t.Setenv("GITUMI_PUBLIC_URL", "https://site.example")
	t.Setenv("GITUMI_USER", "alice")
	db := testStore(t)
	q := issueQuery{subject: "alice", page: 1}
	full := issue{Author: "alice", Repo: "team/demo", Number: 7, State: "open", Title: "Fix <table> & docs",
		Body:    "## Release\n**Read** [this](https://example.test) " + strings.Repeat("🧭", 1300) + "</script><script>window.injected=true</script>",
		Created: "2025-11-01T00:00:00Z", Updated: "2025-11-02T00:00:00Z"}
	page := issuePage{Page: 1}
	page.add(q, full)
	if err := db.saveIssues(q, page); err != nil {
		t.Fatal(err)
	}
	h := (&app{db: db}).routes()
	const path = "/u/alice/issues/team/demo/7"
	list := getResult(h, "/u/alice/issues")
	if !strings.Contains(list.Body.String(), `href="`+path+`"`) || strings.Contains(list.Body.String(), "window.injected") {
		t.Fatal("invalid list body")
	}
	w := getResult(h, path)
	out := w.Body.String()
	if w.Code != 200 || strings.Contains(out, "<script>window.injected") || strings.Contains(out, "initial-feed") ||
		!strings.Contains(out, `<title>Fix &lt;table&gt; &amp; docs · team/demo #7 · Gitumi</title>`) ||
		!strings.Contains(out, `href="https://site.example`+path+`"`) || !strings.Contains(out, `href="https://github.com/team/demo/issues/7"`) ||
		!strings.Contains(out, `content="team/demo #7 · @alice · Release Read this`) {
		t.Fatal("invalid issue page", w.Code)
	}
	var item issue
	readPageJSON(t, out, "initial-issue", &item)
	if item.Long || item.Body != full.Body || item.Number != 7 || item.Repo != "team/demo" {
		t.Fatal("did not recover matching full body")
	}
	if history, err := db.history("alice"); err != nil || len(history) != 0 {
		t.Fatal("issue page created PR history")
	}
}

func TestIssueHTMLOnDemand(t *testing.T) {
	var calls atomic.Int32
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		calls.Add(1)
		if req.Header.Get("Authorization") != "" || !strings.HasPrefix(req.URL.Path, "/repos/team/demo/issues/") {
			t.Errorf("unexpected detail request %q", req.URL)
		}
		id, _ := strconv.Atoi(req.URL.Path[strings.LastIndex(req.URL.Path, "/")+1:])
		if id == 10 {
			w.Header().Set("Retry-After", "45")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		out := map[string]any{"number": id, "title": "Report", "user": map[string]string{"login": "alice"}, "state": "open", "created_at": "2025-03-01T01:02:03Z", "updated_at": "2025-03-02T01:02:03Z", "repository_url": "https://api.github.com/repos/team/demo"}
		if id == 8 {
			out["pull_request"] = map[string]any{}
		}
		if id == 9 {
			out["repository"] = map[string]bool{"private": true}
		}
		_ = json.NewEncoder(w).Encode(out)
	}))
	defer u.Close()
	h := (&app{db: testStore(t), gh: github{base: u.URL, client: u.Client(), token: "fixture", anonymous: new(windows)}}).routes()
	for _, bad := range []string{"/u/alice/issues/7", "/r/team/demo/issues/0", "/r/team/demo/issues/2147483648", "/r/team/demo/issues/1e2", "/u/team%2Fdemo/issues/team/demo/7", "/u/alice/issues/team/other%2Fdemo/7", "/u/alice/pr"} {
		w := getResult(h, bad)
		if w.Code != 404 || !strings.Contains(w.Header().Get("X-Robots-Tag"), "noindex") || calls.Load() != 0 {
			t.Fatal("invalid detail route", bad, w.Code)
		}
	}
	for range 2 {
		w := getResult(h, "/r/team/demo/issues/7")
		if w.Code != 200 || !strings.Contains(w.Body.String(), `<title>Report · team/demo #7 · Gitumi</title>`) || calls.Load() != 1 {
			t.Fatal("issue detail cache miss", w.Code, calls.Load())
		}
	}
	for _, bad := range []string{"/u/bob/issues/team/demo/7", "/r/team/demo/issues/8", "/r/team/demo/issues/9"} {
		w := getResult(h, bad)
		if w.Code != 404 || !strings.Contains(w.Header().Get("X-Robots-Tag"), "noindex") {
			t.Fatal(bad, w.Code)
		}
		for _, marker := range []string{`rel="canonical"`, `id="initial-issue"`, `id="structured-data"`, "Report"} {
			if strings.Contains(w.Body.String(), marker) {
				t.Errorf("error page leaked %s", marker)
			}
		}
	}
	if w := getResult(h, "/r/team/demo/issues/10"); w.Code != 429 || w.Header().Get("Retry-After") == "" || !strings.Contains(w.Header().Get("X-Robots-Tag"), "noindex") {
		t.Fatal("missing quota response", w.Code)
	}
}

func TestSitemapScopeAndDates(t *testing.T) {
	const origin = "https://public.example"
	t.Setenv("GITUMI_PUBLIC_URL", origin)
	t.Setenv("GITUMI_USER", "alice")
	db := testStore(t)
	a := app{db: db, sources: []sourceConfig{{ID: "lab", Default: "org/project"}, {ID: "team", Default: "alice"}}}
	f := feed{User: profile{Login: "Alice"}, Items: []pull{
		{Repo: "org/app", Number: 7, Updated: "2025-05-01T11:00:00+08:00"},
		{Repo: "org/app", Number: 7, Updated: "2025-05-01T11:00:00+08:00"},
		{Repo: "org/app", Number: 8, Updated: "invalid"},
	}}
	if err := db.save("alice", f, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := db.save("visitor", feed{User: profile{Login: "visitor"}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	q := issueQuery{subject: "alice", page: 1}
	ip := issuePage{Page: 1}
	ip.add(q, issue{Author: "alice", Repo: "org/project", Number: 2, State: "closed", Created: "2025-03-03T00:00:00Z", Updated: "2025-03-05T00:00:00Z"})
	if err := db.saveIssues(q, ip); err != nil {
		t.Fatal(err)
	}
	h := a.routes()
	robots := getResult(h, "/robots.txt").Body.String()
	for _, prefix := range []string{"", "/s/team", "/s/lab"} {
		for _, rule := range []string{"Allow: " + prefix + "/api/avatar/", "Disallow: " + prefix + "/api/", "Sitemap: " + origin + prefix + "/sitemap.xml"} {
			if !strings.Contains(robots, rule) {
				t.Error("missing robot discovery rule", rule)
			}
		}
	}
	if !strings.Contains(robots, "Disallow: /oauth/") {
		t.Fatal("missing oauth rule")
	}
	m := getResult(h, "/sitemap.xml")
	var parsed sitemap
	if m.Code != 200 || xml.Unmarshal(m.Body.Bytes(), &parsed) != nil {
		t.Fatal("invalid sitemap")
	}
	base := origin + "/u/Alice"
	expected := map[string]string{"": "2025-05-01T03:00:00Z", "/stats": "2025-05-01T03:00:00Z", "/stars": "", "/timeline": "2025-05-01T03:00:00Z", "/issues": "2025-03-05T00:00:00Z", "/pr/org/app/7": "2025-05-01T03:00:00Z", "/pr/org/app/8": "", "/issues/org/project/2": "2025-03-05T00:00:00Z"}
	for _, row := range parsed.Items {
		slug, ok := strings.CutPrefix(row.URL, base)
		want, known := expected[slug]
		if !ok || !known || want != row.Last {
			t.Fatal("unexpected URL or modification date", row)
		}
		delete(expected, slug)
	}
	if len(expected) != 0 {
		t.Fatal("missing URL", expected)
	}
	if _, err := db.Exec("UPDATE issue_pages SET checked=0"); err != nil {
		t.Fatal(err)
	}
	if page := getResult(h, "/sitemap.xml").Body.String(); strings.Contains(page, "/issues/org/project/2") {
		t.Fatal("stale issue entry")
	}
}
