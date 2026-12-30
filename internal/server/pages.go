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
	"fmt"
	"html/template"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"
)

type pageLink struct{ URL, Text, Date string }
type webPage struct {
	Platform, Short, Origin, Heading                                      string
	Text                                                                  pageText
	Login, Title, Description, Canonical, Image, Home, RSS, Main, Profile string
	Links                                                                 []pageLink
	Schema                                                                map[string]any
	Initial                                                               *snapshot
	InitialIssue                                                          *issue
	RetryAt                                                               int64
	NoIndex                                                               bool
}

var seoHead = template.Must(template.New("head").Parse(`<title>{{.Title}}</title>
{{if .NoIndex}}<meta name="robots" content="noindex,follow">{{else}}<link rel="canonical" href="{{.Canonical}}">
<meta property="og:url" content="{{.Canonical}}">{{end}}
{{if .RSS}}<link rel="alternate" type="application/rss+xml" href="{{.RSS}}" title="{{.Login}} · {{.Platform}} {{.Short}}">{{end}}
<meta property="og:site_name" content="Gitumi">
{{if .Description}}<meta name="description" content="{{.Description}}">
<meta property="og:locale" content="{{.Text.Locale}}">
<meta property="og:type" content="website">
<meta property="og:title" content="{{.Title}}">
<meta property="og:description" content="{{.Description}}">
<meta property="og:image" content="{{.Image}}">
<meta property="og:image:alt" content="{{.Login}}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="{{.Title}}">
<meta name="twitter:description" content="{{.Description}}">
<meta name="twitter:image" content="{{.Image}}">
<meta name="twitter:image:alt" content="{{.Login}}">{{end}}
{{if .Schema}}<script type="application/ld+json" id="structured-data">{{.Schema}}</script>{{end}}`))

var seoBody = template.Must(template.New("body").Parse(`<div id="root"><div class="app"><main class="wrap server-page">
<h1>{{.Heading}}</h1>
{{if .Description}}<p>{{.Description}}</p>{{end}}
<nav><a href="{{.Home}}">{{.Text.Feed}}</a><a href="{{.Home}}/issues">Issues</a><a href="{{.Home}}/stats">{{.Text.Stats}}</a><a href="{{.Home}}/stars">{{.Text.Stars}}</a><a href="{{.Home}}/timeline">{{.Text.Timeline}}</a></nav>
{{if .Main}}<pre>{{.Main}}</pre>{{end}}
<ul>{{range .Links}}<li>{{if .Date}}<time datetime="{{.Date}}">{{.Date}}</time>{{end}}<a href="{{.URL}}">{{.Text}}</a></li>{{end}}</ul>
<a href="{{.Profile}}">{{.Text.Profile}}</a>{{if .RSS}}<a href="{{.RSS}}">RSS</a>{{end}}
</main></div></div>{{if .Initial}}<script type="application/json" id="initial-feed">{{.Initial}}</script>{{end}}
{{if .InitialIssue}}<script type="application/json" id="initial-issue">{{.InitialIssue}}</script>{{end}}`))

