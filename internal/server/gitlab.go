/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

type gitLab struct {
	sourceConfig
	client     *http.Client
	token      string
	pauseUntil atomic.Int64
}
type labActor struct {
	Bot                 bool `json:"bot"`
	Private             bool `json:"private_profile"`
	ID                  int
	Username, Name, Bio string
	Avatar              string `json:"avatar_url"`
}
type labProject struct {
	MergeAccess                   string `json:"merge_requests_access_level"`
	RepoAccess                    string `json:"repository_access_level"`
	ID                            int
	Name, Description, Visibility string
	Path                          string      `json:"path_with_namespace"`
	Parent                        *labProject `json:"forked_from_project"`
	Stars                         int         `json:"star_count"`
	Forks                         int         `json:"forks_count"`
	Avatar                        string      `json:"avatar_url"`
	Created                       string      `json:"created_at"`
	README                        string      `json:"readme_url"`
}
type mergeRequest struct {
	IID                       int
	Title, Description, State string
	Draft, Confidential       bool
	Author                    labActor
	Labels                    []string
	Target                    int    `json:"target_project_id"`
	Project                   int    `json:"project_id"`
	Comments                  int    `json:"user_notes_count"`
	Created                   string `json:"created_at"`
	Updated                   string `json:"updated_at"`
	Merged                    string `json:"merged_at"`
	Closed                    string `json:"closed_at"`
}

func (l *gitLab) same(raw string) bool {
	src, err := url.Parse(raw)
	base, _ := url.Parse(l.URL)
	return err == nil && src.User == nil && src.Scheme == base.Scheme && src.Host == base.Host && strings.HasPrefix(src.Path, base.Path+"/")
}

func (l *gitLab) get(ctx context.Context, path string, out any) (http.Header, error) {
	return l.request(ctx, "/api/v4"+path, nil, out)
}
func (l *gitLab) request(ctx context.Context, path string, query []byte, out any) (http.Header, error) {
	if l.pauseUntil.Load() > time.Now().Unix() {
		return nil, errQuota
	}
	method := http.MethodGet
	var body io.Reader
	if len(query) > 0 {
		method = http.MethodPost
		body = bytes.NewReader(query)
	}
	r, err := http.NewRequestWithContext(ctx, method, l.URL+path, body)
	if err != nil {
		return nil, errNetwork
	}
	r.Header.Set("Accept", "application/json")
	if len(query) > 0 {
		r.Header.Set("Content-Type", "application/json")
		if l.token != "" {
			r.Header.Set("Authorization", "Bearer "+l.token)
		}
	} else if l.token != "" {
		r.Header.Set("PRIVATE-TOKEN", l.token)
	}
	res, err := l.client.Do(r)
	if err != nil {
		return nil, errNetwork
	}
	defer res.Body.Close()
	if res.StatusCode == 429 {
		seconds, _ := strconv.ParseInt(res.Header.Get("Retry-After"), 10, 64)
		if seconds <= 0 {
			seconds = 60
		}
		l.pauseUntil.Store(time.Now().Unix() + seconds)
		return nil, errQuota
	}
	if res.StatusCode == 401 || res.StatusCode == 403 {
		return nil, errors.New("GitLab 拒绝访问，请检查只读权限")
	}
	if res.StatusCode == 404 {
		return nil, errMissing
	}
	if res.StatusCode != 200 {
		return nil, errNetwork
	}
	if dst, ok := out.(*string); ok {
		b, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
		*dst = string(b)
		return res.Header, err
	}
	if json.NewDecoder(io.LimitReader(res.Body, 32<<20)).Decode(out) != nil {
		return nil, errNetwork
	}
	return res.Header, nil
}

func (a *app) rememberAvatar(name, src string) {
	if name != "" && a.lab.same(src) {
		_, _ = a.db.Exec("INSERT OR REPLACE INTO lab_avatars VALUES(?,?)", name, src)
	}
}
func (a *app) labUser(ctx context.Context, login string) (labActor, error) {
	var users []labActor
	_, err := a.lab.get(ctx, "/users?username="+url.QueryEscape(login), &users)
	if err != nil {
		return labActor{}, err
	}
	for _, u := range users {
		if strings.EqualFold(u.Username, login) && u.ID > 0 {
			if u.Private {
				u.Bio = ""
				u.Avatar = ""
			}
			a.rememberAvatar(u.Username, u.Avatar)
			return u, nil
		}
	}
	return labActor{}, errMissing
}

