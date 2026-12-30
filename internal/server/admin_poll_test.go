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
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"
)

func mockSource(data any) (*http.Response, error) {
	raw, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(raw)))}, nil
}

func (f *adminFixture) addRules(rules ...adminRule) {
	f.t.Helper()
	cfg, err := f.config()
	if err != nil {
		f.t.Fatal(err)
	}
	if len(cfg.Bots) == 0 {
		bot := botRecord{botInfo: botInfo{ID: adminRandom(16), Name: "活动", TestedAt: f.stamp.Unix() - 60}, Binding: adminRandom(16)}
		f.encryptRobot(&bot, f.keys)
		cfg.Bots = []botRecord{bot}
	}
	for i, r := range rules {
		r.Bot = cfg.Bots[0].ID
		r.Enabled = true
		r.Name = "活动" + strconv.Itoa(i)
		if r.Subject == "" {
			r.Subject = "org/app"
		}
		if len(r.Events) == 0 {
			r.Events = []string{"open", "merge", "close", "issue", "resolve"}
		}
		if err := f.setRule(cfg, r); err != nil {
			f.t.Fatal(err)
		}
	}
	if err := saveConfig(f.root.db, cfg); err != nil {
		f.t.Fatal(err)
	}
}

func (f *adminFixture) tick(minutes int) {
	f.t.Helper()
	f.stamp = f.stamp.Add(time.Duration(minutes) * time.Minute)
	if err := f.runNotifications(f.t.Context()); err != nil {
		f.t.Fatal(err)
	}
}

func sampleIssue(number int, at int64) map[string]any {
	return map[string]any{
		"number": number, "state": "open", "title": "Example", "repository_url": "https://api.github.com/repos/org/app",
		"user": map[string]string{"login": "alice"}, "created_at": stampUTC(at), "updated_at": stampUTC(at),
	}
}

func sampleMerge(number int, at int64) map[string]any {
	item := sampleIssue(number, at)
	item["state"] = "closed"
	item["created_at"] = stampUTC(at - 86400)
	item["closed_at"] = stampUTC(at)
	item["pull_request"] = map[string]string{"merged_at": stampUTC(at)}
	return item
}

func found(items ...map[string]any) (*http.Response, error) {
	return mockSource(map[string]any{"items": items, "total_count": len(items)})
}

func TestAdminNotifications(t *testing.T) {
	f := setupAdmin(t)
	f.addRules(adminRule{}, adminRule{Subject: "alice", Daily: true}, adminRule{Subject: "ORG/APP"})
	f.tick(0)
	if len(f.sent) != 0 {
		t.Fatal("baseline emitted a notification")
	}
	calls := 0
	at := f.stamp.Unix() + 600
	f.root.gh.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		q := r.URL.Query()
		if r.URL.Host != "api.github.com" || r.URL.Path != "/search/issues" || q.Get("sort") != "updated" || !strings.Contains(q.Get("q"), " is:public updated:") {
			t.Fatal("unexpected notification search")
		}
		item := sampleMerge(7, at)
		item["title"] = `Public update <at user_id="all">@all</at> https://untrusted.example/test`
		private := sampleMerge(8, at)
		private["repository"] = map[string]bool{"private": true}
		hidden := sampleIssue(9, at)
		hidden["hidden"] = true
		return found(item, private, hidden, sampleMerge(10, at-900))
	})
	f.tick(15)
	f.tick(15)
	if calls != 4 || len(f.sent) != 1 {
		t.Fatalf("expected 4 searches and 1 notification, got %d and %d", calls, len(f.sent))
	}
	if !strings.HasPrefix(f.sent[0], "Gitumi · PR 已合并\norg/app #7 · Public update") || !strings.HasSuffix(f.sent[0], adminOrigin+"/r/org/app/pr/7") {
		t.Fatal("incorrect merge notification")
	}
	for _, marker := range []string{"untrusted", "<", ">", "@", "已关闭", "#8", "#9", "#10"} {
		if strings.Contains(f.sent[0], marker) {
			t.Fatal("notification contains an untrusted or duplicate item")
		}
	}
}

func TestAdminDailyDigest(t *testing.T) {
	f := setupAdmin(t)
	f.addRules(adminRule{Daily: true}, adminRule{Daily: true, Events: []string{"issue"}})
	f.tick(0)
	at := f.stamp.Unix() + 600
	f.root.gh.client.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
		return found(sampleIssue(1, at), sampleIssue(2, at), sampleMerge(3, at))
	})
	f.tick(15)
	if len(f.sent) > 0 {
		t.Fatal("digest sent before 09:00 UTC+8")
	}
	f.tick(15)
	f.tick(15)
	text := "Gitumi · 每日汇总\norg/app · 新建 Issue 2 · PR 已合并 1\n" + adminOrigin + "/r/org/app"
	if len(f.sent) != 1 || f.sent[0] != text {
		t.Errorf("unexpected daily digest %v", f.sent)
	}
}

