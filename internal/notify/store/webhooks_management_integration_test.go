//go:build integration

package store_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/notify/store"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// managementChecks covers migration 00003 (docs/plans/webhooks.md phase 2A):
// endpoint description and failure run, subscriptions, resend and
// roll-confirmation deliveries, and queuing a held delivery again (45.16).
// It runs inside TestWebhookStore to share its database.
func managementChecks(t *testing.T, ctx context.Context, gov, su *pgxpool.Pool, now time.Time) {
	t.Run("endpoint description and failure run", func(t *testing.T) {
		f := newFixture(t, ctx, gov, now)
		set := func(sql string, args ...any) error {
			return exec(ctx, gov, f.scope, sql, append([]any{f.endpoint}, args...)...)
		}
		const describe = `UPDATE notify.webhook_endpoints SET description = $2, row_version = row_version + 1 WHERE endpoint_id = $1`
		if err := set(describe, "Orders service"); err != nil {
			t.Errorf("set a description: %v", err)
		}
		want(t, "a description without a new row_version",
			set(`UPDATE notify.webhook_endpoints SET description = 'Other' WHERE endpoint_id = $1`), restrictViolation)
		want(t, "a description with a control character", set(describe, "line\nbreak"), checkViolation)
		want(t, "a description over 200 characters", set(describe, strings.Repeat("x", 201)), checkViolation)
		want(t, "an empty description (use NULL)", set(describe, ""), checkViolation)
		want(t, "failures without a start time",
			set(`UPDATE notify.webhook_endpoints SET consecutive_failures = 2 WHERE endpoint_id = $1`), checkViolation)
		// The dispatcher records a failure run without touching row_version,
		// so it never conflicts with a merchant's edit.
		if err := set(`UPDATE notify.webhook_endpoints SET consecutive_failures = 2, failing_since_utc = $2 WHERE endpoint_id = $1`, now); err != nil {
			t.Errorf("record a failure run: %v", err)
		}
		if err := set(`UPDATE notify.webhook_endpoints SET consecutive_failures = 0, failing_since_utc = NULL WHERE endpoint_id = $1`); err != nil {
			t.Errorf("reset the failure run: %v", err)
		}
		want(t, "a status change riding on a failure update", set(`UPDATE notify.webhook_endpoints
			SET consecutive_failures = 1, failing_since_utc = $2, status = 'DISABLED' WHERE endpoint_id = $1`, now), restrictViolation)
	})

	t.Run("subscriptions: one live row per catalog key, removed once, never deleted", func(t *testing.T) {
		f := newFixture(t, ctx, gov, now)
		sub := func(key string) error {
			return inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				return q.InsertSubscription(ctx, store.InsertSubscriptionParams{
					SubscriptionID: ids.NewInternal(), EndpointID: f.endpoint, TenantID: f.scope.TenantID, CatalogKey: key, Now: now,
				})
			})
		}
		remove := func(key string) (int64, error) {
			var n int64
			err := inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				var err error
				n, err = q.RemoveSubscription(ctx, store.RemoveSubscriptionParams{Now: now, EndpointID: f.endpoint, CatalogKey: key})
				return err
			})
			return n, err
		}
		want(t, "the same key twice", sub("payment.intent.created"), uniqueViolation)
		want(t, "a public name, not a catalog key", sub("payment_intent.Created"), checkViolation)
		want(t, "a key without a dot", sub("payment"), checkViolation)
		if err := sub("payment.capture.confirmed"); err != nil {
			t.Fatalf("second key: %v", err)
		}
		if n, err := remove("payment.intent.created"); n != 1 || err != nil {
			t.Fatalf("remove: %d, %v", n, err)
		}
		if n, err := remove("payment.intent.created"); n != 0 || err != nil {
			t.Errorf("remove twice: %d, %v; want 0 rows", n, err)
		}
		if err := sub("payment.intent.created"); err != nil {
			t.Errorf("subscribe again after removal: %v", err)
		}
		var live []store.NotifyWebhookSubscription
		err := inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
			var err error
			live, err = q.ListSubscriptions(ctx, f.endpoint)
			return err
		})
		if err != nil || len(live) != 2 || live[0].CatalogKey != "payment.capture.confirmed" || live[1].CatalogKey != "payment.intent.created" {
			t.Errorf("live subscriptions = %+v, %v", live, err)
		}
		want(t, "zp_governance changes a catalog key", exec(ctx, gov, f.scope,
			`UPDATE notify.webhook_subscriptions SET catalog_key = 'payment.outcome.unknown'`), insufficientPrivilege)
		_, err = su.Exec(ctx, `UPDATE notify.webhook_subscriptions SET catalog_key = 'payment.outcome.unknown' WHERE endpoint_id = $1`, f.endpoint)
		want(t, "superuser changes a catalog key", err, restrictViolation)
		_, err = su.Exec(ctx, `UPDATE notify.webhook_subscriptions SET removed_at_utc = removed_at_utc + interval '1 second'
			WHERE endpoint_id = $1 AND removed_at_utc IS NOT NULL`, f.endpoint)
		want(t, "superuser changes a removed subscription", err, restrictViolation)
	})

	t.Run("resends and roll confirmations stay inside their endpoint", func(t *testing.T) {
		f := newFixture(t, ctx, gov, now)
		// A second event of the same tenant, and a NEXT key on the endpoint.
		event2, next := ids.NewInternal(), ids.NewInternal()
		payload := []byte(`{"id":"evt_second"}`)
		err := inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
			if err := q.InsertPublicEvent(ctx, store.InsertPublicEventParams{
				EventID: event2, PublicID: ids.NewPublic(ids.PublicEvent), Environment: "TEST", TenantID: f.scope.TenantID,
				MerchantID: f.merchant, EventType: "webhook_endpoint.test", SchemaVersion: "1.0", ApiVersion: "2026-12-19",
				Simulated: true, Payload: payload, PayloadSha256: digest(payload), OccurredAtUtc: now, Now: now,
			}); err != nil {
				return err
			}
			return q.InsertSigningKey(ctx, store.InsertSigningKeyParams{
				KeyID: next, PublicID: ids.NewPublic(ids.SigningKey), EndpointID: f.endpoint, TenantID: f.scope.TenantID,
				SecretCiphertext: random(t, 12+16+49), KekID: "local-1", State: "NEXT", Now: now,
			})
		})
		if err != nil {
			t.Fatal(err)
		}
		ins := func(kind, event string, resendOf, signWith *string) error {
			return inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				return q.InsertDelivery(ctx, store.InsertDeliveryParams{
					DeliveryID: ids.NewInternal(), PublicID: ids.NewPublic(ids.Delivery), EndpointID: f.endpoint, EventID: event,
					Environment: "TEST", TenantID: f.scope.TenantID, CellID: f.scope.CellID, LegalEntityID: f.scope.LegalEntityID,
					Kind: kind, ExpiresAtUtc: now.Add(time.Hour), Now: now, ResendOf: resendOf, SignWithKeyID: signWith,
				})
			})
		}
		orig, active := f.delivery, f.key
		if err := ins("RESEND", f.event, &orig, nil); err != nil {
			t.Errorf("resend: %v", err)
		}
		if err := ins("RESEND", f.event, &orig, nil); err != nil {
			t.Errorf("a second resend of the same event: %v", err)
		}
		want(t, "a resend without the delivery it repeats", ins("RESEND", f.event, nil, nil), checkViolation)
		want(t, "an event delivery that claims to be a resend", ins("EVENT", f.event, &orig, nil), checkViolation)
		want(t, "a resend of a delivery of another event", ins("RESEND", event2, &orig, nil), restrictViolation)
		want(t, "a resend of an unknown delivery", ins("RESEND", f.event, ptr(ids.NewInternal()), nil), restrictViolation)
		want(t, "a roll confirmation signed with the ACTIVE key", ins("TEST", event2, nil, &active), restrictViolation)
		want(t, "an event delivery with a key override", ins("EVENT", event2, nil, &next), checkViolation)
		if err := ins("TEST", event2, nil, &next); err != nil {
			t.Errorf("roll confirmation signed with NEXT: %v", err)
		}
		want(t, "zp_governance repoints a resend", exec(ctx, gov, f.scope,
			`UPDATE notify.webhook_deliveries SET resend_of = NULL WHERE kind = 'RESEND'`), insufficientPrivilege)
		_, err = su.Exec(ctx, `UPDATE notify.webhook_deliveries SET sign_with_key_id = NULL WHERE sign_with_key_id = $1`, next)
		want(t, "superuser drops a roll confirmation's key", err, restrictViolation)
	})

	t.Run("a held delivery is queued again or given up (45.16)", func(t *testing.T) {
		hold := func(t *testing.T) fixture {
			t.Helper()
			f := newFixture(t, ctx, gov, now)
			err := inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				d, err := q.LeaseDelivery(ctx, store.LeaseDeliveryParams{LeaseOwner: "w1", LeaseUntilUtc: now.Add(time.Minute), Now: now, DeliveryID: f.delivery})
				if err != nil {
					return err
				}
				if _, err := q.HoldDelivery(ctx, store.HoldDeliveryParams{Now: now, DeliveryID: f.delivery, FenceEpoch: d.FenceEpoch}); err != nil {
					return err
				}
				return q.FinishSchedule(ctx, store.FinishScheduleParams{Now: now, DeliveryID: f.delivery})
			})
			if err != nil {
				t.Fatal(err)
			}
			return f
		}
		reopen := func(f fixture, at time.Time) (int64, error) {
			var n int64
			err := inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				var err error
				n, err = q.ReopenSchedule(ctx, store.ReopenScheduleParams{DueAtUtc: at, DeliveryID: f.delivery})
				return err
			})
			return n, err
		}

		f := hold(t)
		_, err := reopen(f, now)
		want(t, "reopen the schedule of a delivery still held", err, restrictViolation)
		want(t, "a held delivery moved to anything but QUEUED or EXHAUSTED", exec(ctx, gov, f.scope,
			`UPDATE notify.webhook_deliveries SET status = 'RETRY_SCHEDULED', next_due_at_utc = now() WHERE delivery_id = $1`, f.delivery),
			restrictViolation)
		later := now.Add(time.Minute)
		var n int64
		err = inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
			var err error
			if n, err = q.RequeueDelivery(ctx, store.RequeueDeliveryParams{Now: later, DeliveryID: f.delivery}); err != nil || n != 1 {
				return err
			}
			n, err = q.ReopenSchedule(ctx, store.ReopenScheduleParams{DueAtUtc: later, DeliveryID: f.delivery})
			return err
		})
		if err != nil || n != 1 {
			t.Fatalf("queue again: %d, %v", n, err)
		}
		due, err := store.New(gov).DueSchedule(ctx, store.DueScheduleParams{Now: later, MaxRows: 1000})
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, d := range due {
			found = found || d.DeliveryID == f.delivery
		}
		if !found {
			t.Error("a queued-again delivery is not on the schedule")
		}

		g := hold(t)
		err = inTenant(ctx, gov, g.scope, func(q *store.Queries, _ pgx.Tx) error {
			var err error
			n, err = q.GiveUpDelivery(ctx, store.GiveUpDeliveryParams{Now: later, DeliveryID: g.delivery})
			return err
		})
		if err != nil || n != 1 {
			t.Fatalf("give up: %d, %v", n, err)
		}
		_, err = reopen(g, later)
		want(t, "reopen the schedule of a delivery given up", err, restrictViolation)
		err = inTenant(ctx, gov, g.scope, func(q *store.Queries, _ pgx.Tx) error {
			n, err = q.RequeueDelivery(ctx, store.RequeueDeliveryParams{Now: later, DeliveryID: g.delivery})
			return err
		})
		if err != nil || n != 0 {
			t.Errorf("queue a delivery given up: %d, %v; want 0 rows", n, err)
		}
	})
}

func ptr[T any](v T) *T { return &v }
