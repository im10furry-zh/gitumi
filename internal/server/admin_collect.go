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
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

type changeQuery struct {
	subject            string
	since, until       int64
	prs, issues, stars bool
	budget             *collectionBudget
}

var errPollBudget = errors.New("notification budget exhausted")

type collectionBudget struct {
	search, stars int
}

type activity struct {
	at                int64
	repo, kind, title string
	number            int
}

type changeSet struct {
	activity []activity
	stars    int
	through  int64
}

// A very active repository can exceed search pagination limits. Finish only
// through the last complete second, then resume at the boundary next time.
func (out *changeSet) cut(q changeQuery, updated string) error {
	last, err := time.Parse(time.RFC3339, updated)
	if err != nil || last.Unix() <= q.since || last.Unix() > q.until {
		return errNetwork
	}
	out.through = min(out.through, last.Unix()-1)
	return nil
}

func (q changeQuery) record(out *changeSet, repo string, id int, title, state, created, updated, closed, merged string, isPR bool) {
	if id <= 0 || isPR && !q.prs || !isPR && !q.issues {
		return
	}
	end, err := time.Parse(time.RFC3339, updated)
	if err != nil || end.Unix() < q.since || end.Unix() > q.until || !slices.Contains([]string{"open", "opened", "closed", "merged"}, state) {
		return
	}
	add := func(kind, date string) {
		at, err := time.Parse(time.RFC3339, date)
		if err == nil && at.Unix() >= q.since && at.Unix() <= end.Unix() {
			out.activity = append(out.activity, activity{at.Unix(), repo, kind, notificationTitle(title), id})
		}
	}
	if isPR {
		add("open", created)
		if merged != "" {
			add("merge", merged)
		} else if state == "closed" {
			add("close", closed)
		}
	} else {
		add("issue", created)
		if state == "closed" {
			add("resolve", closed)
		}
	}
}

var titleURL = regexp.MustCompile(`(?i)://|www\.|\.[a-z]{2,}(?:[/:]|\b)`)

// Plain-text notifications have exactly one trusted link. Neutralize
// automatic links, mentions and control characters in upstream titles.
func notificationTitle(title string) string {
	words := strings.Fields(shorten(title, 512))
	words = slices.DeleteFunc(words, titleURL.MatchString)
	clean := strings.Map(func(c rune) rune {
		if unicode.Is(unicode.C, c) {
			return ' '
		}
		switch c {
		case '@', '<', '>', '&', ':', '/', '.', '\\':
			return ' '
		}
		return c
	}, strings.Join(words, " "))
	return shorten(strings.Join(strings.Fields(clean), " "), 128)
}

func stampUTC(t int64) string { return time.Unix(t, 0).UTC().Format(time.RFC3339) }

func (a *app) collectChanges(ctx context.Context, q changeQuery) (changeSet, error) {
	out := changeSet{through: q.until}
	if !a.validSubject(q.subject) {
		return out, errProject
	}
	if a.lab != nil {
		err := a.collectLab(ctx, q, &out)
		return out, err
	}
	g := a.gh
	// Keep administrator-supplied authorization on the configured API host.
	safe := *g.client
	safe.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	g.client = &safe
	if q.stars {
		if q.budget != nil {
			if q.budget.stars == 0 {
				return out, errPollBudget
			}
			q.budget.stars--
		}
		var repo struct {
			Name       string `json:"full_name"`
			Private    *bool
			Visibility string
			Stars      *int `json:"stargazers_count"`
		}
		if err := g.public().get(ctx, "/repos/"+q.subject, &repo); err != nil {
			return out, err
		}
		if repo.Private == nil || *repo.Private || (repo.Visibility != "" && repo.Visibility != "public") || repo.Stars == nil || *repo.Stars < 0 || !strings.EqualFold(q.subject, repo.Name) {
			return out, errProject
		}
		out.stars = *repo.Stars
	}
	if !q.prs && !q.issues {
		return out, nil
	}
	kinds := []string{""}
	if g.token != "" {
		// GitHub App user tokens require an explicit issue/PR qualifier.
		kinds = nil
		if q.prs {
			kinds = append(kinds, " is:pr")
		}
		if q.issues {
			kinds = append(kinds, " is:issue")
		}
	}
	for _, kind := range kinds {
		if err := a.changedGitHub(ctx, g, q, kind, &out); err != nil {
			return out, err
		}
	}
	return out, nil
}

