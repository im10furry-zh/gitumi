/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestOAuthExchange(t *testing.T) {
	const origin = "https://site.example"
	const code = "one-time-code"
	const secret = "fixture-client-secret"
	const endpoint = "/api/github/oauth/token"
	verify := strings.Repeat("x", 43)
	payload := `{"code":"` + code + `","verifier":"` + verify + `"}`
	t.Setenv("GITUMI_PUBLIC_URL", origin+"/")
	t.Setenv("GITUMI_OAUTH_CLIENT_ID", "fixture-client")
	t.Setenv("GITUMI_OAUTH_CLIENT_SECRET", secret)
	var calls int
	answer := `{"access_token":"sample-token","token_type":"Bearer","scope":""}`
	status := 200
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Method != "POST" || r.URL.String() != tokenEndpoint || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || r.Header.Get("Accept") != "application/json" {
			t.Fatal("unexpected OAuth endpoint or headers")
		}
		if r.ParseForm() != nil || r.Form.Get("client_id") != "fixture-client" || r.Form.Get("client_secret") != secret ||
			r.Form.Get("code") != code || r.Form.Get("code_verifier") != verify || r.Form.Get("redirect_uri") != origin+oauthCallback {
			t.Fatal("invalid OAuth exchange parameters")
		}
		hdr := http.Header{}
		hdr.Set("Set-Cookie", "server=value")
		if status == 307 {
			hdr.Set("Location", "https://elsewhere.example")
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(answer)), Header: hdr, Request: r}, nil
	})
	// No database is installed. Any request to the feed or persistence
	// layer during the exchange would fail this test.
	h := (&app{gh: github{client: &http.Client{Transport: transport}, token: "fixture-data-only"}}).routes()
	check := func(w *httptest.ResponseRecorder, expected int) {
		t.Helper()
		if w.Code != expected || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" || len(w.Header().Values("Set-Cookie")) != 0 {
			t.Fatalf("unexpected OAuth response code or headers: %d", w.Code)
		}
		for _, marker := range []string{secret, code, verify, "fixture-data-only", "private_error"} {
			if strings.Contains(w.Body.String(), marker) {
				t.Fatal("sensitive content returned")
			}
		}
	}
	config := getResult(h, "/api/github/oauth")
	check(config, 200)
	if strings.TrimSpace(config.Body.String()) != `{"clientId":"fixture-client"}` {
		t.Fatal("client id missing")
	}
	html := getResult(h, oauthCallback+"?code="+code+"&state=from-browser")
	check(html, 200)
	if !strings.Contains(html.Body.String(), "id=\"root\"") || strings.Contains(html.Body.String(), "initial-feed") {
		t.Fatal("unexpected callback body")
	}
	post := func(src, mime, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, endpoint, strings.NewReader(body))
		r.Header.Set("Content-Type", mime)
		r.Header.Set("Origin", src)
		r.Header.Set("Cookie", "client=value")
		r.Header.Set("X-Forwarded-Host", "elsewhere.example")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	check(post("https://elsewhere.example", "application/json", payload), 403)
	check(post("", "application/json", payload), 403)
	check(post(origin, "text/plain", payload), 400)
	check(post(origin, "application/json", payload+"{}"), 400)
	check(post(origin, "application/json", strings.Replace(payload, verify, "short", 1)), 400)
	if calls != 0 {
		t.Fatal("invalid requests reached GitHub")
	}
	ok := post(origin, "application/json; charset=utf-8", payload)
	check(ok, 200)
	if strings.TrimSpace(ok.Body.String()) != `{"token":"sample-token"}` || calls != 1 {
		t.Fatal("expected a token only")
	}
	for _, raw := range []string{
		`{"access_token":"private_error","token_type":"bearer","scope":"repo"}`,
		`{"access_token":"private_error","token_type":"bearer"}`,
		`{"access_token":"private_error","token_type":"basic","scope":""}`,
		`{"error":"private_error"}`,
	} {
		answer = raw
		check(post(origin, "application/json", payload), 502)
	}
	status = 307
	before := calls
	check(post(origin, "application/json", payload), 502)
	if calls != before+1 {
		t.Fatal("exchange followed a redirect")
	}
}

func TestOAuthConfiguration(t *testing.T) {
	t.Setenv("GITUMI_PUBLIC_URL", "")
	t.Setenv("GITUMI_OAUTH_CLIENT_ID", "configured-without-secret")
	t.Setenv("GITUMI_OAUTH_CLIENT_SECRET", "")
	a := app{}
	var config map[string]string
	w := getResult(a.routes(), "/api/github/oauth")
	if json.Unmarshal(w.Body.Bytes(), &config) != nil || config["clientId"] != "" || len(config) != 1 {
		t.Fatal("login must be disabled until fully configured")
	}
	for raw, want := range map[string]string{
		"http://127.0.0.1:8787":  "http://127.0.0.1:8787",
		"http://localhost:5173":  "http://localhost:5173",
		"http://[::1]:8787":      "http://[::1]:8787",
		"https://public.example": "https://public.example",
		"http://public.example":  "",
	} {
		r := httptest.NewRequest("GET", raw+"/", nil)
		if got := oauthOrigin(r); got != want {
			t.Errorf("%s: wrong origin %q", raw, got)
		}
	}
}
func TestOAuthDiscovery(t *testing.T) {
	t.Setenv("GITUMI_OAUTH_CLIENT_ID", "My.App_2-example")
	t.Setenv("GITUMI_OAUTH_CLIENT_SECRET", "fixture-secret")
	t.Setenv("GITUMI_PUBLIC_URL", "https://website.example")
	a := app{db: testStore(t)}
	if err := a.db.save("alice", feed{User: profile{Login: "alice"}, Items: []pull{}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	check := func(expected bool) {
		t.Helper()
		h := a.routes()
		r := getResult(h, "/u/alice")
		text := r.Body.String()
		if r.Code != 200 || strings.Contains(text, "fixture-secret") || strings.Contains(text, "gitumi-oauth") != expected {
			t.Fatal("incorrect OAuth client metadata")
		}
		if expected && !strings.Contains(text, `<meta name="gitumi-oauth" content="My.App_2-example">`) {
			t.Fatal("expected the public client id")
		}
		if expected {
			if w := getResult(h, "/api/github/oauth/token"); w.Code != 405 {
				t.Fatal("token exchange requires POST")
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, oauthCallback, nil))
			if w.Code != 405 {
				t.Fatal("callback must be read only")
			}
		}
	}
	check(true)
	a.lab = &gitLab{sourceConfig: sourceConfig{ID: "test", URL: "https://git.example", Default: "alice"}}
	check(false)
	a.lab = nil
	t.Setenv("GITUMI_OAUTH_CLIENT_SECRET", "")
	check(false)
	t.Setenv("GITUMI_OAUTH_CLIENT_SECRET", "fixture-secret")
	t.Setenv("GITUMI_OAUTH_CLIENT_ID", `bad"><tag>`)
	check(false)
}
