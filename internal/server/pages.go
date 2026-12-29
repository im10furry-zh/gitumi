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
	"encoding/xml"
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

type pageText struct {
	Language, Feed, Stats, Stars, Timeline, Merged, Open, Closed, Profile string
}

func metadataText(language string) pageText {
	pref := strings.ToLower(strings.Split(language, ",")[0])
	switch {
	case strings.HasPrefix(pref, "zh-tw"), strings.HasPrefix(pref, "zh-hk"), strings.HasPrefix(pref, "zh-hant"):
		return pageText{"zh-TW", "公開 PR", "統計分析", "Star 圖", "時間軸", "已合併", "進行中", "已關閉", "GitHub 個人頁面"}
	case strings.HasPrefix(pref, "zh"):
		return pageText{"zh-CN", "公开 PR", "统计分析", "Star 图", "时间轴", "已合并", "进行中", "已关闭", "GitHub 个人主页"}
	case strings.HasPrefix(pref, "ja"):
		return pageText{"ja", "公開 PR", "統計", "スターグラフ", "タイムライン", "マージ済", "オープン", "クローズ", "GitHub プロフィール"}
	default:
		return pageText{"en", "Public PRs", "Analytics", "Star charts", "Timeline", "Merged", "Open", "Closed", "GitHub profile"}
	}
}

type pageLink struct{ URL, Text, Date string }
type webPage struct {
	Platform, Short                                                       string
	Text                                                                  pageText
	Login, Title, Description, Canonical, Image, Home, RSS, Main, Profile string
	Links                                                                 []pageLink
	Schema                                                                map[string]any
	Initial                                                               *snapshot
	NoIndex                                                               bool
}

var seoHead = template.Must(template.New("head").Parse(`<title>{{.Title}}</title>
<meta name="description" content="{{.Description}}">
{{if .NoIndex}}<meta name="robots" content="noindex,follow">{{else}}<link rel="canonical" href="{{.Canonical}}">{{end}}
{{if .RSS}}<link rel="alternate" type="application/rss+xml" href="{{.RSS}}" title="{{.Login}} · {{.Platform}} {{.Short}}">{{end}}
<meta property="og:type" content="website">
<meta property="og:url" content="{{.Canonical}}">
<meta property="og:title" content="{{.Title}}">
<meta property="og:description" content="{{.Description}}">
<meta property="og:image" content="{{.Image}}">
<meta property="og:image:alt" content="{{.Login}}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="{{.Title}}">
<meta name="twitter:description" content="{{.Description}}">
<meta name="twitter:image" content="{{.Image}}">
{{if .Schema}}<script type="application/ld+json" id="structured-data">{{.Schema}}</script>{{end}}`))

var seoBody = template.Must(template.New("body").Parse(`<div id="root"><div class="app"><main class="wrap server-page">
<h1>{{.Title}}</h1>
<p>{{.Description}}</p>
<nav><a href="{{.Home}}">{{.Text.Feed}}</a><a href="{{.Home}}/issues">Issues</a><a href="{{.Home}}/stats">{{.Text.Stats}}</a><a href="{{.Home}}/stars">{{.Text.Stars}}</a><a href="{{.Home}}/timeline">{{.Text.Timeline}}</a></nav>
{{if .Main}}<pre>{{.Main}}</pre>{{end}}
<ul>{{range .Links}}<li>{{if .Date}}<time>{{.Date}}</time>{{end}}<a href="{{.URL}}">{{.Text}}</a></li>{{end}}</ul>
<a href="{{.Profile}}">{{.Text.Profile}}</a>{{if .RSS}}<a href="{{.RSS}}">RSS</a>{{end}}
</main></div></div>{{if .Initial}}<script type="application/json" id="initial-feed">{{.Initial}}</script>{{end}}`))

