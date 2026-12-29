/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestGitLabPublicCollection(t *testing.T) {
	var graphql atomic.Int32
	const base = "/gitlab/api/v4"
	const public = `{"id":42,"visibility":"public","name":"API","path_with_namespace":"team/group/api","description":"Example","star_count":17,"forks_count":2}`
	const hidden = `{"id":43,"visibility":"internal","name":"NOT_PUBLIC","path_with_namespace":"internal/ignored"}`
	const own = `{"id":44,"visibility":"public","name":"Tool","path_with_namespace":"alice_1/tool","star_count":7,"forked_from_project":{"path_with_namespace":"team/group/api","visibility":"public"}}`
	const stamp = "2026-02-02T03:04:05.001Z"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case base + "/users":
			if r.URL.Query().Get("username") != "alice_1" {
				t.Error("wrong username")
			}
			fmt.Fprint(w, `[{"id":1,"username":"alice_1","name":"Alice"}]`)
		case base + "/projects/42", base + "/projects/team/group/api":
			fmt.Fprint(w, public)
		case base + "/projects/43", base + "/projects/internal/ignored":
			fmt.Fprint(w, hidden)
		case base + "/projects/44":
			fmt.Fprint(w, own)
		case base + "/users/1/projects":
			fmt.Fprintf(w, "[%s,%s,%s]", own, hidden, public)
		case base + "/projects/42/repository/files/README.md/raw":
			fmt.Fprint(w, "# Documentation")
		case base + "/merge_requests", base + "/projects/42/merge_requests":
			if r.URL.Path == base+"/merge_requests" && r.URL.Query().Get("author_id") != "1" {
				t.Error("missing author")
			}
			if r.URL.Query().Get("scope") != "all" {
				t.Error("missing scope")
			}
			rows := []any{}
			for i, record := range []struct {
				id           int
				actor        int
				user         string
				state        string
				confidential bool
			}{
				{42, 1, "alice_1", "merged", false}, {42, 1, "alice_1", "opened", true}, {43, 1, "alice_1", "opened", false}, {42, 2, "dee", "closed", false}, {44, 1, "alice_1", "opened", false},
			} {
				if r.URL.Query().Get("page") == "2" && i < 3 || r.URL.Query().Get("page") == "1" && i >= 3 {
					continue
				}
				rows = append(rows, map[string]any{"iid": i + 1, "author": map[string]any{"username": record.user, "id": record.actor}, "target_project_id": record.id,
					"title": fmt.Sprintf("Title%d", i+1), "state": record.state, "created_at": stamp, "updated_at": stamp, "user_notes_count": 3, "confidential": record.confidential})
			}
			w.Header().Set("X-Total-Pages", "2")
			if r.URL.Query().Get("page") == "1" {
				w.Header().Set("X-Next-Page", "2")
			}
			_ = json.NewEncoder(w).Encode(rows)
		case "/gitlab/api/graphql":
			graphql.Add(1)
			var req struct {
				Query     string
				Variables map[string]string
			}
			if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&req) != nil || req.Query != labStatsQuery || req.Variables["path"] != "team/group/api" || req.Variables["number"] != "1" {
				t.Error("expected a summary query")
			}
			fmt.Fprint(w, `{"data":{"project":{"fullPath":"team/group/api","visibility":"public","mergeRequest":{"iid":"1","updatedAt":"2026-02-02T03:04:05Z","commitCount":3,"diffStatsSummary":{"additions":14,"deletions":8,"fileCount":4}}}}}`)
		default:
			t.Error("unexpected path", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer upstream.Close()
	config := sourceConfig{ID: "lab", URL: upstream.URL + "/gitlab", TokenEnv: "NEVER_EXPOSE", Default: "alice_1", Name: "Work"}
	a := app{lab: &gitLab{sourceConfig: config, client: upstream.Client()}, gh: github{client: upstream.Client()}, db: testStore(t)}
	if b, _ := json.Marshal(config); strings.Contains(string(b), "NEVER_EXPOSE") {
		t.Fatal("leaked token setting")
	}
	if a.lab.same("https://example.test/other") || a.lab.same(upstream.URL+"/something") || !a.lab.same(upstream.URL+"/gitlab/uploads/avatar") {
		t.Fatal("image scope")
	}
	h := a.routes()
	account := readSnapshot(t, h, "/api/feed/alice_1")
	if len(account.Items) != 2 || account.Project != nil || account.Items[0].State != "merged" || account.Items[1].Repo != "alice_1/tool" {
		t.Fatalf("invalid account %+v", account)
	}
	repo := url.PathEscape("team/group/api")
	project := readSnapshot(t, h, "/api/feed/"+repo)
	if project.Project == nil || project.Total != 2 || project.Items[1].Author != "dee" || project.Items[1].State != "closed" || project.Items[0].Comments != 3 {
		t.Fatal("invalid project", project)
	}
	if w := getResult(h, "/api/feed/internal%2Fignored"); w.Code != 404 || strings.Contains(w.Body.String(), "NOT_PUBLIC") {
		t.Fatal("nonpublic project was returned")
	}
	if w := getResult(h, "/api/readme/"+repo); w.Code != 200 || !strings.Contains(w.Body.String(), "# Documentation") {
		t.Fatal("project readme")
	}
	if w := getResult(h, "/api/rss/"+repo); w.Code != 200 || !strings.Contains(w.Body.String(), "team/group/api/-/merge_requests/1") || strings.Contains(w.Body.String(), "Title2") || !strings.Contains(w.Body.String(), "!1") {
		t.Fatal("invalid project RSS")
	}
	var stars starResult
	res := getResult(h, "/api/stars/"+repo+"?repo="+url.QueryEscape("team/group/api"))
	if json.Unmarshal(res.Body.Bytes(), &stars) != nil || stars.Total != 17 || stars.Kind != "project" || stars.Source != "local" || len(stars.Points) != 1 {
		t.Fatal("Star observations", res.Body)
	}
	var list catalog
	res = getResult(h, "/api/repos/alice_1")
	if json.Unmarshal(res.Body.Bytes(), &list) != nil || len(list.Repos) != 1 || list.Repos[0].Fork == nil || !*list.Repos[0].Fork {
		t.Fatal("fork catalog", res.Body)
	}
	for range 2 {
		res = getResult(h, fmt.Sprintf("/api/diff/%s/%d?preview=1&key=%s", repo, project.ID, url.QueryEscape(version(project.Items[0]))))
		var d changes
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &d) != nil || d.Additions != 14 || d.Deletions != 8 || d.Files != 4 || d.Commits != 3 {
			t.Fatal("unknown MR summary", res.Code, res.Body)
		}
	}
	if graphql.Load() != 1 {
		t.Fatal("cached summary requested again")
	}
	a.lab.pauseUntil.Store(time.Now().Unix() + 93)
	res = getResult(h, "/api/feed/new_user")
	if res.Code != 429 || !strings.Contains(res.Body.String(), fmt.Sprint(a.lab.pauseUntil.Load())) {
		t.Fatal("wrong GitLab retry", res.Body)
	}
	req := httptest.NewRequest(http.MethodGet, "/r/team/group%2Fapi/pr/1", nil)
	req.SetPathValue("number", "1")
	page, code := a.buildPage(req, "team/group/api", "pr", project)
	if code != 200 || !strings.HasSuffix(page.Canonical, "/s/lab/r/team/group%2Fapi/pr/1") || !strings.Contains(page.Title, "!1") {
		t.Fatal("wrong nested route", page.Title, page.Canonical)
	}
}

