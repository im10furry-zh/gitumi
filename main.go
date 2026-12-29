/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package main

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed all:web/dist LICENSE THIRD_PARTY_NOTICES.txt
var assets embed.FS

type app struct {
	lab          *gitLab
	sources      []sourceConfig
	db           *store
	gh           github
	syncMu       sync.Mutex
	starMu       sync.Mutex
	diffMu       sync.Mutex
	blockedUntil time.Time
	detailIndex  map[string]pull
	indexID      int64
	indexLogin   string
	siteTheme    []byte
	themeFormat  string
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
	w.Header().Set("Cache-Control", "no-store")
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
	id, err := strconv.ParseInt(r.URL.Query().Get("at"), 10, 64)
	if r.URL.Query().Has("at") && (err != nil || id <= 0) {
		fail(w, 400, "快照编号无效")
		return
	}
	data, code, err := a.snapshotFor(r.Context(), login, id, r.URL.Query().Get("refresh") == "1", r.URL.Query().Get("more") == "1")
	if err != nil {
		if err == errQuota {
			until := a.retryTime()
			if a.lab == nil {
				until = max(until, a.gh.pause("/users/"))
			}
			w.Header().Set("Retry-After", strconv.FormatInt(max(1, until-time.Now().Unix()), 10))
			reply(w, 429, map[string]any{"error": err.Error(), "retryAt": until})
			return
		}
		fail(w, code, err.Error())
		return
	}
	reply(w, 200, data)
}

func (a *app) snapshotFor(ctx context.Context, login string, id int64, refresh, more bool) (snapshot, int, error) {
	if id == 0 {
		a.syncMu.Lock()
		defer a.syncMu.Unlock()
	}
	old, err := a.db.read(login, id)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return snapshot{}, 500, errors.New("读取本地数据库失败")
	}
	if id > 0 && err != nil {
		return snapshot{}, 404, errors.New("快照已过期")
	}
	at, _ := time.Parse(time.RFC3339, old.At)
	more = more && a.lab == nil && old.Project != nil && old.Pages < 10 && len(old.Items) < min(1000, old.Total)
	if id > 0 || (err == nil && !more && (!refresh || time.Since(at) < 30*time.Second)) {
		return old, 200, nil
	}

	f, err := a.fetch(ctx, login, old, more)
	if err != nil || (f.Partial && len(f.Items) < len(old.Items) && len(f.Items) < min(f.Total, 1000)) {
		if old.ID != 0 {
			old.Warning = "本次结果不完整，正在显示上次同步的数据"
			if err != nil {
				old.Warning = err.Error()
				if err == errQuota {
					old.RetryAt = a.retryTime()
				}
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

// Only request details for a PR already present in the user's public feed.
func (a *app) diff(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		fail(w, 400, "快照编号无效")
		return
	}
	a.diffMu.Lock()
	defer a.diffMu.Unlock()
	if r.Context().Err() != nil {
		return
	}
	login := r.PathValue("login")
	// Avoid decoding the entire snapshot on every virtual-list mount.
	if id != a.indexID || login != a.indexLogin {
		snap, err := a.db.read(login, id)
		if err != nil {
			fail(w, 404, "快照不存在")
			return
		}
		a.indexID, a.indexLogin = id, login
		a.detailIndex = make(map[string]pull, len(snap.Items))
		for _, p := range snap.Items {
			a.detailIndex[version(p)] = p
		}
	}
	key := r.URL.Query().Get("key")
	p, ok := a.detailIndex[key]
	if !ok {
		fail(w, 404, "未找到对应的 PR")
		return
	}
	var cached []byte
	var c changes
	hit := a.db.QueryRow("SELECT body FROM changes WHERE ref=?", key).Scan(&cached) == nil && json.Unmarshal(cached, &c) == nil
	extras := a.lab == nil && r.URL.Query().Get("preview") == "1"
	if hit && (!extras || (c.ReviewCount != nil && c.Languages != nil)) {
		reply(w, 200, c)
		return
	}
	if time.Now().Before(a.blockedUntil) && !hit {
		w.Header().Set("Retry-After", strconv.FormatInt(max(1, a.blockedUntil.Unix()-time.Now().Unix()), 10))
		fail(w, 429, errQuota.Error())
		return
	}
	if !hit {
		if a.lab != nil {
			c, err = a.lab.diff(r.Context(), p)
			if err != nil && err != errQuota {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		} else {
			c, err = a.gh.diff(r.Context(), p)
		}
		if err == errQuota {
			a.blockedUntil = a.gh.detailRetry()
			if a.lab != nil {
				a.blockedUntil = time.Unix(a.retryTime(), 0)
			}
			w.Header().Set("Retry-After", strconv.FormatInt(max(1, a.blockedUntil.Unix()-time.Now().Unix()), 10))
			fail(w, 429, err.Error())
			return
		}
		if err != nil {
			fail(w, 502, "暂无代码变更明细")
			return
		}
	}
	if extras {
		a.enrich(r.Context(), p, &c)
	}
	body, _ := json.Marshal(c)
	if _, err = a.db.Exec("INSERT OR REPLACE INTO changes VALUES(?,?)", key, body); err != nil {
		fail(w, 500, "写入失败")
		return
	}
	reply(w, 200, c)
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
	reply(w, 200, map[string]string{"body": markdown})
}

func (a *app) avatar(w http.ResponseWriter, r *http.Request) {
	login := r.PathValue("login")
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
		"rss/{login}":       a.rss, "stars/{login}": a.stars,
		"feed/{login}": a.load, "history/{login}": a.history, "diff/{login}/{id}": a.diff, "avatar/{login}": a.avatar,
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
	web, _ := fs.Sub(assets, "web/dist")
	mux.HandleFunc("GET /api/site-theme", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if len(a.siteTheme) == 0 {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", "attachment; filename=theme."+a.themeFormat)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_, _ = w.Write(a.siteTheme)
	})
	mux.HandleFunc("GET /licenses", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		for _, name := range []string{"LICENSE", "THIRD_PARTY_NOTICES.txt"} {
			b, _ := assets.ReadFile(name)
			_, _ = w.Write(b)
			_, _ = io.WriteString(w, "\n\n")
		}
	})
	a.pages(mux, web)
	mux.Handle("GET /assets/", http.FileServer(http.FS(web)))
	return mux
}

func setting(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

// The scratch image has no shell or HTTP client. Check the local database
// through the same HTTP listener without consuming an upstream API request.
func healthcheck(addr string) error {
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	c := http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{}}
	res, err := c.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 204 {
		return fmt.Errorf("unhealthy: %s", res.Status)
	}
	return nil
}

func main() {
	addr := setting("GITUMI_ADDR", "127.0.0.1:8787")
	if len(os.Args) == 2 && os.Args[1] == "healthcheck" {
		if err := healthcheck(addr); err != nil {
			log.Fatal(err)
		}
		return
	}
	db, err := openStore(setting("GITUMI_DB", "gitumi.db"))
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	a := app{db: db, gh: github{client: client(), base: "https://api.github.com", token: os.Getenv("GITUMI_TOKEN"), reserve: new(atomic.Int64), limits: new(windows)}}
	if err := a.readTheme(os.Getenv("GITUMI_THEME")); err != nil {
		log.Fatal(err)
	}
	handler, err := a.mountSources(os.Getenv("GITUMI_SOURCES"))
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second}
	fmt.Println("Open  http://" + srv.Addr)
	log.Fatal(srv.ListenAndServe())
}
