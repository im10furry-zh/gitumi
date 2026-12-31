/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

const adminOrigin = "https://gitumi.example"

type adminFixture struct {
	*adminSite
	t           *testing.T
	token, csrf string
	cookie      *http.Cookie
	stamp       time.Time
	keys        feishuKeys
	sent        []string
	status      int
	answer      string
}

func setupAdmin(t *testing.T) *adminFixture {
	t.Helper()
	f := &adminFixture{t: t, stamp: time.Date(2026, 1, 7, 0, 30, 0, 0, time.UTC), token: adminRandom(32),
		keys: feishuKeys{"00000000-1111-2222-3333-444444444444", adminRandom(24)}, status: 200, answer: `{"code":0}`}
	value := sha256.Sum256([]byte(f.token))
	key := sha256.Sum256([]byte(adminRandom(32)))
	for _, name := range []string{"GITUMI_FEISHU_WEBHOOK", "GITUMI_FEISHU_WEBHOOK_FILE", "GITUMI_FEISHU_SECRET", "GITUMI_FEISHU_SECRET_FILE"} {
		t.Setenv(name, "")
		if err := os.Unsetenv(name); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("GITUMI_ADMIN_ENABLED", "true")
	t.Setenv("GITUMI_ADMIN_TOKEN_HASH", hex.EncodeToString(value[:]))
	t.Setenv("GITUMI_NOTIFY_KEY", hex.EncodeToString(key[:]))
	t.Setenv("GITUMI_NOTIFY_PREVIOUS_KEY", "")
	for _, k := range []string{"GITUMI_ADMIN_TOKEN_HASH_FILE", "GITUMI_NOTIFY_KEY_FILE", "GITUMI_NOTIFY_PREVIOUS_KEY_FILE"} {
		t.Setenv(k, "")
	}
	t.Setenv("GITUMI_PUBLIC_URL", adminOrigin)
	t.Setenv("GITUMI_ADMIN_TRUSTED_PROXIES", "192.0.2.1/32,2001:db8::1")
	root := &app{db: testStore(t), gh: github{base: "https://api.github.com", client: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("unexpected source request")
		return nil, nil
	})}}}
	var err error
	f.adminSite, err = newAdmin(root)
	if err != nil {
		t.Fatal(err)
	}
	f.now = func() time.Time { return f.stamp }
	f.client.Transport = roundTripFunc(f.feishu)
	return f
}

func (f *adminFixture) feishu(req *http.Request) (*http.Response, error) {
	f.t.Helper()
	if req.URL.String() != feishuBase+f.keys.hook || req.Method != "POST" || req.Header.Get("Authorization") != "" || req.Header.Get("Cookie") != "" {
		f.t.Fatal("unexpected notification request")
	}
	raw, err := io.ReadAll(req.Body)
	if err != nil || len(raw) > 20000 {
		f.t.Fatal("invalid notification size")
	}
	var payload struct {
		Timestamp, Sign string
		Type            string `json:"msg_type"`
		Content         struct{ Text string }
	}
	if json.Unmarshal(raw, &payload) != nil || payload.Type != "text" || payload.Content.Text == "" {
		f.t.Fatal("unexpected notification payload")
	}
	signed := hmac.New(sha256.New, []byte(payload.Timestamp+"\n"+f.keys.secret))
	if f.keys.secret == "" {
		if strings.Contains(string(raw), "timestamp") || strings.Contains(string(raw), `"sign"`) {
			f.t.Fatal("unsigned deployment included signature fields")
		}
	} else if payload.Sign != base64.StdEncoding.EncodeToString(signed.Sum(nil)) || payload.Timestamp != fmt.Sprint(f.stamp.Unix()) {
		f.t.Fatal("invalid Feishu signature")
	}
	f.sent = append(f.sent, payload.Content.Text)
	if f.status == 0 {
		return nil, io.ErrUnexpectedEOF
	}
	header := http.Header{}
	if f.status == 307 {
		header.Set("Location", "https://elsewhere.example")
	}
	return &http.Response{StatusCode: f.status, Header: header, Body: io.NopCloser(strings.NewReader(f.answer)), Request: req}, nil
}

