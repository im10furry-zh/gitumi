/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func getResult(h http.Handler, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
	return w
}
func readSnapshot(t *testing.T, h http.Handler, path string) snapshot {
	t.Helper()
	w := getResult(h, path)
	var s snapshot
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &s) != nil {
		t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
	}
	return s
}

func TestProjectFeed(t *testing.T) {
	var search, metadata, docs atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/org/app":
			metadata.Add(1)
			fmt.Fprint(w, `{"full_name":"org/app","description":"Example","stargazers_count":19,"fork":false}`)
		case "/repos/org/app/readme":
			docs.Add(1)
			if r.Header.Get("Authorization") != "" {
				t.Error("README must use anonymous access")
			}
			fmt.Fprintf(w, `{"content":"%s","encoding":"base64"}`, base64.StdEncoding.EncodeToString([]byte("# Hello")))
		case "/search/issues":
			search.Add(1)
			q := r.URL.Query()
			if q.Get("q") != "repo:org/app is:pr is:public" || q.Get("sort") != "created" || q.Get("per_page") != "100" {
				t.Error("unexpected search", q)
			}
			n, _ := strconv.Atoi(q.Get("page"))
			rows := []any{}
			for i := 1 + (n-1)*100; i <= min(n*100, 102); i++ {
				rows = append(rows, map[string]any{"number": i, "title": "Test", "user": map[string]string{"login": []string{"alice", "bob"}[i%2]}, "state": "open", "created_at": "2026-01-03T08:03:00Z", "updated_at": "2026-03-04T00:00:00Z", "repository_url": "https://api.github.com/repos/org/app"})
			}
			if n == 2 {
				rows = append(rows, rows[0], map[string]any{"number": 200, "repository_url": "https://api.github.com/repos/org/another"})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"total_count": 102, "items": rows})
		default:
			t.Error("unexpected path", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer upstream.Close()
	a := app{gh: github{base: upstream.URL, client: upstream.Client(), token: "test-fixture"}, db: testStore(t)}
	h := a.routes()
	first := readSnapshot(t, h, "/api/feed/org%2Fapp")
	if !first.Partial || first.Total != 102 || len(first.Items) != 100 || first.Project == nil || first.Project.Count != 19 || first.User.Login != "org/app" || first.Items[0].Author != "bob" {
		t.Fatal("wrong project feed")
	}
	if search.Load() != 1 || metadata.Load() != 1 {
		t.Fatal("project must only load one page by default")
	}
	next := readSnapshot(t, h, "/api/feed/org%2Fapp?more=1")
	if next.Partial || len(next.Items) != 102 || metadata.Load() != 1 || search.Load() != 2 || next.ID == first.ID {
		t.Fatal("bad continuation", len(next.Items), next.Partial)
	}
	old := readSnapshot(t, h, fmt.Sprintf("/api/feed/org%%2Fapp?at=%d", first.ID))
	if len(old.Items) != 100 {
		t.Fatal("pagination mutated the old snapshot")
	}
	if repositoryKind("org/app", "org/app", next.Project) != "project" {
		t.Fatal("project marked as external")
	}
	for range 2 {
		if w := getResult(h, "/api/readme/org%2Fapp"); w.Code != 200 || !strings.Contains(w.Body.String(), "# Hello") {
			t.Fatal("README", w.Code)
		}
	}
	if docs.Load() != 1 {
		t.Fatal("README was not reused")
	}
	if w := getResult(h, "/api/rss/org%2Fapp"); w.Code != 200 || !strings.Contains(w.Body.String(), "/org/app/pull/1") || !strings.Contains(w.Body.String(), "@bob") {
		t.Fatal("project RSS", w.Code)
	}
	if w := getResult(h, "/api/feed/org%2Fapp%2Fextra"); w.Code != 400 {
		t.Fatal("unexpected multi-segment GitHub repo")
	}
	req := httptest.NewRequest("GET", "/r/org/app/pr/1", nil)
	req.SetPathValue("number", "1")
	page, status := a.buildPage(req, "org/app", "pr", next)
	if status != 200 || !strings.HasSuffix(page.Canonical, "/r/org/app/pr/1") {
		t.Fatal("canonical", page.Canonical)
	}
}

