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
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

type profile struct {
	Login string `json:"login"`
	Name  string `json:"name"`
	Bio   string `json:"bio"`
}

type pull struct {
	Bot      bool     `json:"bot,omitempty"`
	Author   string   `json:"author,omitempty"`
	Repo     string   `json:"repo"`
	Number   int      `json:"number"`
	Title    string   `json:"title"`
	Body     string   `json:"body"`
	Long     bool     `json:"long,omitempty"`
	State    string   `json:"state"`
	Draft    bool     `json:"draft"`
	Comments int      `json:"comments"`
	Labels   []string `json:"labels"`
	Created  string   `json:"created"`
	Updated  string   `json:"updated"`
	Merged   string   `json:"merged"`
	Closed   string   `json:"closed"`
}

type changes struct {
	Additions   int              `json:"additions"`
	Deletions   int              `json:"deletions"`
	Files       int              `json:"changed_files"`
	Commits     int              `json:"commits"`
	Reviews     int              `json:"review_comments"`
	ReviewCount *int             `json:"review_count,omitempty"`
	Languages   map[string]int64 `json:"languages,omitempty"`
}

type feed struct {
	Pages     int               `json:"pages,omitempty"`
	HasMore   bool              `json:"hasMore"`
	Project   *repositoryInfo   `json:"project,omitempty"`
	Documents map[string]string `json:"-"`
	User      profile           `json:"user"`
	Total     int               `json:"total"`
	Partial   bool              `json:"partial"`
	Items     []pull            `json:"items"`
}

// Search requests include is:public. If the provider also returns explicit
// access flags, reject any conflicting record before it reaches SQLite.
type githubVisibility struct {
	Private      bool   `json:"private"`
	Hidden       bool   `json:"hidden,omitempty"`
	Internal     bool   `json:"internal,omitempty"`
	Confidential bool   `json:"confidential,omitempty"`
	Visibility   string `json:"visibility,omitempty"`
}

func (v githubVisibility) public() bool {
	return !v.Private && !v.Hidden && !v.Internal && !v.Confidential && (v.Visibility == "" || v.Visibility == "public")
}

type page struct {
	Total   int  `json:"total_count"`
	Partial bool `json:"incomplete_results"`
	Items   []struct {
		githubVisibility
		Repository         githubVisibility
		User               struct{ Login, Type string } `json:"user"`
		Number             int
		Title, Body, State string
		Draft              bool
		Comments           int
		Repo               string `json:"repository_url"`
		Labels             []struct{ Name string }
		Created            string `json:"created_at"`
		Updated            string `json:"updated_at"`
		Closed             string `json:"closed_at"`
		PR                 struct {
			Merged string `json:"merged_at"`
		} `json:"pull_request"`
	}
}

type github struct {
	limits    *windows
	client    *http.Client
	base      string
	token     string
	anonymous *windows
}

var (
	validLogin = regexp.MustCompile(`^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$`)
	validRepo  = regexp.MustCompile(`^[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+$`)
	errMissing = errors.New("没有找到这个 GitHub 用户，请检查用户名")
	errQuota   = errors.New("GitHub 请求额度暂时用完，请稍后再同步")
	errNetwork = errors.New("暂时无法访问 GitHub，请检查网络后重试")
)

func (g github) get(ctx context.Context, path string, out any) error {
	return g.getPage(ctx, path, out, nil)
}

