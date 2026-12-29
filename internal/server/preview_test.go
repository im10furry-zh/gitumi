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
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestEnrichAndCatalog(t *testing.T) {
	var languages, lists int
	gh := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/users/alice/repos":
			lists++
			if r.URL.Query().Get("type") != "owner" {
				t.Error("wrong scope")
			}
			fmt.Fprint(w, `[
                {"full_name":"ALICE/original","fork":false,"stargazers_count":19},
                {"full_name":"alice/fork","fork":true,"stargazers_count":0},
                {"full_name":"org/other","fork":false,"stargazers_count":300},
                {"full_name":"alice/hidden","private":true,"stargazers_count":150}]`)
		case "/repos/alice/fork":
			fmt.Fprint(w, `{"full_name":"alice/fork","fork":true,"parent":{"full_name":"org/parent"},"stargazers_count":0}`)
		case "/repos/org/parent":
			if r.Header.Get("Authorization") != "" {
				t.Error("custom lookups must use public metadata")
			}
			fmt.Fprint(w, `{"full_name":"org/parent","fork":false,"stargazers_count":1250}`)
		case "/repos/alice/original/languages":
			languages++
			fmt.Fprint(w, `{"Go":700,"TypeScript":300}`)
		case "/repos/alice/original/pulls/4/reviews":
			w.Header().Set("Link", `<https://api.github.com/example?per_page=1&page=2>; rel="last"`)
			fmt.Fprint(w, `[{"id":11}]`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer gh.Close()
	a := app{db: testStore(t), gh: github{client: gh.Client(), base: gh.URL, token: "testing"}}
	handler := a.routes()
	get := func(path string, data any) {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", "/api/"+path, nil))
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), data) != nil {
			t.Fatalf("%s %d: %s", path, w.Code, w.Body.String())
		}
	}
	var all catalog
	get("repos/alice", &all)
	get("repos/alice", &all)
	if len(all.Repos) != 2 || lists != 1 || all.Repos[0].Count != 19 {
		t.Fatal("incorrect public catalog", all, lists)
	}
	var own, fork, parent starResult
	get("stars/alice?repo=ALICE/original", &own)
	get("stars/alice?repo=alice/fork&source=1", &fork)
	get("stars/alice?repo=org/parent&public=1", &parent)
	if own.Kind != "original" || own.Total != 19 || fork.Kind != "fork" || fork.Total != 0 || fork.Info.Parent.FullName != "org/parent" || parent.Kind != "external" || parent.Total != 1250 {
		t.Fatal("ownership", own, fork, parent)
	}
	for i := 0; i < 2; i++ {
		d := changes{Reviews: 0}
		a.enrich(context.Background(), pull{Repo: "alice/original", Number: 4}, &d)
		if d.ReviewCount == nil || *d.ReviewCount != 2 || d.Reviews != 0 || d.Languages["Go"] != 700 {
			t.Fatal("reviews or languages", d)
		}
	}
	if languages != 1 {
		t.Fatal("languages not cached")
	}
	if reviewTotal("", 0) == nil || *reviewTotal("", 0) != 0 || reviewTotal("unknown", 1) != nil {
		t.Fatal("invalid review pagination fallback")
	}
	for _, s := range []string{"a/..", "/a", "a/end/more", "../test", "a/b?c"} {
		if validPublicRepo(s) {
			t.Error("invalid name", s)
		}
	}
}

func TestLongBodyIsScoped(t *testing.T) {
	db := testStore(t)
	p := pull{Repo: "a/b", Number: 1, Updated: "2026-03-01T10:00:00Z", Body: "short", Long: true}
	doc := strings.Repeat("测试 **GitHub**\n", 1000)
	f := feed{Items: []pull{p}, Documents: map[string]string{version(p): doc}}
	if err := db.save("alice", f, time.Now()); err != nil {
		t.Fatal(err)
	}
	serialized, _ := json.Marshal(f)
	if strings.Contains(string(serialized), "测试") {
		t.Fatal("full document leaked into list")
	}
	service := (&app{db: db}).routes()
	for _, name := range []string{"alice", "bob"} {
		w := httptest.NewRecorder()
		service.ServeHTTP(w, httptest.NewRequest("GET", "/api/body/"+name+"/1?key="+url.QueryEscape(version(p)), nil))
		var reply struct{ Body string }
		if name == "alice" && (w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &reply) != nil || reply.Body != doc) {
			t.Fatal("long description lost", w.Code)
		}
		if name == "bob" && w.Code != 404 {
			t.Fatal("wrong owner")
		}
	}
}
