//go:build integration

package app

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// endpointManagementChecks covers edit, disable, enable and delete against
// the real migrations (docs/plans/webhooks.md phase 2A, commit 5). It runs
// inside TestWebhookDispatcher to share its database.
func endpointManagementChecks(t *testing.T, w *world) {
	ctx := w.ctx
	ref := func(m *merchant, endpoint string) EndpointRef {
		return EndpointRef{Scope: m.scope, MerchantID: m.id, EndpointID: endpoint}
	}
	// verified creates an endpoint and verifies it with an acknowledged test.
	verified := func(t *testing.T, m *merchant) CreatedEndpoint {
		t.Helper()
		c := m.create(t, ctx)
		m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		if st, ok := w.endpointStatus(t, c.EndpointID); st != "ACTIVE" || !ok {
			t.Fatalf("setup: endpoint %s verified=%v", st, ok)
		}
		return c
	}
	otherURL := func(m *merchant, host string) string {
		return strings.Replace(m.h.url, "example.com", host, 1)
	}

	t.Run("get and list show the host only, inside the merchant", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := m.create(t, ctx)
		v, err := m.svc.GetEndpoint(ctx, ref(m, c.EndpointID))
		if err != nil {
			t.Fatal(err)
		}
		if v.EndpointID != c.EndpointID || v.Host != "example.com" || v.Status != "PENDING_VERIFICATION" || v.Verified || v.RowVersion != 1 {
			t.Errorf("view = %+v", v)
		}
		list, err := m.svc.ListEndpoints(ctx, m.scope, m.id)
		if err != nil || len(list) != 1 || list[0].EndpointID != c.EndpointID {
			t.Errorf("list = %+v, %v", list, err)
		}
		// Another tenant, or another merchant of the same tenant, sees nothing.
		other := w.merchant(t, "TEST")
		if _, err := other.svc.GetEndpoint(ctx, ref(other, c.EndpointID)); !errors.Is(err, ErrNotFound) {
			t.Errorf("another tenant: %v; want ErrNotFound", err)
		}
		if _, err := other.svc.DisableEndpoint(ctx, ref(other, c.EndpointID)); !errors.Is(err, ErrNotFound) {
			t.Errorf("another tenant disables: %v; want ErrNotFound", err)
		}
		sameTenant := EndpointRef{Scope: m.scope, MerchantID: ids.NewPublic(ids.Merchant), EndpointID: c.EndpointID}
		if _, err := m.svc.GetEndpoint(ctx, sameTenant); !errors.Is(err, ErrNotFound) {
			t.Errorf("another merchant of the tenant: %v; want ErrNotFound", err)
		}
		if _, err := m.svc.GetEndpoint(ctx, EndpointRef{Scope: m.scope, MerchantID: m.id, EndpointID: "we_nope"}); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("malformed ID: %v; want ErrInvalidInput", err)
		}
	})

	t.Run("description: set, refuse bad text, clear; a stale version conflicts", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := m.create(t, ctx)
		v, err := m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{Description: ptr("  Orders service "), ExpectedVersion: 1})
		if err != nil || v.Description != "Orders service" || v.RowVersion != 2 {
			t.Fatalf("set: %+v, %v", v, err)
		}
		if _, err := m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{Description: ptr("x"), ExpectedVersion: 1}); !errors.Is(err, ErrConflict) {
			t.Errorf("stale version: %v; want ErrConflict", err)
		}
		for _, bad := range []string{"tab\there", strings.Repeat("é", MaxDescription+1)} {
			if _, err := m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{Description: &bad}); !errors.Is(err, ErrInvalidInput) {
				t.Errorf("description %q: %v; want ErrInvalidInput", bad[:3], err)
			}
		}
		if v, err := m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{Description: ptr(strings.Repeat("é", MaxDescription))}); err != nil || v.RowVersion != 3 {
			t.Errorf("200 characters: %+v, %v", v, err)
		}
		if v, err := m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{Description: ptr("")}); err != nil || v.Description != "" {
			t.Errorf("clear: %+v, %v", v, err)
		}
	})

	t.Run("a URL change needs verification again; duplicates and unsafe URLs are refused", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		v, err := m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{URL: ptr(m.h.url)})
		if err != nil || v.Status != "ACTIVE" || !v.Verified {
			t.Errorf("same URL: %+v, %v; want no change of status", v, err)
		}
		v, err = m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{URL: ptr(otherURL(m, "hooks2.example.com"))})
		if err != nil || v.Status != "PENDING_VERIFICATION" || v.Verified || v.Host != "hooks2.example.com" {
			t.Fatalf("new URL: %+v, %v", v, err)
		}
		m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		if st, ok := w.endpointStatus(t, c.EndpointID); st != "ACTIVE" || !ok {
			t.Errorf("after a test to the new URL: %s verified=%v", st, ok)
		}
		if bad, _ := m.rcv.report(); len(bad) != 0 {
			t.Errorf("receiver: %v", bad)
		}

		second, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: otherURL(m, "hooks3.example.com")})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{URL: ptr(otherURL(m, "hooks3.example.com"))}); !errors.Is(err, ErrDuplicateURL) {
			t.Errorf("another endpoint's URL: %v; want ErrDuplicateURL", err)
		}
		for _, u := range []string{"http://hooks4.example.com/hook", "https://10.0.0.1/hook", "https://user:pw@hooks4.example.com/"} {
			if _, err := m.svc.UpdateEndpoint(ctx, ref(m, second.EndpointID), EndpointChange{URL: &u}); !errors.Is(err, ErrUnsafeURL) {
				t.Errorf("%s: %v; want ErrUnsafeURL", u, err)
			}
		}
	})

	t.Run("disable holds waiting deliveries; enable restores what was verified", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		waiting := m.test(t, ctx, c.EndpointID)
		v, err := m.svc.DisableEndpoint(ctx, ref(m, c.EndpointID))
		if err != nil || v.Status != "DISABLED" || !v.Verified {
			t.Fatalf("disable: %+v, %v", v, err)
		}
		if d := w.delivery(t, waiting.DeliveryID); d.Status != "HELD" || !d.Finished || d.Attempts != 0 {
			t.Errorf("waiting delivery after disable: %+v", d)
		}
		if _, err := m.svc.SendTestEvent(ctx, m.scope, m.id, c.EndpointID); !errors.Is(err, ErrEndpointState) {
			t.Errorf("test event to a paused endpoint: %v", err)
		}
		if _, err := m.svc.DisableEndpoint(ctx, ref(m, c.EndpointID)); !errors.Is(err, ErrEndpointState) {
			t.Errorf("disable twice: %v; want ErrEndpointState", err)
		}
		if st := run(t, ctx, m.svc, "w1"); st.Sent != 0 {
			t.Errorf("sent %d to a paused endpoint", st.Sent)
		}
		v, err = m.svc.EnableEndpoint(ctx, ref(m, c.EndpointID))
		if err != nil || v.Status != "ACTIVE" || !v.Verified {
			t.Errorf("enable a verified endpoint: %+v, %v", v, err)
		}
		if _, err := m.svc.EnableEndpoint(ctx, ref(m, c.EndpointID)); !errors.Is(err, ErrEndpointState) {
			t.Errorf("enable an active endpoint: %v; want ErrEndpointState", err)
		}

		u := m.create2(t, ctx, otherURL(m, "hooks5.example.com"))
		if _, err := m.svc.DisableEndpoint(ctx, ref(m, u)); err != nil {
			t.Fatal(err)
		}
		if v, err := m.svc.EnableEndpoint(ctx, ref(m, u)); err != nil || v.Status != "PENDING_VERIFICATION" {
			t.Errorf("enable an unverified endpoint: %+v, %v", v, err)
		}

		// A paused endpoint whose URL changes stays paused and unverified.
		if _, err := m.svc.DisableEndpoint(ctx, ref(m, c.EndpointID)); err != nil {
			t.Fatal(err)
		}
		v, err = m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{URL: ptr(otherURL(m, "hooks6.example.com"))})
		if err != nil || v.Status != "DISABLED" || v.Verified {
			t.Errorf("URL change while paused: %+v, %v", v, err)
		}
		if v, err := m.svc.EnableEndpoint(ctx, ref(m, c.EndpointID)); err != nil || v.Status != "PENDING_VERIFICATION" {
			t.Errorf("enable after a URL change: %+v, %v", v, err)
		}
	})

	t.Run("delete needs the host typed back and step-up; it revokes keys and keeps history", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := verified(t, m)
		sent := m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		waiting := m.test(t, ctx, c.EndpointID)

		live := EndpointRef{Scope: db.Tenant{Environment: "LIVE", CellID: m.scope.CellID, LegalEntityID: m.scope.LegalEntityID, TenantID: m.scope.TenantID},
			MerchantID: m.id, EndpointID: c.EndpointID}
		if _, err := m.svc.DeleteEndpoint(ctx, live, "example.com"); !errors.Is(err, ErrStepUpRequired) {
			t.Errorf("LIVE delete: %v; want ErrStepUpRequired", err)
		}
		if _, err := m.svc.DeleteEndpoint(ctx, ref(m, c.EndpointID), "hooks.example.com"); !errors.Is(err, ErrConfirmation) {
			t.Errorf("wrong host: %v; want ErrConfirmation", err)
		}
		v, err := m.svc.DeleteEndpoint(ctx, ref(m, c.EndpointID), " Example.COM ")
		if err != nil || v.Status != "REVOKED" || v.RevokedAt == nil {
			t.Fatalf("delete: %+v, %v", v, err)
		}
		var live2 int
		if err := w.su.QueryRow(ctx, `SELECT count(*) FROM notify.webhook_signing_keys k JOIN notify.webhook_endpoints e USING (endpoint_id)
			WHERE e.public_id = $1 AND k.state <> 'REVOKED'`, c.EndpointID).Scan(&live2); err != nil || live2 != 0 {
			t.Errorf("keys not revoked: %d, %v", live2, err)
		}
		if d := w.delivery(t, waiting.DeliveryID); d.Status != "HELD" || !d.Finished {
			t.Errorf("waiting delivery after delete: %+v", d)
		}
		if d := w.delivery(t, sent.DeliveryID); d.Status != "ACKNOWLEDGED" || len(w.attempts(t, sent.DeliveryID)) != 1 {
			t.Errorf("history after delete: %+v", d)
		}
		if v, err := m.svc.GetEndpoint(ctx, ref(m, c.EndpointID)); err != nil || v.Status != "REVOKED" {
			t.Errorf("a deleted endpoint stays readable: %+v, %v", v, err)
		}
		for name, op := range map[string]func() error{
			"enable":  func() error { _, err := m.svc.EnableEndpoint(ctx, ref(m, c.EndpointID)); return err },
			"disable": func() error { _, err := m.svc.DisableEndpoint(ctx, ref(m, c.EndpointID)); return err },
			"delete":  func() error { _, err := m.svc.DeleteEndpoint(ctx, ref(m, c.EndpointID), "example.com"); return err },
			"edit": func() error {
				_, err := m.svc.UpdateEndpoint(ctx, ref(m, c.EndpointID), EndpointChange{Description: ptr("x")})
				return err
			},
			"test events": func() error { _, err := m.svc.SendTestEvent(ctx, m.scope, m.id, c.EndpointID); return err },
		} {
			if err := op(); err == nil {
				t.Errorf("%s on a deleted endpoint succeeded", name)
			}
		}
		// The URL is free again for a new endpoint.
		if _, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: m.h.url}); err != nil {
			t.Errorf("reuse a deleted endpoint's URL: %v", err)
		}
	})
}

// create2 registers another endpoint of the merchant at url, without
// pointing the receiver at it.
func (m *merchant) create2(t *testing.T, ctx context.Context, url string) string {
	t.Helper()
	c, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: url})
	if err != nil {
		t.Fatalf("create endpoint: %v", err)
	}
	return c.EndpointID
}

func ptr[T any](v T) *T { return &v }