func (g github) getPage(ctx context.Context, path string, out any, link *string) error {
	if g.pause(path) > time.Now().Unix() {
		return errQuota
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, g.base+path, nil)
	if err != nil {
		return errNetwork
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	if strings.Contains(path, "/stargazers/history?") {
		req.Header.Set("X-GitHub-Api-Version", "2026-03-10")
	}
	req.Header.Set("User-Agent", "Gitumi/1.0")
	if g.token != "" {
		req.Header.Set("Authorization", "Bearer "+g.token)
	}

	res, err := g.client.Do(req)
	if err != nil {
		return errNetwork
	}
	defer res.Body.Close()
	limited := g.recordLimit(path, res)
	switch res.StatusCode {
	case 404:
		return errMissing
	case 403, 429:
		if limited {
			return errQuota
		}
		return errors.New("GitHub 拒绝访问，请检查权限")
	case 401:
		return errors.New("GitHub 令牌无效，请检查 GITUMI_TOKEN")
	case 200:
		if link != nil {
			*link = res.Header.Get("Link")
		}
		if json.NewDecoder(io.LimitReader(res.Body, 32<<20)).Decode(out) == nil {
			return nil
		}
	}
	return errNetwork
}

func (a *app) fetch(ctx context.Context, login string, old snapshot, more bool) (feed, error) {
	if a.lab != nil {
		return a.gitLabFeed(ctx, login, old, more)
	}
	g := a.gh
	f := feed{User: old.User, Items: []pull{}, Documents: map[string]string{}}
	if g.pause("/search/issues") > time.Now().Unix() {
		return f, errQuota
	}
	project := strings.Contains(login, "/")
	fallback := false
	qualifier := "author:"
	if project {
		meta, err := a.projectInfo(ctx, login, old.Project)
		if err != nil {
			return f, err
		}
		f.User = profile{Login: meta.FullName, Name: meta.FullName, Bio: meta.Description}
		f.Project = &meta
		qualifier = "repo:"
	} else {
		// Account metadata and PR search have separate quotas. Never block a
		// known user's search on an optional profile refresh.
		checked, _ := time.Parse(time.RFC3339, old.At)
		last := checked.Unix()
		if err := a.db.QueryRow("SELECT checked FROM profile_times WHERE login=?", login).Scan(&last); err != nil && old.ID > 0 {
			_, _ = a.db.Exec("INSERT OR IGNORE INTO profile_times VALUES(?,?)", login, last)
		}
		if old.ID == 0 || (!more && time.Since(time.Unix(last, 0)) >= 6*time.Hour) {
			var user profile
			if err := g.get(ctx, "/users/"+login, &user); err == nil {
				f.User = user
				_, _ = a.db.Exec("INSERT OR REPLACE INTO profile_times VALUES(?,?)", login, time.Now().Unix())
			} else if err != errQuota {
				return f, err
			} else if old.ID == 0 {
				// A public PR returned for this author confirms the login.
				// Do not assume the account exists on empty results.
				fallback = true
				f.User.Login = login
			}
		}
		if !validLogin.MatchString(f.User.Login) {
			return f, errNetwork
		}
	}
	query := url.QueryEscape(qualifier + f.User.Login + " is:pr is:public")
	n := 1
	if more {
		n = min(10, max(old.Pages, (len(old.Items)+99)/100)+1)
	}
	var p page
	path := fmt.Sprintf("/search/issues?q=%s&sort=created&order=desc&per_page=100&page=%d", query, n)
	if err := g.get(ctx, path, &p); err != nil {
		return f, err
	}
	if p.Partial && old.ID != 0 {
		return f, errors.New("本次结果不完整，正在显示上次同步的数据")
	}
	f.Pages = n
	f.Total = p.Total
	for _, raw := range p.Items {
		repo := strings.TrimPrefix(raw.Repo, "https://api.github.com/repos/")
		key := fmt.Sprintf("%s#%d", repo, raw.Number)
		if !raw.public() || !raw.Repository.public() || raw.Number <= 0 || !validPublicRepo(repo) || (project && !strings.EqualFold(repo, f.User.Login)) {
			continue
		}
		if fallback && !strings.EqualFold(raw.User.Login, login) {
			continue
		}

		// Search reports both merged and rejected pull requests as closed.
		state := raw.State
		if raw.PR.Merged != "" {
			state = "merged"
		}
		labels := []string{}
		for _, label := range raw.Labels {
			labels = append(labels, label.Name)
		}
		body := []rune(raw.Body)
		long := len(body) > 4096
		if long {
			f.Documents[key+"@"+raw.Updated] = raw.Body
			body = append(body[:4096], '…')
		}
		author := ""
		if project {
			author = raw.User.Login
			if !validLogin.MatchString(author) && !validBot(author) {
				author = "ghost"
			}
		}
		f.Items = append(f.Items, pull{Bot: project && (raw.User.Type == "Bot" || validBot(author)), Author: author, Repo: repo, Number: raw.Number, Title: raw.Title, Body: string(body), Long: long, Labels: labels,
			State: state, Draft: raw.Draft, Comments: raw.Comments, Created: raw.Created, Updated: raw.Updated,
			Merged: raw.PR.Merged, Closed: raw.Closed})
	}
	if fallback {
		if len(f.Items) == 0 {
			return f, errQuota
		}
		// Refresh the profile as soon as the core bucket is available.
		_, _ = a.db.Exec("INSERT OR REPLACE INTO profile_times VALUES(?,0)", login)
	}
	next := n*100 < p.Total
	f.mergePage(old, more, next && p.Total >= old.Total)
	f.HasMore = !p.Partial && f.Pages < 10 && f.Pages*100 < f.Total && len(f.Items) < min(1000, f.Total)
	f.Partial = p.Partial || len(f.Items) != f.Total
	sort.SliceStable(f.Items, func(i, j int) bool { return f.Items[i].Updated > f.Items[j].Updated })
	return f, nil
}

// A refresh spends one search request, even after visitors loaded several
// pages. Keep the older tail only when the new first page overlaps it.
func (f *feed) mergePage(old snapshot, more, retainTail bool) {
	id := func(p pull) string { return strings.ToLower(ref(p)) }
	index := make(map[string]int, len(f.Items)+len(old.Items))
	rows := f.Items
	f.Items = make([]pull, 0, len(rows)+len(old.Items))
	add := func(p pull) {
		k := id(p)
		if i, ok := index[k]; ok {
			if p.Updated > f.Items[i].Updated {
				f.Items[i] = p
			}
			return
		}
		index[k] = len(f.Items)
		f.Items = append(f.Items, p)
	}
	if more {
		for _, p := range old.Items {
			add(p)
		}
	}
	for _, p := range rows {
		add(p)
	}
	if !more && retainTail && old.Pages > 1 && len(rows) > 0 && strings.EqualFold(old.User.Login, f.User.Login) {
		cutoff := rows[0].Created
		for _, p := range rows[1:] {
			cutoff = min(cutoff, p.Created)
		}
		overlap := false
		for _, p := range old.Items {
			if _, ok := index[id(p)]; ok {
				overlap = true
				break
			}
		}
		if overlap {
			for _, p := range old.Items {
				if p.Created <= cutoff {
					add(p)
				}
			}
			f.Pages = old.Pages
		}
	}
	if len(f.Items) > 1000 {
		sort.SliceStable(f.Items, func(i, j int) bool { return f.Items[i].Created > f.Items[j].Created })
		f.Items = f.Items[:1000]
	}
}

func (g github) diff(ctx context.Context, p pull) (changes, error) {
	if g.detailRetry() > time.Now().Unix() {
		return changes{}, errQuota
	}
	var data struct {
		changes
		Updated string `json:"updated_at"`
		Base    struct{ Repo githubVisibility }
	}
	path := fmt.Sprintf("/repos/%s/pulls/%d", p.Repo, p.Number)
	if err := g.get(ctx, path, &data); err != nil {
		return changes{}, err
	}

	// A cached search result may predate the current contents of the PR.
	if !data.Base.Repo.public() || data.Updated != p.Updated {
		return changes{}, errors.New("版本已变化")
	}
	// The PR endpoint reports inline comments, not the number of submitted reviews.
	data.ReviewCount = nil
	data.Languages = nil
	return data.changes, nil
}

func client() *http.Client {
	return &http.Client{Timeout: 15 * time.Second}
}