func (f *adminFixture) request(action string, data any) *http.Request {
	method := http.MethodPost
	if action == "state" {
		method = http.MethodGet
	}
	body, _ := json.Marshal(data)
	r := httptest.NewRequest(method, adminOrigin+"/api/admin/"+action, bytes.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", adminOrigin)
	if f.cookie != nil {
		r.AddCookie(f.cookie)
		r.Header.Set("X-CSRF-Token", f.csrf)
	}
	return r
}

func (f *adminFixture) check(want int, r *http.Request) *httptest.ResponseRecorder {
	f.t.Helper()
	w := httptest.NewRecorder()
	f.ServeHTTP(w, r)
	if w.Code != want {
		f.t.Fatalf("%s got %d expected %d", r.URL.Path, w.Code, want)
	}
	if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") || !strings.Contains(w.Header().Get("X-Robots-Tag"), "noindex") {
		f.t.Fatal("cache or indexing protection missing")
	}
	for _, secret := range []string{f.keys.hook, f.keys.secret, f.token} {
		if secret != "" && strings.Contains(w.Body.String(), secret) {
			f.t.Fatal("credential leaked in API response")
		}
	}
	return w
}

func (f *adminFixture) stateFrom(action string, data any) adminState {
	f.t.Helper()
	w := f.check(200, f.request(action, data))
	var s adminState
	if err := json.Unmarshal(w.Body.Bytes(), &s); err != nil || s.CSRF == "" || len(s.Sources) == 0 || s.Sources[0].ID != "" || s.Rules == nil || s.Logs == nil || s.Bots == nil {
		f.t.Fatal("invalid admin state")
	}
	if action == "login" {
		cookies := w.Result().Cookies()
		if len(cookies) != 1 {
			f.t.Fatal("session cookie missing")
		}
		c := cookies[0]
		if c.Name != adminCookie || !c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Path != "/" || c.Domain != "" || c.MaxAge != sessionLife {
			f.t.Fatal("invalid admin session cookie")
		}
		f.cookie = c
		f.csrf = s.CSRF
	}
	return s
}

func (f *adminFixture) loginOwner() adminState {
	f.t.Helper()
	return f.stateFrom("login", map[string]string{"token": f.token})
}

func (f *adminFixture) candidate(version int64, id string) map[string]any {
	return map[string]any{"version": version, "id": id, "name": "研发动态", "webhook": feishuBase + f.keys.hook, "secret": f.keys.secret}
}

func (f *adminFixture) challenge(version int64, id string) map[string]any {
	f.t.Helper()
	w := f.check(200, f.request("connect", f.candidate(version, id)))
	var result struct {
		Challenge string
		ExpiresAt int64
	}
	if json.Unmarshal(w.Body.Bytes(), &result) != nil || result.ExpiresAt != f.stamp.Unix()+300 || result.Challenge == "" {
		f.t.Fatal("invalid verification response")
	}
	text := f.sent[len(f.sent)-1]
	code := regexp.MustCompile(`\b\d{6}\b`).FindString(text)
	if code == "" || strings.Contains(text, "研发动态") {
		f.t.Fatal("invalid verification message")
	}
	return map[string]any{"version": version, "challenge": result.Challenge, "code": code}
}

func (f *adminFixture) activeBot() adminState {
	f.t.Helper()
	s := f.loginOwner()
	return f.stateFrom("verify", f.challenge(s.Version, ""))
}

func TestAdminSiteAndProxy(t *testing.T) {
	f := setupAdmin(t)
	t.Setenv("GITUMI_DB", ":memory:")
	t.Setenv("GITUMI_SOURCES", "")
	t.Setenv("GITUMI_THEME", "")
	for _, enabled := range []bool{false, true} {
		t.Setenv("GITUMI_ADMIN_ENABLED", fmt.Sprint(enabled))
		app, err := Open()
		if err != nil {
			t.Fatal(err)
		}
		for path, success := range map[string]int{"/admin": 200, "/admin/": 200, "/admin.html": 404, "/api/admin/state": 401, "/admin?token=redacted": 404, "/admin/page": 404} {
			r := httptest.NewRequest("GET", adminOrigin+path, nil)
			w := httptest.NewRecorder()
			app.ServeHTTP(w, r)
			want := 404
			if enabled {
				want = success
			}
			if w.Code != want || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
				t.Fatalf("%s got %d want %d", path, w.Code, want)
			}
			if w.Code == 200 && (!strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") || strings.Contains(w.Body.String(), "initial-feed")) {
				t.Fatal("unexpected admin shell")
			}
		}
		if err := app.Close(); err != nil {
			t.Fatal(err)
		}
	}

	r := f.request("state", nil)
	r.TLS = nil
	r.RemoteAddr = "192.0.2.2:1253"
	r.Header.Set("X-Forwarded-Proto", "https")
	r.Header.Set("X-Forwarded-For", "192.0.2.4, 192.0.2.5, 2001:db8::1")
	f.check(404, r)
	r.RemoteAddr = "192.0.2.1:1253"
	f.check(401, r)
	if ip, ok := f.clientAddress(r); !ok || ip != "192.0.2.5" {
		t.Fatal("untrusted proxy address selected")
	}
	r.Host = "other.example"
	f.check(404, r)
	for _, value := range []string{"", "http://gitumi.example", adminOrigin + "/path", "https://user@example.com"} {
		t.Setenv("GITUMI_PUBLIC_URL", value)
		if _, err := newAdmin(f.root); err == nil {
			t.Fatal("expected invalid admin origin")
		}
	}
}

