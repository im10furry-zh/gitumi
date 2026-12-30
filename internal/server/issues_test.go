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
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func readIssues(t *testing.T, h http.Handler, path string) issuePage {
	t.Helper()
	w := getResult(h, path)
	var out issuePage
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &out) != nil {
		t.Fatalf("invalid issue page %s: %d", path, w.Code)
	}
	if _, err := time.Parse(time.RFC3339, out.At); err != nil || out.Items == nil {
		t.Fatalf("missing timestamp or array for %s", path)
	}
	return out
}

func TestIssuePagesAndDetails(t *testing.T) {
	var searches, details atomic.Int32
	body := strings.Repeat("测", 1300)
	row := func(n int, owner string) map[string]any {
		return map[string]any{"number": n, "title": "Report " + strconv.Itoa(n), "body": body,
			"user": map[string]string{"login": owner}, "state": "open", "comments": 5, "labels": []any{map[string]string{"name": "bug"}},
			"repository_url": "https://api.github.com/repos/team/repo", "created_at": fmt.Sprintf("2026-03-%02dT10:00:00Z", n), "updated_at": "2026-04-04T10:00:00Z"}
	}
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/search/issues":
			searches.Add(1)
			q := r.URL.Query()
			if q.Get("sort") != "created" || q.Get("order") != "desc" || q.Get("per_page") != "100" {
				t.Error("wrong issue pagination")
			}
			switch q.Get("q") {
			case "author:alice is:issue is:public":
				pr := row(3, "alice")
				pr["pull_request"] = map[string]any{}
				hidden := row(4, "alice")
				hidden["repository"] = map[string]bool{"private": true}
				closed := row(2, "alice")
				closed["state"] = "closed"
				closed["closed_at"] = "2026-03-16T08:03:00Z"
				_ = json.NewEncoder(w).Encode(map[string]any{"total_count": 5, "items": []any{row(1, "alice"), closed, pr, hidden, row(5, "other")}})
			case "repo:team/repo is:issue is:public":
				_ = json.NewEncoder(w).Encode(map[string]any{"total_count": 1200, "items": []any{row(1, "alice"), row(2, "other")}})
			default:
				t.Error("wrong query", q)
			}
		case strings.HasPrefix(r.URL.Path, "/repos/team/repo/issues/"):
			details.Add(1)
			if r.Header.Get("Authorization") != "" {
				t.Error("single issue must be public")
			}
			n, _ := strconv.Atoi(strings.TrimPrefix(r.URL.Path, "/repos/team/repo/issues/"))
			data := row(n, "alice")
			switch n {
			case 2:
				data["user"] = map[string]string{"login": "other"}
			case 3:
				data["pull_request"] = map[string]string{}
			case 4:
				data["repository_url"] = "https://api.github.com/repos/other/project"
			case 5:
				data["repository"] = map[string]bool{"private": true}
			}
			_ = json.NewEncoder(w).Encode(data)
		default:
			t.Error("unexpected path", r.URL)
		}
	}))
	defer u.Close()
	a := app{gh: github{client: u.Client(), base: u.URL, token: "fixture", anonymous: new(windows), limits: new(windows)}, db: testStore(t)}
	h := a.routes()
	account := readIssues(t, h, "/api/issues/alice")
	if len(account.Items) != 2 || account.Items[0].Number != 2 || account.Items[0].State != "closed" || account.Items[0].Closed == "" ||
		account.Items[1].Author != "alice" || account.Items[1].Labels[0] != "bug" || account.Items[1].Comments != 5 ||
		len([]rune(account.Items[1].Body)) != 1201 || !account.Items[1].Long || account.Total != nil || !account.Partial {
		t.Fatal("wrong public issue filter")
	}
	_ = readIssues(t, h, "/api/issues/ALICE?page=1")
	if searches.Load() != 1 {
		t.Fatal("case-insensitive issue page cache missed")
	}
	source := "/api/issues/team%2Frepo"
	project := readIssues(t, h, source+"?page=2")
	if project.Page != 2 || !project.HasMore || project.Total == nil || *project.Total != 1200 || len(project.Items) != 2 {
		t.Fatal("project paging")
	}
	last := readIssues(t, h, source+"?page=10")
	if last.HasMore || !last.Partial {
		t.Fatal("must stop at 1,000")
	}
	for _, suffix := range []string{"?page=-1", "?page=0", "?page=11", "?repo=one", "?number=1", "?repo=org%2Frepo&number=7", "?repo=team%2Frepo&number=0"} {
		if w := getResult(h, source+suffix); w.Code != 400 {
			t.Fatalf("invalid parameters accepted %s", suffix)
		}
	}
	const detail = "/api/issues/alice?repo=team%2Frepo&number="
	for range 2 {
		item := readIssues(t, h, detail+"1")
		if len(item.Items) != 1 || item.Items[0].Body != body || item.Items[0].Long || item.HasMore {
			t.Fatal("issue body was incorrectly truncated")
		}
	}
	if details.Load() != 1 {
		t.Fatal("repeated detail request")
	}
	for _, number := range []string{"2", "3", "4", "5"} {
		if w := getResult(h, detail+number); w.Code != 404 || strings.Contains(w.Body.String(), "Report") {
			t.Fatal("mismatched detail returned", number)
		}
	}
	if entries, err := a.db.history("alice"); err != nil || len(entries) != 0 {
		t.Fatal("issues appeared in PR snapshots")
	}
}

