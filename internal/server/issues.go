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
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Issues have their own cache and never enter a pull request snapshot.
type issue struct {
	Author   string   `json:"author"`
	Repo     string   `json:"repo"`
	Number   int      `json:"number"`
	Title    string   `json:"title"`
	Body     string   `json:"body"`
	State    string   `json:"state"`
	Comments int      `json:"comments"`
	Labels   []string `json:"labels"`
	Created  string   `json:"created"`
	Updated  string   `json:"updated"`
	Closed   string   `json:"closed"`
	Long     bool     `json:"long,omitempty"`
}

type issuePage struct {
	cursor  string
	Items   []issue `json:"items"`
	Page    int     `json:"page"`
	Total   *int    `json:"total,omitempty"`
	HasMore bool    `json:"hasMore"`
	At      string  `json:"at"`
	Partial bool    `json:"partial,omitempty"`
	Warning string  `json:"warning,omitempty"`
	RetryAt int64   `json:"retryAt,omitempty"`
}

type issueQuery struct {
	subject, repo string
	page, number  int
}

var errIssue = errors.New("找不到公开 Issue")

const issueTTL = 5 * time.Minute

func (q issueQuery) key() string {
	return fmt.Sprintf("%s:%s:%d:%d", q.subject, q.repo, q.number, q.page)
}

func (a *app) issueQuery(r *http.Request) (issueQuery, bool) {
	v := r.URL.Query()
	q := issueQuery{subject: r.PathValue("login"), repo: v.Get("repo"), page: 1}
	if v.Has("page") {
		n, e := strconv.ParseUint(v.Get("page"), 10, 8)
		if e != nil || n == 0 || n > 10 {
			return q, false
		}
		q.page = int(n)
	}
	if v.Has("repo") || v.Has("number") {
		n, e := strconv.ParseUint(v.Get("number"), 10, 31)
		if e != nil || n == 0 || q.page != 1 || !a.validProject(q.repo) || a.validProject(q.subject) && !strings.EqualFold(q.subject, q.repo) {
			return q, false
		}
		q.number = int(n)
	}
	return q, true
}

func (q issueQuery) matches(i issue) bool {
	if i.Number <= 0 || i.Repo == "" || i.Author == "" || i.State != "open" && i.State != "closed" {
		return false
	}
	if _, err := time.Parse(time.RFC3339, i.Created); err != nil {
		return false
	}
	if _, err := time.Parse(time.RFC3339, i.Updated); err != nil {
		return false
	}
	if q.number > 0 && (q.number != i.Number || !strings.EqualFold(q.repo, i.Repo)) {
		return false
	}
	if strings.Contains(q.subject, "/") {
		return strings.EqualFold(q.subject, i.Repo)
	}
	return strings.EqualFold(q.subject, i.Author)
}

func (page *issuePage) add(q issueQuery, i issue) {
	if len(page.Items) >= 100 || !q.matches(i) {
		page.Partial = true
		return
	}
	if i.Labels == nil {
		i.Labels = []string{}
	}
	if q.number == 0 && len(i.Body) > 1200 {
		if body := []rune(i.Body); len(body) > 1200 {
			i.Body = string(body[:1200]) + "…"
			i.Long = true
		}
	}
	page.Items = append(page.Items, i)
}

type cachedIssuePage struct {
	issuePage
	Cursor string `json:"cursor,omitempty"`
}

func (s *store) saveIssues(q issueQuery, p issuePage) error {
	raw, err := json.Marshal(cachedIssuePage{p, p.cursor})
	if err != nil {
		return err
	}
	_, err = s.Exec("INSERT OR REPLACE INTO issue_pages VALUES(?,?,?)", q.key(), time.Now().Unix(), raw)
	if err == nil {
		// Detail requests can otherwise create an unbounded row per issue.
		_, err = s.Exec("DELETE FROM issue_pages WHERE rowid <= (SELECT max(rowid) FROM issue_pages)-512")
	}
	return err
}

func (s *store) cachedIssues(q issueQuery) (issuePage, bool) {
	var p cachedIssuePage
	var raw []byte
	var checked int64
	if s.QueryRow("SELECT checked,body FROM issue_pages WHERE key=?", q.key()).Scan(&checked, &raw) != nil || json.Unmarshal(raw, &p) != nil {
		return issuePage{}, false
	}
	p.issuePage.cursor = p.Cursor
	return p.issuePage, time.Since(time.Unix(checked, 0)) < issueTTL
}