func TestAdminDirectPassword(t *testing.T) {
	f := setupAdmin(t)
	f.loginOwner()
	password := " 临时密码@Example! "
	hash := fmt.Sprintf("%X", sha256.Sum256([]byte(password)))
	reload := func() {
		t.Helper()
		site, err := newAdmin(f.root)
		if err != nil {
			t.Fatal(err)
		}
		f.adminSite = site
		f.now = func() time.Time { return f.stamp }
	}
	for _, invalid := range []string{"", "   short   ", strings.Repeat("🔑", 7), strings.Repeat("a", 257), "line one\nmore", strings.ToUpper(os.Getenv("GITUMI_NOTIFY_KEY"))} {
		t.Setenv("GITUMI_ADMIN_TOKEN_HASH", invalid)
		if _, err := newAdmin(f.root); err == nil {
			t.Fatal("invalid administrator credential accepted")
		}
	}
	t.Setenv("GITUMI_ADMIN_TOKEN_HASH", password)
	reload()
	f.check(401, f.request("state", nil))
	for _, wrong := range []string{f.token, hash, strings.TrimSpace(password)} {
		f.check(401, f.request("login", map[string]string{"token": wrong}))
	}
	f.token = password
	f.loginOwner()
	t.Setenv("GITUMI_ADMIN_TOKEN_HASH", hash)
	reload()
	f.check(200, f.request("state", nil))
	f.check(401, f.request("login", map[string]string{"token": hash}))
	f.loginOwner()
}

func TestAdminCustomPassword(t *testing.T) {
	f := setupAdmin(t)
	f.loginOwner()
	password := " 测试用 passphrase! 🗝️ "
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte(password)))
	t.Setenv("GITUMI_ADMIN_TOKEN_HASH", hash)
	site, err := newAdmin(f.root)
	if err != nil {
		t.Fatal(err)
	}
	f.adminSite = site
	f.now = func() time.Time { return f.stamp }
	f.check(401, f.request("state", nil))
	for _, wrong := range []string{f.token, hash, strings.TrimSpace(password)} {
		f.check(401, f.request("login", map[string]string{"token": wrong}))
	}
	f.token = password
	f.loginOwner()
	f.check(200, f.request("state", nil))

	for _, blank := range []string{"", "   "} {
		digest := sha256.Sum256([]byte(blank))
		f.digest = digest[:]
		f.check(401, f.request("login", map[string]string{"token": blank}))
	}
}

func TestAdminLoginBudget(t *testing.T) {
	f := setupAdmin(t)
	r := f.request("login", map[string]string{"token": f.token})
	r.Header.Set("Origin", "https://other.example")
	f.check(403, r)
	f.check(413, f.request("login", map[string]string{"token": strings.Repeat("x", 9000)}))
	f.stamp = f.stamp.Add(15 * time.Minute)
	var wg sync.WaitGroup
	statuses := make(chan int, 7)
	for range 7 {
		wg.Go(func() {
			w := httptest.NewRecorder()
			f.ServeHTTP(w, f.request("login", map[string]string{"token": "wrong"}))
			statuses <- w.Code
		})
	}
	wg.Wait()
	close(statuses)
	got := map[int]int{}
	for code := range statuses {
		got[code]++
	}
	if got[401] != 5 || got[429] != 2 {
		t.Fatalf("incorrect login limits %v", got)
	}
	blocked := f.check(429, f.request("login", map[string]string{"token": f.token}))
	if blocked.Header().Get("Retry-After") != "900" {
		t.Fatal("missing server retry time")
	}
	f.stamp = f.stamp.Add(15 * time.Minute)
	f.loginOwner()
	f.check(200, f.request("state", nil))
}

