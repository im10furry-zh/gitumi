/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"os"
	"strings"
	"testing"
)

func (f *adminFixture) restart() {
	f.t.Helper()
	next, err := newAdmin(f.root)
	if err != nil {
		f.t.Fatal(err)
	}
	next.now = f.now
	next.client.Transport = roundTripFunc(f.feishu)
	f.adminSite = next
}

func TestAdminManagedDestination(t *testing.T) {
	f := setupAdmin(t)
	f.keys.secret = ""
	t.Setenv("GITUMI_FEISHU_WEBHOOK", feishuBase+f.keys.hook)
	f.restart()
	state := f.loginOwner()
	if len(state.Bots) != 1 || len(state.Rules) != 0 || len(f.sent) != 0 {
		t.Fatal("unexpected startup side effect")
	}
	first := state.Bots[0]
	if first.Name != "Gitumi" || first.Signed || !first.Managed || first.TestedAt != 0 {
		t.Fatal("incorrect managed destination")
	}
	var stored string
	if err := f.root.db.QueryRow("SELECT body FROM admin_config").Scan(&stored); err != nil || strings.Contains(stored, f.keys.hook) {
		t.Fatal("deployment hook persisted in configuration")
	}
	f.check(400, f.request("removeBot", map[string]any{"id": first.ID, "version": state.Version}))
	f.check(400, f.request("connect", f.candidate(state.Version, first.ID)))
	state = f.stateFrom("rename", map[string]any{"version": state.Version, "id": first.ID, "name": "项目动态"})
	f.restart()
	state = f.stateFrom("test", map[string]string{"id": first.ID})
	if len(f.sent) != 1 || state.Bots[0].Name != "项目动态" || state.Bots[0].TestedAt == 0 {
		t.Fatal("managed destination test failed")
	}
	f.addRules(adminRule{})
	before, err := f.config()
	if err != nil {
		t.Fatal(err)
	}
	f.keys.hook = "00000000-1111-2222-3333-555555555555"
	f.keys.secret = adminRandom(24)
	t.Setenv("GITUMI_FEISHU_WEBHOOK", feishuBase+f.keys.hook)
	t.Setenv("GITUMI_FEISHU_SECRET", f.keys.secret)
	f.restart()
	after, err := f.config()
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Bots) != 1 || after.Bots[0].ID != first.ID || after.Bots[0].Binding == before.Bots[0].Binding ||
		!after.Bots[0].Signed || after.Bots[0].Name != "项目动态" || after.Bots[0].TestedAt != 0 || after.Rules[0].Enabled ||
		after.Rules[0].Revision == before.Rules[0].Revision || len(f.sent) != 1 {
		t.Fatal("changed environment did not deactivate old rules")
	}
	if _, err = f.credentials(before.Bots[0]); err == nil {
		t.Fatal("old binding is still usable")
	}
	t.Setenv("GITUMI_FEISHU_WEBHOOK", "")
	f.restart()
	state = f.stateFrom("state", nil)
	if len(state.Bots) != 0 || len(state.Rules) != 1 || state.Rules[0].Enabled || len(f.sent) != 1 {
		t.Fatal("removed environment still active")
	}
	if _, err = f.credentials(after.Bots[0]); err == nil {
		t.Fatal("removed hook is still usable")
	}
}

func TestAdminManagedPromotion(t *testing.T) {
	f := setupAdmin(t)
	t.Setenv("GITUMI_FEISHU_WEBHOOK", feishuBase+f.keys.hook)
	f.restart()
	state := f.loginOwner()
	id := state.Bots[0].ID
	verified := f.stateFrom("verify", f.challenge(state.Version, id))
	if verified.Bots[0].Managed || !verified.Bots[0].Signed {
		t.Fatal("expected a verified signed bot")
	}
	f.restart()
	state = f.stateFrom("state", nil)
	if len(state.Bots) != 1 || state.Bots[0].ID != id || state.Bots[0].Managed || !state.Bots[0].Signed || len(f.sent) != 1 {
		t.Fatal("duplicate deployment import")
	}
	f.stateFrom("removeBot", map[string]any{"id": id, "version": state.Version})
	f.restart()
	if len(f.stateFrom("state", nil).Bots) != 0 {
		t.Fatal("removed verified destination was restored")
	}
}

func TestAdminInvalidSigningSecret(t *testing.T) {
	f := setupAdmin(t)
	t.Setenv("GITUMI_FEISHU_WEBHOOK", feishuBase+f.keys.hook)
	for _, value := range []string{"", "short", "invalid value containing spaces"} {
		t.Setenv("GITUMI_FEISHU_SECRET", value)
		f.restart()
		cfg, err := f.config()
		if err != nil || len(cfg.Bots) != 0 || f.environment.hook != "" {
			t.Fatal("invalid secret downgraded to unsigned delivery")
		}
	}
	t.Setenv("GITUMI_FEISHU_SECRET", "")
	t.Setenv("GITUMI_FEISHU_SECRET_FILE", os.DevNull)
	f.restart()
	if f.environment.hook != "" {
		t.Fatal("empty file downgraded to unsigned delivery")
	}
}
