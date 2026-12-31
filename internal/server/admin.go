/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"gitumi/web"
)

type adminError struct {
	status         int
	message, retry string
}

func (e *adminError) Error() string { return e.message }

func badAdminInput(reason string) *adminError {
	return &adminError{status: http.StatusBadRequest, message: reason}
}

var (
	errAdminConflict = &adminError{status: http.StatusConflict, message: "配置已变更，请刷新后重试"}
	errAdminOrigin   = &adminError{status: http.StatusForbidden, message: "请求验证失败，请刷新后重试"}
	errUnauthorized  = &adminError{status: http.StatusUnauthorized, message: "请使用有效的管理密码或令牌登录"}
	errAdminInput    = badAdminInput("请检查填写的内容")
	errAdminPaused   = badAdminInput("请先恢复全局发送")
)

func (a *adminSite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	oauthHeaders(w)
	w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
	if a == nil {
		http.NotFound(w, r)
		return
	}
	ip, ok := a.clientAddress(r)
	if !ok || r.URL.RawQuery != "" || r.URL.RawPath != "" {
		http.NotFound(w, r)
		return
	}
	if r.URL.Path == "/admin" || r.URL.Path == "/admin/" {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.NotFound(w, r)
			return
		}
		shell, err := fs.ReadFile(web.Files(), "admin.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if r.Method == http.MethodGet {
			_, _ = w.Write(shell)
		}
		return
	}
	action, ok := strings.CutPrefix(r.URL.Path, "/api/admin/")
	if !ok || action == "" || strings.Contains(action, "/") {
		http.NotFound(w, r)
		return
	}
	if err := a.handleAdmin(w, r, action, ip); err != nil {
		var problem *adminError
		if !errors.As(err, &problem) {
			fail(w, http.StatusServiceUnavailable, "管理服务暂时不可用")
			return
		}
		if problem.retry != "" {
			w.Header().Set("Retry-After", problem.retry)
		}
		fail(w, problem.status, problem.message)
	}
}

