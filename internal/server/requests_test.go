/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func asyncGet(h http.Handler, path string) <-chan *httptest.ResponseRecorder {
	ch := make(chan *httptest.ResponseRecorder, 1)
	go func() { ch <- getResult(h, path) }()
	return ch
}
func responseWithin(t *testing.T, ch <-chan *httptest.ResponseRecorder) *httptest.ResponseRecorder {
	t.Helper()
	select {
	case r := <-ch:
		if r.Code != 200 {
			t.Fatalf("request returned %d %s", r.Code, r.Body.String())
		}
		return r
	case <-time.After(4 * time.Second):
		t.Fatal("response blocked by another resource")
		return nil
	}
}
func blocked(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatal("upstream request not started")
	}
}

func TestIndependentSubjectsAndRSS(t *testing.T) {
	start, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/users/alice":
			if calls.Add(1) == 1 {
				close(start)
				<-release
			}
			fmt.Fprint(w, `{"login":"alice"}`)
		case "/users/bob":
			fmt.Fprint(w, `{"login":"bob"}`)
		case "/search/issues":
			fmt.Fprint(w, `{"total_count":0,"items":[]}`)
		default:
			t.Error("unexpected path", r.URL.Path)
		}
	}))
	defer u.Close()
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	a := app{db: testStore(t), gh: github{client: u.Client(), base: u.URL}}
	h := a.routes()
	first := asyncGet(h, "/api/feed/alice")
	blocked(t, start)
	same := asyncGet(h, "/api/rss/ALICE")
	responseWithin(t, asyncGet(h, "/api/feed/bob"))
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	if _, err := a.requests.acquire(ctx, "feed:alice"); err != context.DeadlineExceeded {
		t.Fatal("waiting caller ignored cancellation")
	}
	close(release)
	responseWithin(t, first)
	responseWithin(t, same)
	if calls.Load() != 1 {
		t.Fatal("RSS repeated the in-flight feed request")
	}
}

func TestCachedSnapshotDuringSlowRefresh(t *testing.T) {
	start, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/search/issues" {
			t.Error("unexpected path", r.URL.Path)
		}
		if calls.Add(1) == 1 {
			close(start)
			<-release
		}
		fmt.Fprint(w, `{"total_count":0,"items":[]}`)
	}))
	defer u.Close()
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	a := app{db: testStore(t), gh: github{client: u.Client(), base: u.URL}}
	if err := a.db.save("alice", feed{User: profile{Login: "alice"}, Pages: 1, Items: []pull{}}, time.Now().Add(-30*time.Minute)); err != nil {
		t.Fatal(err)
	}
	h := a.routes()
	refresh := asyncGet(h, "/api/feed/alice?refresh=1")
	blocked(t, start)
	responseWithin(t, asyncGet(h, "/api/feed/alice"))
	same := asyncGet(h, "/api/feed/alice?refresh=1")
	close(release)
	responseWithin(t, refresh)
	responseWithin(t, same)
	if calls.Load() != 1 {
		t.Fatal("duplicate refresh")
	}
}

func TestAccountPaginationAndQuota(t *testing.T) {
	var searches, users atomic.Int32
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/users/alice":
			users.Add(1)
			fmt.Fprint(w, `{"login":"alice","name":"Alice"}`)
		case "/search/issues":
			searches.Add(1)
			page, _ := strconv.Atoi(r.URL.Query().Get("page"))
			rows := []any{}
			for i := 1 + 100*(page-1); i <= min(201, 100*page); i++ {
				rows = append(rows, map[string]any{"number": i, "title": "Test", "state": "open", "user": map[string]string{"login": "alice"}, "repository_url": "https://api.github.com/repos/team/repo"})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"total_count": 201, "items": rows})
		default:
			t.Error("unexpected path", r.URL.Path)
		}
	}))
	defer u.Close()
	a := app{db: testStore(t), gh: github{client: u.Client(), base: u.URL, limits: new(windows)}}
	a.gh.limits.core.Store(time.Now().Unix() + 450)
	h := a.routes()
	first := readSnapshot(t, h, "/api/feed/alice")
	if len(first.Items) != 100 || first.Limit != 1000 || first.Pages != 1 || !first.HasMore || first.Project != nil || users.Load() != 0 || searches.Load() != 1 {
		t.Fatal("first page not bounded or core bucket blocked search")
	}
	const path = "/api/feed/alice?more=1&from=1"
	one, two := asyncGet(h, path), asyncGet(h, path)
	responseWithin(t, one)
	responseWithin(t, two)
	second := readSnapshot(t, h, path)
	if searches.Load() != 2 || second.Pages != 2 || len(second.Items) != 200 {
		t.Fatal("repeated continuation advanced the cursor")
	}
	last := readSnapshot(t, h, "/api/feed/alice?more=1&from=2")
	if last.HasMore || last.Partial || len(last.Items) != 201 || last.Pages != 3 || searches.Load() != 3 {
		t.Fatal("last page")
	}
	if w := getResult(h, "/api/feed/alice?more=1&from=-3"); w.Code != 400 {
		t.Fatal("invalid cursor accepted")
	}
	a.gh.limits.core.Store(0)
	if _, err := a.db.Exec("UPDATE snapshots SET synced=?", time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)); err != nil {
		t.Fatal(err)
	}
	updated := readSnapshot(t, h, "/api/feed/alice?refresh=1")
	if users.Load() != 1 || updated.User.Name != "Alice" || len(updated.Items) != 201 || searches.Load() != 4 {
		t.Fatal("profile not filled after quota recovery")
	}
}

