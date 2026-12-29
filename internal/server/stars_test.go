/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"testing"
	"time"
)

func TestOfficialHistory(t *testing.T) {
	fixed := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	sunday := fixed.Truncate(24*time.Hour).AddDate(0, 0, -2)
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/repos/owner/repo/stargazers/history" || r.URL.Query().Get("per_page") != "30" || r.Header.Get("Authorization") != "" {
			t.Error("use the public aggregate endpoint")
		}
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		rows := []starWeek{}
		for i := 0; i < 30; i++ {
			dt := sunday.AddDate(0, 0, -7*((page-1)*30+i))
			rows = append(rows, starWeek{Week: dt.Unix(), Days: []int{1, 2, 0, 0, 0, 0, 0}, Total: 3})
		}
		if page < 4 {
			w.Header().Set("Link", fmt.Sprintf(`<https://api.github.com/repos/owner/repo/stargazers/history?page=%d>; rel="next"`, page+1))
		}
		_ = json.NewEncoder(w).Encode(rows)
	}))
	defer upstream.Close()
	gh := github{base: upstream.URL, client: upstream.Client()}
	a := app{db: testStore(t)}
	history := func(days int) starResult {
		var result = starResult{Repo: "owner/repo", Total: 361}
		if !a.starHistory(t.Context(), gh, &result, days, fixed) {
			t.Fatal("missing history")
		}
		return result
	}
	recent := history(90)
	if calls != 1 || len(recent.Points) != 90 || recent.Metric != "anchored" || recent.Points[89].Count != 361 || *recent.Points[88].Added != 2 {
		t.Fatal("invalid recent window", calls, recent.Metric)
	}
	if len(history(7).Points) != 7 || calls != 1 {
		t.Fatal("cache should cover a smaller range")
	}
	partial := history(0)
	if partial.More || partial.Partial || calls != 4 || partial.Metric != "cumulative" {
		t.Fatal("paging", partial.More, calls)
	}
	// No synthetic correction when the repository total is newer than the daily data.
	if n := len(partial.Points); n != 836 || partial.Points[n-1].Count != 360 {
		t.Fatal("wrong total", n)
	}
	_ = history(0)
	if calls != 4 {
		t.Fatal("unnecessary requests")
	}
}
func TestStarCalendarRefresh(t *testing.T) {
	base := time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)
	week := func(n int) starWeek {
		return starWeek{Week: base.AddDate(0, 0, -7*n).Unix(), Days: []int{0, 1, 1, 0, 0, 0, 0}, Total: 2}
	}
	c := starCache{Weeks: []starWeek{week(1), week(2), week(3)}, Complete: true}
	if !c.appendPage([]starWeek{week(0), week(1)}, 1, true, base) || len(c.Weeks) != 4 || !c.Complete {
		t.Fatal("refresh must preserve earlier days without duplicating weeks")
	}
	broken := week(2)
	broken.Total = 7
	if validWeeks([]starWeek{broken}) || validWeeks([]starWeek{week(0), week(2)}) {
		t.Fatal("malformed history")
	}
	points, _ := c.points(5, "2026-12-25T18:24:09Z", 0)
	if len(points) != 3 || points[0].Day != "2026-12-25" || points[2].Day != "2026-12-27" {
		t.Fatal("dates outside repository lifetime", points)
	}
}
func TestConfiguredTheme(t *testing.T) {
	a := &app{db: testStore(t)}
	page := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		a.routes().ServeHTTP(w, httptest.NewRequest("GET", "/api/site-theme", nil))
		return w
	}
	if page().Code != http.StatusNoContent {
		t.Fatal("unexpected default")
	}
	const path = "../../config/ocean.theme.yaml"
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.readTheme(path); err != nil {
		t.Fatal(err)
	}
	w := page()
	if w.Code != 200 || w.Body.String() != string(data) || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("bad theme response")
	}
	if err := a.readTheme("unrelated.txt"); err == nil {
		t.Fatal("unrelated filename accepted")
	}
}