func TestAdminSessionIsolation(t *testing.T) {
	f := setupAdmin(t)
	first := f.loginOwner()
	request := f.request("pause", map[string]any{"version": first.Version, "paused": true})
	request.Header.Del("X-CSRF-Token")
	f.check(403, request)
	request = f.request("state", nil)
	request.Header.Set("Sec-Fetch-Site", "cross-site")
	f.check(403, request)
	f.stamp = f.stamp.Add(30 * time.Minute)
	f.check(401, f.request("state", nil))
	f.loginOwner()
	f.check(204, f.request("logout", struct{}{}))
	f.check(401, f.request("state", nil))
	f.loginOwner()
	f.digest[0] ^= 1
	f.check(401, f.request("state", nil))
	f.digest[0] ^= 1
	f.loginOwner()
	for range 16 {
		f.stamp = f.stamp.Add(29 * time.Minute)
		f.check(200, f.request("state", nil))
	}
	f.stamp = f.stamp.Add(16 * time.Minute)
	f.check(401, f.request("state", nil))
}

func TestAdminRobotConfirmation(t *testing.T) {
	f := setupAdmin(t)
	first := f.loginOwner()
	verification := f.challenge(first.Version, "")
	var stored string
	if err := f.root.db.QueryRow("SELECT id || session || proof || bot FROM admin_pending").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	for _, v := range []string{verification["challenge"].(string), f.token, f.keys.hook, f.keys.secret, f.cookie.Value} {
		if strings.Contains(stored, v) {
			t.Fatal("plaintext in pending verification")
		}
	}
	cookie, csrf := f.cookie, f.csrf
	f.loginOwner()
	f.check(400, f.request("verify", verification))
	f.cookie, f.csrf = cookie, csrf
	state := f.stateFrom("verify", verification)
	if len(state.Bots) != 1 || state.Bots[0].Name != "研发动态" {
		t.Fatal("verified bot missing")
	}
	verification["version"] = state.Version
	f.check(400, f.request("verify", verification))
	id := state.Bots[0].ID
	f.check(429, f.request("test", map[string]string{"id": id}))
	update := map[string]any{"version": state.Version, "id": id, "name": "合并提醒"}
	renamed := f.stateFrom("rename", update)
	if renamed.Bots[0].Name != "合并提醒" || len(f.sent) != 1 {
		t.Fatal("rename replaced credentials")
	}
	f.check(409, f.request("rename", update))
	f.stamp = f.stamp.Add(time.Minute)
	f.answer = `{"code":19021,"msg":"` + f.keys.secret + `"}`
	f.check(502, f.request("connect", f.candidate(renamed.Version, id)))
	f.answer = `{"code":0}`
	f.stamp = f.stamp.Add(time.Minute)
	final := f.stateFrom("test", map[string]string{"id": id})
	if final.Bots[0].Name != "合并提醒" || len(f.sent) != 3 || final.Logs[1].Result != "failed" {
		t.Fatal("failed replacement affected an existing binding")
	}
	if err := f.root.db.QueryRow("SELECT body FROM admin_config").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stored, f.keys.hook) || strings.Contains(stored, f.keys.secret) {
		t.Fatal("plaintext in persisted configuration")
	}
}

func TestAdminExpiryAndWrites(t *testing.T) {
	f := setupAdmin(t)
	state := f.loginOwner()
	challenge := f.challenge(state.Version, "")
	correct := challenge["code"].(string)
	challenge["code"] = "000000"
	if correct == "000000" {
		challenge["code"] = "111111"
	}
	for range 5 {
		f.check(400, f.request("verify", challenge))
	}
	challenge["code"] = correct
	f.check(400, f.request("verify", challenge))
	f.stamp = f.stamp.Add(time.Minute)
	challenge = f.challenge(state.Version, "")
	f.stamp = f.stamp.Add(5 * time.Minute)
	f.check(400, f.request("verify", challenge))
	if err := f.prune(f.stamp.Unix()); err != nil {
		t.Fatal(err)
	}
	for range 9 {
		f.check(400, f.request("removeRule", map[string]any{"id": "invalid", "version": state.Version}))
	}
	f.check(429, f.request("pause", map[string]any{"version": state.Version, "paused": true}))
}