func TestIssuesShareOnlyTheRelevantQuota(t *testing.T) {
	var calls atomic.Int32
	reset := time.Now().Unix() + 1600
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			fmt.Fprint(w, `{"items":[],"total_count":0}`)
			return
		}
		w.Header().Set("X-RateLimit-Reset", strconv.FormatInt(reset, 10))
		w.Header().Set("X-RateLimit-Remaining", "0")
		w.WriteHeader(http.StatusForbidden)
	}))
	defer u.Close()
	a := app{gh: github{client: u.Client(), base: u.URL, limits: new(windows)}, db: testStore(t)}
	h := a.routes()
	first := readIssues(t, h, "/api/issues/alice")
	if _, err := a.db.Exec("UPDATE issue_pages SET checked=0"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		p := readIssues(t, h, "/api/issues/alice")
		if p.Warning != errQuota.Error() || p.RetryAt != reset || p.At != first.At {
			t.Fatal("wrong quota fallback")
		}
	}
	if w := getResult(h, "/api/issues/bob"); w.Code != 429 || w.Header().Get("Retry-After") == "" {
		t.Fatal("missing issue retry")
	}
	if calls.Load() != 2 || a.gh.pause("/repos/") != 0 {
		t.Fatal("quota budget isolation")
	}
}

func TestGitLabIssueVisibilityAndRoutes(t *testing.T) {
	var calls atomic.Int32
	const base = "/gitlab/api/v4"
	raw := func(n, id int, author string) map[string]any {
		return map[string]any{"iid": n, "project_id": id, "confidential": n == 2, "title": fmt.Sprintf("Ticket %d", n),
			"author": map[string]any{"id": 7, "username": author}, "state": "opened", "user_notes_count": 3,
			"created_at": "2026-05-01T04:05:06Z", "updated_at": "2026-05-03T04:05:06Z"}
	}
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		switch r.URL.Path {
		case base + "/users":
			fmt.Fprint(w, `[{"id":7,"username":"dev_1"}]`)
		case base + "/projects/42", base + "/projects/org/sub/app":
			fmt.Fprint(w, `{"id":42,"visibility":"public","issues_access_level":"enabled","path_with_namespace":"org/sub/app"}`)
		case base + "/projects/88":
			fmt.Fprint(w, `{"id":88,"visibility":"private","path_with_namespace":"org/private"}`)
		case base + "/projects/90", base + "/projects/org/hidden":
			fmt.Fprint(w, `{"id":90,"visibility":"public","issues_access_level":"private","path_with_namespace":"org/hidden"}`)
		case base + "/issues", base + "/projects/42/issues":
			q := r.URL.Query()
			if (r.URL.Path == base+"/issues" && q.Get("author_id") != "7") || q.Get("scope") != "all" || q.Get("confidential") != "false" || q.Get("sort") != "desc" {
				t.Error("invalid issue filters", q)
			}
			w.Header().Set("X-Total", "5")
			_ = json.NewEncoder(w).Encode([]any{raw(1, 42, "dev_1"), raw(2, 42, "dev_1"), raw(3, 88, "dev_1"), raw(4, 90, "dev_1"), raw(5, 42, "other")})
		case base + "/projects/42/issues/1":
			_ = json.NewEncoder(w).Encode(raw(1, 42, "dev_1"))
		case base + "/projects/42/issues/2":
			_ = json.NewEncoder(w).Encode(raw(2, 42, "dev_1"))
		case base + "/projects/42/issues/5":
			_ = json.NewEncoder(w).Encode(raw(5, 42, "other"))
		default:
			t.Error("unexpected path", r.URL)
		}
	}))
	defer u.Close()
	a := app{db: testStore(t), lab: &gitLab{sourceConfig: sourceConfig{URL: u.URL + "/gitlab", ID: "team", Default: "org/sub/app"}, client: u.Client()}}
	h := http.StripPrefix("/s/team", a.routes())
	const root = "/s/team"
	const home = root + "/r/org/sub%2Fapp/issues"
	if w := getResult(h, home); w.Code != 200 || !strings.Contains(w.Body.String(), "GitLab Issues") || calls.Load() != 0 {
		t.Fatal("cold SSR issued a network request")
	}
	account := readIssues(t, h, root+"/api/issues/dev_1")
	if len(account.Items) != 1 || account.Items[0].Repo != "org/sub/app" || account.Items[0].State != "open" || account.Items[0].Comments != 3 || account.Total != nil {
		t.Fatal("private issues must not appear")
	}
	project := readIssues(t, h, root+"/api/issues/"+url.PathEscape("org/sub/app"))
	if len(project.Items) != 2 || !project.Partial {
		t.Fatal("project issue filter")
	}
	const detail = root + "/api/issues/dev_1?repo=org%2Fsub%2Fapp&number="
	if item := readIssues(t, h, detail+"1"); len(item.Items) != 1 || item.Items[0].Number != 1 {
		t.Fatal("invalid issue detail")
	}
	for _, path := range []string{detail + "2", detail + "5", root + "/api/issues/org%2Fhidden"} {
		if w := getResult(h, path); w.Code != 404 {
			t.Fatal("private or invalid issue returned", path)
		}
	}
	w := getResult(h, home)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `href="`+home+`/1"`) || strings.Contains(w.Body.String(), "Ticket 2") {
		t.Fatal("bad cached issue SSR")
	}
	before := calls.Load()
	for _, path := range []string{home + "/1", root + "/u/dev_1/issues/org/sub%2Fapp/1"} {
		w := getResult(h, path)
		html := w.Body.String()
		if w.Code != 200 || !strings.Contains(html, `<title>Ticket 1 · org/sub/app #1 · Gitumi</title>`) ||
			!strings.Contains(html, `href="`+u.URL+`/gitlab/org/sub/app/-/issues/1"`) || !strings.Contains(html, `id="initial-issue"`) || calls.Load() != before {
			t.Fatal("bad local issue detail", path, w.Code)
		}
	}
	if w := getResult(h, root+"/sitemap.xml"); !strings.Contains(w.Body.String(), home+"/1") || strings.Contains(w.Body.String(), home+"/2") || calls.Load() != before {
		t.Fatal("issues not in sitemap")
	}
	if !strings.Contains(w.Body.String(), "/s/team/api/rss/org%2Fsub%2Fapp?type=issues") {
		t.Fatal("missing encoded GitLab RSS URL")
	}
	feed := readIssueRSS(t, h, root+"/api/rss/org%2Fsub%2Fapp?type=issues")
	if len(feed.Items) != 2 || feed.Items[0].Link != u.URL+"/gitlab/org/sub/app/-/issues/1" || calls.Load() != before {
		t.Fatal("GitLab RSS used the wrong URL or cache")
	}
}
func TestGitLabComIssuesUsePublicConnection(t *testing.T) {
	var calls atomic.Int32
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		n := calls.Add(1)
		if r.Method != "POST" || r.URL.String() != "https://gitlab.com/api/graphql" || r.Header.Get("Authorization") != "" || r.Header.Get("PRIVATE-TOKEN") != "" {
			t.Fatal("expected an anonymous GitLab.com GraphQL query")
		}
		var data struct {
			Query     string
			Variables map[string]string
		}
		if json.NewDecoder(r.Body).Decode(&data) != nil || data.Query != userIssuesQuery || data.Variables["user"] != "alice" {
			t.Fatal("wrong query")
		}
		if n == 1 && data.Variables["cursor"] != "" || n == 2 && data.Variables["cursor"] != "stored-cursor" {
			t.Fatal("wrong cursor")
		}
		result := `{"data":{"issues":{"nodes":[
            {"iid":"9","title":"Reported","type":"ISSUE","state":"opened","author":{"username":"alice"},"createdAt":"2026-03-04T00:00:00Z","updatedAt":"2026-03-04T00:00:00Z","webUrl":"https://gitlab.com/org/sub/app/-/work_items/9","labels":{"nodes":[{"title":"bug"}]},"userNotesCount":2},
            {"iid":"10","title":"Closed","type":"ISSUE","state":"closed","author":{"username":"alice"},"createdAt":"2026-03-03T00:00:00Z","updatedAt":"2026-03-05T00:00:00Z","webUrl":"https://gitlab.com/org/sub/app/-/issues/10"},
            {"iid":"11","title":"Wrong author","type":"ISSUE","state":"opened","author":{"username":"someone"},"createdAt":"2026-03-01T00:00:00Z","updatedAt":"2026-03-04T00:00:00Z","webUrl":"https://gitlab.com/org/sub/app/-/issues/11"},
            {"iid":"12","title":"Private","type":"ISSUE","confidential":true,"state":"opened","author":{"username":"alice"},"createdAt":"2026-03-04T00:00:00Z","updatedAt":"2026-03-04T00:00:00Z","webUrl":"https://gitlab.com/org/sub/app/-/issues/12"}
        ],"pageInfo":{"hasNextPage":true,"endCursor":"stored-cursor"}}}}`
		if n == 2 {
			result = `{"data":{"issues":{"nodes":[],"pageInfo":{"hasNextPage":false}}}}`
		}
		if n == 3 {
			result = `{"errors":[{"message":"Query unavailable"}]}`
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(result)), Request: r}, nil
	})}
	a := app{db: testStore(t), lab: &gitLab{sourceConfig: sourceConfig{URL: "https://gitlab.com", ID: "public"}, client: client, token: "fixture"}}
	h := a.routes()
	first := readIssues(t, h, "/api/issues/alice")
	if len(first.Items) != 2 || !first.HasMore || first.Items[0].Repo != "org/sub/app" || first.Items[0].Comments != 2 || first.Items[0].Labels[0] != "bug" || first.Items[1].State != "closed" {
		t.Fatal("missing or unverified GitLab.com issues")
	}
	if w := getResult(h, "/api/issues/alice?page=1"); strings.Contains(w.Body.String(), "stored-cursor") {
		t.Fatal("internal cursor in response")
	}
	second := readIssues(t, h, "/api/issues/alice?page=2")
	if len(second.Items) != 0 || second.Page != 2 || second.HasMore || calls.Load() != 2 {
		t.Fatal("cursor paging or cache reuse")
	}
	if _, err := a.db.Exec("DELETE FROM issue_pages"); err != nil {
		t.Fatal(err)
	}
	if w := getResult(h, "/api/issues/alice"); w.Code == 200 {
		t.Fatal("GraphQL failure must not look like an empty list")
	}
}