func (a *app) labInfo(ctx context.Context, project string) (labProject, error) {
	var p labProject
	_, err := a.lab.get(ctx, "/projects/"+url.PathEscape(project), &p)
	if err != nil {
		return p, err
	}
	if p.Visibility != "public" || !a.validProject(p.Path) || p.ID <= 0 {
		return labProject{}, errProject
	}
	a.rememberAvatar(p.Path, p.Avatar)
	return p, nil
}
func (p labProject) meta() repositoryInfo {
	fork := p.Parent != nil
	m := repositoryInfo{FullName: p.Path, Count: p.Stars, Forks: p.Forks, Description: p.Description, Created: p.Created, Fork: &fork}
	if p.Parent != nil && p.Parent.Visibility == "public" {
		m.Parent = &struct {
			FullName string `json:"full_name"`
		}{p.Parent.Path}
	}
	return m
}
func hasNext(h http.Header, count int) bool {
	return h.Get("X-Next-Page") != "" || strings.Contains(h.Get("Link"), `rel="next"`) || (h.Get("X-Total-Pages") == "" && h.Get("Link") == "" && count == 100)
}

func (a *app) gitLabFeed(ctx context.Context, login string) (feed, error) {
	f := feed{Items: []pull{}, Documents: map[string]string{}}
	projects := map[int]labProject{}
	var actor labActor
	query := "scope=all&state=all&order_by=created_at&sort=desc&per_page=100"
	path := "/merge_requests?"
	if a.validProject(login) {
		p, err := a.labInfo(ctx, login)
		if err == errMissing {
			return f, errProject
		}
		if err != nil {
			return f, err
		}
		if p.MergeAccess == "private" {
			return f, errProject
		}
		projects[p.ID] = p
		meta := p.meta()
		a.db.observeProject(meta, time.Now().UTC())
		f.Project = &meta
		f.User = profile{Login: p.Path, Name: p.Name, Bio: p.Description}
		path = fmt.Sprintf("/projects/%d/merge_requests?", p.ID)
	} else {
		u, err := a.labUser(ctx, login)
		if err != nil {
			return f, err
		}
		actor = u
		f.User = profile{Login: u.Username, Name: u.Name, Bio: u.Bio}
		query += "&author_id=" + strconv.Itoa(u.ID)
	}
	seen := map[string]bool{}
	for n := 1; n <= 10; n++ {
		var rows []mergeRequest
		headers, err := a.lab.get(ctx, path+query+"&page="+strconv.Itoa(n), &rows)
		if err != nil {
			if n == 1 {
				return f, err
			}
			f.Partial = true
			break
		}
		for _, raw := range rows {
			if raw.Confidential || raw.IID <= 0 || raw.Created == "" || raw.Updated == "" {
				continue
			}
			if actor.ID > 0 && raw.Author.ID != actor.ID {
				continue
			}
			id := raw.Target
			if id <= 0 {
				id = raw.Project
			}
			if id <= 0 {
				continue
			}
			project, ok := projects[id]
			if !ok {
				if f.Project != nil {
					continue
				}
				project, err = a.labInfo(ctx, strconv.Itoa(id))
				if err != nil && !errors.Is(err, errMissing) && !errors.Is(err, errProject) {
					return f, err
				}
				projects[id] = project
			}
			if project.ID != id || project.Visibility != "public" || project.MergeAccess == "private" {
				continue
			}
			if !labName.MatchString(raw.Author.Username) {
				continue
			}
			a.rememberAvatar(raw.Author.Username, raw.Author.Avatar)
			state := "open"
			if raw.State == "merged" || raw.Merged != "" {
				state = "merged"
			} else if raw.State == "closed" {
				state = "closed"
			}
			if raw.Labels == nil {
				raw.Labels = []string{}
			}
			p := pull{Bot: raw.Author.Bot, Repo: project.Path, Author: raw.Author.Username, Number: raw.IID, Title: raw.Title, State: state, Draft: raw.Draft, Body: raw.Description, Comments: raw.Comments, Labels: raw.Labels, Created: raw.Created, Updated: raw.Updated, Merged: raw.Merged, Closed: raw.Closed}
			if seen[ref(p)] {
				continue
			}
			seen[ref(p)] = true
			if body := []rune(p.Body); len(body) > 4096 {
				f.Documents[version(p)] = p.Body
				p.Body = string(body[:4096]) + "…"
				p.Long = true
			}
			f.Items = append(f.Items, p)
		}
		if !hasNext(headers, len(rows)) {
			break
		}
		if n == 10 {
			f.Partial = true
		}
	}
	f.Total = len(f.Items)
	sort.SliceStable(f.Items, func(i, j int) bool { return f.Items[i].Updated > f.Items[j].Updated })
	return f, nil
}

