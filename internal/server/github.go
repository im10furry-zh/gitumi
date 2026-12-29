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
	"strconv"
	"strings"
	"sync/atomic"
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
	Project   *repositoryInfo   `json:"project,omitempty"`
	Documents map[string]string `json:"-"`
	User      profile           `json:"user"`
	Total     int               `json:"total"`
	Partial   bool              `json:"partial"`
	Items     []pull            `json:"items"`
}

type page struct {
	Total   int  `json:"total_count"`
	Partial bool `json:"incomplete_results"`
	Items   []struct {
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
	limits  *windows
	client  *http.Client
	base    string
	token   string
	reserve *atomic.Int64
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
	// Keep enough of the shared core allowance for profiles and repository counts.
	if g.reserve != nil && res.Header.Get("X-RateLimit-Resource") == "core" {
		remaining, parseErr := strconv.Atoi(res.Header.Get("X-RateLimit-Remaining"))
		reset, _ := strconv.ParseInt(res.Header.Get("X-RateLimit-Reset"), 10, 64)
		if parseErr == nil && remaining <= 8 {
			g.reserve.Store(reset)
		}
	}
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
		return a.gitLabFeed(ctx, login)
	}
	g := a.gh
	f := feed{User: old.User, Items: []pull{}, Documents: map[string]string{}}
	project := strings.Contains(login, "/")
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
		if old.ID == 0 || time.Since(time.Unix(last, 0)) >= 6*time.Hour {
			var user profile
			if err := g.get(ctx, "/users/"+login, &user); err == nil {
				f.User = user
				_, _ = a.db.Exec("INSERT OR REPLACE INTO profile_times VALUES(?,?)", login, time.Now().Unix())
			} else if old.ID == 0 || err != errQuota {
				return f, err
			}
		}
		if !validLogin.MatchString(f.User.Login) {
			return f, errNetwork
		}
	}
	query := url.QueryEscape(qualifier + f.User.Login + " is:pr is:public")
	seen := map[string]bool{}
	first, pages := 1, 10
	if project {
		pages = min(10, max(1, old.Pages, (len(old.Items)+99)/100))
		if more && len(old.Items) > 0 {
			// Extend a project on demand using one search request. Deduplicate
			// page boundaries when new pull requests were opened meanwhile.
			first = min(10, pages+1)
			pages = first
			f.Items = append(f.Items, old.Items...)
			for _, p := range old.Items {
				seen[ref(p)] = true
			}
		}
	}
	for n := first; n <= pages; n++ {
		var p page
		path := fmt.Sprintf("/search/issues?q=%s&sort=created&order=desc&per_page=100&page=%d", query, n)
		if err := g.get(ctx, path, &p); err != nil {
			if n == first {
				return f, err
			}
			f.Partial = true
			break
		}
		if project {
			f.Pages = n
		}
		f.Total = p.Total
		f.Partial = f.Partial || p.Partial
		for _, raw := range p.Items {
			repo := strings.TrimPrefix(raw.Repo, "https://api.github.com/repos/")
			key := fmt.Sprintf("%s#%d", repo, raw.Number)
			if raw.Number <= 0 || !validPublicRepo(repo) || seen[key] || (project && !strings.EqualFold(repo, f.User.Login)) {
				continue
			}
			seen[key] = true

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
		if n*100 >= p.Total || len(p.Items) < 100 {
			break
		}
	}
	f.Partial = f.Partial || len(f.Items) != f.Total
	sort.SliceStable(f.Items, func(i, j int) bool { return f.Items[i].Updated > f.Items[j].Updated })
	return f, nil
}

func (g github) diff(ctx context.Context, p pull) (changes, error) {
	if g.reserve != nil && g.reserve.Load() > time.Now().Unix() {
		return changes{}, errQuota
	}
	var data struct {
		changes
		Updated string `json:"updated_at"`
		Base    struct{ Repo struct{ Private bool } }
	}
	path := fmt.Sprintf("/repos/%s/pulls/%d", p.Repo, p.Number)
	if err := g.get(ctx, path, &data); err != nil {
		return changes{}, err
	}

	// A cached search result may predate the current contents of the PR.
	if data.Base.Repo.Private || data.Updated != p.Updated {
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