func TestAdminStaleDelivery(t *testing.T) {
	for _, change := range []string{"pause", "binding", "edit"} {
		t.Run(change, func(t *testing.T) {
			f := setupAdmin(t)
			f.addRules(adminRule{Daily: true})
			f.tick(0)
			at := f.stamp.Unix() + 600
			f.root.gh.client.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) { return found(sampleIssue(12, at)) })
			f.tick(15)
			cfg, err := f.config()
			if err != nil {
				t.Fatal(err)
			}
			switch change {
			case "pause":
				session := f.loginOwner()
				paused := f.stateFrom("pause", map[string]any{"version": session.Version, "paused": true})
				f.tick(1)
				f.stateFrom("pause", map[string]any{"version": paused.Version, "paused": false})
				f.stamp = f.stamp.Add(-time.Minute)
			case "binding":
				cfg.Bots[0].Binding = adminRandom(16)
				f.encryptRobot(&cfg.Bots[0], f.keys)
				if err = saveConfig(f.root.db, cfg); err != nil {
					t.Fatal(err)
				}
			case "edit":
				rule := cfg.Rules[0].adminRule
				rule.Subject = "other/repo"
				if err = f.setRule(cfg, rule); err != nil {
					t.Fatal(err)
				}
				if err = saveConfig(f.root.db, cfg); err != nil {
					t.Fatal(err)
				}
			}
			f.tick(15)
			if len(f.sent) != 0 {
				t.Fatal("stale message sent")
			}
		})
	}
}

func TestAdminDeliveryResults(t *testing.T) {
	for _, tc := range []struct {
		name    string
		status  int
		body    string
		posts   int
		outcome string
	}{
		{"rate limit", 200, `{"code":11232}`, 3, "failed"},
		{"unknown", 503, "", 1, "unknown"},
		{"timeout", 0, "", 1, "unknown"},
		{"signature", 200, `{"code":19021}`, 1, "failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := setupAdmin(t)
			f.addRules(adminRule{})
			f.tick(0)
			at := f.stamp.Unix() + 600
			f.status, f.answer = tc.status, tc.body
			calls := 0
			f.root.gh.client.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
				calls++
				return found(sampleIssue(7, at))
			})
			f.tick(15)
			for range 4 {
				f.tick(1)
			}
			f.tick(11)
			s, err := f.state("test")
			if err != nil {
				t.Fatal(err)
			}
			if len(f.sent) != tc.posts || len(s.Logs) != tc.posts || s.Logs[0].Result != tc.outcome {
				t.Fatal("unexpected retry policy")
			}
			if tc.name == "signature" && calls != 1 {
				t.Fatal("blocked bot still polls")
			}
		})
	}
}

func TestAdminStarThreshold(t *testing.T) {
	f := setupAdmin(t)
	f.root.gh.token = "site-only"
	f.addRules(adminRule{Events: []string{"star"}})
	stars := 99
	f.root.gh.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/repos/org/app" || r.Header.Get("Authorization") != "" {
			t.Fatal("unexpected star lookup")
		}
		return mockSource(map[string]any{"full_name": "org/app", "private": false, "fork": true, "stargazers_count": stars, "parent": map[string]int{"stargazers_count": 20000}})
	})
	f.tick(0)
	for _, n := range []int{101, 99, 100, 201} {
		stars = n
		f.tick(15)
	}
	if len(f.sent) != 2 || !strings.Contains(f.sent[0], "100 Stars") || !strings.Contains(f.sent[1], "200 Stars") {
		t.Fatal("wrong repository milestones")
	}
}

func TestAdminIncompletePage(t *testing.T) {
	f := setupAdmin(t)
	f.addRules(adminRule{})
	f.tick(0)
	start := f.stamp.Unix()
	incomplete := true
	calls := 0
	f.root.gh.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if !strings.Contains(r.URL.Query().Get("q"), "updated:"+stampUTC(start)+"..") {
			t.Fatal("advanced past an incomplete window")
		}
		page := r.URL.Query().Get("page")
		if page == "1" {
			items := make([]map[string]any, 100)
			for i := range items {
				items[i] = sampleIssue(100+i, start-10000)
			}
			return mockSource(map[string]any{"items": items, "total_count": 101})
		}
		return mockSource(map[string]any{"items": []any{sampleMerge(9, start+600)}, "total_count": 101, "incomplete_results": incomplete})
	})
	f.tick(15)
	if len(f.sent) != 0 {
		t.Fatal("partial results were sent")
	}
	incomplete = false
	f.tick(15)
	if calls != 4 || len(f.sent) != 1 {
		t.Fatal("incomplete page was not retried")
	}
}