func (a *app) issues(w http.ResponseWriter, r *http.Request) {
	q, valid := a.issueQuery(r)
	if !valid {
		fail(w, 400, "Issue 参数无效")
		return
	}
	page, ok := a.issueData(w, r, q)
	if !ok {
		return
	}
	if page.Warning == "" {
		w.Header().Set("Cache-Control", "private, max-age=60")
	}
	reply(w, 200, page)
}

// Both JSON and RSS requests use the same validated page, lock and quota.
func (a *app) issueData(w http.ResponseWriter, r *http.Request, q issueQuery) (issuePage, bool) {
	key := q.key()
	if a.graphIssues(q) {
		key = q.subject
	}
	release, err := a.requests.acquire(r.Context(), "issues:"+key)
	if err != nil {
		return issuePage{}, false
	}
	defer release()
	prev, fresh := a.db.cachedIssues(q)
	if fresh {
		return prev, true
	}
	page := issuePage{Page: q.page, Items: []issue{}}
	if a.lab != nil {
		err = a.labIssues(r.Context(), q, &page)
	} else {
		err = a.githubIssues(r.Context(), q, &page)
	}
	if err == errMissing || err == errProject || err == errIssue || err == nil && q.number != 0 && len(page.Items) != 1 {
		_, _ = a.db.Exec("DELETE FROM issue_pages WHERE key=?", q.key())
		fail(w, 404, errIssue.Error())
		return issuePage{}, false
	}
	if err != nil {
		var until int64
		if err == errQuota {
			switch {
			case a.lab != nil:
				until = a.retryTime()
			case q.number != 0:
				until = a.gh.public().pause("/repos/")
			default:
				until = a.gh.pause("/search/issues")
			}
		}
		// Never reuse a previous result for a permission or visibility error.
		if prev.At != "" && (err == errQuota || err == errNetwork) {
			prev.Warning = err.Error()
			prev.RetryAt = until
			return prev, true
		} else if err == errQuota {
			limited(w, until)
		} else {
			fail(w, 502, err.Error())
		}
		return issuePage{}, false
	}

	sort.SliceStable(page.Items, func(i, j int) bool { return newer(page.Items[i].Created, page.Items[j].Created) })
	now := time.Now().UTC()
	page.At = now.Format(time.RFC3339)
	if q.number > 0 {
		one := 1
		page.Total = &one
	}
	if page.HasMore && q.page == 10 {
		page.HasMore = false
		page.Partial = true
	}
	if err = a.db.saveIssues(q, page); err != nil {
		fail(w, 500, "写入本地数据库失败")
		return issuePage{}, false
	}
	return page, true
}

func newer(first, second string) bool {
	a, _ := time.Parse(time.RFC3339, first)
	b, _ := time.Parse(time.RFC3339, second)
	return a.After(b)
}

func (a *app) issueURL(item issue) string {
	path := "/issues/"
	if a.lab != nil {
		path = "/-/issues/"
	}
	return a.webBase() + "/" + item.Repo + path + strconv.Itoa(item.Number)
}

type githubIssue struct {
	githubVisibility
	Type               string `json:"issue_type"`
	User               struct{ Login string }
	Number, Comments   int
	State, Title, Body string
	Labels             []struct{ Name string }
	Repository         githubVisibility
	Repo               string    `json:"repository_url"`
	PullRequest        *struct{} `json:"pull_request"`
	Created            string    `json:"created_at"`
	Updated            string    `json:"updated_at"`
	Closed             string    `json:"closed_at"`
}

func (a *app) githubIssues(ctx context.Context, q issueQuery, p *issuePage) error {
	var rows []githubIssue
	if q.number > 0 {
		// GitHub also returns PRs from its issue endpoint. Always request
		// details anonymously, even on deployments with a service token.
		var raw githubIssue
		path := fmt.Sprintf("/repos/%s/issues/%d", q.repo, q.number)
		if err := a.gh.public().get(ctx, path, &raw); err != nil {
			return err
		}
		rows = []githubIssue{raw}
	} else {
		qualifier := "author:"
		if a.validProject(q.subject) {
			qualifier = "repo:"
		}
		query := url.QueryEscape(qualifier + q.subject + " is:issue is:public")
		path := fmt.Sprintf("/search/issues?q=%s&sort=created&order=desc&per_page=100&page=%d", query, q.page)
		var data struct {
			Total   *int `json:"total_count"`
			Partial bool `json:"incomplete_results"`
			Items   []githubIssue
		}
		if err := a.gh.get(ctx, path, &data); err != nil {
			return err
		}
		p.Total, p.Partial = data.Total, data.Partial
		p.HasMore = !data.Partial && ((data.Total != nil && *data.Total > q.page*100) || (data.Total == nil && len(data.Items) == 100))
		rows = data.Items
	}
	for _, raw := range rows {
		repo, ok := strings.CutPrefix(raw.Repo, "https://api.github.com/repos/")
		user := raw.User.Login
		if raw.PullRequest != nil || !ok || !validPublicRepo(repo) || !raw.public() || !raw.Repository.public() ||
			(raw.Type != "" && raw.Type != "issue") ||
			(!validLogin.MatchString(user) && !validBot(user)) {
			p.Partial = true
			continue
		}
		labels := make([]string, 0, len(raw.Labels))
		for _, label := range raw.Labels {
			labels = append(labels, label.Name)
		}
		p.add(q, issue{Author: user, Repo: repo, Number: raw.Number, Title: raw.Title, Body: raw.Body, State: raw.State,
			Comments: raw.Comments, Labels: labels, Created: raw.Created, Updated: raw.Updated, Closed: raw.Closed})
	}
	if len(p.Items) != len(rows) {
		p.Total = nil
	}
	return nil
}

