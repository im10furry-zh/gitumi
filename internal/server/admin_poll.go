/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Collection is driven only by this timer. A public page visit or a manual
// feed refresh cannot create, advance or dispatch a notification.
func (a *adminSite) startNotifications() func() {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			now := a.now()
			timer := time.NewTimer(time.Minute - now.Sub(now.Truncate(time.Minute)))
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
				if err := a.runNotifications(ctx); err != nil && ctx.Err() == nil && err != errAdminConflict {
					log.Print("Gitumi notifications: unable to complete a scheduled check")
				}
			}
		}
	}()
	return func() { cancel(); <-done }
}

func (a *adminSite) runNotifications(ctx context.Context) error {
	now := a.now().Unix()
	if err := a.prune(now); err != nil {
		return err
	}
	cfg, err := a.config()
	if err != nil || cfg.Paused {
		return err
	}
	if now/60%15 == 0 {
		poll, cancel := context.WithTimeout(ctx, 2*time.Minute)
		err = a.poll(poll, cfg, now)
		cancel()
		if err != nil {
			return err
		}
	}
	return a.dispatch(ctx, cfg, a.now().Unix())
}

type pollRule struct {
	ruleRecord
	revision, binding string
	bounded           bool
	checked, started  int64
	stars             int
}

type pollGroup struct {
	changeQuery
	src   *app
	rules []pollRule
	last  int64
}

// Revision changes invalidate outstanding work without relying on process
// memory. Renaming a robot leaves its binding and all cursors intact.
func (a *adminSite) revision(cfg *adminConfig, r ruleRecord) string {
	bot := cfg.botIndex(r.Bot)
	src := a.source(r.Source)
	if bot < 0 || src == nil || !r.Enabled || cfg.Paused {
		return ""
	}
	return r.Revision + ":" + cfg.Bots[bot].Binding + ":" + src.webBase()
}

func (a *adminSite) groups(cfg *adminConfig, now int64) ([]*pollGroup, error) {
	groups := []*pollGroup{}
	bySource := map[string]*pollGroup{}
	blocked, err := a.blocked()
	if err != nil {
		return nil, err
	}
	for _, r := range cfg.Rules {
		rev := a.revision(cfg, r)
		if rev == "" {
			continue
		}
		binding := cfg.Bots[cfg.botIndex(r.Bot)].Binding
		if blocked[binding] {
			continue
		}
		key := r.Source + ":" + strings.ToLower(r.Subject)
		group := bySource[key]
		if group == nil {
			group = &pollGroup{last: now, src: a.source(r.Source), changeQuery: changeQuery{subject: r.Subject, since: now, until: now}}
			bySource[key] = group
			groups = append(groups, group)
		}
		item := pollRule{ruleRecord: r, binding: binding, revision: rev, started: now, stars: -1}
		err := a.root.db.QueryRow("SELECT checked,started,stars,bounded FROM admin_cursors WHERE rule=? AND revision=?", r.ID, rev).Scan(&item.checked, &item.started, &item.stars, &item.bounded)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		group.last = min(group.last, item.checked)
		if item.checked > 0 {
			since := max(item.started, item.checked-600)
			if item.bounded {
				since = item.checked + 1
			}
			group.since = min(group.since, since)
		}
		for _, kind := range r.Events {
			switch kind {
			case "star":
				group.stars = true
			case "issue", "resolve":
				group.issues = group.issues || item.checked > 0
			default:
				group.prs = group.prs || item.checked > 0
			}
		}
		group.rules = append(group.rules, item)
	}
	slices.SortStableFunc(groups, func(l, r *pollGroup) int { return cmp.Compare(l.last, r.last) })
	return groups, nil
}

