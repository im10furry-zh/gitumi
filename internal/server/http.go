/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"gitumi/web"
)

type app struct {
	lab         *gitLab
	labs        map[string]*app
	sources     []sourceConfig
	db          *store
	gh          github
	requests    requests
	indexMu     sync.Mutex
	detailIndex map[string]pull
	indexID     int64
	indexLogin  string
	siteTheme   []byte
	themeFormat string
}

// Read one explicitly configured theme. HTTP requests never choose local paths.
func (a *app) readTheme(path string) error {
	if path == "" {
		return nil
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".yml", ".yaml":
		a.themeFormat = "yaml"
	case ".zip":
		a.themeFormat = "zip"
	default:
		return errors.New("GITUMI_THEME must be a YAML or ZIP theme")
	}
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	limit := int64(256 << 10)
	if a.themeFormat == "zip" {
		limit = 28 << 20
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return err
	}
	if len(data) == 0 || int64(len(data)) > limit {
		return errors.New("empty or oversized theme")
	}
	a.siteTheme = data
	return nil
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if w.Header().Get("Cache-Control") == "" {
		w.Header().Set("Cache-Control", "no-store")
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, status int, msg string) {
	reply(w, status, map[string]string{"error": msg})
}

func (a *app) retryTime() int64 {
	if a.lab != nil {
		return max(time.Now().Unix()+1, a.lab.pauseUntil.Load())
	}
	return a.gh.retryTime()
}

func (a *app) load(w http.ResponseWriter, r *http.Request) {
	login := r.PathValue("login")
	q := r.URL.Query()
	id, err := strconv.ParseInt(q.Get("at"), 10, 64)
	if q.Has("at") && (err != nil || id <= 0) {
		fail(w, 400, "快照编号无效")
		return
	}
	from := 0
	var refreshAfter time.Duration
	if q.Get("more") == "1" {
		from = -1
		if q.Has("from") {
			from, err = strconv.Atoi(q.Get("from"))
			if err != nil || from < 1 || from > 10 {
				fail(w, 400, "分页参数无效")
				return
			}
		}
	} else if q.Get("refresh") == "1" {
		refreshAfter = 30 * time.Second
	}
	data, code, err := a.snapshotFor(r.Context(), login, id, refreshAfter, from)
	if err != nil {
		if err == errQuota {
			until := a.retryTime()
			if a.lab == nil {
				until = max(until, a.gh.pause("/users/"))
			}
			limited(w, until)
			return
		}
		fail(w, code, err.Error())
		return
	}
	reply(w, 200, data)
}

func limited(w http.ResponseWriter, until int64) {
	now := time.Now().Unix()
	until = max(until, now+1)
	w.Header().Set("Retry-After", strconv.FormatInt(until-now, 10))
	reply(w, 429, map[string]any{"error": errQuota.Error(), "retryAt": until})
}

// Refresh and pagination write a single timeline per subject. Never wait for
// an upstream request to read a snapshot that is already usable.
func (a *app) snapshotFor(ctx context.Context, login string, id int64, refreshAfter time.Duration, from int) (snapshot, int, error) {
	// Ordinary reads never queue behind an explicit refresh. Legacy clients
	// without a page cursor capture the current one before waiting.
	if id > 0 || refreshAfter == 0 && from <= 0 {
		cached, err := a.db.read(login, id)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return snapshot{}, 500, errors.New("读取本地数据库失败")
		}
		if id > 0 && err != nil {
			return snapshot{}, 404, errors.New("快照已过期")
		}
		if err == nil && (id > 0 || from == 0 || !cached.HasMore) {
			return cached, 200, nil
		}
		from = cached.Pages
	}
	release, err := a.requests.acquire(ctx, "feed:"+login)
	if err != nil {
		return snapshot{}, http.StatusRequestTimeout, err
	}
	defer release()
	old, err := a.db.read(login, 0)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return snapshot{}, 500, errors.New("读取本地数据库失败")
	}
	if err == nil {
		if from > 0 {
			if !old.HasMore || from != old.Pages {
				return old, 200, nil
			}
		} else {
			at, _ := time.Parse(time.RFC3339, old.At)
			if refreshAfter == 0 || time.Since(at) < refreshAfter {
				return old, 200, nil
			}
		}
	} else {
		from = 0
	}

	f, err := a.fetch(ctx, login, old, from != 0)
	if ctx.Err() != nil {
		return snapshot{}, http.StatusRequestTimeout, ctx.Err()
	}
	if err != nil {
		if old.ID != 0 {
			old.Warning = err.Error()
			if err == errQuota {
				old.RetryAt = a.retryTime()
			}
			return old, 200, nil
		}
		if err == errMissing || err == errProject {
			return snapshot{}, 404, err
		}
		return snapshot{}, 502, err
	}
	if err = a.db.save(login, f, time.Now()); err != nil {
		return snapshot{}, 500, errors.New("写入本地数据库失败")
	}
	snap, err := a.db.read(login, 0)
	if err != nil {
		return snapshot{}, 500, errors.New("读取快照失败")
	}
	return snap, 200, nil
}