func (a *app) changedGitHub(ctx context.Context, g github, q changeQuery, kind string, out *changeSet) error {
	project := a.validProject(q.subject)
	prefix := "author:"
	if project {
		prefix = "repo:"
	}
	query := url.QueryEscape(prefix + q.subject + " is:public" + kind + " updated:" + stampUTC(q.since) + ".." + stampUTC(q.until))
	for n := 1; n <= 4; n++ {
		if q.budget != nil {
			if q.budget.search == 0 {
				return errPollBudget
			}
			q.budget.search--
		}
		var data struct {
			Total   *int `json:"total_count"`
			Partial bool `json:"incomplete_results"`
			Items   []githubIssue
		}
		path := fmt.Sprintf("/search/issues?q=%s&sort=updated&order=asc&per_page=100&page=%d", query, n)
		if err := g.get(ctx, path, &data); err != nil {
			return err
		}
		if data.Partial || data.Items == nil || data.Total == nil || len(data.Items) > 100 || *data.Total < (n-1)*100+len(data.Items) {
			return errNetwork
		}
		for _, raw := range data.Items {
			repo, ok := strings.CutPrefix(raw.Repo, "https://api.github.com/repos/")
			if !ok || !validPublicRepo(repo) || (!validLogin.MatchString(raw.User.Login) && !validBot(raw.User.Login)) ||
				kind == " is:pr" && raw.PullRequest == nil || kind == " is:issue" && raw.PullRequest != nil || !raw.public() || !raw.Repository.public() ||
				project && !strings.EqualFold(repo, q.subject) ||
				!project && !strings.EqualFold(raw.User.Login, q.subject) {
				continue
			}
			if raw.PullRequest != nil {
				q.record(out, repo, raw.Number, raw.Title, raw.State, raw.Created, raw.Updated, raw.Closed, raw.PullRequest.Merged, true)
			} else if raw.Type == "" || raw.Type == "issue" {
				q.record(out, repo, raw.Number, raw.Title, raw.State, raw.Created, raw.Updated, raw.Closed, "", false)
			}
		}
		if (n-1)*100+len(data.Items) >= *data.Total {
			return nil
		}
		if len(data.Items) < 100 {
			return errNetwork
		}
		if n == 4 {
			return out.cut(q, data.Items[len(data.Items)-1].Updated)
		}
	}
	return errNetwork
}

