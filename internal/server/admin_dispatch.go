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
	"errors"
	"fmt"
)

type pendingEvent struct {
	queuedMessage
	id     string
	owners map[string]string
	tries  int
}

type notificationBatch struct {
	bot               botRecord
	tries             int
	title, kind       string
	immediate, digest []notice
	ids               []string
}

func (a *adminSite) pending(now int64) ([]pendingEvent, error) {
	rows, err := a.root.db.Query(`SELECT event,owners,tries,body FROM admin_queue
        WHERE status='pending' AND due<=? AND binding NOT IN (SELECT binding FROM admin_blocked)
        ORDER BY due,rowid LIMIT 500`, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var events []pendingEvent
	for rows.Next() {
		var e pendingEvent
		var raw, owners []byte
		if err := rows.Scan(&e.id, &owners, &e.tries, &raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &e.queuedMessage); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(owners, &e.owners); err != nil {
			return nil, err
		}
		events = append(events, e)
	}
	return events, rows.Err()
}

func (a *adminSite) matchedRule(cfg *adminConfig, e pendingEvent) *ruleRecord {
	var match *ruleRecord
	for i, r := range cfg.Rules {
		rev := e.owners[r.ID]
		if rev != "" && rev == a.revision(cfg, r) {
			match = &cfg.Rules[i]
			if !r.Daily {
				break
			}
		}
	}
	return match
}

func (a *adminSite) batches(cfg *adminConfig, now int64) ([]*notificationBatch, error) {
	events, err := a.pending(now)
	if err != nil {
		return nil, err
	}
	byBot := map[string]*notificationBatch{}
	var batches []*notificationBatch
	var stale []string
	for _, e := range events {
		r := a.matchedRule(cfg, e)
		if r == nil {
			stale = append(stale, e.id)
			continue
		}
		if r.Daily && digestTime(e.At) > now {
			continue
		}
		msg := notice{e.queuedMessage, a.source(r.Source)}
		if !msg.src.validProject(e.Repo) || e.Number <= 0 || msg.label() == "" {
			return nil, errAdminConfig
		}
		batch := byBot[r.Bot]
		if batch == nil {
			batch = &notificationBatch{bot: cfg.Bots[cfg.botIndex(r.Bot)], tries: e.tries, title: r.Name, kind: e.Kind}
			byBot[r.Bot] = batch
			batches = append(batches, batch)
		}
		if batch.tries != e.tries {
			continue
		}
		if r.Daily {
			batch.digest = append(batch.digest, msg)
		} else {
			batch.immediate = append(batch.immediate, msg)
		}
		batch.ids = append(batch.ids, e.id)
	}
	if len(stale) > 0 {
		ids, _ := json.Marshal(stale)
		_, err = a.root.db.Exec(`UPDATE admin_queue SET status='done' WHERE status='pending'
            AND event IN (SELECT value FROM json_each(?))
            AND (SELECT version FROM admin_config WHERE id=1)=?`, string(ids), cfg.Version)
	}
	return batches, err
}

// Claim the whole batch atomically. If the process exits between sending
// and recording a response, never blindly retry a possibly delivered item.
func (a *adminSite) claim(cfg *adminConfig, b *notificationBatch, now int64) (bool, error) {
	raw, _ := json.Marshal(b.ids)
	res, err := a.root.db.Exec(`UPDATE admin_queue SET status='claimed',due=?
        WHERE status='pending' AND due<=? AND event IN (SELECT value FROM json_each(?))
        AND (SELECT version FROM admin_config WHERE id=1)=?
        AND NOT EXISTS (SELECT 1 FROM admin_blocked WHERE binding=?)
        AND (SELECT count(*) FROM admin_queue WHERE status='pending' AND due<=?
             AND event IN (SELECT value FROM json_each(?)))=?`,
		now, now, string(raw), cfg.Version, b.bot.Binding, now, string(raw), len(b.ids))
	if err != nil {
		return false, err
	}
	count, err := res.RowsAffected()
	return count > 0, err
}

func (a *adminSite) complete(b *notificationBatch, res feishuResult, now int64) error {
	tx, err := a.root.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if res.blocked {
		if _, err = tx.Exec("INSERT OR IGNORE INTO admin_blocked VALUES(?)", b.bot.Binding); err != nil {
			return err
		}
	}
	status := "done"
	next := now
	if res.retryAt > now && b.tries < 2 {
		status = "pending"
		next = max(res.retryAt, now+(60<<b.tries))
	}
	ids, _ := json.Marshal(b.ids)
	_, err = tx.Exec(`UPDATE admin_queue SET status=?,tries=tries+1,due=?
        WHERE status='claimed' AND event IN (SELECT value FROM json_each(?))`, status, next, string(ids))
	if err != nil {
		return err
	}
	detail := res.detail
	if len(b.ids) > 1 {
		b.title = fmt.Sprintf("合并发送 · %d 条动态", len(b.ids))
		b.kind = "sync"
	}
	if len(b.immediate) == 0 {
		b.kind = "daily"
	}
	switch {
	case res.retryAt > now && b.tries >= 2:
		detail = "已达到重试上限。"
	case res.retryAt > now:
		detail = "飞书暂时限流，将稍后重试。"
	case res.blocked:
		detail = "飞书拒绝请求，已停止发送。请核对签名和安全设置，重新接入机器人。"
	case res.result == "unknown":
		detail = "发送结果未知，请核对群消息。不会自动重发。"
	case res.result == "success":
		detail = fmt.Sprintf("飞书已确认接收 %d 条动态。", len(b.ids))
	}
	if err = storeLog(tx, adminLog{now, b.bot.ID, b.title, b.kind, res.result, detail}); err != nil {
		return err
	}
	return tx.Commit()
}

func (a *adminSite) dispatch(ctx context.Context, cfg *adminConfig, now int64) error {
	if cfg.Paused {
		return nil
	}
	batches, err := a.batches(cfg, now)
	if err != nil {
		return err
	}
	for _, b := range batches {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		keys, err := a.credentials(b.bot)
		if err != nil {
			return err
		}
		if err = a.reserve(a.deliveryBudgets(keys.hook, false)...); err != nil {
			var problem *adminError
			if errors.As(err, &problem) && problem.status == 429 {
				continue
			}
			return err
		}
		ok, err := a.claim(cfg, b, now)
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		res := a.postFeishu(ctx, keys, b.message(a.origin))
		if err = a.complete(b, res, a.now().Unix()); err != nil {
			return err
		}
	}
	return nil
}
