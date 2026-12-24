//go:build integration

package app

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/notify/store"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

// keyChecks covers the two-phase and emergency secret rolls (45.3; docs/plans/webhooks.md
// phase 2A, commit 6). It runs inside TestWebhookDispatcher to share its database.
func keyChecks(t *testing.T, w *world) {
	ctx := w.ctx
	ref := func(m *merchant, endpoint string) EndpointRef {
		return EndpointRef{Scope: m.scope, MerchantID: m.id, EndpointID: endpoint}
	}
	liveRef := func(m *merchant, endpoint string) EndpointRef {
		s := m.scope
		s.Environment = "LIVE"
		return EndpointRef{Scope: s, MerchantID: m.id, EndpointID: endpoint}
	}
	verified := func(t *testing.T, m *merchant) CreatedEndpoint {
		t.Helper()
		c := m.create(t, ctx)
		m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		return c
	}
	trust := func(m *merchant, n NewSecret) {
		m.rcv.mu.Lock()
		m.rcv.secrets[n.KeyID] = []byte(n.Secret)
		m.rcv.mu.Unlock()
	}
	forget := func(m *merchant, kid string) {
		m.rcv.mu.Lock()
		delete(m.rcv.secrets, kid)
		m.rcv.mu.Unlock()
	}
	// lastKid is the key ID the last request was signed with.
	lastKid := func(t *testing.T, m *merchant) string {
		t.Helper()
		_, seen := m.rcv.report()
		if len(seen) == 0 {
			t.Fatal("nothing received")
		}
		p, err := domain.ParseSignatureHeader(seen[len(seen)-1].Get(domain.HeaderSignature))
		if err != nil {
			t.Fatal(err)
		}
		return p.KeyID
	}
	states := func(t *testing.T, m *merchant, endpoint string) map[string]string {
		t.Helper()
		keys, err := m.svc.ListKeys(ctx, ref(m, endpoint))
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for _, k := range keys {
			out[k.KeyID] = k.State
		}
		return out
	}

	t.Run("planned roll: NEXT signs only its test, the ack switches, a retired key never signs", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		next, err := m.svc.StartRoll(ctx, ref(m, c.EndpointID))
		if err != nil || next.State != "NEXT" || !strings.HasPrefix(next.Secret, "whsec_") || next.KeyID == c.KeyID {
			t.Fatalf("start: %v, %v", next, err)
		}
		if strings.Contains(next.String(), next.Secret) {
			t.Error("NewSecret.String shows the secret")
		}
		if _, err := m.svc.StartRoll(ctx, ref(m, c.EndpointID)); !errors.Is(err, ErrRollPending) {
			t.Errorf("second roll: %v; want ErrRollPending", err)
		}
		keys, err := m.svc.ListKeys(ctx, ref(m, c.EndpointID))
		if err != nil || len(keys) != 2 {
			t.Fatalf("keys during the roll: %+v, %v", keys, err)
		}
		for _, k := range keys {
			want := k.KeyID == next.KeyID && k.State == "NEXT" && k.ExpiresAt != nil && k.ExpiresAt.Equal(k.CreatedAt.Add(DefaultRollOverlap)) ||
				k.KeyID == c.KeyID && k.State == "ACTIVE" && k.ExpiresAt == nil
			if !want {
				t.Errorf("key during the roll: %+v", k)
			}
		}

		// During the overlap, events are still signed with the ACTIVE key.
		m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		if kid := lastKid(t, m); kid != c.KeyID {
			t.Errorf("event during the overlap signed with %s; want the ACTIVE %s", kid, c.KeyID)
		}
		// The merchant's server accepts both; the roll test is signed with NEXT.
		trust(m, next)
		rt, err := m.svc.SendRollTest(ctx, ref(m, c.EndpointID))
		if err != nil {
			t.Fatal(err)
		}
		run(t, ctx, m.svc, "w1")
		if kid := lastKid(t, m); kid != next.KeyID {
			t.Errorf("roll test signed with %s; want NEXT %s", kid, next.KeyID)
		}
		if d := w.delivery(t, rt.DeliveryID); d.Status != "ACKNOWLEDGED" {
			t.Fatalf("roll test: %+v", d)
		}
		if got := states(t, m, c.EndpointID); got[next.KeyID] != "ACTIVE" || got[c.KeyID] != "RETIRED" {
			t.Fatalf("after the acknowledged roll test: %v", got)
		}
		// From now on only the new key signs; the old one is never used again.
		forget(m, c.KeyID)
		m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		if kid := lastKid(t, m); kid != next.KeyID {
			t.Errorf("after the switch signed with %s; want %s", kid, next.KeyID)
		}
		if bad, _ := m.rcv.report(); len(bad) != 0 {
			t.Errorf("receiver: %v", bad)
		}
		if v, err := m.svc.ActivateKey(ctx, ref(m, c.EndpointID), next.KeyID); err != nil || v.State != "ACTIVE" {
			t.Errorf("activate the active key: %+v, %v; want it unchanged", v, err)
		}
		if _, err := m.svc.ActivateKey(ctx, ref(m, c.EndpointID), c.KeyID); !errors.Is(err, ErrKeyState) {
			t.Errorf("activate a retired key: %v; want ErrKeyState", err)
		}
		if v, err := m.svc.RevokeKey(ctx, ref(m, c.EndpointID), c.KeyID); err != nil || v.State != "REVOKED" {
			t.Errorf("revoke the retired key: %+v, %v", v, err)
		}
		if _, err := m.svc.RevokeKey(ctx, ref(m, c.EndpointID), next.KeyID); !errors.Is(err, ErrKeyState) {
			t.Errorf("revoke the active key: %v; want ErrKeyState", err)
		}
	})

	t.Run("an unacknowledged roll test does not switch; a canceled roll's test gives up", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		next, err := m.svc.StartRoll(ctx, ref(m, c.EndpointID))
		if err != nil {
			t.Fatal(err)
		}
		m.rcv.status.Store(500)
		rt, err := m.svc.SendRollTest(ctx, ref(m, c.EndpointID))
		if err != nil {
			t.Fatal(err)
		}
		run(t, ctx, m.svc, "w1")
		if d := w.delivery(t, rt.DeliveryID); d.Status != "RETRY_SCHEDULED" {
			t.Fatalf("roll test answered 500: %+v", d)
		}
		if got := states(t, m, c.EndpointID); got[next.KeyID] != "NEXT" || got[c.KeyID] != "ACTIVE" {
			t.Errorf("after a failed roll test: %v", got)
		}
		if _, err := m.svc.ActivateKey(ctx, ref(m, c.EndpointID), next.KeyID); !errors.Is(err, ErrNotConfirmed) {
			t.Errorf("activate without confirmation: %v; want ErrNotConfirmed", err)
		}
		if v, err := m.svc.RevokeKey(ctx, ref(m, c.EndpointID), next.KeyID); err != nil || v.State != "REVOKED" {
			t.Fatalf("cancel the roll: %+v, %v", v, err)
		}
		m.rcv.status.Store(204)
		m.clk.Advance(time.Minute)
		// The dispatcher works across tenants, so only this delivery is checked:
		// it is settled without another attempt.
		if st := run(t, ctx, m.svc, "w1"); st.Settled < 1 {
			t.Errorf("roll test of a revoked key: %+v; want it settled", st)
		}
		if d := w.delivery(t, rt.DeliveryID); d.Status != "EXHAUSTED" || d.Attempts != 1 {
			t.Errorf("roll test of a revoked key: %+v; want Gave up", d)
		}
		if _, err := m.svc.SendRollTest(ctx, ref(m, c.EndpointID)); !errors.Is(err, ErrNoRoll) {
			t.Errorf("roll test without a roll: %v; want ErrNoRoll", err)
		}
		if got := states(t, m, c.EndpointID); got[c.KeyID] != "ACTIVE" {
			t.Errorf("the ACTIVE key after a canceled roll: %v", got)
		}
	})

	t.Run("a NEXT key not confirmed within the overlap is revoked", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		next, err := m.svc.StartRoll(ctx, ref(m, c.EndpointID))
		if err != nil {
			t.Fatal(err)
		}
		m.clk.Advance(DefaultRollOverlap - time.Second)
		if got := states(t, m, c.EndpointID); got[next.KeyID] != "NEXT" {
			t.Errorf("inside the overlap: %v", got)
		}
		m.clk.Advance(time.Second)
		if got := states(t, m, c.EndpointID); got[next.KeyID] != "REVOKED" || got[c.KeyID] != "ACTIVE" {
			t.Errorf("after the overlap: %v", got)
		}
		if _, err := m.svc.SendRollTest(ctx, ref(m, c.EndpointID)); !errors.Is(err, ErrNoRoll) {
			t.Errorf("roll test after expiry: %v; want ErrNoRoll", err)
		}
		if _, err := m.svc.StartRoll(ctx, ref(m, c.EndpointID)); err != nil {
			t.Errorf("a new roll after expiry: %v", err)
		}
	})

	t.Run("emergency roll: needs a reason and step-up; old keys revoked at once", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		pending, err := m.svc.StartRoll(ctx, ref(m, c.EndpointID))
		if err != nil {
			t.Fatal(err)
		}
		for _, reason := range []string{"", "   ", "bad\x00reason"} {
			if _, err := m.svc.EmergencyRoll(ctx, ref(m, c.EndpointID), reason); !errors.Is(err, ErrInvalidInput) {
				t.Errorf("reason %q: %v; want ErrInvalidInput", reason, err)
			}
		}
		fresh, err := m.svc.EmergencyRoll(ctx, ref(m, c.EndpointID), "Secret pasted in a public channel")
		if err != nil || fresh.State != "ACTIVE" || fresh.Secret == "" {
			t.Fatalf("emergency roll: %v, %v", fresh, err)
		}
		got := states(t, m, c.EndpointID)
		if got[fresh.KeyID] != "ACTIVE" || got[c.KeyID] != "REVOKED" || got[pending.KeyID] != "REVOKED" {
			t.Errorf("after an emergency roll: %v", got)
		}
		trust(m, fresh)
		forget(m, c.KeyID)
		m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		if kid := lastKid(t, m); kid != fresh.KeyID {
			t.Errorf("signed with %s after an emergency roll; want %s", kid, fresh.KeyID)
		}
	})

	t.Run("step-up outside TEST, unknown keys, other tenants and deleted endpoints", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		if _, err := m.svc.StartRoll(ctx, liveRef(m, c.EndpointID)); !errors.Is(err, ErrStepUpRequired) {
			t.Errorf("LIVE roll: %v; want ErrStepUpRequired", err)
		}
		if _, err := m.svc.EmergencyRoll(ctx, liveRef(m, c.EndpointID), "reason"); !errors.Is(err, ErrStepUpRequired) {
			t.Errorf("LIVE emergency roll: %v; want ErrStepUpRequired", err)
		}
		if _, err := m.svc.RevokeKey(ctx, ref(m, c.EndpointID), "kid_nope"); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("malformed key: %v; want ErrInvalidInput", err)
		}
		other := w.merchant(t, "TEST")
		oc := other.create(t, ctx)
		if _, err := m.svc.RevokeKey(ctx, ref(m, c.EndpointID), oc.KeyID); !errors.Is(err, ErrKeyNotFound) {
			t.Errorf("another endpoint's key: %v; want ErrKeyNotFound", err)
		}
		if _, err := other.svc.StartRoll(ctx, EndpointRef{Scope: other.scope, MerchantID: other.id, EndpointID: c.EndpointID}); !errors.Is(err, ErrNotFound) {
			t.Errorf("another tenant rolls: %v; want ErrNotFound", err)
		}
		if _, err := m.svc.DeleteEndpoint(ctx, ref(m, c.EndpointID), "example.com"); err != nil {
			t.Fatal(err)
		}
		if _, err := m.svc.StartRoll(ctx, ref(m, c.EndpointID)); !errors.Is(err, ErrEndpointState) {
			t.Errorf("roll a deleted endpoint: %v; want ErrEndpointState", err)
		}
		if _, err := m.svc.ListKeys(ctx, ref(m, c.EndpointID)); err != nil {
			t.Errorf("a deleted endpoint's keys stay readable: %v", err)
		}
	})

	// leaseOne leases m's due delivery the way RunOnce does and stops before
	// the send, so a test can change the keys in between.
	leaseOne := func(t *testing.T, m *merchant) *job {
		t.Helper()
		var due []store.DueScheduleRow
		if err := db.InTx(ctx, w.gov, func(tx pgx.Tx) error {
			var err error
			due, err = store.New(tx).DueSchedule(ctx, store.DueScheduleParams{Now: m.clk.Now(), MaxRows: 1000})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		for _, d := range due {
			if d.TenantID != m.scope.TenantID {
				continue
			}
			var st Stats
			j, err := m.svc.lease(ctx, "w1", d, &st)
			if err != nil || j == nil {
				t.Fatalf("lease: %+v, %v", st, err)
			}
			return j
		}
		t.Fatal("nothing due")
		return nil
	}

	t.Run("a key revoked after the lease never signs; the next lease signs with the new key (WH-INV-13)", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		te := m.test(t, ctx, c.EndpointID)
		j := leaseOne(t, m)
		if j.key.PublicID != c.KeyID {
			t.Fatalf("leased with %s; want %s", j.key.PublicID, c.KeyID)
		}
		fresh, err := m.svc.EmergencyRoll(ctx, ref(m, c.EndpointID), "suspected leak")
		if err != nil {
			t.Fatal(err)
		}
		trust(m, fresh)
		hits := m.rcv.hits.Load()
		if _, _, _, _, err := m.svc.attempt(ctx, j); !errors.Is(err, errKeyChanged) {
			t.Fatalf("attempt after the revoke: %v; want errKeyChanged", err)
		}
		if n := m.rcv.hits.Load(); n != hits {
			t.Fatalf("the revoked key signed %d request(s)", n-hits)
		}
		if d := w.delivery(t, te.DeliveryID); d.Status != "LEASED" || d.Attempts != 0 {
			t.Errorf("delivery %+v; want still LEASED with no attempt", d)
		}
		m.clk.Advance(31 * time.Second) // the lease runs out
		if st := run(t, ctx, m.svc, "w1"); st.Sent != 1 {
			t.Fatalf("after the lease: %+v; want one attempt", st)
		}
		if kid := lastKid(t, m); kid != fresh.KeyID {
			t.Errorf("signed with %s; want the new key %s", kid, fresh.KeyID)
		}
		if d := w.delivery(t, te.DeliveryID); d.Status != "ACKNOWLEDGED" || d.Attempts != 1 {
			t.Errorf("delivery %+v; want ACKNOWLEDGED after one attempt", d)
		}
	})

	t.Run("a revoke waits while a signature holds the key (WH-INV-13)", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		var keyID string
		if err := w.su.QueryRow(ctx, `SELECT key_id FROM notify.webhook_signing_keys WHERE public_id = $1`, c.KeyID).Scan(&keyID); err != nil {
			t.Fatal(err)
		}
		// Hold the key the way sign does, as the dispatcher's role.
		tx, err := w.gov.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if err := db.SetTenant(ctx, tx, m.scope); err != nil {
			t.Fatal(err)
		}
		if _, err := store.New(tx).LockSigningKey(ctx, keyID); err != nil {
			t.Fatal(err)
		}
		short, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		_, err = m.svc.EmergencyRoll(short, ref(m, c.EndpointID), "suspected leak")
		cancel()
		if err == nil {
			t.Fatal("an emergency roll revoked a key while a signature held it")
		}
		if s := states(t, m, c.EndpointID); s[c.KeyID] != "ACTIVE" || len(s) != 1 {
			t.Fatalf("key states %v; want only the held key, still ACTIVE", s)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := m.svc.EmergencyRoll(ctx, ref(m, c.EndpointID), "suspected leak"); err != nil {
			t.Fatalf("roll once the signature is made: %v", err)
		}
		if s := states(t, m, c.EndpointID); s[c.KeyID] != "REVOKED" {
			t.Errorf("key states %v; want the old key REVOKED", s)
		}
	})
}
