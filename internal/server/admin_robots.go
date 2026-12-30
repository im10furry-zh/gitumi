/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strings"
)

// Compare the configuration once more after acquiring an outbound budget.
// No network operation holds a lock on the public snapshots database.
func (a *adminSite) stillActive(version int64) error {
	var current int64
	if err := a.root.db.QueryRow("SELECT version FROM admin_config WHERE id=1").Scan(&current); err != nil {
		return err
	}
	if current != version {
		return errAdminConflict
	}
	return nil
}

func (a *adminSite) robotTest(ctx context.Context, cfg *adminConfig, b botRecord, keys feishuKeys, code string) error {
	if cfg.Paused {
		return errAdminPaused
	}
	budgets := a.deliveryBudgets(keys.hook, true)
	budgets = append(budgets, rateBudget{"test-id:" + b.ID, 1, 60})
	if err := a.reserve(budgets...); err != nil {
		return err
	}
	if err := a.stillActive(cfg.Version); err != nil {
		return err
	}
	title, body := "连接测试", "Gitumi · 连接测试"
	if code != "" {
		title = "接入验证"
		body = "Gitumi · 飞书群验证码 " + code + "，5 分钟内有效。仅在你发起接入的 Gitumi 管理后台填写。"
	}
	res := a.postFeishu(ctx, keys, body)
	now := a.now().Unix()
	if err := storeLog(a.root.db, adminLog{now, b.ID, title, "test", res.result, res.detail}); err != nil {
		return err
	}
	return res.failure(now)
}

func (a *adminSite) testRobot(ctx context.Context, cfg *adminConfig, id string) error {
	i := cfg.botIndex(id)
	if i < 0 {
		return errAdminInput
	}
	b := cfg.Bots[i]
	keys, err := a.credentials(b)
	if err != nil {
		return err
	}
	if err = a.robotTest(ctx, cfg, b, keys, ""); err != nil {
		return err
	}
	cfg.Bots[i].TestedAt = a.now().Unix()
	return saveConfig(a.root.db, cfg)
}

func (a *adminSite) connect(w http.ResponseWriter, r *http.Request, session adminSession, cfg *adminConfig) error {
	var input struct {
		Version                   *int64
		ID, Name, Webhook, Secret string
	}
	if err := adminJSON(w, r, &input); err != nil {
		return err
	}
	if err := checkVersion(cfg, input.Version); err != nil {
		return err
	}
	if cfg.Paused {
		return errAdminPaused
	}
	input.Name = strings.TrimSpace(input.Name)
	if err := cfg.checkName(input.ID, input.Name); err != nil {
		return err
	}
	if input.ID == "" {
		if len(cfg.Bots) >= 8 {
			return badAdminInput("最多可接入 8 个机器人")
		}
		input.ID = adminRandom(16)
	} else if cfg.botIndex(input.ID) < 0 {
		return errAdminInput
	}
	keys, err := inputKeys(input.Webhook, input.Secret)
	if err != nil {
		return err
	}
	for _, other := range cfg.Bots {
		if other.ID == input.ID {
			continue
		}
		existing, err := a.credentials(other)
		if err != nil {
			return err
		}
		if existing.hook == keys.hook {
			return badAdminInput("该机器人已接入")
		}
	}

	b := botRecord{botInfo: botInfo{ID: input.ID, Name: input.Name}, Binding: adminRandom(16)}
	a.encryptRobot(&b, keys)
	value, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return err
	}
	code := fmt.Sprintf("%06d", value.Int64())
	if err = a.robotTest(r.Context(), cfg, b, keys, code); err != nil {
		return err
	}
	b.TestedAt = a.now().Unix()
	data, err := json.Marshal(b)
	if err != nil {
		return err
	}
	id := adminRandom(24)
	token := a.mac("challenge", id)
	proof := a.mac("verify", session.id+token+code+string(data))
	expires := b.TestedAt + 300
	tx, err := a.root.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("DELETE FROM admin_pending WHERE session=?", session.id); err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT INTO admin_pending VALUES(?,?,?,?,0,?,?)", token, session.id, cfg.Version, expires, proof, data); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	reply(w, http.StatusOK, map[string]any{"challenge": id, "expiresAt": expires})
	return nil
}

func (a *adminSite) verify(w http.ResponseWriter, r *http.Request, session adminSession, cfg *adminConfig) error {
	var input struct {
		Version         *int64
		Challenge, Code string
	}
	if err := adminJSON(w, r, &input); err != nil {
		return err
	}
	if err := checkVersion(cfg, input.Version); err != nil {
		return err
	}
	if cfg.Paused {
		return errAdminPaused
	}
	tx, err := a.root.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var data []byte
	token := a.mac("challenge", input.Challenge)
	var expected string
	err = tx.QueryRow(`UPDATE admin_pending SET tries=tries+1
        WHERE id=? AND session=? AND version=? AND expiry>? AND tries<5
        RETURNING proof,bot`, token, session.id, cfg.Version, a.now().Unix()).Scan(&expected, &data)
	if errors.Is(err, sql.ErrNoRows) {
		return badAdminInput("验证码无效或已过期")
	}
	if err != nil {
		return err
	}
	actual := a.mac("verify", session.id+token+input.Code+string(data))
	if !hmac.Equal([]byte(expected), []byte(actual)) {
		if err = tx.Commit(); err != nil {
			return err
		}
		return badAdminInput("验证码无效或已过期")
	}
	var b botRecord
	if err = json.Unmarshal(data, &b); err != nil {
		return err
	}
	if _, err = a.decryptRobot(b, a.cipher); err != nil {
		return err
	}
	if i := cfg.botIndex(b.ID); i >= 0 {
		cfg.Bots[i] = b
	} else {
		cfg.Bots = append([]botRecord{b}, cfg.Bots...)
	}
	if err = saveConfig(tx, cfg); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM admin_pending WHERE id=?", token); err != nil {
		return err
	}
	return tx.Commit()
}
