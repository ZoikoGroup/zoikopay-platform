//go:build integration

package app_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/payment/app"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/money"
)

// pmVault plays the vault for saved methods: a pm_ verifies only while it is
// ACTIVE and only for the merchant that saved it (the real vault also checks
// expiry). tok_* single-use references behave as in the shared harness.
type pmVault struct {
	mu     sync.Mutex
	active map[string]string // pm_ -> merchant
}

func (v *pmVault) Verify(_ context.Context, sc app.Scope, ref string) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	if strings.HasPrefix(ref, "pm_") {
		if m, ok := v.active[ref]; ok && m == sc.MerchantID {
			return nil
		}
		return app.ErrTokenRejected
	}
	return vault{}.Verify(context.Background(), sc, ref)
}

func (v *pmVault) save(merchant string) string {
	v.mu.Lock()
	defer v.mu.Unlock()
	pm := ids.NewPublic(ids.PaymentMethod)
	v.active[pm] = merchant
	return pm
}

func (v *pmVault) revoke(pm string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	delete(v.active, pm)
}

const consent = "I authorize Example Ltd to charge my saved card up to £50.00 each month for Gold. Cancel any time."

func mandateReq(pm string, at time.Time) app.CreateMandateRequest {
	return app.CreateMandateRequest{PaymentMethod: pm, CustomerReference: "cust_42", Currency: "GBP", MaxAmount: 5000,
		Interval: "month", Description: "Gold plan monthly", ConsentText: consent, ConsentedAt: at}
}

