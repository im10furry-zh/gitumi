/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	_ "modernc.org/sqlite"
)

type store struct{ *sql.DB }

type summary struct {
	ID      int64  `json:"id"`
	At      string `json:"at"`
	Count   int    `json:"count"`
	Open    int    `json:"open"`
	Merged  int    `json:"merged"`
	Partial bool   `json:"partial"`
}

type snapshot struct {
	feed
	Limit   int                `json:"limit"`
	ID      int64              `json:"id"`
	At      string             `json:"at"`
	Warning string             `json:"warning,omitempty"`
	RetryAt int64              `json:"retryAt,omitempty"`
	Changes map[string]changes `json:"changes"`
}

func openStore(path string) (*store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`PRAGMA busy_timeout=5000;
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS snapshots(
            id INTEGER PRIMARY KEY, login TEXT COLLATE NOCASE NOT NULL,
            synced TEXT NOT NULL, count INTEGER, opened INTEGER, merged INTEGER,
            partial INTEGER, body BLOB NOT NULL);
        CREATE INDEX IF NOT EXISTS latest ON snapshots(login,id DESC);
        CREATE TABLE IF NOT EXISTS profile_times(login TEXT PRIMARY KEY COLLATE NOCASE,checked INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS issue_pages(key TEXT PRIMARY KEY COLLATE NOCASE,checked INTEGER NOT NULL,body BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS readmes(repo TEXT PRIMARY KEY COLLATE NOCASE,checked INTEGER NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS lab_avatars(login TEXT PRIMARY KEY COLLATE NOCASE,src TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS lab_metadata(name TEXT PRIMARY KEY COLLATE NOCASE,checked INTEGER NOT NULL,body BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS changes(
            ref TEXT PRIMARY KEY, body BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS documents(ref TEXT PRIMARY KEY, markdown TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS repo_languages(
            repo TEXT PRIMARY KEY COLLATE NOCASE, at INTEGER, body BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS stars(repo TEXT, day TEXT, at INTEGER, count INTEGER, PRIMARY KEY(repo,day));
        CREATE TABLE IF NOT EXISTS repo_info(repo TEXT PRIMARY KEY COLLATE NOCASE, body BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS catalogs(login TEXT PRIMARY KEY COLLATE NOCASE, at INTEGER, body BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS star_history(repo TEXT PRIMARY KEY COLLATE NOCASE, body BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS avatars(
            login TEXT PRIMARY KEY COLLATE NOCASE, fetched INTEGER, format TEXT, image BLOB);
    `)
	if err != nil {
		db.Close()
		return nil, err
	}
	return &store{db}, nil
}

func (s *store) save(login string, f feed, now time.Time) error {
	data, err := json.Marshal(f)
	if err != nil {
		return err
	}
	tx, err := s.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var id int64
	var prev []byte
	err = tx.QueryRow("SELECT id,body FROM snapshots WHERE login=? ORDER BY id DESC LIMIT 1", login).Scan(&id, &prev)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	at := now.UTC().Format(time.RFC3339)
	for key, body := range f.Documents {
		if _, err = tx.Exec("INSERT OR IGNORE INTO documents VALUES(?,?)", key, body); err != nil {
			return err
		}
	}
	if bytes.Equal(prev, data) {
		_, err = tx.Exec("UPDATE snapshots SET synced=? WHERE id=?", at, id)
	} else {
		var opened, merged int
		for _, p := range f.Items {
			switch p.State {
			case "open":
				opened++
			case "merged":
				merged++
			}
		}
		_, err = tx.Exec(`INSERT INTO snapshots(login,synced,count,opened,merged,partial,body)
            VALUES(?,?,?,?,?,?,?)`, login, at, len(f.Items), opened, merged, f.Partial, data)
		if err == nil {
			_, err = tx.Exec(`DELETE FROM snapshots WHERE login=? AND id NOT IN
                (SELECT id FROM snapshots WHERE login=? ORDER BY id DESC LIMIT 30)`, login, login)
		}
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

func ref(p pull) string     { return fmt.Sprintf("%s#%d", p.Repo, p.Number) }
func version(p pull) string { return ref(p) + "@" + p.Updated }

func (s *store) readFeed(login string, id int64) (snapshot, error) {
	var out snapshot
	var data []byte
	err := s.QueryRow(`SELECT id,synced,body FROM snapshots WHERE login=? AND (?=0 OR id=?) ORDER BY id DESC LIMIT 1`,
		login, id, id).Scan(&out.ID, &out.At, &data)
	if err != nil {
		return out, err
	}
	if err = json.Unmarshal(data, &out.feed); err != nil {
		return out, err
	}
	// Older snapshots have no explicit page count.
	if out.Pages == 0 {
		out.Pages = max(1, (len(out.Items)+99)/100)
	}
	out.Limit = 1000
	if !bytes.Contains(data, []byte(`"hasMore":`)) {
		out.HasMore = out.Pages < 10 && out.Pages*100 < out.Total
	}
	return out, nil
}

func (s *store) read(login string, id int64) (snapshot, error) {
	out, err := s.readFeed(login, id)
	if err != nil {
		return out, err
	}
	var data []byte
	out.Changes = map[string]changes{}
	// A single query also covers snapshots with hundreds of pull requests.
	versions := make([]string, len(out.Items))
	for i, p := range out.Items {
		versions[i] = version(p)
	}
	keys, _ := json.Marshal(versions)
	rows, err := s.Query("SELECT ref,body FROM changes WHERE ref IN (SELECT value FROM json_each(?))", string(keys))
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var v string
		var c changes
		if err := rows.Scan(&v, &data); err != nil {
			return out, err
		}
		if err := json.Unmarshal(data, &c); err != nil {
			return out, err
		}
		out.Changes[v] = c
	}
	return out, rows.Err()
}

func (s *store) history(login string) ([]summary, error) {
	rows, err := s.Query("SELECT id,synced,count,opened,merged,partial FROM snapshots WHERE login=? ORDER BY id DESC", login)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	entries := []summary{}
	for rows.Next() {
		var x summary
		if err := rows.Scan(&x.ID, &x.At, &x.Count, &x.Open, &x.Merged, &x.Partial); err != nil {
			return nil, err
		}
		entries = append(entries, x)
	}
	return entries, rows.Err()
}