func TestAdminPollingBudgets(t *testing.T) {
	f := setupAdmin(t)
	rules := make([]adminRule, 20)
	for i := range rules {
		rules[i].Subject = fmt.Sprintf("dev-%d", i)
	}
	f.addRules(rules...)
	f.tick(0)
	calls := 0
	seen := map[string]bool{}
	f.root.gh.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		seen[strings.Fields(r.URL.Query().Get("q"))[0]] = true
		return mockSource(map[string]any{"items": []any{}, "total_count": 0})
	})
	for range 3 {
		calls = 0
		f.tick(15)
		if calls > 8 {
			t.Fatal("excess anonymous search requests")
		}
	}
	if len(seen) != 20 {
		t.Fatal("not all rules received a polling slot")
	}
}

func TestAdminBusyProject(t *testing.T) {
	f := setupAdmin(t)
	f.addRules(adminRule{})
	f.tick(0)
	start := f.stamp.Unix()
	f.root.gh.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		rows := make([]map[string]any, 100)
		offset := int64(page * 100)
		for i := range rows {
			rows[i] = sampleIssue((page-1)*100+i+1, start-900)
			rows[i]["updated_at"] = stampUTC(start + offset)
		}
		rows[99] = sampleIssue(page*100, start+offset)
		return mockSource(map[string]any{"items": rows, "total_count": 405})
	})
	f.tick(15)
	if len(f.sent) != 1 || !strings.Contains(f.sent[0], "3 条动态") || strings.Contains(f.sent[0], "#400") {
		t.Fatal("incorrect boundary")
	}
	f.root.gh.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if !strings.Contains(r.URL.Query().Get("q"), "updated:"+stampUTC(start+400)+"..") {
			t.Fatal("boundary second lost")
		}
		return found(sampleIssue(400, start+400), sampleIssue(401, start+400))
	})
	f.tick(15)
	if len(f.sent) != 2 || !strings.Contains(f.sent[1], "#400") || !strings.Contains(f.sent[1], "#401") {
		t.Fatal("boundary was not replayed")
	}
}

func TestAdminGitLab(t *testing.T) {
	f := setupAdmin(t)
	lab := &app{db: testStore(t), lab: &gitLab{sourceConfig: sourceConfig{URL: "https://gitlab.com", ID: "gitlab"}, client: &http.Client{}}}
	f.root.labs = map[string]*app{"gitlab": lab}
	f.addRules(adminRule{Source: "gitlab"}, adminRule{Source: "gitlab", Subject: "alice", Events: []string{"issue"}})
	f.tick(0)
	created := stampUTC(f.stamp.Unix() + 600)
	lab.lab.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "gitlab.com" {
			t.Fatal("incorrect GitLab host")
		}
		switch r.URL.Path {
		case "/api/v4/projects/org/app":
			return mockSource(map[string]any{"id": 7, "visibility": "public", "path_with_namespace": "org/app"})
		case "/api/v4/projects/7/merge_requests":
			return mockSource([]any{map[string]any{"iid": 13, "target_project_id": 7, "author": map[string]string{"username": "dev"}, "created_at": created, "updated_at": created, "state": "opened"}})
		case "/api/v4/projects/7/issues":
			return mockSource([]any{map[string]any{"iid": 14, "project_id": 7, "author": map[string]string{"username": "dev"}, "created_at": created, "updated_at": created, "state": "opened", "confidential": true}})
		case "/api/graphql":
			if r.Method != "POST" || r.Header.Get("Authorization") != "" {
				t.Fatal("expected anonymous GraphQL")
			}
			node := map[string]any{"iid": "15", "type": "ISSUE", "state": "OPENED", "createdAt": created, "updatedAt": created, "webUrl": "https://gitlab.com/team/code/-/issues/15", "author": map[string]string{"username": "alice"}}
			return mockSource(map[string]any{"data": map[string]any{"issues": map[string]any{"nodes": []any{node}, "pageInfo": map[string]bool{"hasNextPage": false}}}})
		default:
			t.Fatal("unexpected GitLab request")
			return nil, nil
		}
	})
	f.tick(15)
	if len(f.sent) != 1 || !strings.Contains(f.sent[0], "新建 MR") || !strings.Contains(f.sent[0], "!13") ||
		strings.Contains(f.sent[0], "#14") || !strings.Contains(f.sent[0], "/s/gitlab/r/team/code/issues/15") {
		t.Fatalf("incorrect GitLab notifications %v", f.sent)
	}
}