func TestRecurringMandates(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	pv := &pmVault{active: map[string]string{}}
	e.svc.Vault = pv
	B := scope("ten_b", "mer_b")
	consentedAt := e.clk.Now().Add(-time.Hour)

	pm := pv.save("mer_a")
	pmOther := pv.save("mer_a")
	pmB := pv.save("mer_b")

	intents := func() int { return e.count(`SELECT count(*) FROM payment.payment_intents`) }

	// --- create: the pm_ must verify (active, this merchant's) -----------------
	t.Run("create requires a valid active pm_", func(t *testing.T) {
		unknown := ids.NewPublic(ids.PaymentMethod)
		if _, err := e.svc.CreateMandate(ctx, A, key(t), mandateReq(unknown, consentedAt)); code(err) != apierror.ValidationError {
			t.Fatalf("unknown pm_: %v", err)
		}
		if _, err := e.svc.CreateMandate(ctx, A, key(t), mandateReq(pmB, consentedAt)); code(err) != apierror.ValidationError {
			t.Fatalf("other merchant's pm_: %v", err)
		}
		revoked := pv.save("mer_a")
		pv.revoke(revoked)
		if _, err := e.svc.CreateMandate(ctx, A, key(t), mandateReq(revoked, consentedAt)); code(err) != apierror.ValidationError {
			t.Fatalf("revoked pm_: %v", err)
		}
		if _, err := e.svc.CreateMandate(ctx, A, key(t), mandateReq("tok_visa_1", consentedAt)); code(err) != apierror.ValidationError {
			t.Fatalf("single-use token: %v", err)
		}
		future := mandateReq(pm, e.clk.Now().Add(time.Minute))
		if _, err := e.svc.CreateMandate(ctx, A, key(t), future); code(err) != apierror.ValidationError {
			t.Fatalf("future consent: %v", err)
		}
		live := A
		live.Environment = "LIVE"
		if _, err := e.svc.CreateMandate(ctx, live, key(t), mandateReq(pm, consentedAt)); code(err) != apierror.CapabilityNotAvailable {
			t.Fatalf("LIVE must be refused: %v", err)
		}
		if n := e.count(`SELECT count(*) FROM payment.mandates`); n != 0 {
			t.Fatalf("refused creates left %d mandates", n)
		}
	})

	k := key(t)
	res, err := e.svc.CreateMandate(ctx, A, k, mandateReq(pm, consentedAt))
	if err != nil || res.Status != 201 || res.Mandate == nil {
		t.Fatalf("create = %+v, %v", res, err)
	}
	md := *res.Mandate
	if _, err := ids.Parse(ids.Mandate, md.ID); err != nil || md.Object != "mandate" || md.Status != "active" ||
		md.PaymentMethod != pm || md.Currency != "GBP" || md.MaxAmount != 5000 || md.Interval != "month" ||
		md.CustomerReference != "cust_42" || md.Livemode || md.RevokedAt != nil || md.ConsentText != nil ||
		!md.ConsentedAt.Equal(consentedAt) {
		t.Fatalf("mandate view = %+v", md)
	}
	wire, _ := json.Marshal(md)
	if !strings.Contains(string(wire), `"max_amount_minor":"5000"`) || !strings.Contains(string(wire), `"revoked_at":null`) ||
		!strings.Contains(string(wire), `"livemode":false`) || strings.Contains(string(wire), "consent_text") {
		t.Fatalf("wire = %s", wire)
	}
	var storedText, storedDigest, status string
	e.scan(`SELECT consent_text, consent_text_sha256, status FROM payment.mandates WHERE public_id = $1`, []any{md.ID},
		&storedText, &storedDigest, &status)
	sum := sha256.Sum256([]byte(consent))
	if storedText != consent || storedDigest != hex.EncodeToString(sum[:]) || status != "ACTIVE" {
		t.Fatalf("stored consent = %q %s %s", storedText, storedDigest, status)
	}

	t.Run("idempotent replay and fingerprint mismatch", func(t *testing.T) {
		again, err := e.svc.CreateMandate(ctx, A, k, mandateReq(pm, consentedAt))
		if err != nil || !again.Replayed || again.Status != 201 || again.Mandate.ID != md.ID {
			t.Fatalf("replay = %+v, %v", again, err)
		}
		changed := mandateReq(pm, consentedAt)
		changed.MaxAmount = 6000
		if _, err := e.svc.CreateMandate(ctx, A, k, changed); code(err) != apierror.IdempotencyFingerprintMismatch {
			t.Fatalf("mismatch: %v", err)
		}
		if n := e.count(`SELECT count(*) FROM payment.mandates`); n != 1 {
			t.Fatalf("mandates = %d", n)
		}
	})

	t.Run("get is scoped and returns consent text", func(t *testing.T) {
		got, err := e.svc.GetMandate(ctx, A, md.ID)
		if err != nil || got.ID != md.ID || got.ConsentText == nil || *got.ConsentText != consent {
			t.Fatalf("get = %+v, %v", got, err)
		}
		if _, err := e.svc.GetMandate(ctx, B, md.ID); code(err) != apierror.ResourceNotFound {
			t.Fatalf("other tenant get: %v", err)
		}
		sameTenantOtherMerchant := scope("ten_a", "mer_a2")
		if _, err := e.svc.GetMandate(ctx, sameTenantOtherMerchant, md.ID); code(err) != apierror.ResourceNotFound {
			t.Fatalf("other merchant get: %v", err)
		}
		if _, err := e.svc.GetMandate(ctx, A, "mdt_nope"); code(err) != apierror.ResourceNotFound {
			t.Fatalf("malformed id: %v", err)
		}
	})

	t.Run("merchant-initiated intent follows the normal lifecycle", func(t *testing.T) {
		mid := md.ID
		r, err := e.svc.CreateIntent(ctx, A, key(t), app.CreateRequest{Amount: 5000, Currency: "GBP", CaptureMethod: "automatic",
			PaymentMethodToken: pm, MandateID: &mid})
		if err != nil || r.Status != 201 || r.Intent.MandateID == nil || *r.Intent.MandateID != md.ID {
			t.Fatalf("intent under mandate = %+v, %v", r, err)
		}
		pi := r.Intent.ID
		if g := e.get(A, pi); g.MandateID == nil || *g.MandateID != md.ID {
			t.Fatalf("get intent mandate_id = %v", g.MandateID)
		}
		// A customer-present intent reports mandate_id null.
		plain := create(t, e, A, "automatic")
		if plain.MandateID != nil {
			t.Fatalf("plain intent mandate_id = %v", *plain.MandateID)
		}
		b, _ := json.Marshal(plain)
		if !strings.Contains(string(b), `"mandate_id":null`) {
			t.Fatalf("plain intent wire = %s", b)
		}
		// A different payment method on confirm would break token provenance.
		if _, err := e.svc.ConfirmIntent(ctx, A, key(t), pi, app.ConfirmRequest{PaymentMethodToken: &pmOther}); code(err) != apierror.ValidationError {
			t.Fatalf("confirm with other method: %v", err)
		}
		op := confirm(t, e, A, pi)
		if err := e.observe(obs{opID: op.ID, outcome: "PROVIDER_EXECUTION_SUCCESS", amount: minor(5000)}); err != nil {
			t.Fatal(err)
		}
		if g := e.get(A, pi); g.Status != "succeeded" || g.AmountCaptured != 5000 {
			t.Fatalf("after success = %+v", g)
		}
		rf, err := e.svc.CreateRefund(ctx, A, key(t), pi, app.CreateRefundRequest{Amount: 1000, Reason: "requested_by_customer"})
		if err != nil || rf.Status != 202 || rf.Refund.Status != "processing" {
			t.Fatalf("refund = %+v, %v", rf, err)
		}
		// Idempotent replay of an intent under a mandate.
		kk := key(t)
		req := app.CreateRequest{Amount: 100, Currency: "GBP", CaptureMethod: "manual", PaymentMethodToken: pm, MandateID: &mid}
		first, err := e.svc.CreateIntent(ctx, A, kk, req)
		if err != nil {
			t.Fatal(err)
		}
		again, err := e.svc.CreateIntent(ctx, A, kk, req)
		if err != nil || !again.Replayed || again.Intent.ID != first.Intent.ID || *again.Intent.MandateID != md.ID {
			t.Fatalf("intent replay = %+v, %v", again, err)
		}
	})

	t.Run("rejections create nothing", func(t *testing.T) {
		mid := md.ID
		before := intents()
		mdB, err := e.svc.CreateMandate(ctx, B, key(t), mandateReq(pmB, consentedAt))
		if err != nil {
			t.Fatal(err)
		}
		bID := mdB.Mandate.ID
		bad := "mdt_123"
		for name, c := range map[string]struct {
			req  app.CreateRequest
			want apierror.Code
		}{
			"amount over cap":       {app.CreateRequest{Amount: 5001, Currency: "GBP", CaptureMethod: "automatic", PaymentMethodToken: pm, MandateID: &mid}, apierror.ValidationError},
			"currency mismatch":     {app.CreateRequest{Amount: 100, Currency: "EUR", CaptureMethod: "automatic", PaymentMethodToken: pm, MandateID: &mid}, apierror.ValidationError},
			"token mismatch":        {app.CreateRequest{Amount: 100, Currency: "GBP", CaptureMethod: "automatic", PaymentMethodToken: pmOther, MandateID: &mid}, apierror.ValidationError},
			"single-use token":      {app.CreateRequest{Amount: 100, Currency: "GBP", CaptureMethod: "automatic", PaymentMethodToken: "tok_visa_1", MandateID: &mid}, apierror.ValidationError},
			"other tenant mandate":  {app.CreateRequest{Amount: 100, Currency: "GBP", CaptureMethod: "automatic", PaymentMethodToken: pm, MandateID: &bID}, apierror.ValidationError},
			"malformed mandate_id":  {app.CreateRequest{Amount: 100, Currency: "GBP", CaptureMethod: "automatic", PaymentMethodToken: pm, MandateID: &bad}, apierror.ValidationError},
			"unknown mandate":       {app.CreateRequest{Amount: 100, Currency: "GBP", CaptureMethod: "automatic", PaymentMethodToken: pm, MandateID: ptr(ids.NewPublic(ids.Mandate))}, apierror.ValidationError},
			"LIVE scope is refused": {app.CreateRequest{Amount: 100, Currency: "GBP", CaptureMethod: "automatic", PaymentMethodToken: pm, MandateID: &mid}, apierror.CapabilityNotAvailable},
		} {
			sc := A
			if name == "LIVE scope is refused" {
				sc.Environment = "LIVE"
			}
			if _, err := e.svc.CreateIntent(ctx, sc, key(t), c.req); code(err) != c.want {
				t.Errorf("%s: err = %v, want %s", name, err, c.want)
			}
		}
		// Tenant B cannot use tenant A's mandate either.
		if _, err := e.svc.CreateIntent(ctx, B, key(t), app.CreateRequest{Amount: 100, Currency: "GBP", CaptureMethod: "automatic",
			PaymentMethodToken: pmB, MandateID: &mid}); code(err) != apierror.ValidationError {
			t.Errorf("cross-tenant mandate: %v", err)
		}
		if after := intents(); after != before {
			t.Fatalf("rejections created %d intents", after-before)
		}
	})

	t.Run("revoke is idempotent and blocks new charges", func(t *testing.T) {
		kr := key(t)
		e.clk.Advance(time.Minute)
		r1, err := e.svc.RevokeMandate(ctx, A, kr, md.ID)
		if err != nil || r1.Status != 200 || r1.Mandate.Status != "revoked" || r1.Mandate.RevokedAt == nil {
			t.Fatalf("revoke = %+v, %v", r1, err)
		}
		revokedAt := *r1.Mandate.RevokedAt
		replay, err := e.svc.RevokeMandate(ctx, A, kr, md.ID)
		if err != nil || !replay.Replayed || replay.Mandate.Status != "revoked" {
			t.Fatalf("revoke replay = %+v, %v", replay, err)
		}
		e.clk.Advance(time.Minute)
		r2, err := e.svc.RevokeMandate(ctx, A, key(t), md.ID)
		if err != nil || r2.Status != 200 || r2.Mandate.Status != "revoked" || !r2.Mandate.RevokedAt.Equal(revokedAt) {
			t.Fatalf("second revoke = %+v, %v", r2, err)
		}
		if _, err := e.svc.RevokeMandate(ctx, B, key(t), md.ID); code(err) != apierror.ResourceNotFound {
			t.Fatalf("other tenant revoke: %v", err)
		}
		before := intents()
		mid := md.ID
		if _, err := e.svc.CreateIntent(ctx, A, key(t), app.CreateRequest{Amount: 100, Currency: "GBP", CaptureMethod: "automatic",
			PaymentMethodToken: pm, MandateID: &mid}); code(err) != apierror.OperationStateConflict {
			t.Fatalf("intent under revoked mandate: %v", err)
		}
		if intents() != before {
			t.Fatal("revoked mandate created an intent")
		}
	})

	t.Run("database guards back the rules", func(t *testing.T) {
		// Consent is immutable even for a privileged session.
		if _, err := e.super.Exec(ctx, `UPDATE payment.mandates SET consent_text = 'changed', consent_text_sha256 = encode(sha256('changed'::bytea), 'hex') WHERE public_id = $1`, md.ID); sqlState(err) != "23001" {
			t.Fatalf("consent update: %v", err)
		}
		if _, err := e.super.Exec(ctx, `UPDATE payment.mandates SET status = 'ACTIVE', revoked_at_utc = NULL, revoked_by = NULL WHERE public_id = $1`, md.ID); sqlState(err) != "23001" {
			t.Fatalf("un-revoke: %v", err)
		}
		if _, err := e.super.Exec(ctx, `DELETE FROM payment.mandates WHERE public_id = $1`, md.ID); sqlState(err) != "23001" {
			t.Fatalf("delete: %v", err)
		}
		// The runtime role cannot rewrite an intent's mandate.
		var n int
		err := e.exec.QueryRow(ctx, `SELECT count(*) FROM information_schema.column_privileges
			WHERE grantee = 'zp_execution' AND table_schema = 'payment' AND table_name = 'payment_intents'
			AND column_name = 'mandate_id' AND privilege_type = 'UPDATE'`).Scan(&n)
		if err != nil || n != 0 {
			t.Fatalf("zp_execution UPDATE(mandate_id) grants = %d, %v", n, err)
		}
		// The insert trigger refuses an intent under a revoked mandate even if the application check is bypassed.
		_, err = e.super.Exec(ctx, `INSERT INTO payment.payment_intents (intent_id, public_id, environment, tenant_id, merchant_id,
			cell_id, legal_entity_id, amount_requested_minor, currency, currency_spec_version, capture_method,
			payment_method_token_ref, intent_status, aggregate_version, policy_version, created_at_utc, updated_at_utc, mandate_id)
			VALUES ($1, $2, 'TEST', 'ten_a', 'mer_a', 'cell_uk_01', 'le_uk', 100, 'GBP', $3, 'AUTOMATIC', $4,
			'REQUIRES_CONFIRMATION', 1, 'policy_test_1', now(), now(), (SELECT mandate_id FROM payment.mandates WHERE public_id = $5))`,
			ids.NewInternal(), ids.NewPublic(ids.PaymentIntent), money.SpecVersion, pm, md.ID)
		if sqlState(err) != "23001" {
			t.Fatalf("intent under revoked mandate (DB): %v", err)
		}
		// A LIVE mandate cannot be stored.
		_, err = e.super.Exec(ctx, `INSERT INTO payment.mandates (mandate_id, public_id, environment, tenant_id, merchant_id, cell_id,
			legal_entity_id, payment_method_ref, customer_reference, currency, currency_spec_version, max_amount_minor, billing_interval,
			description, consent_text, consent_text_sha256, consented_at_utc, status, created_by, created_at_utc)
			VALUES ($1, $2, 'LIVE', 'ten_a', 'mer_a', 'cell_uk_01', 'le_uk', $3, 'c', 'GBP', $4, 1, 'month', 'd', 'x',
			encode(sha256('x'::bytea), 'hex'), now(), 'ACTIVE', 'sub', now())`,
			ids.NewInternal(), ids.NewPublic(ids.Mandate), pm, money.SpecVersion)
		if sqlState(err) != "23514" {
			t.Fatalf("LIVE mandate insert: %v", err)
		}
	})
}

func ptr[T any](v T) *T { return &v }