func originFor(r *http.Request) string {
	u, err := url.Parse(os.Getenv("GITUMI_PUBLIC_URL"))
	if err == nil && u.User == nil && u.Host != "" && (u.Scheme == "http" || u.Scheme == "https") {
		return u.Scheme + "://" + u.Host
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return (&url.URL{Scheme: scheme, Host: r.Host}).String()
}
func pullPath(home string, p pull) string {
	if strings.Contains(home, "/r/") {
		return fmt.Sprintf("%s/pr/%d", home, p.Number)
	}
	owner, repo, _ := strings.Cut(p.Repo, "/")
	return fmt.Sprintf("%s/pr/%s/%s/%d", home, owner, url.PathEscape(repo), p.Number)
}

func (a *app) buildPage(r *http.Request, login, section string, data snapshot) (webPage, int) {
	text := metadataText(r.Header.Get("Accept-Language"))
	origin := originFor(r)
	if data.User.Login != "" {
		login = data.User.Login
	}
	home := a.subjectPath(login)
	avatar := login
	if a.validProject(login) && a.lab == nil {
		avatar = strings.Split(login, "/")[0]
	}
	platform, short := "GitHub", "PR"
	if a.lab != nil {
		platform, short = "GitLab", "MR"
		text.Feed = strings.ReplaceAll(text.Feed, "PR", "MR")
		text.Profile = strings.ReplaceAll(text.Profile, "GitHub", "GitLab")
	}
	if a.validProject(login) {
		text.Profile = platform + " · " + login
	}
	page := webPage{Login: login, Platform: platform, Short: short, Text: text, Profile: a.webBase() + "/" + login, Home: home,
		Canonical: origin + home, Image: origin + a.prefix() + "/api/avatar/" + url.PathEscape(avatar), RSS: origin + a.prefix() + "/api/rss/" + url.PathEscape(login)}
	if section != "" {
		page.Canonical += "/" + section
	}
	if section == "issues" {
		return a.issuePage(page, data), http.StatusOK
	}
	if data.ID == 0 {
		page.NoIndex = true
		page.Title = login + " · " + platform
		page.Description = text.Feed
		return page, 404
	}
	page.Title = login + " · " + platform + " " + text.Feed
	kind := "ProfilePage"
	merged, opened := 0, 0
	repos := map[string]int{}
	for _, p := range data.Items {
		repos[p.Repo]++
		if p.State == "merged" {
			merged++
		}
		if p.State == "open" {
			opened++
		}
	}
	page.Description = fmt.Sprintf("@%s · %d %s · %s %d · %s %d · %s %d", login, len(data.Items), text.Feed, text.Open, opened, text.Merged, merged, text.Closed, len(data.Items)-opened-merged)
	entity := map[string]any{"@type": "Person", "name": login, "url": page.Profile, "image": page.Image}
	if data.Project != nil {
		kind = "CollectionPage"
		page.Description = strings.TrimPrefix(page.Description, "@")
		if data.Project.Description != "" {
			page.Description = data.Project.Description + " · " + page.Description
		}
		page.Links = append(page.Links, pageLink{page.Profile + "#readme", "README", ""})
	}
	switch section {
	case "pr":
		repo := r.PathValue("owner") + "/" + r.PathValue("repo")
		if data.Project != nil {
			repo = login
		}
		n, _ := strconv.Atoi(r.PathValue("number"))
		found := false
		for _, p := range data.Items {
			if p.Number != n || !strings.EqualFold(p.Repo, repo) {
				continue
			}
			found = true
			kind = "WebPage"
			page.Canonical = origin + pullPath(home, p)
			page.Title = p.Title + " · " + a.pullLabel(p)
			author := p.Author
			if author == "" {
				author = login
			}
			page.Description = fmt.Sprintf("@%s · %s · %s", author, a.pullLabel(p), p.Title)
			page.Main = p.Body
			if p.Long {
				_ = a.db.QueryRow("SELECT markdown FROM documents WHERE ref=?", version(p)).Scan(&page.Main)
			}
			link := a.pullURL(p)
			if p.Author != "" {
				entity = map[string]any{"@type": "Person", "name": p.Author, "url": a.webBase() + "/" + p.Author}
			}
			page.Links = []pageLink{{link, a.pullLabel(p), p.Created}}
			entity = map[string]any{"@type": "CreativeWork", "name": p.Title, "url": link, "author": entity, "dateCreated": p.Created, "dateModified": p.Updated}
			break
		}
		if !found {
			page.NoIndex = true
			page.Title = login + " · " + short + " 404"
			return page, 404
		}
	case "stars", "stats":
		kind = "CollectionPage"
		label := text.Stats
		if section == "stars" {
			label = text.Stars
		}
		page.Title = login + " · " + platform + " " + label
		page.Description = label + " · " + page.Description
		if section == "stars" && data.Project == nil {
			repos = map[string]int{}
			var body []byte
			var owned catalog
			if a.db.QueryRow("SELECT body FROM catalogs WHERE login=?", login).Scan(&body) == nil && json.Unmarshal(body, &owned) == nil {
				for _, r := range owned.Repos {
					repos[r.FullName] = r.Count
				}
			}
			page.Description = login + " · " + label
		}
		if section == "stars" && data.Project != nil {
			repos = map[string]int{login: data.Project.Count}
			page.Description = fmt.Sprintf("%s · %s · %d Stars", login, label, data.Project.Count)
		}
		if section == "stats" && data.Project != nil {
			repos = map[string]int{}
			for _, p := range data.Items {
				repos[p.Author]++
			}
		}
		names := make([]string, 0, len(repos))
		for name := range repos {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, repo := range names {
			value := fmt.Sprintf("%s · %d %s", repo, repos[repo], short)
			if section == "stars" {
				value = repo
				var count int
				if a.db.QueryRow("SELECT count FROM stars WHERE repo=? ORDER BY at DESC LIMIT 1", repo).Scan(&count) == nil {
					value += fmt.Sprintf(" · %d Stars", count)
				} else {
					value += fmt.Sprintf(" · %d Stars", repos[repo])
				}
			}
			page.Links = append(page.Links, pageLink{a.webBase() + "/" + repo, value, ""})
		}
	case "timeline", "":
		if section == "timeline" {
			kind = "CollectionPage"
			page.Title = login + " · " + platform + " " + short + " " + text.Timeline
			page.Description = text.Timeline + " · " + page.Description
		}
		for _, p := range data.Items {
			label := a.pullLabel(p) + " · " + p.Title
			page.Links = append(page.Links, pageLink{pullPath(home, p), label, p.Created})
			if section == "timeline" && p.Closed != "" {
				event := text.Closed
				if p.Merged != "" {
					event = text.Merged
				}
				page.Links = append(page.Links, pageLink{pullPath(home, p), event + " · " + label, p.Closed})
			}
		}
		if section == "timeline" {
			sort.SliceStable(page.Links, func(i, j int) bool { return page.Links[i].Date > page.Links[j].Date })
		}
	default:
		page.NoIndex = true
		return page, 404
	}
	if len(page.Links) > 50 {
		page.Links = page.Links[:50]
	}
	if section == "" && data.Project != nil {
		entity = map[string]any{"@type": "SoftwareSourceCode", "name": login, "codeRepository": page.Profile, "url": page.Profile, "description": data.Project.Description}
	} else if kind == "CollectionPage" {
		items := []map[string]any{}
		for i, l := range page.Links {
			u := l.URL
			if strings.HasPrefix(u, "/") {
				u = origin + u
			}
			items = append(items, map[string]any{"@type": "ListItem", "position": i + 1, "name": l.Text, "url": u})
		}
		entity = map[string]any{"@type": "ItemList", "itemListElement": items}
	}
	page.Schema = map[string]any{"@context": "https://schema.org", "@type": kind, "name": page.Title, "description": page.Description, "url": page.Canonical, "mainEntity": entity}
	// Avoid a second browser request for typical profiles, but do not inflate
	// large HTML pages with the bodies of hundreds of PRs.
	if len(data.Items) <= 100 {
		if b, _ := json.Marshal(data); len(b) < 384<<10 {
			page.Initial = &data
		}
	}
	return page, 200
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
		if r.PathValue("number") != "" {
			section = "pr"
		}
		if !a.validSubject(login) || (section != "" && section != "stars" && section != "stats" && section != "timeline" && section != "issues" && section != "pr") {
			http.NotFound(w, r)
			return
		}
		if len(shell) == 0 {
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
		page, code := a.buildPage(r, login, section, data)
		if err != nil {
			code = status
			page.NoIndex = true
		}
		var head, body bytes.Buffer
		if seoHead.Execute(&head, page) != nil || seoBody.Execute(&body, page) != nil {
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
		html = strings.Replace(html, "<title></title>", head.String(), 1)
		html = strings.Replace(html, `<div id="root"></div>`, body.String(), 1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Vary", "Accept-Language")
		if page.NoIndex {
			w.Header().Set("X-Robots-Tag", "noindex, follow")
		}
		w.WriteHeader(code)
		_, _ = w.Write([]byte(html))
	}
	mux.HandleFunc("GET /{$}", render)
	mux.HandleFunc("GET /r/{group}/{project}", render)
	mux.HandleFunc("GET /r/{group}/{project}/{section}", render)
	mux.HandleFunc("GET /r/{group}/{project}/pr/{number}", render)
	mux.HandleFunc("GET /u/{login}", render)
	mux.HandleFunc("GET /u/{login}/{section}", render)
	mux.HandleFunc("GET /u/{login}/pr/{owner}/{repo}/{number}", render)
	mux.HandleFunc("GET /index.html", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, a.prefix()+"/", http.StatusMovedPermanently)
	})
	mux.HandleFunc("GET /robots.txt", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		fmt.Fprintf(w, "User-agent: *\nAllow: /\nDisallow: /api/\nAllow: /api/avatar/\nSitemap: %s/sitemap.xml\n", originFor(r)+a.prefix())
	})
	mux.HandleFunc("GET /sitemap.xml", func(w http.ResponseWriter, r *http.Request) {
		home := originFor(r) + a.subjectPath(defaultUser)
		type entry struct {
			URL  string `xml:"loc"`
			Last string `xml:"lastmod,omitempty"`
		}
		out := struct {
			XMLName xml.Name `xml:"http://www.sitemaps.org/schemas/sitemap/0.9 urlset"`
			Items   []entry  `xml:"url"`
		}{}
		for _, path := range []string{"", "/stats", "/stars", "/timeline", "/issues"} {
			out.Items = append(out.Items, entry{home + path, ""})
		}
		// Never enumerate other accounts in the local database.
		if current, e := a.db.read(defaultUser, 0); e == nil {
			for _, p := range current.Items {
				out.Items = append(out.Items, entry{pullPath(home, p), p.Updated})
			}
		}
		w.Header().Set("Content-Type", "application/xml; charset=utf-8")
		_, _ = w.Write([]byte(xml.Header))
		_ = xml.NewEncoder(w).Encode(out)
	})
}

func (a *app) issuePage(page webPage, data snapshot) webPage {
	page.Title = page.Login + " · " + page.Platform + " Issues"
	page.RSS += "?type=issues"
	page.Short = "Issues"
	label := page.Login
	if !a.validProject(page.Login) {
		label = "@" + label
	}
	switch page.Text.Language {
	case "zh-CN":
		page.Description = label + " 的公开 Issues · 进行中与已关闭的议题"
	case "zh-TW":
		page.Description = label + " 的公開 Issues · 進行中與已關閉的議題"
	case "ja":
		page.Description = label + " の公開 Issues · オープンとクローズ済みの課題"
	default:
		if a.validProject(page.Login) {
			page.Description = "Open and closed public issues in " + label
		} else {
			page.Description = "Public issues opened by " + label
		}
	}
	cached, fresh := a.db.cachedIssues(issueQuery{subject: page.Login, page: 1})
	if !fresh && data.ID == 0 {
		page.NoIndex = true
	}
	links := []map[string]any{}
	if fresh {
		for i, row := range cached.Items {
			if i >= 50 {
				break
			}
			u := a.issueURL(row)
			title := fmt.Sprintf("%s #%d · %s", row.Repo, row.Number, row.Title)
			page.Links = append(page.Links, pageLink{u, title, row.Created})
			links = append(links, map[string]any{"@type": "ListItem", "position": i + 1, "name": title, "url": u})
		}
	}
	page.Schema = map[string]any{"@context": "https://schema.org", "@type": "CollectionPage", "name": page.Title,
		"description": page.Description, "url": page.Canonical, "mainEntity": map[string]any{"@type": "ItemList", "itemListElement": links}}
	if data.ID > 0 && len(data.Items) <= 100 {
		if b, _ := json.Marshal(data); len(b) < 384<<10 {
			page.Initial = &data
		}
	}
	return page
}
