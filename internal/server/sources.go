/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

var (
	errProject = errors.New("找不到公开仓库")
	sourceID   = regexp.MustCompile(`^[a-z][a-z0-9-]{0,30}$`)
	labName    = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,254}$`)
)

type sourceConfig struct {
	ID       string `json:"id" yaml:"id"`
	URL      string `json:"url" yaml:"url"`
	Name     string `json:"name" yaml:"name"`
	Default  string `json:"default,omitempty" yaml:"default"`
	TokenEnv string `json:"-" yaml:"token_env"`
}

func (a *app) prefix() string {
	if a.lab != nil {
		return "/s/" + a.lab.ID
	}
	return ""
}
func (a *app) webBase() string {
	if a.lab != nil {
		return a.lab.URL
	}
	return "https://github.com"
}
func (a *app) requestLabel() string {
	if a.lab != nil {
		return "Merge Requests"
	}
	return "Pull Requests"
}
func validBot(name string) bool {
	return strings.HasSuffix(name, "[bot]") && validLogin.MatchString(strings.TrimSuffix(name, "[bot]"))
}
func (a *app) validProject(s string) bool {
	if a.lab == nil {
		return validPublicRepo(s)
	}
	parts := strings.Split(s, "/")
	if len(parts) < 2 || len(parts) > 21 || len(s) > 1024 {
		return false
	}
	for _, p := range parts {
		if !labName.MatchString(p) {
			return false
		}
	}
	return true
}
func (a *app) validSubject(s string) bool {
	if strings.Contains(s, "/") {
		return a.validProject(s)
	}
	if a.lab != nil {
		return labName.MatchString(s)
	}
	return validLogin.MatchString(s) && !strings.Contains(s, "--")
}
func (a *app) subjectPath(login string) string {
	ns, name, ok := strings.Cut(login, "/")
	if !ok {
		return a.prefix() + "/u/" + login
	}
	return a.prefix() + "/r/" + ns + "/" + url.PathEscape(name)
}
func (a *app) pullLabel(p pull) string {
	sign := "#"
	if a.lab != nil {
		sign = "!"
	}
	return p.Repo + " " + sign + strconv.Itoa(p.Number)
}
func (a *app) pullURL(p pull) string {
	path := "/pull/"
	if a.lab != nil {
		path = "/-/merge_requests/"
	}
	return a.webBase() + "/" + p.Repo + path + strconv.Itoa(p.Number)
}

// Dedicated server instances have independent data stores, locks and request budgets.
// The client only selects a configured ID. It cannot provide an API host or a token.
func (s *Server) mountSources(a *app, path string) (http.Handler, error) {
	if path == "" {
		return a.routes(), nil
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var spec struct {
		GitLab []sourceConfig `yaml:"gitlab"`
	}
	decoder := yaml.NewDecoder(strings.NewReader(string(body)))
	decoder.KnownFields(true)
	if err = decoder.Decode(&spec); err != nil {
		return nil, err
	}
	ids := map[string]bool{}
	for i, src := range spec.GitLab {
		src.URL = strings.TrimRight(src.URL, "/")
		u, e := url.Parse(src.URL)
		if !sourceID.MatchString(src.ID) || ids[src.ID] || e != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && !(u.Scheme == "http" && src.TokenEnv == "")) {
			return nil, fmt.Errorf("invalid GitLab source %q", src.ID)
		}
		ids[src.ID] = true
		if src.Name == "" {
			src.Name = u.Host
		}
		if src.TokenEnv != "" && os.Getenv(src.TokenEnv) == "" {
			return nil, fmt.Errorf("missing GitLab token environment variable for %s", src.ID)
		}
		spec.GitLab[i] = src
	}
	a.sources = spec.GitLab
	a.labs = make(map[string]*app, len(a.sources))
	root := http.NewServeMux()
	for _, src := range a.sources {
		file := setting("GITUMI_DB", "gitumi.db")
		if file != ":memory:" {
			file += "." + src.ID + ".db"
		}
		db, err := s.openStore(file)
		if err != nil {
			return nil, err
		}
		if _, err = db.Exec("CREATE TABLE IF NOT EXISTS instance(origin TEXT PRIMARY KEY)"); err != nil {
			return nil, err
		}
		var old string
		_ = db.QueryRow("SELECT origin FROM instance LIMIT 1").Scan(&old)
		if old != "" && old != src.URL {
			return nil, fmt.Errorf("use a new source id for a different GitLab host: %s", src.ID)
		}
		if _, err = db.Exec("INSERT OR IGNORE INTO instance VALUES(?)", src.URL); err != nil {
			return nil, err
		}
		c := client()
		c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		lab := &gitLab{sourceConfig: src, client: c, token: os.Getenv(src.TokenEnv)}
		sub := &app{lab: lab, gh: github{client: c}, db: db, sources: a.sources, siteTheme: a.siteTheme, themeFormat: a.themeFormat}
		if !sub.validSubject(src.Default) {
			return nil, fmt.Errorf("invalid GitLab default for %s", src.ID)
		}
		a.labs[src.ID] = sub
		root.Handle(sub.prefix()+"/", http.StripPrefix(sub.prefix(), sub.routes()))
	}
	root.Handle("/", a.routes())
	return root, nil
}

// Catalogs, project pages and star charts all cache the same public
// repository metadata. Only the detailed endpoint supplies a fork's parent.
func (a *app) repository(ctx context.Context, g github, name string, wantParent, wantCreated bool) (repositoryInfo, int64, error) {
	release, err := a.requests.acquire(ctx, "project:"+name)
	if err != nil {
		return repositoryInfo{}, 0, err
	}
	defer release()
	var checked int64
	var raw []byte
	var meta repositoryInfo
	if a.db.QueryRow("SELECT body FROM repo_info WHERE repo=?", name).Scan(&raw) == nil && json.Unmarshal(raw, &meta) == nil && validPublicRepo(meta.FullName) && meta.public() {
		_ = a.db.QueryRow("SELECT at FROM stars WHERE repo=? ORDER BY at DESC LIMIT 1", meta.FullName).Scan(&checked)
		needParent := wantParent && meta.Fork != nil && *meta.Fork && meta.Parent == nil
		if time.Since(time.Unix(checked, 0)) < time.Hour && !needParent && (!wantCreated || meta.Created != "") {
			return meta, checked, nil
		}
	}
	var fresh repositoryInfo
	err = g.get(ctx, "/repos/"+name, &fresh)
	if err == errMissing || !fresh.public() {
		return repositoryInfo{}, 0, errProject
	}
	if err != nil {
		return meta, checked, err
	}
	if fresh.FullName == "" {
		fresh.FullName = name
	}
	if !validPublicRepo(fresh.FullName) {
		return repositoryInfo{}, 0, errProject
	}
	if fresh.Parent != nil && (!fresh.Parent.public() || !validPublicRepo(fresh.Parent.FullName)) {
		fresh.Parent = nil
	}
	now := time.Now().UTC()
	a.db.observeProject(fresh, now)
	return fresh, now.Unix(), nil
}

func (a *app) projectInfo(ctx context.Context, name string, prev *repositoryInfo) (repositoryInfo, error) {
	meta, checked, err := a.repository(ctx, a.gh, name, false, false)
	if err == errQuota || err == errNetwork {
		if checked != 0 {
			return meta, nil
		}
		if prev != nil {
			return *prev, nil
		}
	}
	return meta, err
}

// A project visit already fetched an authoritative count. Reuse it for the
// chart and retain a daily observation even if no chart was opened.
func (s *store) observeProject(meta repositoryInfo, at time.Time) {
	body, _ := json.Marshal(meta)
	_, _ = s.Exec("INSERT OR REPLACE INTO repo_info VALUES(?,?)", meta.FullName, body)
	_, _ = s.Exec("INSERT OR REPLACE INTO stars VALUES(?,?,?,?)", meta.FullName, at.Format(time.DateOnly), at.Unix(), meta.Count)
}

func (a *app) readme(w http.ResponseWriter, r *http.Request) {
	login := r.PathValue("login")
	project := login
	if !strings.Contains(login, "/") {
		project += "/" + login
	}
	release, err := a.requests.acquire(r.Context(), "readme:"+project)
	if err != nil {
		return
	}
	defer release()
	var text string
	var stamp int64
	_ = a.db.QueryRow("SELECT checked,body FROM readmes WHERE repo=?", project).Scan(&stamp, &text)
	if time.Since(time.Unix(stamp, 0)) > 6*time.Hour {
		var err error
		var doc string
		if a.lab != nil {
			doc, err = a.labReadme(r.Context(), project)
		} else {
			// README lookup is anonymous even when the operator configured a token.
			gh := a.gh.public()
			var file struct{ Content, Encoding string }
			err = gh.get(r.Context(), "/repos/"+project+"/readme", &file)
			if err == nil && file.Encoding == "base64" {
				var decoded []byte
				decoded, err = base64.StdEncoding.DecodeString(file.Content)
				if len(decoded) <= 1<<20 {
					doc = string(decoded)
				}
			}
		}
		if err == nil || err == errMissing {
			text = doc
			_, _ = a.db.Exec("INSERT OR REPLACE INTO readmes VALUES(?,?,?)", project, time.Now().Unix(), text)
		} else if stamp == 0 {
			if err == errQuota {
				until := a.gh.public().pause("/repos/")
				if a.lab != nil {
					until = a.retryTime()
				}
				limited(w, until)
				return
			}
			reply(w, 200, map[string]string{"error": err.Error()})
			return
		}
	}
	w.Header().Set("Cache-Control", "private, max-age=300")
	reply(w, 200, map[string]string{"repo": project, "body": text})
}
