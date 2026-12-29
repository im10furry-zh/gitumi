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
	"strings"
	"time"
)

// GitHub returns the latest week first, with days ordered Sunday to Saturday.
type starWeek struct {
	Week  int64 `json:"week"`
	Total int   `json:"total"`
	Days  []int `json:"days"`
}

type starCache struct {
	Weeks    []starWeek `json:"weeks"`
	Complete bool       `json:"complete"`
	Checked  int64      `json:"checked"`
}

func (c starCache) covers(from int64) bool {
	return c.Complete || len(c.Weeks) > 0 && c.Weeks[len(c.Weeks)-1].Week <= from
}

func validWeeks(rows []starWeek) bool {
	if len(rows) == 0 || len(rows) > 30 {
		return false
	}
	for i, w := range rows {
		if len(w.Days) != 7 || w.Week <= 0 {
			return false
		}
		if i > 0 {
			span := rows[i-1].Week - w.Week
			if span < 6*86400 || span > 8*86400 {
				return false
			}
		}
		n := 0
		for _, count := range w.Days {
			if count < 0 {
				return false
			}
			n += count
		}
		if n != w.Total {
			return false
		}
	}
	return true
}

func (c *starCache) appendPage(rows []starWeek, page int, more bool, now time.Time) bool {
	if !validWeeks(rows) {
		return false
	}
	if page == 1 {
		// A new calendar week shifts every page boundary. Keep previously
		// fetched weeks only where the refreshed first page overlaps them.
		var tail []starWeek
		if more {
			for i, prev := range c.Weeks {
				if prev.Week == rows[len(rows)-1].Week {
					tail = c.Weeks[i+1:]
					break
				}
			}
		}
		c.Complete = !more || len(tail) > 0 && c.Complete
		c.Weeks = append(rows, tail...)
		c.Checked = now.Unix()
		return true
	}
	if len(c.Weeks) == 0 {
		return false
	}
	last := c.Weeks[len(c.Weeks)-1].Week
	for len(rows) > 0 && rows[0].Week >= last {
		rows = rows[1:]
	}
	if len(rows) == 0 || last-rows[0].Week > 8*86400 {
		return false
	}
	c.Weeks = append(c.Weeks, rows...)
	c.Complete = !more
	return true
}

// Daily additions come from GitHub. A cumulative view of a partial window
// uses the observed total as its anchor; cancellations cannot be reconstructed.
func (c starCache) points(total int, created string, from int64) ([]point, string) {
	end := time.Unix(c.Checked, 0).UTC().Truncate(24 * time.Hour)
	start, _ := time.Parse(time.RFC3339, created)
	start = start.UTC().Truncate(24 * time.Hour)
	sum := 0
	for _, week := range c.Weeks {
		sum += week.Total
	}
	metric := "anchored"
	value := total - sum
	if c.Complete || value < 0 {
		value = 0
		metric = "cumulative"
		if !c.Complete {
			metric = "window"
		}
	}
	points := make([]point, 0, len(c.Weeks)*7)
	for i := len(c.Weeks) - 1; i >= 0; i-- {
		w := c.Weeks[i]
		week := time.Unix(w.Week, 0).UTC().Add(12 * time.Hour).Truncate(24 * time.Hour)
		for d, added := range w.Days {
			day := week.AddDate(0, 0, d)
			if day.After(end) {
				continue
			}
			value += added
			if day.Before(start) || day.Unix() < from {
				continue
			}
			points = append(points, point{Day: day.Format(time.DateOnly), Count: value, Added: &added})
		}
	}
	return points, metric
}

func (a *app) starHistory(ctx context.Context, g github, result *starResult, days int, now time.Time) bool {
	release, err := a.requests.acquire(ctx, "history:"+result.Repo)
	if err != nil {
		return false
	}
	defer release()
	var c starCache
	var raw []byte
	if a.db.QueryRow("SELECT body FROM star_history WHERE repo=?", result.Repo).Scan(&raw) == nil {
		_ = json.Unmarshal(raw, &c)
	}
	from := int64(0)
	if days > 0 {
		from = now.Truncate(24*time.Hour).AddDate(0, 0, 1-days).Unix()
	}
	stale := now.Unix()-c.Checked >= 3600
	changed, stopped := false, false
	// Limit a single response to three pages. The UI shows usable points
	// between batches, and every batch is reusable after a range change.
	for batch := 0; batch < 3; batch++ {
		if !stale && c.covers(from) {
			break
		}
		if ctx.Err() != nil || g.detailRetry() > time.Now().Unix() {
			stopped = true
			break
		}
		page := 1
		if !stale {
			page = len(c.Weeks)/30 + 1
		}
		if page > 100 {
			stopped = true
			break
		}
		var weeks []starWeek
		var link string
		path := fmt.Sprintf("/repos/%s/stargazers/history?per_page=30&page=%d", result.Repo, page)
		if err := g.getPage(ctx, path, &weeks, &link); err != nil || !c.appendPage(weeks, page, strings.Contains(link, `rel="next"`), now) {
			stopped = true
			break
		}
		stale = false
		changed = true
	}
	if changed {
		data, _ := json.Marshal(c)
		if _, err := a.db.Exec("INSERT OR REPLACE INTO star_history VALUES(?,?)", result.Repo, data); err != nil {
			stopped = true
		}
	}
	if len(c.Weeks) == 0 {
		return false
	}
	created := ""
	if result.Info != nil {
		created = result.Info.Created
	}
	result.Points, result.Metric = c.points(result.Total, created, from)
	if len(result.Points) == 0 {
		return false
	}
	result.Source = "github"
	result.Observed = c.Checked
	result.Partial = !c.covers(from)
	result.More = result.Partial && !stopped
	if stopped && result.Partial {
		result.Warning = "仅显示已获取的历史，稍后可继续加载"
	} else if stale {
		result.Warning = "当前显示缓存数据"
	}
	return true
}
