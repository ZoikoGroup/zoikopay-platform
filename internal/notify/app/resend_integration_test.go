//go:build integration

package app

import (
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/notify/store"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// queueEvent stores a public event for the merchant and queues its EVENT
// delivery to one endpoint, as the projector will (commit 9). It returns the
// delivery's dlv_ ID.
func (w *world) queueEvent(t *testing.T, m *merchant, endpoint string) string {
	t.Helper()
	now := m.clk.Now()
	evt, dlv := ids.NewPublic(ids.PublicEvent), ids.NewPublic(ids.Delivery)
	payload := []byte(`{"id":"` + evt + `","type":"payment_intent.created"}`)
	err := db.InTenantTx(w.ctx, w.gov, m.scope, func(tx pgx.Tx) error {
		q := store.New(tx)
		ep, err := q.GetEndpointByPublicID(w.ctx, store.GetEndpointByPublicIDParams{PublicID: endpoint, MerchantID: m.id, Environment: m.scope.Environment})
		if err != nil {
			return err
		}
		eventID, deliveryID := ids.NewInternal(), ids.NewInternal()
		if err := q.InsertPublicEvent(w.ctx, store.InsertPublicEventParams{
			EventID: eventID, PublicID: evt, Environment: m.scope.Environment, TenantID: m.scope.TenantID, MerchantID: m.id,
			EventType: "payment_intent.created", SchemaVersion: "1.0", ApiVersion: DefaultAPIVersion, Simulated: true,
			Payload: payload, PayloadSha256: payloadDigest(payload), OccurredAtUtc: now, Now: now,
		}); err != nil {
			return err
		}
		if err := q.InsertDelivery(w.ctx, store.InsertDeliveryParams{
			DeliveryID: deliveryID, PublicID: dlv, EndpointID: ep.EndpointID, EventID: eventID, Environment: m.scope.Environment,
			TenantID: m.scope.TenantID, CellID: m.scope.CellID, LegalEntityID: m.scope.LegalEntityID, Kind: "EVENT",
			ExpiresAtUtc: now.Add(time.Hour), Now: now,
		}); err != nil {
			return err
		}
		return q.InsertSchedule(w.ctx, store.InsertScheduleParams{
			DeliveryID: deliveryID, Environment: m.scope.Environment, TenantID: m.scope.TenantID, CellID: m.scope.CellID,
			LegalEntityID: m.scope.LegalEntityID, DueAtUtc: now,
		})
	})
	if err != nil {
		t.Fatalf("queue event: %v", err)
	}
	return dlv
}

// resendChecks covers resend, bulk resend, re-queuing held deliveries (45.16)
// and auto-suspend (45.L3 placeholders): docs/plans/webhooks.md phase 2A,
// commit 7. It runs inside TestWebhookDispatcher to share its database.
func resendChecks(t *testing.T, w *world) {
	ctx := w.ctx
	ref := func(m *merchant, endpoint string) EndpointRef {
		return EndpointRef{Scope: m.scope, MerchantID: m.id, EndpointID: endpoint}
	}
	verified := func(t *testing.T, m *merchant) CreatedEndpoint {
		t.Helper()
		c := m.create(t, ctx)
		m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		return c
	}
	status := func(t *testing.T, dlv string) string { t.Helper(); return w.delivery(t, dlv).Status }

	t.Run("resend: a finished event delivery is sent again, unchanged, up to the cap", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		first := w.queueEvent(t, m, c.EndpointID)
		m.rcv.status.Store(410)
		run(t, ctx, m.svc, "w1")
		if st := status(t, first); st != "QUARANTINED" {
			t.Fatalf("410: %s", st)
		}
		m.rcv.status.Store(204)
		prev := first
		for i := range MaxResendsPerEvent {
			r, err := m.svc.ResendDelivery(ctx, m.scope, m.id, prev)
			if err != nil || r.ResendOf != prev || r.DeliveryID == prev {
				t.Fatalf("resend %d: %+v, %v", i+1, r, err)
			}
			run(t, ctx, m.svc, "w1")
			if st := status(t, r.DeliveryID); st != "ACKNOWLEDGED" {
				t.Fatalf("resend %d: %s", i+1, st)
			}
			prev = r.DeliveryID
		}
		_, seen := m.rcv.report()
		last := seen[len(seen)-1]
		if last.Get(domain.HeaderDeliveryID) != prev || last.Get(domain.HeaderEventID) != seen[len(seen)-2].Get(domain.HeaderEventID) {
			t.Error("a resend must carry the same event ID with a new delivery ID")
		}
		if _, err := m.svc.ResendDelivery(ctx, m.scope, m.id, prev); !errors.Is(err, ErrResendCap) {
			t.Errorf("resend past the cap: %v; want ErrResendCap", err)
		}
		if bad, _ := m.rcv.report(); len(bad) != 0 {
			t.Errorf("receiver: %v", bad)
		}
	})

	t.Run("resend refuses pending and test deliveries, paused endpoints and other merchants", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		pending := w.queueEvent(t, m, c.EndpointID)
		if _, err := m.svc.ResendDelivery(ctx, m.scope, m.id, pending); !errors.Is(err, ErrDeliveryState) {
			t.Errorf("pending delivery: %v; want ErrDeliveryState", err)
		}
		run(t, ctx, m.svc, "w1")
		te := m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		if _, err := m.svc.ResendDelivery(ctx, m.scope, m.id, te.DeliveryID); !errors.Is(err, ErrDeliveryState) {
			t.Errorf("test delivery: %v; want ErrDeliveryState", err)
		}
		other := w.merchant(t, "TEST")
		if _, err := other.svc.ResendDelivery(ctx, other.scope, other.id, pending); !errors.Is(err, ErrDeliveryNotFound) {
			t.Errorf("another tenant: %v; want ErrDeliveryNotFound", err)
		}
		if _, err := m.svc.ResendDelivery(ctx, m.scope, ids.NewPublic(ids.Merchant), pending); !errors.Is(err, ErrDeliveryNotFound) {
			t.Errorf("another merchant of the tenant: %v; want ErrDeliveryNotFound", err)
		}
		if _, err := m.svc.ResendDelivery(ctx, m.scope, m.id, "dlv_nope"); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("malformed: %v; want ErrInvalidInput", err)
		}
		if _, err := m.svc.DisableEndpoint(ctx, ref(m, c.EndpointID)); err != nil {
			t.Fatal(err)
		}
		if _, err := m.svc.ResendDelivery(ctx, m.scope, m.id, pending); !errors.Is(err, ErrEndpointState) {
			t.Errorf("paused endpoint: %v; want ErrEndpointState", err)
		}
	})

	t.Run("bulk resend: failed events in a range, capped, with step-up", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		m.rcv.status.Store(410)
		failed := []string{w.queueEvent(t, m, c.EndpointID), w.queueEvent(t, m, c.EndpointID), w.queueEvent(t, m, c.EndpointID)}
		run(t, ctx, m.svc, "w1")
		m.rcv.status.Store(204)
		delivered := w.queueEvent(t, m, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		now := m.clk.Now()
		from, to := now.Add(-time.Hour), now.Add(time.Hour)

		live := ref(m, c.EndpointID)
		live.Scope.Environment = "LIVE"
		if _, err := m.svc.ResendRange(ctx, live, from, to); !errors.Is(err, ErrStepUpRequired) {
			t.Errorf("LIVE bulk resend: %v; want ErrStepUpRequired", err)
		}
		for _, r := range [][2]time.Time{{to, from}, {now, now}, {now.Add(-MaxBulkRange - time.Second), now}} {
			if _, err := m.svc.ResendRange(ctx, ref(m, c.EndpointID), r[0], r[1]); !errors.Is(err, ErrInvalidInput) {
				t.Errorf("range %v: %v; want ErrInvalidInput", r, err)
			}
		}
		got, err := m.svc.ResendRange(ctx, ref(m, c.EndpointID), from, to)
		if err != nil || len(got.Queued) != len(failed) || got.Skipped != 0 {
			t.Fatalf("bulk resend: %+v, %v", got, err)
		}
		for i, r := range got.Queued {
			if r.ResendOf != failed[i] {
				t.Errorf("queued %d repeats %s; want %s (oldest first, never the delivered %s)", i, r.ResendOf, failed[i], delivered)
			}
		}
		if again, err := m.svc.ResendRange(ctx, ref(m, c.EndpointID), from, to); err != nil || len(again.Queued) != 0 {
			t.Errorf("while the resends are on their way: %+v, %v; want nothing queued", again, err)
		}
		run(t, ctx, m.svc, "w1")
		for _, r := range got.Queued {
			if st := status(t, r.DeliveryID); st != "ACKNOWLEDGED" {
				t.Errorf("bulk resend %s: %s", r.DeliveryID, st)
			}
		}
		if again, err := m.svc.ResendRange(ctx, ref(m, c.EndpointID), from, to); err != nil || len(again.Queued) != 0 {
			t.Errorf("after the events were delivered: %+v, %v; want nothing queued", again, err)
		}

		// More than the cap in the range is refused, not cut short.
		big := w.merchant(t, "TEST")
		bc := verified(t, big)
		for range MaxBulkResend + 1 {
			w.queueEvent(t, big, bc.EndpointID)
		}
		if _, err := w.su.Exec(ctx, `UPDATE notify.webhook_deliveries d SET status = 'QUARANTINED', next_due_at_utc = NULL,
			completed_at_utc = d.created_at_utc FROM notify.webhook_endpoints e
			WHERE d.endpoint_id = e.endpoint_id AND e.public_id = $1 AND d.kind = 'EVENT'`, bc.EndpointID); err != nil {
			t.Fatal(err)
		}
		// Off the schedule too, so later dispatcher runs are not filled with them.
		if _, err := w.su.Exec(ctx, `UPDATE notify.delivery_schedule s SET done_at_utc = now()
			FROM notify.webhook_deliveries d JOIN notify.webhook_endpoints e USING (endpoint_id)
			WHERE s.delivery_id = d.delivery_id AND e.public_id = $1 AND s.done_at_utc IS NULL`, bc.EndpointID); err != nil {
			t.Fatal(err)
		}
		if _, err := big.svc.ResendRange(ctx, ref(big, bc.EndpointID), from, big.clk.Now().Add(time.Hour)); !errors.Is(err, ErrResendCap) {
			t.Errorf("%d failed deliveries in the range: %v; want ErrResendCap", MaxBulkResend+1, err)
		}
	})

	t.Run("held deliveries are queued again on enable inside 24 hours; older ones give up (45.16)", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		fresh := w.queueEvent(t, m, c.EndpointID)
		if _, err := m.svc.DisableEndpoint(ctx, ref(m, c.EndpointID)); err != nil {
			t.Fatal(err)
		}
		if st := status(t, fresh); st != "HELD" {
			t.Fatalf("after disable: %s", st)
		}
		if _, err := m.svc.EnableEndpoint(ctx, ref(m, c.EndpointID)); err != nil {
			t.Fatal(err)
		}
		if d := w.delivery(t, fresh); d.Status != "QUEUED" || d.Finished {
			t.Fatalf("after enable: %+v; want queued and back on the schedule", d)
		}
		run(t, ctx, m.svc, "w1")
		if st := status(t, fresh); st != "ACKNOWLEDGED" {
			t.Errorf("re-queued delivery: %s", st)
		}

		old := w.queueEvent(t, m, c.EndpointID) // expires after 1 hour
		if _, err := m.svc.DisableEndpoint(ctx, ref(m, c.EndpointID)); err != nil {
			t.Fatal(err)
		}
		m.clk.Advance(2 * time.Hour)
		if _, err := m.svc.EnableEndpoint(ctx, ref(m, c.EndpointID)); err != nil {
			t.Fatal(err)
		}
		if d := w.delivery(t, old); d.Status != "EXHAUSTED" || d.Attempts != 0 {
			t.Errorf("held past its limit: %+v; want Gave up, unsent", d)
		}
		if _, err := m.svc.ResendDelivery(ctx, m.scope, m.id, old); err != nil {
			t.Errorf("a delivery given up can be resent by hand: %v", err)
		}
	})

	t.Run("auto-suspend: off until both thresholds are set; a verified test resumes and re-queues", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		failures := func(t *testing.T) (int, string) {
			t.Helper()
			v, err := m.svc.GetEndpoint(ctx, ref(m, c.EndpointID))
			if err != nil {
				t.Fatal(err)
			}
			return v.ConsecutiveFailures, v.Status
		}

		// Thresholds unset: failures are counted but nothing is suspended.
		m.rcv.status.Store(500)
		for range 3 {
			w.queueEvent(t, m, c.EndpointID)
		}
		run(t, ctx, m.svc, "w1")
		if n, st := failures(t); n != 3 || st != "ACTIVE" {
			t.Fatalf("thresholds off: %d failures, %s; want 3, ACTIVE", n, st)
		}
		m.test(t, ctx, c.EndpointID) // a failing test does not count
		run(t, ctx, m.svc, "w1")
		if n, _ := failures(t); n != 3 {
			t.Errorf("after a failing test: %d failures; want 3", n)
		}
		m.rcv.status.Store(204)
		m.clk.Advance(5 * time.Second) // every retry is due
		run(t, ctx, m.svc, "w1")
		if n, st := failures(t); n != 0 || st != "ACTIVE" {
			t.Fatalf("after an acknowledged event: %d failures, %s; want 0, ACTIVE", n, st)
		}

		// Both set: 3 failures in a row over at least a minute suspend.
		cfg := m.svc.cfg
		cfg.SuspendAfterFailures, cfg.SuspendAfter = 3, time.Minute
		svc, err := New(w.gov, w.sealer, m.h.sender, cfg, WithClock(m.clk.Now), WithRand(func() float64 { return 0 }))
		if err != nil {
			t.Fatal(err)
		}
		m.rcv.status.Store(500)
		a, b := w.queueEvent(t, m, c.EndpointID), w.queueEvent(t, m, c.EndpointID)
		run(t, ctx, svc, "w1")
		run(t, ctx, svc, "w1")
		if n, st := failures(t); n != 2 || st != "ACTIVE" {
			t.Fatalf("two failures: %d, %s", n, st)
		}
		m.clk.Advance(90 * time.Second)
		run(t, ctx, svc, "w1")
		if _, st := failures(t); st != "SUSPENDED" {
			t.Fatalf("three failures over 90 s: %s; want SUSPENDED", st)
		}
		for _, d := range []string{a, b} {
			if st := status(t, d); st != "HELD" {
				t.Errorf("delivery %s after suspension: %s; want HELD", d, st)
			}
		}
		// A suspended endpoint takes test events; an acknowledged one resumes it.
		m.rcv.status.Store(204)
		m.test(t, ctx, c.EndpointID)
		run(t, ctx, svc, "w1")
		if n, st := failures(t); n != 0 || st != "ACTIVE" {
			t.Fatalf("after a verified test: %d failures, %s; want 0, ACTIVE", n, st)
		}
		run(t, ctx, svc, "w1")
		for _, d := range []string{a, b} {
			if st := status(t, d); st != "ACKNOWLEDGED" {
				t.Errorf("held delivery %s after resuming: %s; want ACKNOWLEDGED", d, st)
			}
		}
	})
}
