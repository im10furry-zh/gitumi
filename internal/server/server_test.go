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
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func testStore(t *testing.T) *store {
	t.Helper()
	db, err := openStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestConfiguredServer(t *testing.T) {
	t.Setenv("GITUMI_DB", ":memory:")
	t.Setenv("GITUMI_USER", "example/demo")
	t.Setenv("GITUMI_TOKEN", "")
	t.Setenv("GITUMI_THEME", "../../config/ocean.theme.yaml")
	t.Setenv("GITUMI_SOURCES", "../../config/gitlab.com.yaml")
	site, err := Open()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := site.Close(); err != nil {
			t.Error(err)
		}
	})
	if len(site.stores) != 2 {
		t.Fatalf("expected separate GitHub and GitLab stores, got %d", len(site.stores))
	}
	if w := getResult(site, "/"); w.Code != http.StatusTemporaryRedirect || w.Header().Get("Location") != "/r/example/demo" {
		t.Fatalf("default project redirect returned %d %q", w.Code, w.Header().Get("Location"))
	}
	for _, path := range []string{"/healthz", "/s/gitlab/healthz"} {
		if w := getResult(site, path); w.Code != http.StatusNoContent {
			t.Errorf("%s returned %d", path, w.Code)
		}
	}
	for path, want := range map[string]string{
		"/api/site-theme": "version: 1",
		"/api/sources":    "https://gitlab.com",
		"/licenses":       "MIT License",
		"/sitemap.xml":    "/r/example/demo",
	} {
		if w := getResult(site, path); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), want) {
			t.Errorf("%s returned %d, expected %q", path, w.Code, want)
		}
	}
}

func TestSnapshots(t *testing.T) {
	db := testStore(t)
	f := feed{Items: []pull{{Number: 1, State: "open"}}}
	for i := 0; i < 32; i++ {
		f.Total = i
		for j := 0; j < 2; j++ {
			if err := db.save("Alice", f, time.Now()); err != nil {
				t.Fatal(err)
			}
		}
	}
	rows, err := db.history("alice")
	if err != nil || len(rows) != 30 || rows[0].ID != 32 || rows[0].Open != 1 {
		t.Fatalf("history %v %v", rows, err)
	}
	prior, err := db.read("ALICE", rows[1].ID)
	if err != nil || prior.Total != 30 {
		t.Fatalf("wrong revision %v", err)
	}
	if _, err := db.read("bob", prior.ID); err == nil {
		t.Fatal("snapshot must be scoped by login")
	}
}

func TestFeedAndExtras(t *testing.T) {
	var detailCalls int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/users/alice":
			fmt.Fprint(w, `{"login":"alice"}`)
		case "/search/issues":
			if r.URL.Query().Get("q") != "author:alice is:pr is:public" {
				t.Error("wrong public query")
			}
			fmt.Fprint(w, `{"total_count":2,"items":[
   {"number":1,"title":"Fix A & B","body":"<img src=x>","state":"closed","repository_url":"https://api.github.com/repos/a/b","updated_at":"2026-03-01T10:00:00Z","pull_request":{"merged_at":"2026-03-01T09:00:00Z"}},
   {"number":2,"state":"closed","repository_url":"https://api.github.com/repos/a/c","updated_at":"2026-02-01T12:00:00Z","pull_request":{"merged_at":null}}]}`)
		case "/repos/a/b/pulls/1":
			detailCalls++
			fmt.Fprint(w, `{"additions":3,"deletions":1,"updated_at":"2026-03-01T10:00:00Z"}`)
		case "/repos/a/b":
			fmt.Fprint(w, `{"stargazers_count":2}`)
		case "/repos/a/b/stargazers/history":
			fmt.Fprintf(w, `[{"week":%d,"total":2,"days":[1,1,0,0,0,0,0]}]`, time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, -6).Unix())
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	a := app{db: testStore(t), gh: github{client: upstream.Client(), base: upstream.URL, token: "testing"}}
	handler := a.routes()
	call := func(path string, code int) []byte {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", "/api/"+path, nil))
		if w.Code != code {
			t.Fatalf("%s %d: %s", path, w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	var f snapshot
	if err := json.Unmarshal(call("feed/alice", 200), &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Items) != 2 || f.Items[0].State != "merged" || f.Items[1].State != "closed" {
		t.Fatal("state mapping")
	}
	call("feed/a--b", 400)
	call("feed/alice?at=400", 404)
	for i := 0; i < 2; i++ {
		call("diff/alice/1?key="+url.QueryEscape(version(f.Items[0])), 200)
	}
	if detailCalls != 1 {
		t.Fatal("cache miss")
	}
	call("diff/alice/1?key=unknown", 404)
	var rss channel
	if err := xml.Unmarshal(call("rss/alice?repo=a/b", 200), &rss); err != nil || len(rss.Items) != 1 || !strings.Contains(rss.Items[0].Title, "A & B") || strings.Contains(rss.Items[0].Text, "<img") {
		t.Fatal("invalid feed", err)
	}
	var s starResult
	if err := json.Unmarshal(call("stars/alice?repo=a/b&history=1", 200), &s); err != nil || len(s.Points) != 7 || s.Source != "github" || s.Total != 2 || s.Points[0].Count != 1 {
		t.Fatal("invalid star history", err)
	}
	call("stars/alice?repo=x/y", 404)
	upstream.Close()
	if err := a.db.save("alice", f.feed, time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	var cached snapshot
	if json.Unmarshal(call("feed/alice?refresh=1", 200), &cached) != nil || cached.Warning == "" || len(cached.Changes) != 1 {
		t.Fatal("offline fallback")
	}
}
