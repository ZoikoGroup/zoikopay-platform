//go:build integration

package app_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/zoiko/zoikopay/internal/payment/app"
	"github.com/zoiko/zoikopay/internal/payment/events"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

func TestRefundLifecycleCapAndRecovery(t *testing.T) {
	ctx := context.Background()
	e := setup(t)

	// 1. Create and settle automatic-capture intent for 5000 GBP.
	resCreate, err := e.svc.CreateIntent(ctx, A, key(t), app.CreateRequest{
		Amount: 5000, Currency: "GBP", CaptureMethod: "automatic", PaymentMethodToken: "tok_visa_1",
	})
	if err != nil {
		t.Fatal(err)
	}
	pi := resCreate.Intent
	opConfirm := confirm(t, e, A, pi.ID)
	if err := e.observe(obs{opID: opConfirm.ID, outcome: "PROVIDER_EXECUTION_SUCCESS", amount: minor(5000)}); err != nil {
		t.Fatal(err)
	}

	// 2. Partial refund #1 (2000 GBP).
	kRef1 := key(t)
	r1, err := e.svc.CreateRefund(ctx, A, kRef1, pi.ID, app.CreateRefundRequest{
		Amount: 2000, Reason: "requested_by_customer",
	})
	if err != nil || r1.Status != 202 || r1.Refund == nil || r1.Refund.Status != "processing" {
		t.Fatalf("create refund 1 = %+v, err=%v", r1, err)
	}
	// Replay with same key returns same refund.
	r1Replay, err := e.svc.CreateRefund(ctx, A, kRef1, pi.ID, app.CreateRefundRequest{
		Amount: 2000, Reason: "requested_by_customer",
	})
	if err != nil || !r1Replay.Replayed || r1Replay.Refund.ID != r1.Refund.ID {
		t.Fatalf("refund replay = %+v, err=%v", r1Replay, err)
	}
	// Different payload on same key returns idempotency mismatch.
	if _, err := e.svc.CreateRefund(ctx, A, kRef1, pi.ID, app.CreateRefundRequest{
		Amount: 1999, Reason: "requested_by_customer",
	}); code(err) != apierror.IdempotencyFingerprintMismatch {
		t.Fatalf("mismatch err = %v", err)
	}

	// Resolve refund #1 through unknown outcome -> recovery inquiry -> succeeded.
	var opID1 string
	e.scan(`SELECT o.public_id FROM payment.payment_operations o JOIN payment.refunds r ON r.operation_id = o.operation_id WHERE r.public_id = $1`,
		[]any{r1.Refund.ID}, &opID1)
	if err := e.observe(obs{opID: opID1, outcome: "PROVIDER_OUTCOME_UNKNOWN", channel: "SYNC_RESPONSE"}); err != nil {
		t.Fatal(err)
	}
	v1Unk, err := e.svc.GetRefund(ctx, A, r1.Refund.ID)
	if err != nil || v1Unk.Status != "unknown" {
		t.Fatalf("refund 1 after unknown = %+v, err=%v", v1Unk, err)
	}
	if err := e.observe(obs{opID: opID1, outcome: "PROVIDER_EXECUTION_SUCCESS", amount: minor(2000), channel: "INQUIRY"}); err != nil {
		t.Fatal(err)
	}
	v1Done, err := e.svc.GetRefund(ctx, A, r1.Refund.ID)
	if err != nil || v1Done.Status != "succeeded" {
		t.Fatalf("refund 1 after recovery = %+v, err=%v", v1Done, err)
	}
	if e.outboxCount(events.TypeRefundConfirmed) != 1 || e.outboxCount(events.TypeRefundRequested) != 1 {
		t.Fatalf("expected 1 refund.requested and 1 refund.confirmed outbox events")
	}

	// 3. Over-refund (> remaining 3000) is refused, keeping captured_minor untouched at 5000.
	if _, err := e.svc.CreateRefund(ctx, A, key(t), pi.ID, app.CreateRefundRequest{
		Amount: 3001, Reason: "other",
	}); code(err) != apierror.ValidationError {
		t.Fatalf("over-refund err = %v", err)
	}

	// 4. Failed refund releases its cap so another partial refund up to 3000 can succeed.
	rFail, err := e.svc.CreateRefund(ctx, A, key(t), pi.ID, app.CreateRefundRequest{
		Amount: 3000, Reason: "duplicate",
	})
	if err != nil {
		t.Fatal(err)
	}
	var opFailID string
	e.scan(`SELECT o.public_id FROM payment.payment_operations o JOIN payment.refunds r ON r.operation_id = o.operation_id WHERE r.public_id = $1`,
		[]any{rFail.Refund.ID}, &opFailID)
	if err := e.observe(obs{opID: opFailID, outcome: "PROVIDER_DECLINED_FINAL", channel: "WEBHOOK"}); err != nil {
		t.Fatal(err)
	}
	r2, err := e.svc.CreateRefund(ctx, A, key(t), pi.ID, app.CreateRefundRequest{
		Amount: 3000, Reason: "requested_by_customer",
	})
	if err != nil || r2.Refund.Amount != 3000 {
		t.Fatalf("replacement refund = %+v, err=%v", r2, err)
	}

	// Cross-tenant isolation: tenant B gets masked 404 on GetRefund.
	scB := scope("ten_b", "mer_b")
	if _, err := e.svc.GetRefund(ctx, scB, r1.Refund.ID); code(err) != apierror.ResourceNotFound {
		t.Fatalf("cross-tenant GetRefund err = %v", err)
	}

	// Suppress unused json/ids imports if any.
	_ = json.Marshal
	_ = ids.Refund
	_ = errors.New
}