func (a *adminSite) poll(ctx context.Context, cfg *adminConfig, now int64) error {
	groups, err := a.groups(cfg, now)
	if err != nil {
		return err
	}
	budget := collectionBudget{search: 8, stars: 10}
	if a.root.gh.token != "" {
		budget.search = 24
	}
	for _, group := range groups {
		group.budget = &budget
		if ctx.Err() != nil {
			break
		}
		if err := a.stillActive(cfg.Version); err != nil {
			return err
		}
		changes := changeSet{through: now}
		if group.prs || group.issues || group.stars {
			changes, err = group.src.collectChanges(ctx, group.changeQuery)
			if err == errPollBudget {
				continue
			}
			if err != nil {
				detail := "未能完整读取公开动态，已保留上次采集进度。"
				if err == errQuota {
					detail = "数据源暂时限流，将在额度恢复后继续。"
				}
				first := group.rules[0]
				// Log at most one failed sync per subject each hour.
				if err := a.reserve(rateBudget{"sync:" + first.ID, 1, 3600}); err != nil {
					var problem *adminError
					if errors.As(err, &problem) && problem.status == 429 {
						continue
					}
					return err
				}
				if err := storeLog(a.root.db, adminLog{now, first.Bot, first.Name, "sync", "failed", detail}); err != nil {
					return err
				}
				continue
			}
		}
		if err := a.enqueue(cfg, group, changes); err != nil {
			return err
		}
	}
	return nil
}

// The 09:00 UTC+8 boundary is 01:00 UTC. An event on the boundary belongs
// to the next digest.
func digestTime(at int64) int64 {
	return (at-3600)/86400*86400 + 86400 + 3600
}

type queuedMessage struct {
	At     int64
	Kind   string
	Repo   string
	Title  string
	Number int
}

func queueEvent(tx *sql.Tx, r pollRule, change activity, now int64) error {
	if change.at < max(r.started+1, r.checked-600) || !slices.Contains(r.Events, change.kind) {
		return nil
	}
	due := now
	if r.Daily {
		due = digestTime(change.at)
	}
	// Personal and repository rules may describe the very same event.
	// The destination is part of the key, the matching rule is not.
	at := change.at
	if change.kind == "star" {
		at = 0
	}
	id := fmt.Sprintf("%s:%s:%s:%d:%s:%d", r.Source, r.binding, strings.ToLower(change.repo), change.number, change.kind, at)
	data, err := json.Marshal(queuedMessage{change.at, change.kind, change.repo, change.title, change.number})
	if err != nil {
		return err
	}
	owners, _ := json.Marshal(map[string]string{r.ID: r.revision})
	_, err = tx.Exec(`INSERT INTO admin_queue VALUES(?,?,?,?,?,0,'pending',?)
         ON CONFLICT(event) DO UPDATE SET owners=json_patch(owners,excluded.owners),due=min(due,excluded.due)
         WHERE status='pending' AND tries=0`, id, r.binding, string(owners), due, now, data)
	return err
}

// Advance the checkpoint only after the complete source window and all
// corresponding queue entries have been durably recorded.
func (a *adminSite) enqueue(cfg *adminConfig, g *pollGroup, changes changeSet) error {
	tx, err := a.root.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var version int64
	if err = tx.QueryRow("SELECT version FROM admin_config WHERE id=1").Scan(&version); err != nil {
		return err
	}
	if version != cfg.Version {
		return errAdminConflict
	}
	now := g.until
	for _, r := range g.rules {
		stars := r.stars
		if r.checked != 0 {
			for _, event := range changes.activity {
				if event.at > changes.through {
					continue
				}
				if err := queueEvent(tx, r, event, now); err != nil {
					return err
				}
			}
			if r.stars >= 0 && changes.stars/100 > r.stars/100 {
				milestone := changes.stars / 100 * 100
				star := activity{now, r.Subject, "star", strconv.Itoa(milestone) + " Stars", milestone}
				if err := queueEvent(tx, r, star, now); err != nil {
					return err
				}
			}
		}
		if slices.Contains(r.Events, "star") {
			stars = max(stars, changes.stars)
		}
		through := max(changes.through, r.checked, r.started)
		if _, err = tx.Exec(`INSERT OR REPLACE INTO admin_cursors VALUES(?,?,?,?,?,?)`,
			r.ID, r.revision, through, r.started, stars, through < now); err != nil {
			return err
		}
	}
	return tx.Commit()
}
func (a *adminSite) blocked() (map[string]bool, error) {
	rows, err := a.root.db.Query("SELECT binding FROM admin_blocked")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	values := map[string]bool{}
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		values[v] = true
	}
	return values, rows.Err()
}