type labIssue struct {
	Private, Internal         bool
	Visibility                string
	IID                       int
	State, Title, Description string
	Author                    labActor
	Confidential              *bool
	Hidden                    bool
	Labels                    []string
	Type                      string `json:"issue_type"`
	Project                   int    `json:"project_id"`
	Comments                  int    `json:"user_notes_count"`
	Created                   string `json:"created_at"`
	Updated                   string `json:"updated_at"`
	Closed                    string `json:"closed_at"`
}

func (p labProject) publicIssues() bool {
	return p.Visibility == "public" && (p.IssuesEnabled == nil || *p.IssuesEnabled) && (p.IssueAccess == "" || p.IssueAccess == "enabled")
}

func (a *app) labIssues(ctx context.Context, q issueQuery, p *issuePage) error {
	if a.graphIssues(q) {
		return a.gitlabUserIssues(ctx, q, p)
	}
	project := q.repo
	if a.validProject(q.subject) {
		project = q.subject
	}
	projects := map[int]labProject{}
	actorID := 0
	path := "/issues"
	query := fmt.Sprintf("scope=all&state=all&confidential=false&order_by=created_at&sort=desc&per_page=100&page=%d", q.page)
	if project != "" {
		info, err := a.labInfo(ctx, project)
		if err != nil {
			return err
		}
		if !info.publicIssues() || !strings.EqualFold(project, info.Path) {
			return errIssue
		}
		projects[info.ID] = info
		path = fmt.Sprintf("/projects/%d/issues", info.ID)
	} else {
		user, err := a.labUser(ctx, q.subject)
		if err != nil {
			return err
		}
		actorID = user.ID
		query += "&author_id=" + strconv.Itoa(actorID)
	}
	var rows []labIssue
	if q.number != 0 {
		var raw labIssue
		if _, err := a.lab.get(ctx, path+"/"+strconv.Itoa(q.number), &raw); err != nil {
			return err
		}
		rows = []labIssue{raw}
	} else {
		h, err := a.lab.get(ctx, path+"?"+query, &rows)
		if err != nil {
			return err
		}
		p.HasMore = hasNext(h, len(rows))
		if total, e := strconv.Atoi(h.Get("X-Total")); e == nil && total >= 0 && a.lab.token == "" {
			p.Total = &total
			p.HasMore = total > q.page*100 || p.HasMore && h.Get("X-Next-Page") != ""
		}
	}
	for _, raw := range rows {
		if raw.Hidden || raw.Private || raw.Internal || (raw.Visibility != "" && raw.Visibility != "public") ||
			(raw.Confidential != nil && *raw.Confidential) || (a.lab.token != "" && raw.Confidential == nil) ||
			(raw.Type != "" && raw.Type != "issue") || raw.Project <= 0 || !labName.MatchString(raw.Author.Username) || (actorID > 0 && raw.Author.ID != actorID) {
			continue
		}
		info, ok := projects[raw.Project]
		if !ok {
			if project != "" {
				continue
			}
			var err error
			info, err = a.labInfo(ctx, strconv.Itoa(raw.Project))
			if err != nil && err != errMissing && err != errProject {
				return err
			}
			projects[raw.Project] = info
		}
		if info.ID != raw.Project || !info.publicIssues() {
			continue
		}
		state := raw.State
		if state == "opened" {
			state = "open"
		}
		p.add(q, issue{Author: raw.Author.Username, Repo: info.Path, Number: raw.IID, Title: raw.Title, Body: raw.Description,
			State: state, Comments: raw.Comments, Labels: raw.Labels, Created: raw.Created, Updated: raw.Updated, Closed: raw.Closed})
	}
	if len(p.Items) != len(rows) {
		p.Total = nil
		p.Partial = true
	}
	return nil
}
