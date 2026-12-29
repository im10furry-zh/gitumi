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
	"io/fs"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"gitumi/web"
)

const oauthCallback = "/oauth/github/callback"
const tokenEndpoint = "https://github.com/login/oauth/access_token"

var (
	oauthClientID = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,128}$`)
	authCode      = regexp.MustCompile(`^[a-zA-Z0-9._~-]{1,512}$`)
	verifier      = regexp.MustCompile(`^[a-zA-Z0-9._~-]{43,128}$`)
)

func oauthHeaders(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
}

// Use the configured public origin behind a proxy. Never derive a redirect
// URI from forwarded headers or a parameter supplied by an OAuth client.
func oauthOrigin(r *http.Request) string {
	value := os.Getenv("GITUMI_PUBLIC_URL")
	if value == "" {
		value = originFor(r)
	}
	u, err := url.Parse(value)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "" && u.Path != "/" {
		return ""
	}
	local := strings.EqualFold(u.Hostname(), "localhost") || net.ParseIP(u.Hostname()).IsLoopback()
	if u.Scheme != "https" && !(u.Scheme == "http" && local) {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func configuredClientID() string {
	id := os.Getenv("GITUMI_OAUTH_CLIENT_ID")
	if !oauthClientID.MatchString(id) || strings.TrimSpace(os.Getenv("GITUMI_OAUTH_CLIENT_SECRET")) == "" {
		return ""
	}
	return id
}

func (a *app) oauthRoutes(mux *http.ServeMux) {
	id := configuredClientID()
	secret := os.Getenv("GITUMI_OAUTH_CLIENT_SECRET")
	mux.HandleFunc("GET /api/github/oauth", func(w http.ResponseWriter, r *http.Request) {
		oauthHeaders(w)
		reply(w, http.StatusOK, map[string]string{"clientId": id})
	})
	mux.HandleFunc("GET "+oauthCallback, func(w http.ResponseWriter, r *http.Request) {
		oauthHeaders(w)
		w.Header().Set("X-Robots-Tag", "noindex, nofollow")
		shell, err := fs.ReadFile(web.Files(), "index.html")
		if err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(shell)
	})
	mux.HandleFunc("POST /api/github/oauth/token", func(w http.ResponseWriter, r *http.Request) {
		oauthHeaders(w)
		origin := oauthOrigin(r)
		if origin == "" || len(r.Header.Values("Origin")) != 1 || r.Header.Get("Origin") != origin {
			oauthFailure(w, http.StatusForbidden)
			return
		}
		if id == "" {
			oauthFailure(w, http.StatusServiceUnavailable)
			return
		}
		mimeType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || mimeType != "application/json" || r.URL.RawQuery != "" {
			oauthFailure(w, http.StatusBadRequest)
			return
		}
		var input struct{ Code, Verifier string }
		body := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
		body.DisallowUnknownFields()
		if body.Decode(&input) != nil || body.Decode(new(any)) != io.EOF || !authCode.MatchString(input.Code) || !verifier.MatchString(input.Verifier) {
			oauthFailure(w, http.StatusBadRequest)
			return
		}
		form := url.Values{
			"code": {input.Code}, "code_verifier": {input.Verifier},
			"client_id": {id}, "client_secret": {secret},
			"redirect_uri": {origin + oauthCallback},
		}
		upstream, err := http.NewRequestWithContext(r.Context(), http.MethodPost, tokenEndpoint, strings.NewReader(form.Encode()))
		if err != nil {
			oauthFailure(w, http.StatusBadGateway)
			return
		}
		upstream.Header.Set("Accept", "application/json")
		upstream.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		// A separate client excludes the server's data token, cookies and
		// redirects. No code, verifier or user token enters the shared store.
		client := http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		if a.gh.client != nil {
			client.Transport = a.gh.client.Transport
		}
		res, err := client.Do(upstream)
		if err != nil {
			oauthFailure(w, http.StatusBadGateway)
			return
		}
		defer res.Body.Close()
		var token struct {
			Access string  `json:"access_token"`
			Kind   string  `json:"token_type"`
			Scope  *string `json:"scope"`
			Error  string  `json:"error"`
		}
		if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 16384)).Decode(&token) != nil ||
			token.Error != "" || token.Scope == nil || *token.Scope != "" || !strings.EqualFold(token.Kind, "bearer") ||
			!authCode.MatchString(token.Access) {
			oauthFailure(w, http.StatusBadGateway)
			return
		}
		reply(w, http.StatusOK, map[string]string{"token": token.Access})
	})
}

func oauthFailure(w http.ResponseWriter, status int) {
	fail(w, status, "GitHub 登录失败")
}
