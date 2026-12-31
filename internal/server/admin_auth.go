/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	adminCookie         = "__Host-gitumi-admin"
	adminCredentialName = "GITUMI_ADMIN_TOKEN_HASH"
	sessionIdle         = 30 * 60
	sessionLife         = 8 * 60 * 60
)

type adminSite struct {
	root           *app
	environment    feishuKeys
	managedBinding string
	origin         string
	proxies        []netip.Prefix
	digest, key    []byte
	cipher         cipher.AEAD
	client         *http.Client
	now            func() time.Time
}

func (s *Server) mountAdmin(root *app) {
	var a *adminSite
	if os.Getenv("GITUMI_ADMIN_ENABLED") == "true" {
		var err error
		a, err = newAdmin(root)
		if err != nil {
			// Keep the public site available without logging any settings.
			log.Print("Gitumi admin disabled: check the HTTPS origin, secrets, proxy addresses and database")
		} else {
			s.stopNotifications = a.startNotifications()
		}
	}
	mux := http.NewServeMux()
	for _, path := range []string{"/admin", "/admin/", "/admin.html", "/api/admin", "/api/admin/"} {
		mux.Handle(path, a)
	}
	mux.Handle("/", s.Handler)
	s.Handler = mux
}

var errAdminConfig = errors.New("invalid administrator configuration")

func secretText(name string) (string, bool, error) {
	raw, set := os.LookupEnv(name)
	path := os.Getenv(name + "_FILE")
	if path == "" {
		return raw, set, nil
	}
	if raw != "" {
		return "", true, errAdminConfig
	}
	file, err := os.Open(path)
	if err != nil {
		return "", true, errAdminConfig
	}
	defer file.Close()
	limit := 256
	if name == adminCredentialName {
		limit = 256*utf8.UTFMax + 3 // Allow a trailing CRLF and detect overflow.
	}
	data, err := io.ReadAll(io.LimitReader(file, int64(limit)))
	if err != nil || len(data) == limit {
		return "", true, errAdminConfig
	}
	if name == adminCredentialName {
		return strings.TrimSuffix(strings.TrimSuffix(string(data), "\n"), "\r"), true, nil
	}
	return strings.TrimSpace(string(data)), true, nil
}

func adminDigest() ([]byte, error) {
	raw, _, err := secretText(adminCredentialName)
	if err != nil {
		return nil, err
	}
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) == sha256.Size*2 {
		if value, err := hex.DecodeString(trimmed); err == nil {
			return value, nil
		}
	}
	if !utf8.ValidString(raw) || utf8.RuneCountInString(trimmed) < 8 || utf8.RuneCountInString(raw) > 256 || strings.ContainsAny(raw, "\r\n\x00") {
		return nil, errAdminConfig
	}
	digest := sha256.Sum256([]byte(raw))
	return digest[:], nil
}

func deploymentSecret(name string) ([]byte, error) {
	raw, _, err := secretText(name)
	if err != nil {
		return nil, err
	}
	value, err := hex.DecodeString(raw)
	if err != nil || len(value) != 32 || strings.ToLower(raw) != raw {
		return nil, errAdminConfig
	}
	return value, nil
}