func TestGitLabRetainedHistory(t *testing.T) {
	var calls atomic.Int32
	var broken atomic.Bool
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v4/projects/org/team/app/starrers" || r.URL.Query().Get("per_page") != "100" {
			t.Error("wrong endpoint", r.URL)
		}
		calls.Add(1)
		if broken.Load() {
			fmt.Fprint(w, `[{"starred_since":null}]`)
			return
		}
		page := r.URL.Query().Get("page")
		if page != "4" {
			w.Header().Set("X-Next-Page", "yes")
		}
		fmt.Fprintf(w, `[{"starred_since":"2026-03-0%sT19:00:00-07:00","user":{"username":"DO_NOT_STORE"}}]`, page)
	}))
	defer u.Close()
	a := app{db: testStore(t), lab: &gitLab{sourceConfig: sourceConfig{URL: u.URL}, client: u.Client()}}
	now := time.Date(2026, 3, 6, 8, 0, 0, 0, time.UTC)
	makeResult := func() starResult {
		return starResult{Repo: "org/team/app", Total: 4, Info: &repositoryInfo{Created: "2026-03-01T00:00:00Z"}}
	}
	first := makeResult()
	if a.retainedHistory(t.Context(), &first, 0, now) || !first.Partial || first.Sampled != 3 || len(first.Points) > 0 {
		t.Fatal("must not graph a partial sample")
	}
	second := makeResult()
	if !a.retainedHistory(t.Context(), &second, 0, now) || second.Source != "gitlab" || second.Metric != "retained" || len(second.Points) != 6 || second.Points[0].Count != 0 || *second.Points[1].Added != 1 || second.Points[5].Count != 4 {
		t.Fatalf("invalid retained trend %+v", second)
	}
	third := makeResult()
	if !a.retainedHistory(t.Context(), &third, 2, now) || len(third.Points) != 2 || calls.Load() != 4 {
		t.Fatal("date window refetched star data")
	}
	var cache string
	if a.db.QueryRow("SELECT body FROM star_history WHERE repo=?", third.Repo).Scan(&cache) != nil || strings.Contains(cache, "DO_NOT_STORE") || strings.Contains(cache, "username") {
		t.Fatal("must store only aggregates")
	}
	broken.Store(true)
	invalid := makeResult()
	if a.retainedHistory(t.Context(), &invalid, 0, now.Add(time.Hour)) || len(invalid.Points) != 0 {
		t.Fatal("invalid timestamps should use local readings")
	}
}
func TestGitLabVisibleStarDates(t *testing.T) {
	var count atomic.Int32
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if count.Add(1) == 1 {
			w.Header().Set("X-Total", "2")
		}
		fmt.Fprint(w, `[{"starred_since":"2025-11-02T18:25:00Z"},{"starred_since":"2025-11-02T19:31:00Z"}]`)
	}))
	defer u.Close()
	a := app{db: testStore(t), lab: &gitLab{sourceConfig: sourceConfig{URL: u.URL}, client: u.Client()}}
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	visible := starResult{Repo: "team/example", Total: 3, Info: &repositoryInfo{Created: "2025-10-01T04:05:06Z"}}
	if !a.retainedHistory(t.Context(), &visible, 0, now) || visible.Metric != "retained_visible" || visible.Total != 3 || visible.Sampled != 2 || visible.Points[len(visible.Points)-1].Count != 2 {
		t.Fatal("cannot assume a date for the missing star")
	}
	missing := starResult{Repo: "team/other", Total: 3, Info: visible.Info}
	if a.retainedHistory(t.Context(), &missing, 0, now) || missing.Source == "gitlab" {
		t.Fatal("do not plot unconfirmed incomplete pages")
	}
}
