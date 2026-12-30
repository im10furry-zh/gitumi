/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"bytes"
	"context"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

const feishuBase = "https://open.feishu.cn/open-apis/bot/v2/hook/"

var (
	feishuHook   = regexp.MustCompile(`^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$`)
	feishuSecret = regexp.MustCompile(`^[!-~]{16,128}$`)
)

type feishuKeys struct{ hook, secret string }

func (a *adminSite) binding(b botRecord, field string) []byte {
	return []byte("gitumi/v1\x00" + a.origin + "\x00" + b.ID + "\x00" + b.Binding + "\x00" + field)
}

func (a *adminSite) encryptRobot(b *botRecord, keys feishuKeys) {
	b.Signed = true
	b.Hook = a.cipher.Seal(nil, nil, []byte(keys.hook), a.binding(*b, "hook"))
	b.Secret = a.cipher.Seal(nil, nil, []byte(keys.secret), a.binding(*b, "secret"))
}

func (a *adminSite) decryptRobot(b botRecord, box cipher.AEAD) (feishuKeys, error) {
	hook, err := box.Open(nil, nil, b.Hook, a.binding(b, "hook"))
	if err != nil || !feishuHook.Match(hook) {
		return feishuKeys{}, errAdminConfig
	}
	secret, err := box.Open(nil, nil, b.Secret, a.binding(b, "secret"))
	if err != nil || !feishuSecret.Match(secret) {
		return feishuKeys{}, errAdminConfig
	}
	return feishuKeys{string(hook), string(secret)}, nil
}

// Re-encrypt a complete configuration or nothing. No previous key is
// kept in the running notification service after a successful migration.
func (a *adminSite) rotateKeys() error {
	cfg, err := a.config()
	if err != nil {
		return err
	}
	var previous cipher.AEAD
	for i, b := range cfg.Bots {
		if b.Managed {
			continue
		}
		if _, err := a.decryptRobot(b, a.cipher); err == nil {
			continue
		}
		if previous == nil {
			old, err := deploymentSecret("GITUMI_NOTIFY_PREVIOUS_KEY")
			if err != nil {
				return errAdminConfig
			}
			previous, err = adminCipher(old)
			if err != nil {
				return errAdminConfig
			}
		}
		keys, err := a.decryptRobot(b, previous)
		if err != nil {
			return errAdminConfig
		}
		a.encryptRobot(&cfg.Bots[i], keys)
	}
	if previous == nil {
		return nil
	}
	tx, err := a.root.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = saveConfig(tx, cfg); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM admin_pending; DELETE FROM admin_sessions"); err != nil {
		return err
	}
	return tx.Commit()
}

type feishuResult struct {
	result, detail string
	retryAt        int64
	blocked        bool
}

func (res feishuResult) failure(now int64) error {
	if res.result == "success" {
		return nil
	}
	if res.retryAt > now {
		return adminLimit(res.retryAt - now)
	}
	return &adminError{status: http.StatusBadGateway, message: res.detail}
}

// The webhook never selects a host or an arbitrary path. Keep transport
// errors and third-party response bodies out of both logs and API errors.
func (a *adminSite) postFeishu(ctx context.Context, keys feishuKeys, text string) feishuResult {
	invalid := feishuResult{result: "failed", detail: "飞书未接受测试消息，请检查机器人地址、签名密钥与安全设置。", blocked: true}
	unknown := feishuResult{result: "unknown", detail: "发送结果未知，请核对群消息。"}
	if !feishuHook.MatchString(keys.hook) ||
		(keys.secret == "" && keys != a.environment) || (keys.secret != "" && !feishuSecret.MatchString(keys.secret)) {
		return invalid
	}
	now := a.now().Unix()
	body := map[string]any{"msg_type": "text", "content": map[string]string{"text": text}}
	if keys.secret != "" {
		stamp := strconv.FormatInt(now, 10)
		sum := hmac.New(sha256.New, []byte(stamp+"\n"+keys.secret))
		body["timestamp"] = stamp
		body["sign"] = base64.StdEncoding.EncodeToString(sum.Sum(nil))
	}
	payload, err := json.Marshal(body)
	if err != nil || len(payload) > 20000 {
		return invalid
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, feishuBase+keys.hook, bytes.NewReader(payload))
	if err != nil {
		return invalid
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := a.client.Do(req)
	if err != nil {
		return unknown
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return feishuResult{result: "failed", detail: "飞书发送受限，请稍后重试。", retryAt: max(now+60, retryAfter(resp.Header, now))}
	}
	if resp.StatusCode >= 500 {
		return unknown
	}
	if resp.StatusCode != http.StatusOK {
		return invalid
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8193))
	var result struct {
		Code   *int `json:"code"`
		Status *int `json:"StatusCode"`
	}
	if err != nil || len(raw) > 8192 || json.Unmarshal(raw, &result) != nil || (result.Code == nil && result.Status == nil) {
		return unknown
	}
	for _, code := range []*int{result.Code, result.Status} {
		if code == nil || *code == 0 {
			continue
		}
		switch *code {
		case 11232, 99991400:
			return feishuResult{result: "failed", detail: "飞书发送受限，请稍后重试。", retryAt: now + 60}
		default:
			return invalid
		}
	}
	return feishuResult{result: "success", detail: "飞书已确认接收。"}
}

func (a *adminSite) deliveryBudgets(hook string, testing bool) []rateBudget {
	id := a.mac("hook", hook)
	limits := []rateBudget{{"messages", 80, 60}, {"send:" + id, 20, 60}, {"second:" + id, 1, 1}}
	if testing {
		limits = append(limits, rateBudget{"tests", 10, 3600}, rateBudget{"test:" + id, 1, 60})
	}
	return limits
}

func webhookIdentifier(webhook string) string {
	hook, ok := strings.CutPrefix(strings.TrimSpace(webhook), feishuBase)
	hook = strings.ToLower(hook)
	if !ok || !feishuHook.MatchString(hook) {
		return ""
	}
	return hook
}

func inputKeys(webhook, secret string) (feishuKeys, error) {
	hook := webhookIdentifier(webhook)
	if hook == "" {
		return feishuKeys{}, badAdminInput("请粘贴飞书官方机器人的完整 Webhook 地址")
	}
	secret = strings.TrimSpace(secret)
	if !feishuSecret.MatchString(secret) {
		return feishuKeys{}, badAdminInput("请填写飞书机器人的签名密钥")
	}
	return feishuKeys{hook, secret}, nil
}
