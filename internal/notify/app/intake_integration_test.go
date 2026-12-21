//go:build integration

package app

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

// relayEvent puts one internal payment event for m into notify's intake, as
// the outbox relay does (commit 8). edit may change the envelope first.
func (w *world) relayEvent(t *testing.T, m *merchant, typ string, edit func(e *outbox.Event)) outbox.Event {
	t.Helper()
	now := m.clk.Now()
	pi := ids.NewPublic(ids.PaymentIntent)
	e := outbox.Event{
		SpecVersion: "1.0", ID: ids.Generator{}.NewEventID(), Source: "/zoikopay/cell_uk_01/bc03",
		Type: typ, Subject: "payment_intent/" + pi, Time: now,
		DataContentType: "application/json", DataSchema: "urn:zoikopay:schema:" + typ,
		TenantID: m.scope.TenantID, MerchantID: m.id, CellID: m.scope.CellID, LegalEntityID: m.scope.LegalEntityID,
		AggregateID: pi, AggregateVersion: 1, CorrelationID: "cor_test", PolicyVersion: "policy_test",
		Classification: outbox.RestrictedFinancial, RecordedAt: now,
		Data: json.RawMessage(`{"payment_intent_id":"` + pi + `","amount_minor":"1999","currency":"GBP"}`),
	}
	if edit != nil {
		edit(&e)
	}
	raw, err := json.Marshal(e)
	if err != nil {
		t.Fatal(err)
	}
	pub := outbox.IntakePublisher{Pool: w.relay, Schema: "notify", Environment: m.scope.Environment}
	if err := pub.Publish(w.ctx, outbox.Message{EventID: e.ID, Type: e.Type, AggregateID: e.AggregateID, Envelope: raw}); err != nil {
		t.Fatalf("relay %s: %v", typ, err)
	}
	return e
}

type intakeRow struct {
	Processed, Parked, Done bool
	Reason                  string
}

func (w *world) intake(t *testing.T, eventID string) intakeRow {
	t.Helper()
	var r intakeRow
	if err := w.su.QueryRow(w.ctx, `SELECT i.processed_at_utc IS NOT NULL, i.parked_at_utc IS NOT NULL, q.done_at_utc IS NOT NULL,
			coalesce(i.park_reason, '')
		FROM notify.event_intake i JOIN notify.intake_queue q USING (event_id) WHERE i.event_id = $1::uuid`, eventID).
		Scan(&r.Processed, &r.Parked, &r.Done, &r.Reason); err != nil {
		t.Fatalf("read intake: %v", err)
	}
	return r
}

// publicEvents returns the merchant's projected (not simulated) events.
func (w *world) publicEvents(t *testing.T, m *merchant) []map[string]any {
	t.Helper()
	rows, err := w.su.Query(w.ctx, `SELECT payload FROM notify.public_events
		WHERE merchant_id = $1 AND NOT simulated ORDER BY public_id`, m.id)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []map[string]any
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var body map[string]any
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatal(err)
		}
		out = append(out, body)
	}
	return out
}

// eventDeliveries returns the EVENT deliveries (dlv_) to one endpoint.
func (w *world) eventDeliveries(t *testing.T, endpoint string) []string {
	t.Helper()
	rows, err := w.su.Query(w.ctx, `SELECT d.public_id FROM notify.webhook_deliveries d
		JOIN notify.webhook_endpoints e USING (endpoint_id) WHERE e.public_id = $1 AND d.kind = 'EVENT' ORDER BY d.public_id`, endpoint)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		out = append(out, id)
	}
	return out
}