func adminCipher(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func newAdmin(root *app) (*adminSite, error) {
	origin := strings.TrimSuffix(os.Getenv("GITUMI_PUBLIC_URL"), "/")
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || origin != "https://"+u.Host {
		return nil, errAdminConfig
	}
	digest, err := adminDigest()
	if err != nil {
		return nil, err
	}
	key, err := deploymentSecret("GITUMI_NOTIFY_KEY")
	if err != nil || hmac.Equal(digest, key) {
		return nil, errAdminConfig
	}
	box, err := adminCipher(key)
	if err != nil {
		return nil, err
	}
	a := &adminSite{root: root, origin: origin, key: key, digest: digest, cipher: box, now: time.Now,
		client: &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}
	if raw := os.Getenv("GITUMI_ADMIN_TRUSTED_PROXIES"); raw != "" {
		for piece := range strings.SplitSeq(raw, ",") {
			value := strings.TrimSpace(piece)
			prefix, err := netip.ParsePrefix(value)
			if err != nil {
				addr, err := netip.ParseAddr(value)
				if err != nil {
					return nil, errAdminConfig
				}
				addr = addr.Unmap()
				prefix = netip.PrefixFrom(addr, addr.BitLen())
			}
			if prefix.Bits() == 0 {
				return nil, errAdminConfig
			}
			a.proxies = append(a.proxies, prefix)
		}
	}
	if _, err = root.db.Exec(adminSchema); err != nil {
		return nil, err
	}
	if err = a.rotateKeys(); err != nil {
		return nil, err
	}
	if err = a.reconcileDeployment(); err != nil {
		return nil, err
	}
	return a, nil
}

func (a *adminSite) trusted(addr netip.Addr) bool {
	for _, p := range a.proxies {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

// Walk only the trusted end of a proxy chain. A browser cannot choose the
// bucket by prepending another address to X-Forwarded-For.
func (a *adminSite) clientAddress(r *http.Request) (string, bool) {
	if !strings.EqualFold("https://"+r.Host, a.origin) {
		return "", false
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return "", false
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return "", false
	}
	addr = addr.Unmap()
	trusted := a.trusted(addr)
	if r.TLS == nil && (!trusted || len(r.Header.Values("X-Forwarded-Proto")) != 1 || r.Header.Get("X-Forwarded-Proto") != "https") {
		return "", false
	}
	if trusted {
		chain := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
		for i := len(chain) - 1; i >= 0 && a.trusted(addr); i-- {
			next, err := netip.ParseAddr(strings.TrimSpace(chain[i]))
			if err != nil {
				break
			}
			addr = next.Unmap()
		}
	}
	return addr.String(), true
}

func adminRandom(size int) string {
	raw := make([]byte, size)
	rand.Read(raw)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func (a *adminSite) mac(purpose, data string) string {
	h := hmac.New(sha256.New, a.key)
	io.WriteString(h, a.origin+"\x00"+purpose+"\x00"+data)
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}

type adminSession struct {
	id, csrf string
}

func (a *adminSite) session(token string) adminSession {
	// Bind outstanding sessions to the current token digest as well as
	// the site key. Rotating either invalidates old cookies immediately.
	return adminSession{a.mac("session", string(a.digest)+token), a.mac("csrf", token)}
}

func setAdminCookie(w http.ResponseWriter, value string, lifetime int) {
	http.SetCookie(w, &http.Cookie{Name: adminCookie, Value: value, Path: "/", MaxAge: lifetime,
		HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode})
}

func (a *adminSite) authenticate(r *http.Request) (adminSession, error) {
	cookies := r.CookiesNamed(adminCookie)
	if len(cookies) != 1 || len(cookies[0].Value) != 43 {
		return adminSession{}, errUnauthorized
	}
	session := a.session(cookies[0].Value)
	if r.Method == http.MethodPost && (len(r.Header.Values("X-CSRF-Token")) != 1 ||
		!hmac.Equal([]byte(r.Header.Get("X-CSRF-Token")), []byte(session.csrf))) {
		return adminSession{}, errAdminOrigin
	}
	now := a.now().Unix()
	var valid int
	err := a.root.db.QueryRow(`UPDATE admin_sessions SET touched=?
        WHERE id=? AND touched>? AND created>? RETURNING 1`,
		now, session.id, now-sessionIdle, now-sessionLife).Scan(&valid)
	if errors.Is(err, sql.ErrNoRows) {
		return adminSession{}, errUnauthorized
	}
	return session, err
}

type rateBudget struct {
	key              string
	maximum, seconds int
}

// Reserve all relevant counters together, before egress. A rejected
// request must not consume capacity in another bucket.
func (a *adminSite) reserve(budgets ...rateBudget) error {
	tx, err := a.root.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := a.now().Unix()
	for _, b := range budgets {
		var count int
		var expires int64
		err = tx.QueryRow(`INSERT INTO admin_limits(bucket,used,expiry) VALUES(?,1,?)
            ON CONFLICT(bucket) DO UPDATE SET
                used=CASE WHEN expiry<=? THEN 1 ELSE used+1 END,
                expiry=CASE WHEN expiry<=? THEN excluded.expiry ELSE expiry END
            RETURNING used,expiry`, b.key, now+int64(b.seconds), now, now).Scan(&count, &expires)
		if err != nil {
			return err
		}
		if count > b.maximum {
			return adminLimit(expires - now)
		}
	}
	return tx.Commit()
}

func (a *adminSite) login(w http.ResponseWriter, r *http.Request, ip string) (adminSession, error) {
	key := "login:" + a.mac("address", ip)
	if err := a.reserve(rateBudget{"logins", 30, 60}, rateBudget{key, 5, 900}); err != nil {
		return adminSession{}, err
	}
	var in struct{ Token string }
	if err := adminJSON(w, r, &in); err != nil {
		return adminSession{}, err
	}
	digest := sha256.Sum256([]byte(in.Token))
	if strings.TrimSpace(in.Token) == "" || subtle.ConstantTimeCompare(digest[:], a.digest) != 1 {
		return adminSession{}, errUnauthorized
	}
	token := adminRandom(32)
	session := a.session(token)
	now := a.now().Unix()
	tx, err := a.root.db.Begin()
	if err != nil {
		return adminSession{}, err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("DELETE FROM admin_limits WHERE bucket=?", key); err != nil {
		return adminSession{}, err
	}
	if _, err = tx.Exec("DELETE FROM admin_sessions WHERE id NOT IN (SELECT id FROM admin_sessions ORDER BY created DESC,rowid DESC LIMIT 15)"); err != nil {
		return adminSession{}, err
	}
	if _, err = tx.Exec("INSERT INTO admin_sessions VALUES(?,?,?)", session.id, now, now); err != nil {
		return adminSession{}, err
	}
	if err = tx.Commit(); err != nil {
		return adminSession{}, err
	}
	setAdminCookie(w, token, sessionLife)
	return session, nil
}

func (a *adminSite) logout(w http.ResponseWriter, session adminSession) error {
	if _, err := a.root.db.Exec("DELETE FROM admin_sessions WHERE id=?; DELETE FROM admin_pending WHERE session=?", session.id, session.id); err != nil {
		return err
	}
	setAdminCookie(w, "", -1)
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func adminLimit(seconds int64) *adminError {
	return &adminError{status: http.StatusTooManyRequests, message: "操作过于频繁，请稍后重试", retry: strconv.FormatInt(max(1, seconds), 10)}
}
