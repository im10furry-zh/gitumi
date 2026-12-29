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
	"time"
)

// GitLab exposes the time of each retained star. Store aggregate UTC days
// only. A partial set cannot be used to infer the history of the whole repo.
type retainedStars struct {
	Days                         map[string]int
	Checked                      int64
	Page, Total, Loaded, Visible int
	Complete                     bool
}

func (c retainedStars) points(created string, days int) []point {
	end := time.Unix(c.Checked, 0).UTC().Truncate(24 * time.Hour)
	start, err := time.Parse(time.RFC3339, created)
	if err != nil || start.After(end) || start.Year() < 1970 {
		start = end
	}
	start = start.UTC().Truncate(24 * time.Hour)
	for date := range c.Days {
		day, e := time.Parse(time.DateOnly, date)
		if e == nil && day.Before(start) {
			start = day
		}
	}
	from := start
	if days > 0 {
		from = end.AddDate(0, 0, 1-days)
	}
	out := []point{}
	count := 0
	for d := start; !d.After(end); d = d.AddDate(0, 0, 1) {
		date := d.Format(time.DateOnly)
		added := c.Days[date]
		count += added
		if !d.Before(from) {
			out = append(out, point{Day: date, Count: count, Added: &added})
		}
	}
	return out
}

func (a *app) retainedHistory(ctx context.Context, result *starResult, days int, now time.Time) bool {
	release, err := a.requests.acquire(ctx, "history:"+result.Repo)
	if err != nil {
		return false
	}
	defer release()
	var c retainedStars
	var raw []byte
	if a.db.QueryRow("SELECT body FROM star_history WHERE repo=?", result.Repo).Scan(&raw) == nil {
		_ = json.Unmarshal(raw, &c)
	}
	if c.Days == nil || now.Unix()-c.Checked >= 3600 || result.Total != c.Total {
		c = retainedStars{Days: map[string]int{}, Checked: now.Unix(), Total: result.Total, Complete: result.Total == 0}
	}
	changed := false
	for batch := 0; batch < 3 && !c.Complete; batch++ {
		var rows []struct {
			Since string `json:"starred_since"`
		}
		endpoint := fmt.Sprintf("/projects/%s/starrers?per_page=100&page=%d", url.PathEscape(result.Repo), c.Page+1)
		h, err := a.lab.get(ctx, endpoint, &rows)
		if err != nil {
			result.Warning = "历史接口暂不可用，显示本地记录"
			result.Partial = err == errQuota || err == errNetwork
			break
		}
		loaded := c.Loaded + len(rows)
		dates := make([]string, 0, len(rows))
		for _, r := range rows {
			stamp, err := time.Parse(time.RFC3339, r.Since)
			if err != nil || stamp.Year() < 1970 || stamp.After(now.Add(time.Minute)) {
				break
			}
			dates = append(dates, stamp.UTC().Format(time.DateOnly))
		}
		// Some instances expose fewer dated records than the public star
		// counter. Accept a subset only if the endpoint confirms its size.
		visible, err := strconv.Atoi(h.Get("X-Total"))
		if err != nil || visible <= 0 {
			visible = c.Total
		}
		if c.Page == 0 {
			c.Visible = visible
		}
		next := hasNext(h, len(rows)) && loaded < visible
		if len(dates) != len(rows) || len(rows) == 0 || visible != c.Visible || visible > c.Total || loaded > visible || !next && loaded != visible {
			_, _ = a.db.Exec("DELETE FROM star_history WHERE repo=?", result.Repo)
			result.Warning = "历史接口暂不可用，显示本地记录"
			return false
		}
		for _, date := range dates {
			c.Days[date]++
		}
		c.Page++
		c.Loaded = loaded
		c.Complete = !next
		changed = true
	}
	if changed {
		body, _ := json.Marshal(c)
		if _, err := a.db.Exec("INSERT OR REPLACE INTO star_history VALUES(?,?)", result.Repo, body); err != nil {
			result.Warning = "保存 Star 数据失败"
			return false
		}
	}
	if !c.Complete {
		if result.Warning == "" {
			result.Partial = true
			result.Warning = "历史采集中，显示本地记录"
		}
		result.Sampled = c.Loaded
		return false
	}
	result.Source = "gitlab"
	result.Metric = "retained"
	if c.Loaded < c.Total {
		result.Metric = "retained_visible"
		result.Sampled = c.Loaded
	}
	result.Observed = c.Checked
	result.Points = c.points(result.Info.Created, days)
	return true
}
