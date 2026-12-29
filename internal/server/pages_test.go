/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestEmbeddedFrontend(t *testing.T) {
	t.Setenv("GITUMI_USER", "alice")
	db := testStore(t)
	if err := db.save("alice", feed{User: profile{Login: "alice"}, Items: []pull{}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	a := app{db: db}
	h := a.routes()
	if w := getResult(h, "/healthz"); w.Code != http.StatusNoContent {
		t.Fatalf("health check returned %d", w.Code)
	}
	w := getResult(h, "/u/alice")
	page := w.Body.String()
	if w.Code != http.StatusOK || !strings.Contains(page, `id="initial-feed"`) {
		t.Fatal("built page did not include the cached feed")
	}
	// Follow the links emitted by Vite, including their content hashes.
	links := regexp.MustCompile(`(?:src|href)="(/assets/[^"]+\.(js|css))"`).FindAllStringSubmatch(page, -1)
	found := map[string]bool{}
	for _, match := range links {
		asset := getResult(h, match[1])
		contentType := asset.Header().Get("Content-Type")
		if asset.Code != http.StatusOK || asset.Body.Len() == 0 || strings.HasPrefix(contentType, "text/html") {
			t.Errorf("missing embedded asset %s", match[1])
		}
		found[match[2]] = true
	}
	if !found["js"] || !found["css"] {
		t.Fatal("missing production script or stylesheet")
	}
}

func TestSearchPages(t *testing.T) {
	t.Setenv("GITUMI_PUBLIC_URL", "https://public.example")
	t.Setenv("GITUMI_USER", "alice")
	db := testStore(t)
	f := feed{User: profile{Login: "alice"}, Items: []pull{{Repo: "org/demo", Number: 17, Title: "<demo> & friends", Body: "</script><script>window.injected=true</script>", Created: "2026-01-03T08:03:00Z", Updated: "2026-03-04T00:00:00Z", State: "open"}}}
	if err := db.save("alice", f, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := db.save("other", feed{User: profile{Login: "other"}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	app := app{db: db}
	mux := http.NewServeMux()
	var web fs.FS = fstest.MapFS{"index.html": {Data: []byte(`<html lang="zh-CN"><head><title></title></head><body><div id="root"></div></body></html>`)}}
	app.pages(mux, web)
	request := func(path string, code int) string {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Accept-Language", "en-US")
		mux.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s: %d", path, w.Code)
		}
		return w.Body.String()
	}
	for _, path := range []string{"/u/alice", "/u/alice/stats", "/u/alice/stars", "/u/alice/issues", "/u/alice/timeline", "/u/alice/pr/org/demo/17"} {
		body := request(path, 200)
		for _, value := range []string{`lang="en"`, `rel="canonical" href="https://public.example` + path + `"`, `property="og:title"`, `href="/u/alice/timeline"`, `name="description"`, `name="twitter:card"`} {
			if !strings.Contains(body, value) {
				t.Errorf("%s missing %s", path, value)
			}
		}
		if strings.Contains(body, `<script>window.injected`) {
			t.Fatal("unescaped page content")
		}
		for _, id := range []string{"initial-feed", "structured-data"} {
			_, part, _ := strings.Cut(body, `id="`+id+`">`)
			data, _, _ := strings.Cut(part, "</script>")
			if !json.Valid([]byte(data)) {
				t.Errorf("invalid %s on %s", id, path)
			}
		}
	}
	request("/u/alice/other", 404)
	if !strings.Contains(request("/u/alice/pr/org/demo/182", 404), "noindex") {
		t.Fatal("missing PR must not be indexed")
	}
	if !strings.Contains(request("/robots.txt", 200), "https://public.example/sitemap.xml") {
		t.Fatal("sitemap discovery")
	}
	sitemap := request("/sitemap.xml", 200)
	if strings.Contains(sitemap, "/u/other") || !strings.Contains(sitemap, "/u/alice/pr/org/demo/17") {
		t.Fatal("unexpected sitemap contents")
	}
}
