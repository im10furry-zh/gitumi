/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"database/sql"
	"encoding/json"
	"slices"
)

const adminSchema = `
    CREATE TABLE IF NOT EXISTS admin_config (
        id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, body BLOB NOT NULL
    );
    INSERT OR IGNORE INTO admin_config VALUES(1,0,'{}');
    CREATE TABLE IF NOT EXISTS admin_sessions (
        id TEXT PRIMARY KEY, created INTEGER NOT NULL, touched INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_limits (
        bucket TEXT PRIMARY KEY, used INTEGER NOT NULL, expiry INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_pending (
        id TEXT PRIMARY KEY, session TEXT NOT NULL, version INTEGER NOT NULL,
        expiry INTEGER NOT NULL, tries INTEGER NOT NULL, proof TEXT NOT NULL, bot BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_logs (
        id INTEGER PRIMARY KEY, body BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_cursors (
        rule TEXT PRIMARY KEY, revision TEXT NOT NULL, checked INTEGER NOT NULL, started INTEGER NOT NULL, stars INTEGER NOT NULL, bounded INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_queue (
        event TEXT PRIMARY KEY, binding TEXT NOT NULL, owners TEXT NOT NULL,
        due INTEGER NOT NULL, queued INTEGER NOT NULL, tries INTEGER NOT NULL,
        status TEXT NOT NULL, body BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS admin_due ON admin_queue(status,due);
    CREATE TABLE IF NOT EXISTS admin_blocked (binding TEXT PRIMARY KEY);
`

type adminRule struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Source  string   `json:"source"`
	Subject string   `json:"subject"`
	Bot     string   `json:"bot"`
	Events  []string `json:"events"`
	Daily   bool     `json:"daily"`
	Enabled bool     `json:"enabled"`
}

type ruleRecord struct {
	adminRule
	Revision string
}

type botInfo struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	TestedAt int64  `json:"testedAt"`
	Signed   bool   `json:"signed"`
	Managed  bool   `json:"managed"`
}

// Only the embedded botInfo is part of an API response.
type botRecord struct {
	botInfo
	Binding      string
	Hook, Secret []byte
}

type adminConfig struct {
	Version    int64 `json:"-"`
	Paused     bool
	Deployment string
	Rules      []ruleRecord
	Bots       []botRecord
}

func (cfg *adminConfig) botIndex(id string) int {
	return slices.IndexFunc(cfg.Bots, func(v botRecord) bool { return v.ID == id })
}

func (cfg *adminConfig) ruleIndex(id string) int {
	return slices.IndexFunc(cfg.Rules, func(v ruleRecord) bool { return v.ID == id })
}

type adminLog struct {
	At     int64  `json:"at"`
	Bot    string `json:"bot"`
	Title  string `json:"title"`
	Kind   string `json:"kind"`
	Result string `json:"result"`
	Detail string `json:"detail"`
}

type adminSource struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type adminState struct {
	CSRF    string        `json:"csrf"`
	Version int64         `json:"version"`
	Paused  bool          `json:"paused"`
	Sources []adminSource `json:"sources"`
	Bots    []botInfo     `json:"bots"`
	Rules   []adminRule   `json:"rules"`
	Logs    []adminLog    `json:"logs"`
}

func (a *adminSite) source(id string) *app {
	if id == "" {
		return a.root
	}
	return a.root.labs[id]
}

func (a *adminSite) config() (*adminConfig, error) {
	var data []byte
	cfg := new(adminConfig)
	if err := a.root.db.QueryRow("SELECT version,body FROM admin_config WHERE id=1").Scan(&cfg.Version, &data); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, cfg); err != nil {
		return nil, err
	}
	return cfg, nil
}

func (a *adminSite) state(csrf string) (adminState, error) {
	cfg, err := a.config()
	if err != nil {
		return adminState{}, err
	}
	out := adminState{CSRF: csrf, Version: cfg.Version, Paused: cfg.Paused,
		Sources: []adminSource{{"", "GitHub"}}, Bots: []botInfo{}, Rules: []adminRule{}, Logs: []adminLog{}}
	for _, src := range a.root.sources {
		out.Sources = append(out.Sources, adminSource{src.ID, src.Name})
	}
	for _, b := range cfg.Bots {
		out.Bots = append(out.Bots, b.botInfo)
	}
	for _, r := range cfg.Rules {
		out.Rules = append(out.Rules, r.adminRule)
	}
	rows, err := a.root.db.Query("SELECT body FROM admin_logs ORDER BY id DESC LIMIT 100")
	if err != nil {
		return adminState{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var data []byte
		var item adminLog
		if err := rows.Scan(&data); err != nil {
			return adminState{}, err
		}
		if err := json.Unmarshal(data, &item); err != nil {
			return adminState{}, err
		}
		out.Logs = append(out.Logs, item)
	}
	return out, rows.Err()
}

type adminExecutor interface {
	Exec(string, ...any) (sql.Result, error)
}

func storeLog(db adminExecutor, item adminLog) error {
	data, err := json.Marshal(item)
	if err != nil {
		return err
	}
	if _, err = db.Exec("INSERT INTO admin_logs(body) VALUES(?)", data); err != nil {
		return err
	}
	_, err = db.Exec("DELETE FROM admin_logs WHERE id<=(SELECT max(id)-100 FROM admin_logs)")
	return err
}

func saveConfig(db adminExecutor, cfg *adminConfig) error {
	data, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	result, err := db.Exec("UPDATE admin_config SET version=version+1,body=? WHERE id=1 AND version=?", data, cfg.Version)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return errAdminConflict
	}
	return nil
}

func (a *adminSite) prune(now int64) error {
	commands := []struct {
		sql  string
		args []any
	}{
		{"DELETE FROM admin_sessions WHERE touched<=? OR created<=?", []any{now - sessionIdle, now - sessionLife}},
		{"DELETE FROM admin_pending WHERE expiry<=? OR tries>=5 OR session NOT IN (SELECT id FROM admin_sessions)", []any{now}},
		{"DELETE FROM admin_limits WHERE expiry<=?", []any{now}},
		{"DELETE FROM admin_queue WHERE queued<?", []any{now - 72*3600}},
		{`DELETE FROM admin_blocked WHERE binding NOT IN
            (SELECT json_extract(value,'$.Binding') FROM admin_config,json_each(admin_config.body,'$.Bots'))`, nil},
		{`DELETE FROM admin_cursors WHERE rule NOT IN
            (SELECT json_extract(value,'$.id') FROM admin_config,json_each(admin_config.body,'$.Rules'))`, nil},
	}
	for _, c := range commands {
		if _, err := a.root.db.Exec(c.sql, c.args...); err != nil {
			return err
		}
	}
	return nil
}
