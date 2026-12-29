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
	"html"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

type rssItem struct {
	Title string `xml:"title"`
	Link  string `xml:"link"`
	GUID  string `xml:"guid"`
	Date  string `xml:"pubDate"`
	Text  string `xml:"description"`
}

type channel struct {
	XMLName     xml.Name  `xml:"rss"`
	Version     string    `xml:"version,attr"`
	Title       string    `xml:"channel>title"`
	Link        string    `xml:"channel>link"`
	Description string    `xml:"channel>description"`
	Items       []rssItem `xml:"channel>item"`
}

func (a *app) rss(w http.ResponseWriter, r *http.Request) {
	login := r.PathValue("login")
	repo := r.URL.Query().Get("repo")
	if repo != "" && !a.validProject(repo) {
		fail(w, 400, "仓库名称无效")
		return
	}
	if r.URL.Query().Get("type") == "issues" {
		a.issueRSS(w, r, login, repo)
		return
	}
	snap, _, err := a.snapshotFor(r.Context(), login, 0, 15*time.Minute, 0)
	if err == errQuota {
		limited(w, a.retryTime())
		return
	}
	if err != nil {
		fail(w, 502, "暂时无法生成 RSS")
		return
	}
	out := channel{Version: "2.0", Title: snap.User.Login + " · " + a.requestLabel(), Link: a.webBase() + "/" + snap.User.Login, Description: a.requestLabel()}
	if repo != "" {
		out.Title += " · " + repo
	}
	for _, p := range snap.Items {
		if repo != "" && p.Repo != repo {
			continue
		}
		url := a.pullURL(p)
		t, _ := time.Parse(time.RFC3339, p.Updated)
		title := fmt.Sprintf("[%s] %s · %s", p.State, a.pullLabel(p), p.Title)
		if snap.Project != nil && p.Author != "" {
			title += " · @" + p.Author
		}
		out.Items = append(out.Items, rssItem{title, url, url, t.Format(time.RFC1123Z), html.EscapeString(p.Body)})
		if len(out.Items) == 50 {
			break
		}
	}
	writeRSS(w, out, false)
}

func (a *app) issueRSS(w http.ResponseWriter, r *http.Request, login, repo string) {
	page, ok := a.issueData(w, r, issueQuery{subject: login, page: 1})
	if !ok {
		return
	}
	sort.SliceStable(page.Items, func(i, j int) bool { return newer(page.Items[i].Updated, page.Items[j].Updated) })
	title := login + " · Issues"
	if repo != "" {
		title += " · " + repo
	}
	out := channel{Version: "2.0", Title: title, Description: title, Link: a.webBase() + "/" + login}
	for _, item := range page.Items {
		if repo != "" && !strings.EqualFold(item.Repo, repo) {
			continue
		}
		link := a.issueURL(item)
		at, _ := time.Parse(time.RFC3339, item.Updated)
		subject := fmt.Sprintf("[%s] %s #%d · %s · @%s", item.State, item.Repo, item.Number, item.Title, item.Author)
		out.Items = append(out.Items, rssItem{subject, link, link, at.UTC().Format(time.RFC1123Z), html.EscapeString(item.Body)})
		if len(out.Items) == 50 {
			break
		}
	}
	writeRSS(w, out, page.Warning != "")
}

func writeRSS(w http.ResponseWriter, out channel, stale bool) {
	w.Header().Set("Content-Type", "application/rss+xml; charset=utf-8")
	if stale {
		w.Header().Set("Cache-Control", "no-store")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=300")
	}
	_, _ = w.Write([]byte(xml.Header))
	_ = xml.NewEncoder(w).Encode(out)
}

type point struct {
	Day   string `json:"day"`
	Count int    `json:"count"`
	Added *int   `json:"added,omitempty"`
}
type repositoryParent struct {
	FullName string `json:"full_name"`
	githubVisibility
}