// intakeChecks covers the event catalog, subscriptions and the projector
// (45.14; docs/plans/webhooks.md phase 2A, commit 9). It runs inside
// TestWebhookDispatcher to share its database.
func intakeChecks(t *testing.T, w *world) {
	ctx := w.ctx
	const (
		created  = "com.zoiko.pay.payment.intent.created.v1"
		captured = "com.zoiko.pay.payment.capture.confirmed.v1"
	)
	otherURL := func(m *merchant, host string) string { return strings.Replace(m.h.url, "example.com", host, 1) }
	ref := func(m *merchant, endpoint string) EndpointRef {
		return EndpointRef{Scope: m.scope, MerchantID: m.id, EndpointID: endpoint}
	}
	process := func(t *testing.T, m *merchant) IntakeStats {
		t.Helper()
		st, err := m.svc.ProcessIntake(ctx)
		if err != nil {
			t.Fatalf("ProcessIntake: %v", err)
		}
		return st
	}
	// subscribed registers and verifies an endpoint listening to events.
	subscribed := func(t *testing.T, m *merchant, events ...string) CreatedEndpoint {
		t.Helper()
		c, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: m.h.url, Events: events})
		if err != nil {
			t.Fatalf("create endpoint: %v", err)
		}
		m.rcv.mu.Lock()
		m.rcv.endpoint, m.rcv.secrets[c.KeyID] = c.EndpointID, []byte(c.Secret)
		m.rcv.mu.Unlock()
		m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		return c
	}

	t.Run("subscriptions: only available catalog names, without repeats", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		for _, bad := range [][]string{{"payment_intent.nope"}, {"payment_intent.failed"}, {"refund.succeeded"}, {"com.zoiko.pay.payment.intent.created.v1"}} {
			if _, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: m.h.url, Events: bad}); !errors.Is(err, ErrInvalidInput) {
				t.Errorf("events %v: %v; want ErrInvalidInput", bad, err)
			}
		}
		c, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: m.h.url,
			Events: []string{"payment_intent.created", "payment_intent.capture_confirmed", "payment_intent.created"}})
		if err != nil {
			t.Fatal(err)
		}
		v, err := m.svc.GetEndpoint(ctx, ref(m, c.EndpointID))
		if err != nil || !sameSet(v.Events, "payment_intent.created", "payment_intent.capture_confirmed") {
			t.Fatalf("view: %v, %v", v.Events, err)
		}
		if _, err := m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{Events: &[]string{"dispute.created"}}); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("unavailable on edit: %v; want ErrInvalidInput", err)
		}
		v, err = m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{Events: &[]string{"payment_intent.outcome_unknown", "payment_intent.created"}})
		if err != nil || !sameSet(v.Events, "payment_intent.outcome_unknown", "payment_intent.created") {
			t.Fatalf("edit: %v, %v", v.Events, err)
		}
		v, err = m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{Events: &[]string{}})
		if err != nil || len(v.Events) != 0 {
			t.Fatalf("clear: %v, %v", v.Events, err)
		}
		v, err = m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{Events: &[]string{"payment_intent.created"}})
		if err != nil || !sameSet(v.Events, "payment_intent.created") {
			t.Fatalf("add back: %v, %v", v.Events, err)
		}
		var history int
		if err := w.su.QueryRow(ctx, `SELECT count(*) FROM notify.webhook_subscriptions s JOIN notify.webhook_endpoints e USING (endpoint_id)
			WHERE e.public_id = $1`, c.EndpointID).Scan(&history); err != nil || history < 4 {
			t.Errorf("subscription history rows = %d, %v; removed ones are kept", history, err)
		}
		list, err := m.svc.ListEndpoints(ctx, m.scope, m.id)
		if err != nil || len(list) != 1 || !sameSet(list[0].Events, "payment_intent.created") {
			t.Errorf("list: %+v, %v", list, err)
		}
	})

	t.Run("a relayed event reaches the subscribed endpoint once, signed, minimal", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := subscribed(t, m, "payment_intent.capture_confirmed")
		before := m.rcv.hits.Load()
		e := w.relayEvent(t, m, captured, nil)
		if st := process(t, m); st.Published != 1 || st.Deliveries != 1 || st.Parked != 0 {
			t.Fatalf("stats %+v; want one public event and one delivery", st)
		}
		if r := w.intake(t, e.ID); !r.Processed || r.Parked || !r.Done {
			t.Errorf("intake %+v; want processed and off the queue", r)
		}
		dl := w.eventDeliveries(t, c.EndpointID)
		if len(dl) != 1 {
			t.Fatalf("deliveries %v; want one", dl)
		}
		if st := run(t, ctx, m.svc, "w1"); st.Sent != 1 {
			t.Fatalf("dispatch %+v", st)
		}
		bad, seen := m.rcv.report()
		if len(bad) != 0 || m.rcv.hits.Load() != before+1 {
			t.Fatalf("receiver: verification failures %v", bad)
		}
		if d := w.delivery(t, dl[0]); d.Status != "ACKNOWLEDGED" {
			t.Errorf("delivery %+v", d)
		}
		evs := w.publicEvents(t, m)
		if len(evs) != 1 {
			t.Fatalf("public events %v; want one", evs)
		}
		body := evs[0]
		data, _ := body["data"].(map[string]any)
		if body["type"] != "payment_intent.capture_confirmed" || body["environment"] != "test" ||
			data["object"] != "payment_intent" || data["id"] != e.AggregateID || len(data) != 2 ||
			seen[len(seen)-1].Get(domain.HeaderEventID) != body["id"] {
			t.Errorf("public event %v", body)
		}
		for _, leak := range []string{"aggregate_version", "status", "amount_minor", "tenantid", "merchantid"} {
			if strings.Contains(mustJSON(t, body), leak) {
				t.Errorf("public event carries %q", leak)
			}
		}

		// The relay publishing again (a crash before marking its row) and a
		// second pass make nothing new.
		raw, _ := json.Marshal(e)
		pub := outbox.IntakePublisher{Pool: w.relay, Schema: "notify", Environment: "TEST"}
		if err := pub.Publish(ctx, outbox.Message{EventID: e.ID, Type: e.Type, AggregateID: e.AggregateID, Envelope: raw}); err != nil {
			t.Fatal(err)
		}
		if st := process(t, m); st != (IntakeStats{}) {
			t.Errorf("second pass %+v; want nothing to do", st)
		}
		if n := len(w.publicEvents(t, m)); n != 1 {
			t.Errorf("public events = %d; want 1", n)
		}

		// An event nobody listens to is still recorded, with no delivery.
		w.relayEvent(t, m, created, nil)
		if st := process(t, m); st.Published != 1 || st.Deliveries != 0 {
			t.Errorf("unsubscribed type: %+v; want a public event and no delivery", st)
		}
		if n := len(w.eventDeliveries(t, c.EndpointID)); n != 1 {
			t.Errorf("deliveries = %d; want still 1", n)
		}
	})

	t.Run("the notify inbox stops a second projection", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		e := w.relayEvent(t, m, created, nil)
		if _, err := w.su.Exec(ctx, `INSERT INTO notify.event_inbox (consumer_id, event_id, event_type, tenant_id, processed_at_utc)
			VALUES ($1, $2::uuid, $3, $4, now())`, InboxConsumer, e.ID, e.Type, m.scope.TenantID); err != nil {
			t.Fatal(err)
		}
		if st := process(t, m); st.Duplicates != 1 || st.Published != 0 {
			t.Errorf("stats %+v; want a duplicate", st)
		}
		if r := w.intake(t, e.ID); !r.Processed || !r.Done {
			t.Errorf("intake %+v", r)
		}
		if n := len(w.publicEvents(t, m)); n != 0 {
			t.Errorf("public events = %d; want 0", n)
		}
	})

	t.Run("internal-only events are processed without a public event", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		subscribed(t, m, "payment_intent.created")
		e := w.relayEvent(t, m, "com.zoiko.pay.payment.attempt.requested.v1", nil)
		if st := process(t, m); st.Internal != 1 || st.Published != 0 || st.Deliveries != 0 {
			t.Errorf("stats %+v; want one internal event", st)
		}
		if r := w.intake(t, e.ID); !r.Processed || r.Parked {
			t.Errorf("intake %+v", r)
		}
		if n := len(w.publicEvents(t, m)); n != 0 {
			t.Errorf("public events = %d; want 0", n)
		}
	})

	t.Run("unknown types and unusable payloads are parked for a person", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := subscribed(t, m, "payment_intent.created")
		cases := map[string]struct {
			typ    string
			edit   func(*outbox.Event)
			reason string
		}{
			"unknown type":       {typ: "com.zoiko.pay.payment.intent.vanished.v1", reason: "not known"},
			"another major":      {typ: "com.zoiko.pay.payment.intent.created.v2", reason: "not known"},
			"another domain":     {typ: "com.zoiko.pay.ledger.entry.posted.v1", reason: "not known"},
			"no merchant":        {typ: created, edit: func(e *outbox.Event) { e.MerchantID = "" }, reason: "merchant"},
			"no payment intent":  {typ: created, edit: func(e *outbox.Event) { e.Data = json.RawMessage(`{"amount_minor":"1"}`) }, reason: "payment_intent_id"},
			"bad payment intent": {typ: created, edit: func(e *outbox.Event) { e.Data = json.RawMessage(`{"payment_intent_id":"pi_x"}`) }, reason: "payment_intent_id"},
			"other environment": {typ: created, edit: func(e *outbox.Event) {
				e.Data = json.RawMessage(`{"payment_intent_id":"` + e.AggregateID + `","environment":"LIVE"}`)
			}, reason: "environment"},
		}
		evs := map[string]outbox.Event{}
		for name, tc := range cases {
			evs[name] = w.relayEvent(t, m, tc.typ, tc.edit)
		}
		if st := process(t, m); st.Parked != len(cases) || st.Published != 0 || st.Deliveries != 0 {
			t.Errorf("stats %+v; want %d parked", st, len(cases))
		}
		for name, tc := range cases {
			r := w.intake(t, evs[name].ID)
			if !r.Parked || r.Processed || !r.Done || !strings.Contains(r.Reason, tc.reason) {
				t.Errorf("%s: intake %+v; want parked for %q", name, r, tc.reason)
			}
			var inbox int
			if err := w.su.QueryRow(ctx, `SELECT count(*) FROM notify.event_inbox WHERE event_id = $1::uuid`, evs[name].ID).Scan(&inbox); err != nil || inbox != 0 {
				t.Errorf("%s: inbox rows = %d, %v; a parked event is not marked processed", name, inbox, err)
			}
		}
		if n := len(w.publicEvents(t, m)); n != 0 {
			t.Errorf("public events = %d; want 0", n)
		}
		if n := len(w.eventDeliveries(t, c.EndpointID)); n != 0 {
			t.Errorf("deliveries = %d; want 0", n)
		}
		// Parked is final: processing again changes nothing.
		if st := process(t, m); st != (IntakeStats{}) {
			t.Errorf("second pass %+v", st)
		}
	})

	t.Run("who gets a delivery: active sends, paused holds, unverified, deleted and other tenants get none", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		active := subscribed(t, m, "payment_intent.created")
		paused := m.create2(t, ctx, otherURL(m, "paused.example.com"))
		unverified := m.create2(t, ctx, otherURL(m, "pending.example.com"))
		deleted := m.create2(t, ctx, otherURL(m, "gone.example.com"))
		for _, ep := range []string{paused, unverified, deleted} {
			if _, err := m.svc.UpdateEndpoint(ctx, ref(m, ep), EndpointChange{Events: &[]string{"payment_intent.created"}}); err != nil {
				t.Fatal(err)
			}
		}
		// Paused: verified first, then disabled by the merchant.
		if _, err := w.su.Exec(ctx, `UPDATE notify.webhook_endpoints SET status = 'ACTIVE', verified_at_utc = now(), row_version = row_version + 1
			WHERE public_id = $1`, paused); err != nil {
			t.Fatal(err)
		}
		if _, err := m.svc.DisableEndpoint(ctx, ref(m, paused)); err != nil {
			t.Fatal(err)
		}
		if _, err := m.svc.DeleteEndpoint(ctx, ref(m, deleted), "gone.example.com"); err != nil {
			t.Fatal(err)
		}
		// Another tenant's endpoint, listening to the same type.
		other := w.merchant(t, "TEST")
		stranger := subscribed(t, other, "payment_intent.created")

		w.relayEvent(t, m, created, nil)
		if st := process(t, m); st.Published != 1 || st.Deliveries != 2 {
			t.Fatalf("stats %+v; want deliveries to the active and the paused endpoint", st)
		}
		for ep, want := range map[string]int{active.EndpointID: 1, paused: 1, unverified: 0, deleted: 0, stranger.EndpointID: 0} {
			if n := len(w.eventDeliveries(t, ep)); n != want {
				t.Errorf("endpoint %s: %d deliveries; want %d", ep, n, want)
			}
		}
		run(t, ctx, m.svc, "w1")
		if d := w.delivery(t, w.eventDeliveries(t, active.EndpointID)[0]); d.Status != "ACKNOWLEDGED" {
			t.Errorf("active: %+v", d)
		}
		if d := w.delivery(t, w.eventDeliveries(t, paused)[0]); d.Status != "HELD" || !d.Finished {
			t.Errorf("paused: %+v; want HELD", d)
		}
	})
}

func sameSet(got []string, want ...string) bool {
	a, b := slices.Clone(got), slices.Clone(want)
	slices.Sort(a)
	slices.Sort(b)
	return slices.Equal(a, b)
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