func (a *app) history(w http.ResponseWriter, r *http.Request) {
	entries, err := a.db.history(r.PathValue("login"))
	if err != nil {
		fail(w, 500, "读取历史失败")
		return
	}
	reply(w, 200, entries)
}

// The index contains only public PR versions from one snapshot. Keep the
// lock local to index lookup, never across an upstream HTTP request.
func (a *app) lookup(login string, id int64, key string) (pull, bool) {
	a.indexMu.Lock()
	defer a.indexMu.Unlock()
	if id != a.indexID || !strings.EqualFold(login, a.indexLogin) {
		snap, err := a.db.readFeed(login, id)
		if err != nil {
			return pull{}, false
		}
		a.indexID, a.indexLogin = id, login
		a.detailIndex = make(map[string]pull, len(snap.Items))
		for _, p := range snap.Items {
			a.detailIndex[version(p)] = p
		}
	} else {
		// If a snapshot was pruned, its index must no longer authorize lookups.
		var exists int
		if a.db.QueryRow("SELECT 1 FROM snapshots WHERE id=? AND login=?", id, login).Scan(&exists) != nil {
			return pull{}, false
		}
	}
	p, ok := a.detailIndex[key]
	return p, ok
}

func (a *app) diff(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		fail(w, 400, "快照编号无效")
		return
	}
	key := r.URL.Query().Get("key")
	p, ok := a.lookup(r.PathValue("login"), id, key)
	if !ok {
		fail(w, 404, "未找到对应的 PR")
		return
	}
	extras := a.lab == nil && r.URL.Query().Get("preview") == "1"
	c, err := a.changeDetails(r.Context(), p, extras)
	if err == errQuota {
		until := a.gh.detailRetry()
		if a.lab != nil {
			until = a.retryTime()
		}
		limited(w, until)
		return
	}
	if err != nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !extras || c.ReviewCount != nil && c.Languages != nil {
		w.Header().Set("Cache-Control", "private, max-age=3600")
	}
	reply(w, 200, c)
}

func (s *store) cachedChanges(key string) (changes, bool) {
	var c changes
	var raw []byte
	ok := s.QueryRow("SELECT body FROM changes WHERE ref=?", key).Scan(&raw) == nil && json.Unmarshal(raw, &c) == nil
	return c, ok
}

func (a *app) changeDetails(ctx context.Context, p pull, extras bool) (changes, error) {
	key := version(p)
	c, hit := a.db.cachedChanges(key)
	if hit && (!extras || c.ReviewCount != nil && c.Languages != nil) {
		return c, nil
	}
	release, err := a.requests.acquire(ctx, "changes:"+key)
	if err != nil {
		return c, err
	}
	defer release()
	c, hit = a.db.cachedChanges(key)
	if hit && (!extras || c.ReviewCount != nil && c.Languages != nil || !a.extrasAvailable(ctx)) {
		return c, nil
	}
	if !hit {
		if a.lab != nil {
			c, err = a.lab.diff(ctx, p)
		} else {
			c, err = a.gh.diff(ctx, p)
		}
		if err != nil {
			return c, err
		}
	}
	if extras {
		a.enrich(ctx, p, &c)
	}
	body, _ := json.Marshal(c)
	_, err = a.db.Exec("INSERT OR REPLACE INTO changes VALUES(?,?)", key, body)
	return c, err
}