type repositoryInfo struct {
	Created     string            `json:"created_at,omitempty"`
	FullName    string            `json:"full_name"`
	Fork        *bool             `json:"fork"`
	Parent      *repositoryParent `json:"parent,omitempty"`
	Count       int               `json:"stargazers_count"`
	Language    string            `json:"language"`
	Description string            `json:"description"`
	Forks       int               `json:"forks_count"`
	githubVisibility
}

type starResult struct {
	Sampled   int              `json:"sampled,omitempty"`
	Repo      string           `json:"repo"`
	Total     int              `json:"total"`
	Checked   int64            `json:"checked"`
	Points    []point          `json:"points"`
	Source    string           `json:"source"`
	More      bool             `json:"more,omitempty"`
	Partial   bool             `json:"partial,omitempty"`
	Observed  int64            `json:"observed,omitempty"`
	Metric    string           `json:"metric,omitempty"`
	Warning   string           `json:"warning,omitempty"`
	Info      *repositoryInfo  `json:"info,omitempty"`
	Languages map[string]int64 `json:"languages,omitempty"`
	Kind      string           `json:"kind"`
}

func (result *starResult) send(w http.ResponseWriter) {
	if !result.More && !result.Partial && result.Warning == "" {
		w.Header().Set("Cache-Control", "private, max-age=120")
	}
	reply(w, 200, result)
}

func (a *app) stars(w http.ResponseWriter, r *http.Request) {
	if a.lab != nil {
		a.labStars(w, r)
		return
	}
	repo := r.URL.Query().Get("repo")
	if !validPublicRepo(repo) {
		fail(w, 400, "仓库名称无效")
		return
	}
	login := r.PathValue("login")
	matched := a.db.knownRepo(login, repo)
	if !matched && r.URL.Query().Get("public") != "1" {
		fail(w, 404, "仓库不在贡献记录中")
		return
	}
	now := time.Now().UTC()
	result := starResult{Repo: repo, Points: []point{}}
	_ = a.db.QueryRow("SELECT at,count FROM stars WHERE repo=? ORDER BY at DESC LIMIT 1", repo).Scan(&result.Checked, &result.Total)
	gh := a.gh
	if !matched {
		gh = a.gh.public()
	}
	history := r.URL.Query().Get("history") == "1" || r.URL.Query().Get("sample") == "1"
	info, checked, err := a.repository(r.Context(), gh, repo, r.URL.Query().Has("source"), history)
	if err == errProject {
		fail(w, 404, err.Error())
		return
	}
	if err != nil && checked == 0 && result.Checked == 0 {
		if err == errQuota {
			limited(w, gh.pause("/repos/"))
			return
		}
		fail(w, 502, "GitHub 暂时无法提供 Star 数据")
		return
	}
	if checked != 0 {
		result.Info = &info
		result.Checked, result.Total = checked, info.Count
	}
	if err != nil {
		result.Warning = "当前显示缓存数据"
	}
	var langs []byte
	if a.db.QueryRow("SELECT body FROM repo_languages WHERE repo=?", repo).Scan(&langs) == nil {
		_ = json.Unmarshal(langs, &result.Languages)
	}
	result.Kind = repositoryKind(login, repo, result.Info)
	if history {
		days, e := strconv.Atoi(r.URL.Query().Get("days"))
		if e != nil || days < 0 || days > 36500 {
			days = 90
		}
		if a.starHistory(r.Context(), gh, &result, days, now) {
			result.send(w)
			return
		}
		result.Warning = "历史接口暂不可用，显示本地记录"
	}
	result.Source = "local"
	rows, err := a.db.Query("SELECT day,count FROM stars WHERE repo=? ORDER BY day", repo)
	if err != nil {
		fail(w, 500, "读取记录失败")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var x point
		if rows.Scan(&x.Day, &x.Count) == nil {
			result.Points = append(result.Points, x)
		}
	}
	result.send(w)
}