func TestIssueSSRAndConcurrentReads(t *testing.T) {
	t.Setenv("GITUMI_USER", "alice")
	t.Setenv("GITUMI_PUBLIC_URL", "https://site.example")
	start, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/search/issues" || r.URL.Query().Get("q") != "author:alice is:issue is:public" {
			t.Error("unexpected request", r.URL.Path)
		}
		if calls.Add(1) == 1 {
			close(start)
			<-release
		}
		fmt.Fprint(w, `{"total_count":1,"items":[{"number":7,"title":"Fix <title>","user":{"login":"alice"},"repository_url":"https://api.github.com/repos/team/app","state":"open","created_at":"2026-03-01T08:03:00Z","updated_at":"2026-03-02T08:03:00Z"}]}`)
	}))
	defer u.Close()
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	a := app{db: testStore(t), gh: github{base: u.URL, client: u.Client()}}
	if err := a.db.save("alice", feed{User: profile{Login: "alice"}, Items: []pull{{Repo: "team/app", Title: "PR-only", Number: 12, State: "merged"}}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	h := a.routes()
	one, two := asyncGet(h, "/api/issues/alice"), asyncGet(h, "/api/issues/alice?page=1")
	blocked(t, start)
	responseWithin(t, asyncGet(h, "/u/alice/issues"))
	close(release)
	responseWithin(t, one)
	responseWithin(t, two)
	w := getResult(h, "/u/alice/issues")
	html := strings.Split(w.Body.String(), `<script type="application/json" id="initial-feed"`)[0]
	if w.Code != 200 || calls.Load() != 1 || !strings.Contains(html, "GitHub Issues") || !strings.Contains(html, "Fix &lt;title&gt;") || strings.Contains(html, "PR-only") || !strings.Contains(html, "https://site.example/u/alice/issues") {
		t.Fatal("wrong issue SSR or duplicate upstream request")
	}
	if w := getResult(h, "/sitemap.xml"); !strings.Contains(w.Body.String(), "https://site.example/u/alice/issues") {
		t.Fatal("missing issue sitemap")
	}
	if entries, err := a.db.history("alice"); err != nil || len(entries) != 1 || entries[0].Count != 1 || entries[0].Merged != 1 {
		t.Fatal("PR history was changed")
	}
}
func readIssueRSS(t *testing.T, h http.Handler, path string) channel {
	t.Helper()
	w := getResult(h, path)
	var feed channel
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/rss+xml") ||
		xml.Unmarshal(w.Body.Bytes(), &feed) != nil || !strings.Contains(feed.Title, "Issues") ||
		w.Header().Get("Cache-Control") != "public, max-age=300" {
		t.Fatal("wrong RSS response", path, w.Code)
	}
	return feed
}

func TestIssueRSS(t *testing.T) {
	var calls atomic.Int32
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/search/issues" || !strings.HasSuffix(r.URL.Query().Get("q"), " is:issue is:public") || r.URL.Query().Get("page") != "1" {
			t.Error("not a public Issue first page")
		}
		start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
		rows := []any{}
		for i := 1; i <= 61; i++ {
			item := map[string]any{"number": i, "user": map[string]string{"login": "alice"}, "title": "Fix <feed> & quotes", "state": "open",
				"created_at": start.AddDate(0, 0, -i).Format(time.RFC3339), "updated_at": start.AddDate(0, 0, i).Format(time.RFC3339),
				"repository_url": "https://api.github.com/repos/team/app", "body": "<img src=x>&"}
			switch i {
			case 61:
				item["pull_request"] = map[string]any{}
				item["title"] = "PR omitted"
			case 60:
				item["private"] = true
				item["title"] = "sensitive"
			case 59:
				item["visibility"] = "internal"
				item["title"] = "sensitive"
			case 58:
				item["repository"] = map[string]bool{"private": true}
				item["title"] = "sensitive"
			case 57:
				item["confidential"] = true
				item["title"] = "sensitive"
			}
			rows = append(rows, item)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"total_count": 61, "items": rows})
	}))
	defer u.Close()
	a := app{db: testStore(t), gh: github{client: u.Client(), base: u.URL, token: "fixture-data-only", limits: new(windows)}}
	h := a.routes()
	for _, subject := range []string{"alice", "team%2Fapp"} {
		path := "/api/rss/" + subject + "?type=issues"
		rss := readIssueRSS(t, h, path)
		if len(rss.Items) != 50 || rss.Items[0].Link != "https://github.com/team/app/issues/56" || rss.Items[49].Link != "https://github.com/team/app/issues/7" {
			t.Fatal("wrong ordering or limit")
		}
		for _, item := range rss.Items {
			if item.GUID != item.Link || !strings.Contains(item.Title, "Fix <feed> & quotes") || !strings.Contains(item.Title, "@alice") || item.Text != "&lt;img src=x&gt;&amp;" {
				t.Fatal("unexpected item, missing escaping or non-public record")
			}
		}
		list := readIssues(t, h, "/api/issues/"+subject)
		if len(list.Items) != 56 || list.Items[0].Number != 1 {
			t.Fatal("RSS changed regular list ordering")
		}
		if w := getResult(h, path); strings.Contains(w.Body.String(), "fixture-data-only") || strings.Contains(w.Body.String(), "sensitive") || strings.Contains(w.Body.String(), "PR omitted") {
			t.Fatal("excluded content leaked into RSS")
		}
	}
	if calls.Load() != 2 {
		t.Fatal("RSS did not share the existing Issue cache")
	}
	if w := getResult(h, "/u/alice/issues"); !strings.Contains(w.Body.String(), "/api/rss/alice?type=issues") || !strings.Contains(w.Body.String(), "GitHub Issues") {
		t.Fatal("missing RSS metadata")
	}
	if err := a.db.save("alice", feed{User: profile{Login: "alice"}, Items: []pull{{Repo: "team/app", Title: "Original PR", State: "open", Number: 17, Updated: "2026-03-01T10:00:00Z"}}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	if w := getResult(h, "/api/rss/alice"); !strings.Contains(w.Body.String(), "/pull/17") || strings.Contains(w.Body.String(), "/issues/") {
		t.Fatal("changed the original PR subscription")
	}
	if _, err := a.db.Exec("UPDATE issue_pages SET checked=0"); err != nil {
		t.Fatal(err)
	}
	a.gh.limits.search.Store(time.Now().Unix() + 120)
	if w := getResult(h, "/api/rss/alice?type=issues"); w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || !strings.Contains(w.Body.String(), "/issues/56") || strings.Contains(w.Body.String(), "/pull/") {
		t.Fatal("invalid cached issue subscription")
	}
}
func TestGitHubPublicRecordsWithServiceToken(t *testing.T) {
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/team/app":
			fmt.Fprint(w, `{"full_name":"team/app","visibility":"public","fork":true,"parent":{"full_name":"nonpublic/parent","visibility":"internal"}}`)
		case "/repos/team/hidden":
			fmt.Fprint(w, `{"full_name":"team/hidden","visibility":"internal","description":"nonpublic"}`)
		case "/search/issues":
			if !strings.Contains(r.URL.Query().Get("q"), "is:public") {
				t.Error("expected public query")
			}
			fmt.Fprint(w, `{"total_count":2,"items":[
              {"number":13,"title":"nonpublic","repository":{"private":true},"repository_url":"https://api.github.com/repos/team/app","state":"open","user":{"login":"alice"},"created_at":"2026-03-01T10:00:00Z","updated_at":"2026-03-01T10:00:00Z"},
              {"number":14,"title":"Public","repository":{"visibility":"public"},"repository_url":"https://api.github.com/repos/team/app","state":"open","user":{"login":"alice"},"created_at":"2026-03-01T10:00:00Z","updated_at":"2026-03-01T10:00:00Z"}]}`)
		default:
			t.Error("unexpected route", r.URL.Path)
		}
	}))
	defer u.Close()
	a := app{db: testStore(t), gh: github{client: u.Client(), base: u.URL, token: "fixture-data-only", limits: new(windows)}}
	h := a.routes()
	for _, path := range []string{"/api/rss/team%2Fapp?type=issues", "/api/rss/team%2Fapp", "/api/feed/team%2Fapp", "/api/issues/team%2Fapp", "/r/team/app/issues", "/r/team/app"} {
		w := getResult(h, path)
		body := w.Body.String()
		if w.Code != 200 || strings.Contains(body, "nonpublic") || strings.Contains(body, "fixture-data-only") || !strings.Contains(body, "Public") {
			t.Errorf("unexpected response from %s", path)
		}
	}
	if w := getResult(h, "/api/feed/team%2Fhidden"); w.Code == 200 || strings.Contains(w.Body.String(), "nonpublic") {
		t.Fatal("internal repository exposed")
	}
}
func TestIssueListReuseNeedsMatchingVersion(t *testing.T) {
	const updated = "2026-03-08T11:40:00Z"
	const listURL = "/api/issues/alice?page=3"
	const detailURL = "/api/issues/alice?repo=team%2Fapp&number=7"
	hint := "&fromPage=3&updated=" + url.QueryEscape(updated)
	body := strings.Repeat("测", 1200) + "complete-text"
	var calls atomic.Int32
	u := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data := map[string]any{"number": 7, "title": "Report", "body": body,
			"state": "open", "user": map[string]string{"login": "alice"}, "repository_url": "https://api.github.com/repos/team/app",
			"created_at": updated, "updated_at": updated}
		switch r.URL.Path {
		case "/search/issues":
			if r.URL.Query().Get("page") != "3" {
				t.Error("wrong list page")
			}
			rows := []any{data}
			hidden := map[string]any{}
			for k, v := range data {
				hidden[k] = v
			}
			hidden["number"] = 8
			hidden["body"] = strings.Repeat("x", 1300) + "private-text"
			hidden["repository"] = map[string]bool{"private": true}
			rows = append(rows, hidden)
			_ = json.NewEncoder(w).Encode(map[string]any{"total_count": 208, "items": rows})
		case "/repos/team/app/issues/7":
			calls.Add(1)
			if r.Header.Get("Authorization") != "" {
				t.Error("fallback must be anonymous")
			}
			data["body"] = "upstream"
			_ = json.NewEncoder(w).Encode(data)
		default:
			t.Error("unexpected request", r.URL.Path)
		}
	}))
	defer u.Close()
	a := app{db: testStore(t), gh: github{base: u.URL, client: u.Client(), token: "fixture", anonymous: new(windows), limits: new(windows)}}
	h := a.routes()
	for range 2 {
		list := getResult(h, listURL)
		if list.Code != 200 || strings.Contains(list.Body.String(), "complete-text") || strings.Contains(list.Body.String(), "private-text") ||
			strings.Contains(list.Body.String(), "bodies") || !strings.Contains(list.Body.String(), strings.Repeat("测", 1200)+"…") {
			t.Fatal("list must contain the preview only")
		}
	}
	cached, fresh := a.db.cachedIssues(issueQuery{subject: "alice", page: 3})
	if !fresh || len(cached.bodies) != 1 {
		t.Fatal("only validated public long bodies may be retained")
	}
	a.gh.anonymous.core.Store(time.Now().Unix() + 1000)
	for range 2 {
		detail := readIssues(t, h, detailURL+hint)
		if len(detail.Items) != 1 || detail.Items[0].Body != body || detail.Items[0].Long || detail.At != cached.At || detail.HasMore || detail.Page != 1 ||
			detail.Total == nil || *detail.Total != 1 || calls.Load() != 0 {
			t.Fatal("list body was not reused")
		}
	}
	if w := getResult(h, detailURL+hint); w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("hinted response must not outlive its list")
	}
	for _, suffix := range []string{"&fromPage=3", "&updated=" + updated, "&fromPage=11&updated=" + updated,
		"&fromPage=01&updated=" + updated, "&fromPage=3&updated=yesterday",
		"&fromPage=3&updated=2026-03-08T11:40:00%2B24:00",
		hint + "&repo=team%2Fapp", hint + "&number=7", hint + "&page=1&page=1",
		hint + "&updated=" + updated, hint + "&fromPage=3"} {
		if w := getResult(h, detailURL+suffix); w.Code != 400 {
			t.Fatalf("invalid hints were accepted %q", suffix)
		}
	}
	if w := getResult(h, listURL+hint); w.Code != 400 {
		t.Fatal("only detail queries can carry version hints")
	}
	for _, path := range []string{detailURL,
		strings.Replace(detailURL, "alice", "bob", 1) + hint,
		strings.Replace(detailURL, "alice", "team%2Fapp", 1) + hint,
		strings.Replace(detailURL, "%2Fapp", "%2Fother", 1) + hint,
		strings.Replace(detailURL, "=7", "=8", 1) + hint,
		detailURL + strings.Replace(hint, "=3", "=2", 1),
		detailURL + strings.Replace(hint, "2026-03-08", "2026-03-09", 1)} {
		if w := getResult(h, path); w.Code != 429 || strings.Contains(w.Body.String(), "complete-text") {
			t.Fatalf("cache crossed a scope or version for %s", path)
		}
	}
	other := app{db: testStore(t), gh: a.gh}
	if w := getResult(other.routes(), detailURL+hint); w.Code != 429 {
		t.Fatal("body was shared across instances")
	}
	if _, err := a.db.Exec("UPDATE issue_pages SET checked=?", time.Now().Add(-issueTTL).Unix()); err != nil {
		t.Fatal(err)
	}
	if w := getResult(h, detailURL+hint); w.Code != 429 {
		t.Fatal("expired list reused")
	}
	a.gh.anonymous.core.Store(0)
	direct := readIssues(t, h, detailURL+hint)
	if direct.Items[0].Body != "upstream" || calls.Load() != 1 {
		t.Fatal("missing fallback lookup")
	}
	a.gh.anonymous.core.Store(time.Now().Unix() + 1000)
	if w := getResult(h, detailURL+strings.Replace(hint, "2026-03-08", "2026-03-09", 1)); w.Code != 429 || strings.Contains(w.Body.String(), "upstream") {
		t.Fatal("previously cached detail must not override a newer version")
	}
	if w := getResult(h, detailURL); w.Code != 200 || calls.Load() != 1 {
		t.Fatal("legacy detail cache changed")
	}
}