func (a *app) labReadme(ctx context.Context, repo string) (string, error) {
	p, err := a.labInfo(ctx, repo)
	if err == errProject {
		return "", errMissing
	}
	if err != nil {
		return "", err
	}
	if p.RepoAccess == "private" || p.RepoAccess == "disabled" {
		return "", errMissing
	}
	var text string
	path := "README.md"
	if u, e := url.Parse(p.README); e == nil && p.README != "" {
		name := u.Path[strings.LastIndex(u.Path, "/")+1:]
		if strings.HasPrefix(strings.ToLower(name), "readme") && labName.MatchString(name) {
			path = name
		}
	}
	_, err = a.lab.get(ctx, fmt.Sprintf("/projects/%d/repository/files/%s/raw?ref=HEAD", p.ID, url.PathEscape(path)), &text)
	return text, err
}
func (a *app) labRepositories(w http.ResponseWriter, r *http.Request) {
	login := r.PathValue("login")
	var raw []byte
	var c catalog
	if a.db.QueryRow("SELECT body FROM catalogs WHERE login=?", login).Scan(&raw) == nil && json.Unmarshal(raw, &c) == nil && time.Now().Unix()-c.Checked < 3600 {
		reply(w, 200, c)
		return
	}
	u, e := a.labUser(r.Context(), login)
	if e != nil {
		fail(w, 502, e.Error())
		return
	}
	c = catalog{Repos: []repositoryInfo{}, Checked: time.Now().Unix()}
	for n := 1; n <= 10; n++ {
		var projects []labProject
		h, err := a.lab.get(r.Context(), fmt.Sprintf("/users/%d/projects?visibility=public&per_page=100&page=%d", u.ID, n), &projects)
		if err != nil {
			fail(w, 502, err.Error())
			return
		}
		for _, p := range projects {
			if p.Visibility != "public" || !a.validProject(p.Path) || !strings.EqualFold(strings.Split(p.Path, "/")[0], login) {
				continue
			}
			c.Repos = append(c.Repos, p.meta())
		}
		if !hasNext(h, len(projects)) {
			break
		}
		c.Partial = n == 10
	}
	sort.SliceStable(c.Repos, func(i, j int) bool { return c.Repos[i].Count > c.Repos[j].Count })
	if a.db.saveCatalog(login, c) != nil {
		fail(w, 500, "写入本地数据库失败")
		return
	}
	reply(w, 200, c)
}

func (a *app) labStars(w http.ResponseWriter, r *http.Request) {
	repo := r.URL.Query().Get("repo")
	if !a.validProject(repo) {
		fail(w, 400, "仓库名称无效")
		return
	}
	result := starResult{Repo: repo, Source: "local", Points: []point{}}
	var raw []byte
	_ = a.db.QueryRow("SELECT at,count FROM stars WHERE repo=? ORDER BY at DESC LIMIT 1", repo).Scan(&result.Checked, &result.Total)
	if a.db.QueryRow("SELECT body FROM repo_info WHERE repo=?", repo).Scan(&raw) == nil {
		_ = json.Unmarshal(raw, &result.Info)
	}
	if result.Info == nil || time.Now().Unix()-result.Checked > 3600 {
		project, err := a.labInfo(r.Context(), repo)
		if err != nil {
			if err == errProject || err == errMissing {
				fail(w, 404, "找不到公开仓库")
			} else {
				fail(w, 502, err.Error())
			}
			return
		}
		now := time.Now().UTC()
		info := project.meta()
		result.Total, result.Info, result.Checked = info.Count, &info, now.Unix()
		raw, _ = json.Marshal(info)
		_, _ = a.db.Exec("INSERT OR REPLACE INTO repo_info VALUES(?,?)", repo, raw)
		_, _ = a.db.Exec("INSERT OR REPLACE INTO stars VALUES(?,?,?,?)", repo, now.Format(time.DateOnly), result.Checked, result.Total)
	}
	result.Kind = repositoryKind(r.PathValue("login"), repo, result.Info)
	if r.URL.Query().Get("history") == "1" {
		days, e := strconv.Atoi(r.URL.Query().Get("days"))
		if e != nil || days < 0 || days > 36500 {
			days = 90
		}
		if a.retainedHistory(r.Context(), &result, days, time.Now().UTC()) {
			reply(w, 200, result)
			return
		}
	}
	rows, err := a.db.Query("SELECT day,count FROM stars WHERE repo=? ORDER BY day", repo)
	if err != nil {
		fail(w, 500, "读取记录失败")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var p point
		if rows.Scan(&p.Day, &p.Count) == nil {
			result.Points = append(result.Points, p)
		}
	}
	reply(w, 200, result)
}