func TestQuotaWindows(t *testing.T) {
	var searches, users atomic.Int32
	reset := time.Now().Unix() + 1600
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/users/alice":
			users.Add(1)
			fmt.Fprint(w, `{"login":"alice"}`)
		case "/search/issues":
			if searches.Add(1) > 2 {
				w.Header().Set("X-RateLimit-Reset", strconv.FormatInt(reset, 10))
				w.Header().Set("X-RateLimit-Remaining", "0")
				w.WriteHeader(http.StatusForbidden)
				return
			}
			fmt.Fprint(w, `{"total_count":0,"items":[]}`)
		default:
			w.WriteHeader(http.StatusForbidden)
			fmt.Fprint(w, `{"message":"Resource not accessible"}`)
		}
	}))
	defer upstream.Close()
	a := app{gh: github{base: upstream.URL, client: upstream.Client(), limits: new(windows)}, db: testStore(t)}
	h := a.routes()
	first := readSnapshot(t, h, "/api/feed/alice")
	age := func() {
		_, err := a.db.Exec("UPDATE snapshots SET synced=?", time.Now().Add(-20*time.Minute).UTC().Format(time.RFC3339))
		if err != nil {
			t.Fatal(err)
		}
	}
	age()
	a.gh.limits.core.Store(reset + 900)
	fresh := readSnapshot(t, h, "/api/feed/alice?refresh=1")
	if fresh.Warning != "" || fresh.ID != first.ID || searches.Load() != 2 || users.Load() != 1 {
		t.Fatal("known profile should still sync with search available")
	}
	age()
	for range 2 {
		stale := readSnapshot(t, h, "/api/feed/alice?refresh=1")
		if stale.ID != first.ID || stale.Warning != errQuota.Error() || stale.RetryAt != reset {
			t.Fatalf("missing precise reset timestamp %+v", stale)
		}
	}
	if searches.Load() != 3 {
		t.Fatal("should back off until reset")
	}
	if w := getResult(h, "/api/feed/bob"); w.Code != 429 || w.Header().Get("Retry-After") == "" || !strings.Contains(w.Body.String(), fmt.Sprint(reset+900)) {
		t.Fatal("unseen profile needs retry information")
	}
	a.gh.limits.core.Store(0)
	if err := a.gh.get(t.Context(), "/denied", nil); err == nil || err == errQuota {
		t.Fatal("permission denial is not a quota error")
	}
}
func TestProjectPaginationAfterBoundaryOverlap(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/org/project":
			fmt.Fprint(w, `{"full_name":"org/project","fork":false}`)
		case "/search/issues":
			if r.URL.Query().Get("page") != "3" {
				t.Error("wrong continuation", r.URL)
			}
			fmt.Fprint(w, `{"total_count":201,"items":[{"number":200,"user":{"login":"helper","type":"Bot"},"repository_url":"https://api.github.com/repos/org/project","state":"open"}]}`)
		default:
			t.Error("unexpected request", r.URL)
		}
	}))
	defer server.Close()
	a := app{gh: github{base: server.URL, client: server.Client()}, db: testStore(t)}
	old := snapshot{feed: feed{Pages: 2, Total: 201, Project: &repositoryInfo{FullName: "org/project"}}}
	for i := range 199 {
		old.Items = append(old.Items, pull{Repo: "org/project", Number: i + 1})
	}
	result, err := a.fetch(t.Context(), "org/project", old, true)
	if err != nil || result.Pages != 3 || len(result.Items) != 200 || !result.Items[199].Bot {
		t.Fatal("boundary overlap", err, result.Pages, len(result.Items))
	}
}
