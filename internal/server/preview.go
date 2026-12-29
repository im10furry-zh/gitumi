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
	"net/url"
	"strconv"
	"strings"
	"time"
)

func validPublicRepo(repo string) bool {
	owner, name, ok := strings.Cut(repo, "/")
	return ok && validLogin.MatchString(owner) && !strings.Contains(owner, "--") && len(name) <= 100 && name != "." && name != ".." && validRepo.MatchString(repo)
}

// A page of one makes the last page number equal to the review count.
// Never follow an upstream pagination URL or persist review bodies.
func reviewTotal(link string, n int) *int {
	if link == "" && n <= 1 {
		return &n
	}
	for _, part := range strings.Split(link, ",") {
		href, params, ok := strings.Cut(part, ">")
		if !ok || !strings.Contains(params, `rel="last"`) {
			continue
		}
		u, err := url.Parse(strings.TrimPrefix(strings.TrimSpace(href), "<"))
		if err != nil {
			continue
		}
		total, err := strconv.Atoi(u.Query().Get("page"))
		if err == nil && total >= n && u.Query().Get("per_page") == "1" {
			return &total
		}
	}
	return nil
}

func (a *app) extrasAvailable(ctx context.Context) bool {
	return ctx.Err() == nil && !time.Now().Before(a.blockedUntil) &&
		(a.gh.reserve == nil || a.gh.reserve.Load() <= time.Now().Unix())
}

// Language proportions are repository-wide, so all visible cards share one refresh.
func (a *app) enrich(ctx context.Context, p pull, c *changes) {
	if c.Languages == nil {
		var stamp int64
		var raw []byte
		if a.db.QueryRow("SELECT at,body FROM repo_languages WHERE repo=?", p.Repo).Scan(&stamp, &raw) == nil {
			_ = json.Unmarshal(raw, &c.Languages)
		}
		if time.Since(time.Unix(stamp, 0)) > 24*time.Hour && a.extrasAvailable(ctx) {
			var langs map[string]int64
			if err := a.gh.get(ctx, "/repos/"+p.Repo+"/languages", &langs); err == nil {
				c.Languages = langs
				data, _ := json.Marshal(langs)
				_, _ = a.db.Exec("INSERT OR REPLACE INTO repo_languages VALUES(?,?,?)", p.Repo, time.Now().Unix(), data)
			} else if err == errQuota {
				a.blockedUntil = a.gh.detailRetry()
			}
		}
	}
	if c.ReviewCount != nil || !a.extrasAvailable(ctx) {
		return
	}
	var reviews []struct{}
	var links string
	path := fmt.Sprintf("/repos/%s/pulls/%d/reviews?per_page=1", p.Repo, p.Number)
	if err := a.gh.getPage(ctx, path, &reviews, &links); err == nil {
		c.ReviewCount = reviewTotal(links, len(reviews))
	} else if err == errQuota {
		a.blockedUntil = a.gh.detailRetry()
	}
}