func TestQuotaIsolation(t *testing.T) {
	g := github{token: "fixture", limits: new(windows), anonymous: new(windows)}
	public := g.public()
	now := time.Now().UTC().Truncate(time.Second)
	reset := now.Add(18 * time.Minute).Unix()
	h := http.Header{}
	h.Set("Retry-After", "30")
	h.Set("X-RateLimit-Reset", strconv.FormatInt(reset, 10))
	h.Set("X-RateLimit-Remaining", "0")
	public.recordLimit("/repos/team/app", &http.Response{StatusCode: 403, Header: h})
	if public.pause("/repos/team/app") != reset || public.pause("/search/issues") != 0 || g.pause("/repos/team/app") != 0 || public.token != "" {
		t.Fatal("anonymous quota leaked")
	}
	h = http.Header{}
	deadline := now.Add(5 * time.Minute)
	h.Set("Retry-After", deadline.Format(http.TimeFormat))
	g.recordLimit("/search/issues", &http.Response{StatusCode: 429, Header: h})
	if g.pause("/repos/team/app") != deadline.Unix() {
		t.Fatal("secondary cooldown not applied")
	}
	h.Set("Retry-After", "2")
	g.recordLimit("/search/issues", &http.Response{StatusCode: 429, Header: h})
	if g.pause("/search/issues") != deadline.Unix() {
		t.Fatal("older response shortened cooldown")
	}
}

func TestConcurrentReviewAndDiff(t *testing.T) {
	start, release := make(chan struct{}), make(chan struct{})
	var calls, languages, reviews atomic.Int32
	stamp := "2026-03-01T10:00:00Z"
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/team/app/pulls/1", "/repos/team/app/pulls/2":
			calls.Add(1)
			fmt.Fprintf(w, `{"additions":25,"updated_at":"%s"}`, stamp)
		case "/repos/team/app/languages":
			if languages.Add(1) == 1 {
				close(start)
				<-release
			}
			fmt.Fprint(w, `{"Go":55}`)
		case "/repos/team/app/pulls/1/reviews":
			reviews.Add(1)
			fmt.Fprint(w, `[]`)
		default:
			t.Error("unexpected path", r.URL.Path)
		}
	}))
	defer u.Close()
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	a := app{db: testStore(t), gh: github{client: u.Client(), base: u.URL, limits: new(windows)}}
	f := feed{Items: []pull{{Repo: "team/app", Number: 1, Updated: stamp}, {Repo: "team/app", Number: 2, Updated: stamp}}}
	if err := a.db.save("alice", f, time.Now()); err != nil {
		t.Fatal(err)
	}
	path := func(index int) string { return "/api/diff/alice/1?key=" + url.QueryEscape(version(f.Items[index])) }
	h := a.routes()
	responseWithin(t, asyncGet(h, path(0)))
	if languages.Load() != 0 || reviews.Load() != 0 || calls.Load() != 1 {
		t.Fatal("basic card fetched unnecessary metadata")
	}
	first := asyncGet(h, path(0)+"&preview=1")
	blocked(t, start)
	second := asyncGet(h, path(0)+"&preview=1")
	responseWithin(t, asyncGet(h, path(0)))
	responseWithin(t, asyncGet(h, path(1)))
	close(release)
	responseWithin(t, first)
	responseWithin(t, second)
	if calls.Load() != 2 || languages.Load() != 1 || reviews.Load() != 1 {
		t.Fatal("duplicate upstream requests")
	}
	if _, err := a.db.Exec("DELETE FROM snapshots WHERE id=1"); err != nil {
		t.Fatal(err)
	}
	if w := getResult(h, path(0)); w.Code != 404 {
		t.Fatal("expired snapshot retained lookup access")
	}
}