func (a *app) document(w http.ResponseWriter, r *http.Request) {
	var markdown string
	err := a.db.QueryRow(`SELECT d.markdown FROM snapshots s, json_each(s.body,'$.items') i
        JOIN documents d ON d.ref=printf('%s#%d@%s',json_extract(i.value,'$.repo'),
            json_extract(i.value,'$.number'),json_extract(i.value,'$.updated'))
        WHERE s.login=? AND s.id=? AND d.ref=? LIMIT 1`,
		r.PathValue("login"), r.PathValue("id"), r.URL.Query().Get("key")).Scan(&markdown)
	if err != nil {
		fail(w, 404, "未找到对应的 PR")
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=3600")
	reply(w, 200, map[string]string{"body": markdown})
}

func (a *app) avatar(w http.ResponseWriter, r *http.Request) {
	login := r.PathValue("login")
	release, err := a.requests.acquire(r.Context(), "avatar:"+login)
	if err != nil {
		return
	}
	defer release()
	var img []byte
	var format string
	var at int64
	_ = a.db.QueryRow("SELECT fetched,format,image FROM avatars WHERE login=?", login).Scan(&at, &format, &img)
	if time.Since(time.Unix(at, 0)) > 24*time.Hour {
		src := "https://avatars.githubusercontent.com/" + login + "?s=160"
		if a.lab != nil {
			if a.db.QueryRow("SELECT src FROM lab_avatars WHERE login=?", login).Scan(&src) != nil || !a.lab.same(src) {
				w.WriteHeader(204)
				return
			}
		}
		req, _ := http.NewRequestWithContext(r.Context(), "GET", src, nil)
		if res, err := a.gh.client.Do(req); err == nil {
			defer res.Body.Close()
			data, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
			typ := http.DetectContentType(data)
			if err == nil && res.StatusCode == 200 && len(data) < 1<<20 && (typ == "image/png" || typ == "image/jpeg" || typ == "image/webp" || typ == "image/gif") {
				img, format = data, typ
				_, _ = a.db.Exec("INSERT OR REPLACE INTO avatars VALUES(?,?,?,?)", login, time.Now().Unix(), format, img)
			}
		}
	}
	if len(img) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", format)
	w.Header().Set("Cache-Control", "public, max-age=86400")
	_, _ = w.Write(img)
}

func (a *app) routes() http.Handler {
	mux := http.NewServeMux()
	if a.lab == nil {
		a.oauthRoutes(mux)
	}
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if a.db.PingContext(r.Context()) != nil {
			http.Error(w, "database unavailable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	routes := map[string]http.HandlerFunc{
		"readme/{login}":    a.readme,
		"body/{login}/{id}": a.document,
		"repos/{login}":     a.repositories,
		"rss/{login}":       a.rss,
		"stars/{login}":     a.stars,
		"feed/{login}":      a.load,
		"issues/{login}":    a.issues,
		"history/{login}":   a.history,
		"diff/{login}/{id}": a.diff,
		"avatar/{login}":    a.avatar,
	}
	for path, fn := range routes {
		mux.HandleFunc("GET /api/"+path, func(w http.ResponseWriter, r *http.Request) {
			name := r.PathValue("login")
			if !a.validSubject(name) && !(strings.HasPrefix(path, "avatar/") && validBot(name)) {
				fail(w, 400, "请输入用户名或 owner/repo")
				return
			}
			fn(w, r)
		})
	}
	mux.HandleFunc("GET /api/sources", func(w http.ResponseWriter, _ *http.Request) { reply(w, 200, a.sources) })
	files := web.Files()
	mux.HandleFunc("GET /api/site-theme", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if len(a.siteTheme) == 0 {
			w.Header().Set("Cache-Control", "private, max-age=300")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", "attachment; filename=theme."+a.themeFormat)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_, _ = w.Write(a.siteTheme)
	})
	mux.HandleFunc("GET /licenses", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFileFS(w, r, files, "licenses.txt")
	})
	a.pages(mux, files)
	assets, _ := fs.Sub(files, "assets")
	mux.Handle("GET /assets/", http.StripPrefix("/assets/", http.FileServer(http.FS(assets))))
	return mux
}
