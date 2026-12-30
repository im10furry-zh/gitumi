/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strconv"
	"strings"
)

// Leaving the signing secret unset is a deployment-only choice. A malformed
// secret, unreadable file or empty configured value cannot disable signing.
func environmentRobot() (feishuKeys, string) {
	raw, _, err := secretText("GITUMI_FEISHU_WEBHOOK")
	hook := webhookIdentifier(raw)
	if err != nil || hook == "" {
		return feishuKeys{}, ""
	}
	secret, set, err := secretText("GITUMI_FEISHU_SECRET")
	secret = strings.TrimSpace(secret)
	if err != nil || set && !feishuSecret.MatchString(secret) {
		return feishuKeys{}, ""
	}
	id := sha256.Sum256([]byte("gitumi/managed\x00" + hook + "\x00" + secret))
	return feishuKeys{hook, secret}, hex.EncodeToString(id[:])
}

func (a *adminSite) credentials(b botRecord) (feishuKeys, error) {
	if !b.Managed {
		return a.decryptRobot(b, a.cipher)
	}
	if b.Binding != a.managedBinding || a.environment.hook == "" {
		return feishuKeys{}, errAdminConfig
	}
	return a.environment, nil
}

// The environment remains the sole source of a managed webhook. A verified
// replacement takes precedence until the deployment fingerprint changes.
func (a *adminSite) reconcileDeployment() error {
	cfg, err := a.config()
	if err != nil {
		return err
	}
	destination, identity := environmentRobot()
	i := slices.IndexFunc(cfg.Bots, func(b botRecord) bool { return b.Managed })
	if cfg.Deployment == identity {
		if i >= 0 && identity != "" {
			a.environment = destination
			a.managedBinding = cfg.Bots[i].Binding
		}
		return nil
	}
	if i < 0 && (identity == "" || len(cfg.Bots) >= 8) {
		return nil
	}
	id, name := adminRandom(16), "Gitumi"
	if i >= 0 {
		id, name = cfg.Bots[i].ID, cfg.Bots[i].Name
		cfg.Bots = slices.Delete(cfg.Bots, i, i+1)
		for j := range cfg.Rules {
			if cfg.Rules[j].Bot == id {
				cfg.Rules[j].Enabled = false
				cfg.Rules[j].Revision = adminRandom(16)
			}
		}
	}
	cfg.Deployment = identity
	if identity != "" {
		for _, other := range cfg.Bots {
			keys, err := a.credentials(other)
			if err != nil {
				return err
			}
			if destination.hook == keys.hook {
				return saveConfig(a.root.db, cfg)
			}
		}
		for n := 2; cfg.checkName(id, name) != nil; n++ {
			name = "Gitumi " + strconv.Itoa(n)
		}
		a.environment = destination
		a.managedBinding = adminRandom(16)
		bot := botRecord{botInfo: botInfo{ID: id, Name: name, Managed: true, Signed: destination.secret != ""}, Binding: a.managedBinding}
		cfg.Bots = append([]botRecord{bot}, cfg.Bots...)
	}
	return saveConfig(a.root.db, cfg)
}