func TestIssueListBodyBudget(t *testing.T) {
	const date = "2026-03-08T11:40:00Z"
	q := issueQuery{subject: "team/app", page: 1}
	page := issuePage{Page: 1, At: date}
	for i, size := range []int{issueBodyBudget + 1, issueBodyBudget / 2, issueBodyBudget / 2, 1500} {
		page.add(q, issue{Number: i + 1, Author: "alice", Repo: q.subject, State: "open", Body: strings.Repeat("a", size), Created: date, Updated: date})
	}
	if len(page.Items) != 4 || len(page.bodies) != 2 || page.bodyBytes != issueBodyBudget {
		t.Fatal("body cache exceeded its page budget")
	}
	db := testStore(t)
	if err := db.saveIssues(q, page); err != nil {
		t.Fatal(err)
	}
	for _, row := range page.Items {
		req := issueQuery{subject: q.subject, repo: row.Repo, number: row.Number, updated: date, fromPage: 1}
		_, ok := db.issueFromList(req)
		if ok != (row.Number == 2 || row.Number == 3) || !row.Long {
			t.Fatal("invalid budget fallback")
		}
	}
	// A refreshed list with the same page number must drop old bodies.
	if err := db.saveIssues(q, issuePage{Page: 1, At: date}); err != nil {
		t.Fatal(err)
	}
	if _, ok := db.issueFromList(issueQuery{subject: q.subject, repo: q.subject, number: 2, updated: date, fromPage: 1}); ok {
		t.Fatal("list replacement left its old bodies accessible")
	}
}