func TestAdminRulesAndPause(t *testing.T) {
	f := setupAdmin(t)
	state := f.activeBot()
	id := state.Bots[0].ID
	rule := adminRule{Name: "代码变更", Subject: "demo", Bot: id, Enabled: true, Events: []string{"star"}}
	save := func() map[string]any { return map[string]any{"version": state.Version, "rule": rule} }
	f.check(400, f.request("rule", save()))
	rule.Subject = "demo/project"
	rule.Source = "unknown"
	f.check(400, f.request("rule", save()))
	rule.Source = ""
	state = f.stateFrom("rule", save())
	if len(state.Rules) != 1 || state.Rules[0].ID == "" {
		t.Fatal("rule not saved")
	}
	remove := func() map[string]any { return map[string]any{"version": state.Version, "id": id} }
	f.check(400, f.request("removeBot", remove()))
	state = f.stateFrom("pause", map[string]any{"version": state.Version, "paused": true})
	f.check(400, f.request("test", map[string]string{"id": id}))
	state = f.stateFrom("removeRule", map[string]any{"version": state.Version, "id": state.Rules[0].ID})
	state = f.stateFrom("removeBot", remove())
	if !state.Paused || len(state.Bots) != 0 || len(state.Rules) != 0 || len(f.sent) != 1 {
		t.Fatal("unexpected paused state")
	}
}

func TestAdminKeyRotationAndFiles(t *testing.T) {
	f := setupAdmin(t)
	f.activeBot()
	before, err := f.config()
	if err != nil {
		t.Fatal(err)
	}
	previous := os.Getenv("GITUMI_NOTIFY_KEY")
	t.Setenv("GITUMI_NOTIFY_KEY", "")
	t.Setenv("GITUMI_NOTIFY_KEY_FILE", os.DevNull)
	if _, err := newAdmin(f.root); err == nil {
		t.Fatal("empty secret file accepted")
	}
	t.Setenv("GITUMI_NOTIFY_KEY_FILE", "")
	key := sha256.Sum256([]byte(adminRandom(32)))
	t.Setenv("GITUMI_NOTIFY_KEY", hex.EncodeToString(key[:]))
	if _, err := newAdmin(f.root); err == nil {
		t.Fatal("missing previous key should not overwrite existing bots")
	}
	t.Setenv("GITUMI_NOTIFY_PREVIOUS_KEY", previous)
	next, err := newAdmin(f.root)
	if err != nil {
		t.Fatal(err)
	}
	after, err := next.config()
	if err != nil {
		t.Fatal(err)
	}
	b := after.Bots[0]
	keys, err := next.decryptRobot(b, next.cipher)
	if err != nil || keys != f.keys || bytes.Equal(b.Hook, before.Bots[0].Hook) || bytes.Equal(b.Secret, before.Bots[0].Secret) {
		t.Fatal("failed to re-encrypt credentials")
	}
	b.ID = adminRandom(16)
	if _, err := next.decryptRobot(b, next.cipher); err == nil {
		t.Fatal("ciphertext accepted for a different robot")
	}
	f.check(401, f.request("state", nil))
}

func TestAdminFeishuValidation(t *testing.T) {
	f := setupAdmin(t)
	hook := feishuBase + f.keys.hook
	for _, value := range []string{hook + "#a", hook + "?x=1", hook + "/", strings.Replace(hook, ".cn/", ".cn:8443/", 1), strings.Replace(hook, "open.feishu.cn", "elsewhere.example", 1)} {
		if _, err := inputKeys(value, f.keys.secret); err == nil {
			t.Fatal("unexpected webhook accepted")
		}
	}
	for _, tc := range []struct {
		status         int
		answer, result string
	}{
		{200, `{"code":0}`, "success"}, {200, `{"StatusCode":0}`, "success"},
		{200, `{"code":19021}`, "failed"}, {200, `{}`, "unknown"}, {307, "", "failed"},
		{500, "", "unknown"}, {429, "", "failed"}, {0, "", "unknown"},
	} {
		f.status, f.answer = tc.status, tc.answer
		if result := f.postFeishu(t.Context(), f.keys, "Gitumi"); result.result != tc.result {
			t.Errorf("%d returned %s want %s", tc.status, result.result, tc.result)
		}
	}
}
