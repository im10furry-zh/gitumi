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
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"
)

// Ownership and fork status are independent. Never attribute a PR target's
// stars to its contributor, even if they have a fork with the same short name.
func repositoryKind(login, name string, info *repositoryInfo) string {
	if info != nil && validPublicRepo(info.FullName) {
		name = info.FullName
	}
	if strings.EqualFold(name, login) {
		if info != nil && info.Fork != nil && *info.Fork {
			return "fork"
		}
		return "project"
	}
	owner, _, _ := strings.Cut(name, "/")
	if !strings.EqualFold(owner, login) {
		return "external"
	}
	if info == nil || info.Fork == nil {
		return "unknown"
	}
	if *info.Fork {
		return "fork"
	}
	return "original"
}

type catalog struct {
	Repos   []repositoryInfo `json:"repos"`
	Checked int64            `json:"checked"`
	Partial bool             `json:"partial"`
	Warning string           `json:"warning,omitempty"`
}

func (s *store) knownRepo(login, repo string) bool {
	var match int
	err := s.QueryRow(`SELECT 1 FROM catalogs,json_each(catalogs.body,'$.repos') AS item
        WHERE login=? AND json_extract(item.value,'$.full_name')=? COLLATE NOCASE LIMIT 1`, login, repo).Scan(&match)
	if err == nil {
		return true
	}
	return s.QueryRow(`SELECT 1 FROM snapshots,json_each(snapshots.body,'$.items') AS item
        WHERE snapshots.id=(SELECT MAX(id) FROM snapshots WHERE login=?) AND json_extract(item.value,'$.repo')=? COLLATE NOCASE LIMIT 1`, login, repo).Scan(&match) == nil
}

func (g github) owned(ctx context.Context, login string) (catalog, error) {
	result := catalog{Repos: []repositoryInfo{}, Checked: time.Now().Unix()}
	known := map[string]bool{}
	for n := 1; n <= 10; n++ {
		var rows []repositoryInfo
		var links string
		path := fmt.Sprintf("/users/%s/repos?type=owner&per_page=100&sort=updated&page=%d", login, n)
		if err := g.getPage(ctx, path, &rows, &links); err != nil {
			if n == 1 {
				return result, err
			}
			result.Partial = true
			break
		}
		for _, r := range rows {
			key := strings.ToLower(r.FullName)
			if !r.public() || !validPublicRepo(r.FullName) || known[key] || repositoryKind(login, r.FullName, &r) == "external" {
				continue
			}
			if r.Parent != nil && (!r.Parent.public() || !validPublicRepo(r.Parent.FullName)) {
				r.Parent = nil
			}
			known[key] = true
			result.Repos = append(result.Repos, r)
		}
		if !strings.Contains(links, `rel="next"`) {
			break
		}
		if n == 10 {
			result.Partial = true
		}
	}
	sort.SliceStable(result.Repos, func(i, j int) bool { return result.Repos[i].Count > result.Repos[j].Count })
	return result, nil
}

func (s *store) saveCatalog(login string, c catalog) error {
	tx, err := s.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	data, _ := json.Marshal(c)
	if _, err = tx.Exec("INSERT OR REPLACE INTO catalogs VALUES(?,?,?)", login, c.Checked, data); err != nil {
		return err
	}
	day := time.Unix(c.Checked, 0).UTC().Format(time.DateOnly)
	for _, r := range c.Repos {
		b, _ := json.Marshal(r)
		if _, err = tx.Exec("INSERT OR REPLACE INTO repo_info VALUES(?,?)", r.FullName, b); err != nil {
			return err
		}
		if _, err = tx.Exec("INSERT OR REPLACE INTO stars VALUES(?,?,?,?)", r.FullName, day, c.Checked, r.Count); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (a *app) repositories(w http.ResponseWriter, r *http.Request) {
	login := r.PathValue("login")
	if strings.Contains(login, "/") {
		fail(w, 400, "请输入用户名或 owner/repo")
		return
	}
	release, err := a.requests.acquire(r.Context(), "catalog:"+login)
	if err != nil {
		return
	}
	defer release()

	var old catalog
	var raw []byte
	cached := a.db.QueryRow("SELECT body FROM catalogs WHERE login=?", login).Scan(&raw) == nil && json.Unmarshal(raw, &old) == nil
	if cached && time.Now().Unix()-old.Checked < 3600 {
		w.Header().Set("Cache-Control", "private, max-age=300")
		reply(w, 200, old)
		return
	}
	var current catalog
	if a.lab != nil {
		current, err = a.labOwned(r.Context(), login)
	} else {
		current, err = a.gh.owned(r.Context(), login)
	}
	if cached && (err == errQuota || err == errNetwork || (current.Partial && len(current.Repos) < len(old.Repos))) {
		old.Warning = "当前显示缓存数据"
		reply(w, 200, old)
		return
	}
	if err == errQuota {
		until := a.gh.pause("/users/")
		if a.lab != nil {
			until = a.retryTime()
		}
		limited(w, until)
		return
	}
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	if a.db.saveCatalog(login, current) != nil {
		fail(w, 500, "写入本地数据库失败")
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=300")
	reply(w, 200, current)
}
