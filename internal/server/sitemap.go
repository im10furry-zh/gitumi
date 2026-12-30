/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"encoding/xml"
	"fmt"
	"net/http"
	"strings"
	"time"
)

type sitemapEntry struct {
	URL  string `xml:"loc"`
	Last string `xml:"lastmod,omitempty"`
}

type sitemap struct {
	XMLName xml.Name       `xml:"http://www.sitemaps.org/schemas/sitemap/0.9 urlset"`
	Items   []sitemapEntry `xml:"url"`
}

func (a *app) searchRoutes(mux *http.ServeMux, defaultUser string) {
	mux.HandleFunc("GET /robots.txt", func(w http.ResponseWriter, r *http.Request) {
		// The site's root robots.txt is authoritative for every mounted source.
		prefixes := []string{a.prefix()}
		if a.lab == nil {
			for _, src := range a.sources {
				prefixes = append(prefixes, "/s/"+src.ID)
			}
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=300")
		fmt.Fprint(w, "User-agent: *\nAllow: /\nDisallow: /oauth/\n")
		for _, prefix := range prefixes {
			fmt.Fprintf(w, "Disallow: %s/api/\nAllow: %s/api/avatar/\n", prefix, prefix)
		}
		origin := originFor(r)
		for _, prefix := range prefixes {
			fmt.Fprintf(w, "Sitemap: %s%s/sitemap.xml\n", origin, prefix)
		}
	})
	mux.HandleFunc("GET /sitemap.xml", func(w http.ResponseWriter, r *http.Request) {
		data := a.siteMap(originFor(r), defaultUser)
		w.Header().Set("Content-Type", "application/xml; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=60")
		_, _ = w.Write([]byte(xml.Header))
		_ = xml.NewEncoder(w).Encode(data)
	})
}

// Only the configured subject is discoverable here. Do not fetch a missing
// snapshot or enumerate visitors' searches. A sync time is not a content edit.
func (a *app) siteMap(origin, login string) sitemap {
	current, _ := a.db.readFeed(login, 0)
	if strings.EqualFold(login, current.User.Login) {
		login = current.User.Login
	}
	home := origin + a.subjectPath(login)
	result := sitemap{}
	seen := make(map[string]bool)
	now := time.Now()
	project := a.validProject(login)
	var latestPull, latestIssue time.Time
	add := func(path, updated string, last *time.Time) {
		if seen[path] || len(origin)+len(path) >= 2048 {
			return
		}
		seen[path] = true
		entry := sitemapEntry{URL: origin + path}
		if at, err := time.Parse(time.RFC3339, updated); err == nil && !at.After(now) {
			entry.Last = at.UTC().Format(time.RFC3339)
			if at.After(*last) {
				*last = at
			}
		}
		result.Items = append(result.Items, entry)
	}
	for _, p := range current.Items {
		if p.Number <= 0 || p.Number > 2147483647 || !a.validProject(p.Repo) || (project && !strings.EqualFold(login, p.Repo)) {
			continue
		}
		add(a.detailPath(login, "pr", p.Repo, p.Number), p.Updated, &latestPull)
	}
	q := issueQuery{subject: login, page: 1}
	cached, fresh := a.db.cachedIssues(q)
	if fresh {
		for _, item := range cached.Items {
			if !q.matches(item) || item.Number > 2147483647 || !a.validProject(item.Repo) {
				continue
			}
			add(a.detailPath(login, "issues", item.Repo, item.Number), item.Updated, &latestIssue)
		}
	}
	var sections []sitemapEntry
	for _, section := range []string{"", "/stats", "/timeline", "/stars", "/issues"} {
		entry := sitemapEntry{URL: home + section}
		if section == "/issues" {
			if !latestIssue.IsZero() {
				entry.Last = latestIssue.UTC().Format(time.RFC3339)
			}
		} else if section != "/stars" && !latestPull.IsZero() {
			entry.Last = latestPull.UTC().Format(time.RFC3339)
		}
		sections = append(sections, entry)
	}
	result.Items = append(sections, result.Items...)
	return result
}