func originFor(r *http.Request) string {
	u, err := url.Parse(os.Getenv("GITUMI_PUBLIC_URL"))
	if err == nil && u.User == nil && u.Hostname() != "" && (u.Scheme == "http" || u.Scheme == "https") &&
		(u.Path == "" || u.Path == "/") && u.RawQuery == "" && u.Fragment == "" {
		return u.Scheme + "://" + u.Host
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return (&url.URL{Scheme: scheme, Host: r.Host}).String()
}

func (a *app) detailPath(login, section, repo string, number int) string {
	path := a.subjectPath(login) + "/" + section + "/"
	if !a.validProject(login) {
		owner, project, _ := strings.Cut(repo, "/")
		path += owner + "/" + url.PathEscape(project) + "/"
	}
	return path + strconv.Itoa(number)
}

func (a *app) detailReference(r *http.Request, login string) (string, int, bool) {
	raw := r.PathValue("number")
	number, err := strconv.ParseUint(raw, 10, 31)
	if err != nil || number == 0 || raw != strconv.Itoa(int(number)) {
		return "", 0, false
	}
	if a.validProject(login) {
		return login, int(number), true
	}
	owner := r.PathValue("owner")
	repo := owner + "/" + r.PathValue("repo")
	return repo, int(number), !strings.Contains(owner, "/") && a.validProject(repo)
}

func (p webPage) unavailable(code int) (webPage, int) {
	p.Heading = p.Login + " · " + strconv.Itoa(code)
	p.Title = p.Heading + " · " + siteName
	p.NoIndex = true
	p.Description = ""
	p.Schema, p.Initial, p.InitialIssue = nil, nil, nil
	return p, code
}

func (a *app) buildPage(r *http.Request, login, section string, data snapshot) (webPage, int) {
	text := metadataText(r.Header.Get("Accept-Language"))
	origin := originFor(r)
	if data.User.Login != "" && strings.EqualFold(login, data.User.Login) {
		login = data.User.Login
	}
	home := a.subjectPath(login)
	avatar := login
	project := a.validProject(login)
	if project && a.lab == nil {
		avatar, _, _ = strings.Cut(login, "/")
	}
	platform, short := "GitHub", "PR"
	if a.lab != nil {
		platform, short = "GitLab", "MR"
		text.Feed = strings.ReplaceAll(text.Feed, "PR", "MR")
		text.Profile = strings.ReplaceAll(text.Profile, "GitHub", "GitLab")
	}
	if project {
		text.Profile = platform + " · " + login
	}
	page := webPage{
		Login: login, Heading: login, Origin: origin, Platform: platform, Short: short, Text: text,
		Profile: a.webBase() + "/" + login, Home: home, Canonical: origin + home,
		Image: origin + a.prefix() + "/api/avatar/" + url.PathEscape(avatar),
		RSS:   origin + a.prefix() + "/api/rss/" + url.PathEscape(login),
	}
	if section != "" {
		page.Canonical += "/" + section
	}

	// Avoid a second browser request for typical profiles without embedding
	// the bodies of hundreds of PRs in large pages.
	if data.ID > 0 && len(data.Items) <= 100 {
		if b, _ := json.Marshal(data); len(b) < 384<<10 {
			page.Initial = &data
		}
	}
	if section == "issues" {
		return a.issuePage(r, page, data)
	}
	if data.ID == 0 {
		return page.unavailable(http.StatusNotFound)
	}
	if section == "pr" {
		repo, number, valid := a.detailReference(r, login)
		if valid {
			for _, p := range data.Items {
				if p.Number != number || !strings.EqualFold(p.Repo, repo) {
					continue
				}
				author := p.Author
				if author == "" {
					author = login
				}
				body := p.Body
				if p.Long {
					_ = a.db.QueryRow("SELECT markdown FROM documents WHERE ref=?", version(p)).Scan(&body)
				}
				page.detail(pageDetail{
					label: a.pullLabel(p), title: p.Title, body: body,
					author: author, authorURL: a.webBase() + "/" + author,
					source: a.pullURL(p), path: a.detailPath(login, "pr", p.Repo, p.Number),
					created: p.Created, updated: p.Updated,
				})
				return page, http.StatusOK
			}
		}
		return page.unavailable(http.StatusNotFound)
	}

	var entity map[string]any
	kind := "CollectionPage"
	merged, opened := 0, 0
	for _, p := range data.Items {
		if p.State == "merged" {
			merged++
		}
		if p.State == "open" {
			opened++
		}
	}
	page.Description = page.feedDescription(data, section, opened, merged)
	switch section {
	case "stats":
		page.Heading += " · " + text.Stats
		counts := map[string]int{}
		for _, p := range data.Items {
			name := p.Repo
			if project {
				name = p.Author
			}
			if name != "" {
				counts[name]++
			}
		}
		page.ranking(a.webBase(), counts, short)
	case "stars":
		page.Heading += " · " + text.Stars
		page.Description = login + " · " + platform + " · " + text.Stars
		counts := map[string]int{}
		if data.Project != nil {
			counts[login] = data.Project.Count
			page.Description += fmt.Sprintf(" · %d Stars", data.Project.Count)
		} else {
			var raw []byte
			var owned catalog
			if a.db.QueryRow("SELECT body FROM catalogs WHERE login=?", login).Scan(&raw) == nil && json.Unmarshal(raw, &owned) == nil {
				for _, repo := range owned.Repos {
					if repo.public() && a.validProject(repo.FullName) {
						counts[repo.FullName] = repo.Count
					}
				}
			}
		}
		page.ranking(a.webBase(), counts, "Stars")
		if len(page.Links) == 0 {
			page.Links = append(page.Links, pageLink{page.Profile, login, ""})
		}
	case "timeline", "":
		if section == "timeline" {
			page.Heading += " · " + text.Timeline
		} else if data.Project != nil {
			entity = map[string]any{"@type": "SoftwareSourceCode", "name": login, "codeRepository": page.Profile, "url": page.Profile, "image": page.Image, "description": shorten(excerpt(data.Project.Description), 160)}
			page.Links = append(page.Links, pageLink{page.Profile + "#readme", "README", ""})
		} else {
			kind = "ProfilePage"
			entity = map[string]any{"@type": "Person", "name": login, "url": page.Profile, "image": page.Image}
		}
		for _, p := range data.Items {
			label := a.pullLabel(p) + " · " + p.Title
			path := a.detailPath(login, "pr", p.Repo, p.Number)
			page.Links = append(page.Links, pageLink{path, label, p.Created})
			if section == "timeline" && (p.Merged != "" || p.Closed != "") {
				event, at := text.Closed, p.Closed
				if p.Merged != "" {
					event, at = text.Merged, p.Merged
				}
				page.Links = append(page.Links, pageLink{path, event + " · " + label, at})
			}
			if section == "" && len(page.Links) >= 50 {
				break
			}
		}
		if section == "timeline" {
			sort.SliceStable(page.Links, func(i, j int) bool { return page.Links[i].Date > page.Links[j].Date })
			if len(page.Links) > 50 {
				page.Links = page.Links[:50]
			}
		}
	default:
		return page.unavailable(http.StatusNotFound)
	}
	page.metadata(kind, entity)
	return page, http.StatusOK
}

func (p *webPage) ranking(base string, counts map[string]int, suffix string) {
	names := make([]string, 0, len(counts))
	for name := range counts {
		names = append(names, name)
	}
	sort.Slice(names, func(i, j int) bool {
		a, b := names[i], names[j]
		if counts[a] != counts[b] {
			return counts[a] > counts[b]
		}
		return a < b
	})
	for _, name := range names[:min(50, len(names))] {
		value := fmt.Sprintf("%s · %d %s", name, counts[name], suffix)
		p.Links = append(p.Links, pageLink{base + "/" + name, value, ""})
	}
}

func (a *app) issuePage(r *http.Request, page webPage, data snapshot) (webPage, int) {
	page.RSS += "?type=issues"
	page.Short = "Issues"
	page.Heading += " · Issues"
	page.Description = page.issueDescription()
	query := issueQuery{subject: page.Login, page: 1}
	cached, fresh := a.db.cachedIssues(query)
	if r.PathValue("number") != "" {
		repo, n, valid := a.detailReference(r, page.Login)
		if !valid {
			return page.unavailable(http.StatusNotFound)
		}
		query.repo, query.number = repo, n
		if !fresh {
			cached = issuePage{}
		}
		item, status, until := a.issueForPage(r.Context(), query, cached)
		if status != http.StatusOK {
			page.RetryAt = until
			return page.unavailable(status)
		}
		path := a.detailPath(page.Login, "issues", item.Repo, item.Number)
		page.detail(pageDetail{
			label: fmt.Sprintf("%s #%d", item.Repo, item.Number), title: item.Title, body: item.Body,
			author: item.Author, authorURL: a.webBase() + "/" + item.Author,
			source: a.issueURL(item), path: path, created: item.Created, updated: item.Updated,
		})
		if b, _ := json.Marshal(item); len(b) <= 100000 {
			page.InitialIssue = &item
		}
		return page, http.StatusOK
	}
	page.NoIndex = !fresh && data.ID == 0
	if fresh {
		for _, item := range cached.Items {
			if !query.matches(item) || !a.validProject(item.Repo) {
				continue
			}
			path := a.detailPath(page.Login, "issues", item.Repo, item.Number)
			label := fmt.Sprintf("%s #%d · %s", item.Repo, item.Number, item.Title)
			page.Links = append(page.Links, pageLink{path, label, item.Created})
			if len(page.Links) >= 50 {
				break
			}
		}
	}
	page.metadata("CollectionPage", nil)
	return page, http.StatusOK
}

func (a *app) issueForPage(ctx context.Context, q issueQuery, cached issuePage) (issue, int, int64) {
	// The first page may already contain the complete public description.
	for _, item := range cached.Items {
		if !q.matches(item) {
			continue
		}
		if !item.Long {
			return item, http.StatusOK, 0
		}
		if body, ok := cached.bodies[item.version()]; ok && len(body) <= issueBodyBudget {
			item.Body, item.Long = body, false
			return item, http.StatusOK, 0
		}
		q.updated = item.Updated
		break
	}
	page, code, err := a.readIssuePage(ctx, q)
	if err != nil {
		return issue{}, code, page.RetryAt
	}
	if len(page.Items) != 1 || !q.matches(page.Items[0]) {
		return issue{}, http.StatusNotFound, 0
	}
	return page.Items[0], http.StatusOK, 0
}

func (a *app) pages(mux *http.ServeMux, web fs.FS) {
	shell, _ := fs.ReadFile(web, "index.html")
	clientID := configuredClientID()
	defaultUser := setting("GITUMI_USER", "im10furry-zh")
	if a.lab != nil {
		defaultUser = a.lab.Default
	}
	if !a.validSubject(defaultUser) {
		defaultUser = "im10furry-zh"
	}
	render := func(w http.ResponseWriter, r *http.Request) {
		login := r.PathValue("login")
		if strings.Contains(login, "/") || strings.Contains(r.PathValue("group"), "/") {
			missingPage(w, r)
			return
		}
		if r.PathValue("group") != "" {
			login = r.PathValue("group") + "/" + r.PathValue("project")
		}
		if login == "" {
			login = r.URL.Query().Get("user")
		}
		if login == "" {
			if os.Getenv("GITUMI_USER") != "" || a.lab != nil {
				http.Redirect(w, r, a.subjectPath(defaultUser), http.StatusTemporaryRedirect)
				return
			}
			login = defaultUser
		}
		section := r.PathValue("section")
		valid := a.validSubject(login)
		if r.PathValue("number") != "" {
			_, _, ok := a.detailReference(r, login)
			valid = valid && ok && (section == "pr" || section == "issues")
		} else {
			valid = valid && (section == "" || section == "stars" || section == "stats" || section == "timeline" || section == "issues")
		}
		if !valid {
			missingPage(w, r)
			return
		}
		if len(shell) == 0 {
			w.Header().Set("X-Robots-Tag", "noindex, follow")
			http.Error(w, "Build the frontend with pnpm build", 503)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
		defer cancel()
		var data snapshot
		var status int
		var err error
		if section == "issues" {
			// Loading Issues must not spend any pull request search quota.
			data, _ = a.db.read(login, 0)
		} else {
			data, status, err = a.snapshotFor(ctx, login, 0, 0, 0)
		}
		page, code := a.buildPage(r.WithContext(ctx), login, section, data)
		if err != nil {
			page, code = page.unavailable(status)
		}
		var head, body bytes.Buffer
		if seoHead.Execute(&head, page) != nil || seoBody.Execute(&body, page) != nil {
			w.Header().Set("X-Robots-Tag", "noindex, follow")
			http.Error(w, "Render error", 500)
			return
		}
		html := strings.Replace(string(shell), `<html lang="zh-CN">`, `<html lang="`+page.Text.Language+`">`, 1)
		if len(a.siteTheme) == 0 {
			head.WriteString(`<meta name="gitumi-theme" content="none">`)
		}
		if a.lab == nil && clientID != "" && oauthOrigin(r) != "" {
			head.WriteString(`<meta name="gitumi-oauth" content="` + clientID + `">`)
		}
		if len(a.sources) > 0 {
			meta, _ := json.Marshal(a.sources)
			head.WriteString(`<script type="application/json" id="instances">` + string(meta) + "</script>")
		}
		placeholder := "<title></title>"
		if !strings.Contains(html, placeholder) {
			placeholder = "<title>Gitumi</title>"
		}
		html = strings.Replace(html, placeholder, head.String(), 1)
		html = strings.Replace(html, `<div id="root"></div>`, body.String(), 1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		if code != http.StatusOK {
			w.Header().Set("Cache-Control", "no-store")
		}
		w.Header().Set("Vary", "Accept-Language")
		if page.NoIndex {
			w.Header().Set("X-Robots-Tag", "noindex, follow")
		}
		if page.RetryAt > 0 {
			w.Header().Set("Retry-After", strconv.FormatInt(max(int64(1), page.RetryAt-time.Now().Unix()), 10))
		}
		w.WriteHeader(code)
		_, _ = w.Write([]byte(html))
	}
	mux.HandleFunc("GET /{$}", render)
	mux.HandleFunc("GET /r/{group}/{project}", render)
	mux.HandleFunc("GET /r/{group}/{project}/{section}", render)
	mux.HandleFunc("GET /r/{group}/{project}/{section}/{number}", render)
	mux.HandleFunc("GET /u/{login}", render)
	mux.HandleFunc("GET /u/{login}/{section}", render)
	mux.HandleFunc("GET /u/{login}/{section}/{owner}/{repo}/{number}", render)
	mux.HandleFunc("GET /index.html", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, a.prefix()+"/", http.StatusMovedPermanently)
	})
	a.searchRoutes(mux, defaultUser)
	mux.HandleFunc("GET /u/", missingPage)
	mux.HandleFunc("GET /r/", missingPage)
}

func missingPage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Robots-Tag", "noindex, follow")
	http.NotFound(w, r)
}