func (a *app) collectLab(ctx context.Context, q changeQuery, out *changeSet) error {
	projects := map[int]labProject{}
	project := a.validProject(q.subject)
	path := ""
	params := url.Values{
		"scope": {"all"}, "state": {"all"}, "order_by": {"updated_at"}, "sort": {"asc"}, "per_page": {"100"},
		"updated_after": {stampUTC(q.since)}, "updated_before": {stampUTC(q.until + 1)},
	}
	if project {
		var meta labProject
		if _, err := a.lab.get(ctx, "/projects/"+url.PathEscape(q.subject), &meta); err != nil {
			return err
		}
		if meta.ID <= 0 || meta.Visibility != "public" || !strings.EqualFold(meta.Path, q.subject) {
			return errProject
		}
		out.stars = meta.Stars
		projects[meta.ID] = meta
		path = "/projects/" + strconv.Itoa(meta.ID)
	} else {
		params.Set("author_username", q.subject)
	}
	getProject := func(id int) (labProject, error) {
		if p, ok := projects[id]; ok {
			return p, nil
		}
		if project || id <= 0 || len(projects) >= 100 {
			return labProject{}, errProject
		}
		p, err := a.labInfo(ctx, strconv.Itoa(id))
		if err != nil && err != errMissing && err != errProject {
			return labProject{}, err
		}
		projects[id] = p
		return p, nil
	}
	if q.prs {
		for n := 1; n <= 4; n++ {
			params.Set("page", strconv.Itoa(n))
			var rows []mergeRequest
			h, err := a.lab.get(ctx, path+"/merge_requests?"+params.Encode(), &rows)
			if err != nil {
				return err
			}
			if rows == nil {
				return errNetwork
			}
			for _, raw := range rows {
				if raw.Confidential || !labName.MatchString(raw.Author.Username) || !project && !strings.EqualFold(raw.Author.Username, q.subject) {
					continue
				}
				id := raw.Target
				if id <= 0 {
					id = raw.Project
				}
				p, err := getProject(id)
				if err != nil {
					return err
				}
				if p.ID != id || p.Visibility != "public" || (p.MergeAccess != "" && p.MergeAccess != "enabled") {
					continue
				}
				q.record(out, p.Path, raw.IID, raw.Title, raw.State, raw.Created, raw.Updated, raw.Closed, raw.Merged, true)
			}
			if !hasNext(h, len(rows)) {
				break
			}
			if n == 4 {
				if len(rows) == 0 {
					return errNetwork
				}
				if err = out.cut(q, rows[len(rows)-1].Updated); err != nil {
					return err
				}
			}
		}
	}
	if !q.issues {
		return nil
	}
	if a.graphIssues(issueQuery{subject: q.subject}) {
		return a.collectGraphIssues(ctx, q, out)
	}
	params.Set("confidential", "false")
	for n := 1; n <= 4; n++ {
		params.Set("page", strconv.Itoa(n))
		var rows []labIssue
		h, err := a.lab.get(ctx, path+"/issues?"+params.Encode(), &rows)
		if err != nil {
			return err
		}
		if rows == nil {
			return errNetwork
		}
		for _, raw := range rows {
			if !labName.MatchString(raw.Author.Username) || raw.Hidden || raw.Private || raw.Internal || raw.Visibility != "" && raw.Visibility != "public" ||
				raw.Confidential != nil && *raw.Confidential || raw.Confidential == nil && a.lab.token != "" ||
				raw.Type != "" && raw.Type != "issue" || !project && !strings.EqualFold(raw.Author.Username, q.subject) {
				continue
			}
			p, err := getProject(raw.Project)
			if err != nil {
				return err
			}
			if p.ID != raw.Project || !p.publicIssues() {
				continue
			}
			q.record(out, p.Path, raw.IID, raw.Title, raw.State, raw.Created, raw.Updated, raw.Closed, "", false)
		}
		if !hasNext(h, len(rows)) {
			return nil
		}
		if n == 4 && len(rows) > 0 {
			return out.cut(q, rows[len(rows)-1].Updated)
		}
	}
	return errNetwork
}

const updatedLabIssues = `query Changes($user:String!, $from:Time!, $to:Time!, $cursor:String) {
    issues(authorUsername:$user, confidential:false, updatedAfter:$from, updatedBefore:$to,
           sort:UPDATED_ASC, first:100, after:$cursor) {
        nodes { iid title type state webUrl confidential author { username } createdAt updatedAt closedAt }
        pageInfo { endCursor hasNextPage }
    }
}`

func (a *app) collectGraphIssues(ctx context.Context, q changeQuery, out *changeSet) error {
	vars := map[string]string{"user": q.subject, "from": stampUTC(q.since - 1), "to": stampUTC(q.until + 1)}
	for n := 1; n <= 4; n++ {
		var response struct {
			Errors []json.RawMessage
			Data   struct{ Issues *issueConnection }
		}
		payload, _ := json.Marshal(map[string]any{"variables": vars, "query": updatedLabIssues})
		if _, err := a.lab.do(ctx, "/api/graphql", payload, &response, ""); err != nil {
			return err
		}
		rows := response.Data.Issues
		if len(response.Errors) > 0 || rows == nil || rows.Nodes == nil {
			return errNetwork
		}
		for _, raw := range rows.Nodes {
			path, ok := strings.CutPrefix(raw.WebURL, "https://gitlab.com/")
			repo, part, found := strings.Cut(path, "/-/")
			id, err := strconv.Atoi(raw.IID)
			if !ok || !found || !a.validProject(repo) || err != nil || raw.Confidential || !strings.EqualFold(raw.Type, "issue") ||
				!strings.EqualFold(raw.Author.Username, q.subject) || part != "issues/"+raw.IID && part != "work_items/"+raw.IID {
				continue
			}
			q.record(out, repo, id, raw.Title, strings.ToLower(raw.State), raw.CreatedAt, raw.UpdatedAt, raw.ClosedAt, "", false)
		}
		info := rows.PageInfo
		if !info.HasNextPage {
			return nil
		}
		if info.EndCursor == "" || vars["cursor"] == info.EndCursor {
			return errNetwork
		}
		if n == 4 && len(rows.Nodes) > 0 {
			return out.cut(q, rows.Nodes[len(rows.Nodes)-1].UpdatedAt)
		}
		vars["cursor"] = info.EndCursor
	}
	return errNetwork
}