func adminJSON(w http.ResponseWriter, r *http.Request, out any) error {
	controller := http.NewResponseController(w)
	if controller.SetReadDeadline(time.Now().Add(5*time.Second)) == nil {
		defer controller.SetReadDeadline(time.Time{})
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 8192))
	if err != nil {
		var large *http.MaxBytesError
		if errors.As(err, &large) {
			return &adminError{status: http.StatusRequestEntityTooLarge, message: "请求过大"}
		}
		return errAdminInput
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || raw[0] != '{' || !utf8.Valid(raw) {
		return errAdminInput
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(out) != nil || dec.Decode(new(any)) != io.EOF {
		return errAdminInput
	}
	return nil
}

func (a *adminSite) handleAdmin(w http.ResponseWriter, r *http.Request, action, ip string) error {
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "none" && site != "same-origin" {
		return errAdminOrigin
	}
	if action == "state" && r.Method != http.MethodGet || action != "state" && r.Method != http.MethodPost {
		return &adminError{status: http.StatusMethodNotAllowed, message: "无效的请求方法"}
	}
	if r.Method == http.MethodPost {
		if len(r.Header.Values("Origin")) != 1 || r.Header.Get("Origin") != a.origin {
			return errAdminOrigin
		}
		content, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || content != "application/json" || len(r.Header.Values("Content-Type")) != 1 {
			return &adminError{status: http.StatusUnsupportedMediaType, message: "仅支持 JSON 请求"}
		}
	}
	var session adminSession
	var err error
	if action == "login" {
		session, err = a.login(w, r, ip)
	} else {
		session, err = a.authenticate(r)
	}
	if err != nil {
		return err
	}
	switch action {
	case "login", "state":
	case "logout":
		if err := adminJSON(w, r, &struct{}{}); err != nil {
			return err
		}
		return a.logout(w, session)
	case "connect", "verify", "test", "rule", "removeRule", "rename", "removeBot", "pause":
		if err = a.reserve(rateBudget{"write:" + session.id, 10, 60}); err != nil {
			return err
		}
		cfg, err := a.config()
		if err != nil {
			return err
		}
		switch action {
		case "connect":
			return a.connect(w, r, session, cfg)
		case "verify":
			err = a.verify(w, r, session, cfg)
		case "test":
			var input struct{ ID string }
			if err = adminJSON(w, r, &input); err == nil {
				err = a.testRobot(r.Context(), cfg, input.ID)
			}
		default:
			err = a.edit(w, r, cfg, action)
		}
		if err != nil {
			return err
		}
	default:
		http.NotFound(w, r)
		return nil
	}
	out, err := a.state(session.csrf)
	if err != nil {
		return err
	}
	reply(w, http.StatusOK, out)
	return nil
}

func validAdminName(name string, limit int) bool {
	lower := strings.ToLower(name)
	return name != "" && !strings.Contains(lower, "http://") && !strings.Contains(lower, "https://") && utf8.ValidString(name) && utf8.RuneCountInString(name) <= limit &&
		strings.IndexFunc(name, func(c rune) bool {
			return unicode.IsControl(c) || unicode.Is(unicode.Zl, c) || unicode.Is(unicode.Zp, c) || unicode.Is(unicode.Bidi_Control, c)
		}) < 0
}

func (cfg *adminConfig) checkName(id, name string) error {
	if !validAdminName(name, 26) {
		return badAdminInput("请输入有效的机器人备注")
	}
	for _, b := range cfg.Bots {
		if b.ID != id && strings.EqualFold(name, b.Name) {
			return badAdminInput("机器人备注已使用")
		}
	}
	return nil
}

func checkVersion(cfg *adminConfig, version *int64) error {
	if version == nil {
		return errAdminInput
	}
	if cfg.Version != *version {
		return errAdminConflict
	}
	return nil
}

func (a *adminSite) edit(w http.ResponseWriter, r *http.Request, cfg *adminConfig, action string) error {
	var in struct {
		Version  *int64
		ID, Name string
		Rule     adminRule
		Paused   *bool
	}
	if err := adminJSON(w, r, &in); err != nil {
		return err
	}
	if err := checkVersion(cfg, in.Version); err != nil {
		return err
	}
	switch action {
	case "rule":
		if err := a.setRule(cfg, in.Rule); err != nil {
			return err
		}
	case "removeRule":
		i := cfg.ruleIndex(in.ID)
		if i < 0 {
			return errAdminInput
		}
		cfg.Rules = slices.Delete(cfg.Rules, i, i+1)
	case "rename", "removeBot":
		i := cfg.botIndex(in.ID)
		if i < 0 {
			return errAdminInput
		}
		if action == "rename" {
			name := strings.TrimSpace(in.Name)
			if err := cfg.checkName(in.ID, name); err != nil {
				return err
			}
			cfg.Bots[i].Name = name
		} else {
			if cfg.Bots[i].Managed {
				return badAdminInput("请在部署端移除这个机器人")
			}
			for _, rule := range cfg.Rules {
				if rule.Bot == in.ID {
					return badAdminInput("请先移除关联的通知规则")
				}
			}
			cfg.Bots = slices.Delete(cfg.Bots, i, i+1)
		}
	case "pause":
		if in.Paused == nil {
			return errAdminInput
		}
		if *in.Paused == cfg.Paused {
			return a.stillActive(cfg.Version)
		}
		cfg.Paused = *in.Paused
		// Previously queued items and checkpoints cannot cross a pause.
		for i := range cfg.Rules {
			cfg.Rules[i].Revision = adminRandom(16)
		}
	}
	return saveConfig(a.root.db, cfg)
}

func (a *adminSite) setRule(cfg *adminConfig, r adminRule) error {
	r.Name = strings.TrimSpace(r.Name)
	r.Subject = strings.TrimSpace(r.Subject)
	src := a.source(r.Source)
	if !validAdminName(r.Name, 40) || src == nil || !src.validSubject(r.Subject) ||
		cfg.botIndex(r.Bot) < 0 || len(r.Events) == 0 || len(r.Events) > 6 {
		return errAdminInput
	}
	for i, kind := range r.Events {
		if slices.Contains(r.Events[:i], kind) {
			return errAdminInput
		}
		switch kind {
		case "open", "merge", "close", "issue", "resolve":
		case "star":
			if !src.validProject(r.Subject) {
				return badAdminInput("请选择有效的接收类型")
			}
		default:
			return errAdminInput
		}
	}
	rec := ruleRecord{adminRule: r, Revision: adminRandom(16)}
	if r.ID == "" {
		if len(cfg.Rules) >= 20 {
			return badAdminInput("最多可保存 20 条规则")
		}
		rec.ID = adminRandom(16)
		cfg.Rules = append([]ruleRecord{rec}, cfg.Rules...)
	} else {
		index := cfg.ruleIndex(r.ID)
		if index < 0 {
			return errAdminInput
		}
		old := cfg.Rules[index]
		if old.Source == r.Source && old.Subject == r.Subject && old.Bot == r.Bot &&
			old.Daily == r.Daily && old.Enabled == r.Enabled && slices.Equal(old.Events, r.Events) {
			rec.Revision = old.Revision
		}
		cfg.Rules[index] = rec
	}
	return nil
}
