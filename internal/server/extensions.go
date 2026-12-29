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
	"strconv"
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
	a.syncMu.Lock()
	defer a.syncMu.Unlock()
	snap, err := a.db.read(login, 0)
	at, _ := time.Parse(time.RFC3339, snap.At)
	if err != nil || time.Since(at) > 15*time.Minute {
		f, e := a.fetch(r.Context(), login, snap, false)
		if e == nil && (!f.Partial || len(f.Items) >= len(snap.Items)) {
			if a.db.save(login, f, time.Now()) == nil {
				snap.feed = f
				err = nil
			}
		}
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
	w.Header().Set("Content-Type", "application/rss+xml; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=300")
	_, _ = w.Write([]byte(xml.Header))
	_ = xml.NewEncoder(w).Encode(out)
}

type point struct {
	Day   string `json:"day"`
	Count int    `json:"count"`
	Added *int   `json:"added,omitempty"`
}
type repositoryInfo struct {
	Created  string `json:"created_at,omitempty"`
	FullName string `json:"full_name"`
	Fork     *bool  `json:"fork"`
	Parent   *struct {
		FullName string `json:"full_name"`
	} `json:"parent,omitempty"`
	Count       int    `json:"stargazers_count"`
	Language    string `json:"language"`
	Description string `json:"description"`
	Forks       int    `json:"forks_count"`
	Private     bool   `json:"private"`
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
	var info, langs []byte
	if a.db.QueryRow("SELECT body FROM repo_info WHERE repo=?", repo).Scan(&info) == nil {
		_ = json.Unmarshal(info, &result.Info)
	}
	if a.db.QueryRow("SELECT body FROM repo_languages WHERE repo=?", repo).Scan(&langs) == nil {
		_ = json.Unmarshal(langs, &result.Languages)
	}
	detail := result.Info == nil || result.Info.Fork == nil || (*result.Info.Fork && result.Info.Parent == nil && r.URL.Query().Has("source"))
	if result.Info != nil && result.Info.Created == "" && r.URL.Query().Get("history") == "1" {
		detail = true
	}
	if now.Unix()-result.Checked > 3600 || detail {
		var meta repositoryInfo
		gh := a.gh
		if !matched {
			gh.token = ""
		}
		err := gh.get(r.Context(), "/repos/"+repo, &meta)
		if meta.Private || err == errMissing {
			fail(w, 404, "找不到公开仓库")
			return
		}
		if err == nil && !meta.Private {
			result.Info = &meta
			info, _ = json.Marshal(meta)
			_, _ = a.db.Exec("INSERT OR REPLACE INTO repo_info VALUES(?,?)", repo, info)
			result.Total = meta.Count
			result.Checked = now.Unix()
			_, err = a.db.Exec("INSERT OR REPLACE INTO stars VALUES(?,?,?,?)", repo, now.Format(time.DateOnly), result.Checked, result.Total)
			if err != nil {
				fail(w, 500, "保存 Star 数据失败")
				return
			}
		} else if result.Checked == 0 {
			fail(w, 502, "GitHub 暂时无法提供 Star 数据")
			return
		} else {
			result.Warning = "当前显示缓存数据"
		}
	}
	result.Kind = repositoryKind(login, repo, result.Info)
	if r.URL.Query().Get("history") == "1" || r.URL.Query().Get("sample") == "1" {
		days, e := strconv.Atoi(r.URL.Query().Get("days"))
		if e != nil || days < 0 {
			days = 90
		}
		gh := a.gh
		if !matched {
			gh.token = ""
		}
		if a.starHistory(r.Context(), gh, &result, days, now) {
			reply(w, 200, result)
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
	reply(w, 200, result)
}