func TestNoThemeSignal(t *testing.T) {
	a := app{db: testStore(t)}
	if err := a.db.save("alice", feed{User: profile{Login: "alice"}, Items: []pull{}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	h := a.routes()
	res := getResult(h, "/api/site-theme")
	if res.Code != 204 || !strings.Contains(res.Header().Get("Cache-Control"), "max-age=300") {
		t.Fatal("empty theme response should be reusable")
	}
	if w := getResult(h, "/u/alice"); !strings.Contains(w.Body.String(), `<meta name="gitumi-theme" content="none">`) {
		t.Fatal("missing theme signal")
	}
}
func TestGitLabPageAndProfileCache(t *testing.T) {
	var users, projects, requests atomic.Int32
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v4/users":
			users.Add(1)
			fmt.Fprint(w, `[{"username":"dev","id":9}]`)
		case "/api/v4/projects/30":
			projects.Add(1)
			fmt.Fprint(w, `{"id":30,"name":"API","visibility":"public","path_with_namespace":"team/api"}`)
		case "/api/v4/merge_requests":
			requests.Add(1)
			n, _ := strconv.Atoi(r.URL.Query().Get("page"))
			w.Header().Set("X-Total-Pages", "2")
			w.Header().Set("X-Total", "101")
			if n == 1 {
				w.Header().Set("X-Next-Page", "2")
			}
			rows := []map[string]any{}
			for i := (n-1)*100 + 1; i <= min(n*100, 101); i++ {
				rows = append(rows, map[string]any{"iid": i, "target_project_id": 30,
					"author": map[string]any{"id": 9, "username": "dev"}, "state": "opened",
					"updated_at": "2026-03-01T10:00:00Z", "created_at": "2026-03-01T10:00:00Z"})
			}
			_ = json.NewEncoder(w).Encode(rows)
		default:
			t.Error("unexpected path", r.URL.Path)
		}
	}))
	defer u.Close()
	a := app{db: testStore(t), lab: &gitLab{sourceConfig: sourceConfig{URL: u.URL, ID: "lab"}, client: u.Client()}}
	h := a.routes()
	first := readSnapshot(t, h, "/api/feed/dev")
	if len(first.Items) != 100 || !first.HasMore || first.Pages != 1 || requests.Load() != 1 {
		t.Fatal("GitLab first page")
	}
	second := readSnapshot(t, h, "/api/feed/dev?more=1&from=1")
	if len(second.Items) != 101 || second.HasMore || second.Pages != 2 {
		t.Fatal("GitLab second page")
	}
	if _, err := a.db.Exec("UPDATE snapshots SET synced=?", time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)); err != nil {
		t.Fatal(err)
	}
	latest := readSnapshot(t, h, "/api/feed/dev?refresh=1")
	if len(latest.Items) != 101 || latest.HasMore || latest.Partial || latest.Pages != 2 || users.Load() != 1 || projects.Load() != 1 || requests.Load() != 3 {
		t.Fatal("metadata or refresh not reused", len(latest.Items), latest.Pages, requests.Load(), users.Load(), projects.Load())
	}
}

func TestIndependentStarHistories(t *testing.T) {
	start, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/team/one/stargazers/history":
			if calls.Add(1) == 1 {
				close(start)
				<-release
			}
		case "/repos/team/two/stargazers/history":
		default:
			t.Error("unexpected path", r.URL.Path)
		}
		fmt.Fprintf(w, `[{"week":%d,"total":1,"days":[1,0,0,0,0,0,0]}]`, time.Now().Add(-6*24*time.Hour).Unix())
	}))
	defer u.Close()
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	a := app{db: testStore(t), gh: github{client: u.Client(), base: u.URL}}
	h := a.routes()
	for _, repo := range []string{"team/one", "team/two"} {
		a.db.observeProject(repositoryInfo{FullName: repo, Count: 1, Created: "2026-01-01T01:00:00Z"}, time.Now().UTC())
	}
	const path = "/api/stars/dev?public=1&history=1&days=7&repo=team/"
	one := asyncGet(h, path+"one")
	blocked(t, start)
	same := asyncGet(h, path+"one")
	responseWithin(t, asyncGet(h, path+"two"))
	close(release)
	responseWithin(t, one)
	responseWithin(t, same)
	if calls.Load() != 1 {
		t.Fatal("duplicate star history")
	}
}

func TestPageMergeKeepsLatestVersion(t *testing.T) {
	old := snapshot{feed: feed{User: profile{Login: "alice"}, Pages: 3, Items: []pull{
		{Repo: "Team/App", Number: 2, Created: "2026-02", Updated: "2026-04", State: "merged"},
		{Repo: "team/app", Number: 1, Created: "2026-01", Updated: "2026-01", State: "closed"},
	}}}
	data := feed{User: old.User, Pages: 1, Items: []pull{
		{Repo: "team/app", Number: 3, Created: "2026-03", Updated: "2026-03", State: "open"},
		{Repo: "team/app", Number: 2, Created: "2026-02", Updated: "2026-02", State: "open"},
	}}
	data.mergePage(old, false, true)
	if data.Pages != 3 || len(data.Items) != 3 || data.Items[1].State != "merged" || data.Items[2].Number != 1 {
		t.Fatal("overlap lost a newer state")
	}
	data = feed{User: old.User, Pages: 1, Items: []pull{{Repo: "team/app", Number: 7, Created: "2026-07"}}}
	data.mergePage(old, false, true)
	if data.Pages != 1 || len(data.Items) != 1 {
		t.Fatal("old offset retained after a complete page change")
	}
}
