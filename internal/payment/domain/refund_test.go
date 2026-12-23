package domain

import (
	"errors"
	"testing"
)

func capturedIntent(amount int64) Intent {
	return Intent{
		Status:    Succeeded,
		Version:   4,
		Requested: amount,
		Currency:  "GBP",
		Captured:  amount,
	}
}

func TestRequestRefundAndCap(t *testing.T) {
	in := capturedIntent(5000)

	// Partial refund succeeds.
	r1, err := RequestRefund(in, 0, 2000, "requested_by_customer")
	if err != nil || r1.Status != RefundProcessing || r1.Amount != 2000 {
		t.Fatalf("r1 = %+v, err=%v", r1, err)
	}

	// Second partial refund up to remaining 3000 succeeds.
	r2, err := RequestRefund(in, 2000, 3000, "duplicate")
	if err != nil || r2.Amount != 3000 {
		t.Fatalf("r2 = %+v, err=%v", r2, err)
	}

	// Exceeding captured minor fails.
	if _, err := RequestRefund(in, 2000, 3001, "other"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected ErrInvalid over cap, got %v", err)
	}

	// Uncaptured intent cannot be refunded.
	uncaptured := Intent{Status: RequiresCapture, Captured: 0, Currency: "GBP"}
	if _, err := RequestRefund(uncaptured, 0, 100, "other"); !errors.Is(err, ErrStateConflict) {
		t.Fatalf("expected ErrStateConflict on uncaptured, got %v", err)
	}

	// Invalid reason rejected.
	if _, err := RequestRefund(in, 0, 100, "bad_reason"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected ErrInvalid for reason, got %v", err)
	}
}

func TestObserveRefundLifecycleAndConflict(t *testing.T) {
	r := Refund{Status: RefundProcessing, Version: 1, Amount: 2000, Currency: "GBP", Reason: "requested_by_customer"}
	op := Operation{ID: "op_ref1", Kind: OpRefund, Resolution: ResPending, Requested: 2000}

	// Unknown -> UNKNOWN + OutcomeUnknown emit.
	du := ObserveRefund(r, op, Observation{Outcome: ProviderOutcomeUnknown})
	if du.Disposition != Applied || du.To != RefundUnknown || du.OpResolution != ResUnknown || len(du.Emits) != 1 || du.Emits[0] != EmitOutcomeUnknown {
		t.Fatalf("unknown = %+v", du)
	}

	// Recovery success with exact amount -> SUCCEEDED + RefundConfirmed emit.
	rUnk := Refund{Status: RefundUnknown, Version: du.NextVersion, Amount: 2000, Currency: "GBP", Reason: "requested_by_customer"}
	opUnk := Operation{ID: "op_ref1", Kind: OpRefund, Resolution: ResUnknown, Requested: 2000}
	ds := ObserveRefund(rUnk, opUnk, Observation{Outcome: ProviderExecutionSuccess, Amount: amt(2000), Currency: "GBP"})
	if ds.Disposition != Applied || ds.To != RefundSucceeded || ds.OpResolution != ResPositive || len(ds.Emits) != 1 || ds.Emits[0] != EmitRefundConfirmed {
		t.Fatalf("succeeded = %+v", ds)
	}

	// Mismatched amount opens conflict.
	dm := ObserveRefund(r, op, Observation{Outcome: ProviderExecutionSuccess, Amount: amt(1999), Currency: "GBP"})
	if dm.Disposition != Conflict || dm.Case != CaseConflict || dm.OpResolution != ResConflicted {
		t.Fatalf("mismatch = %+v", dm)
	}

	// Terminal refund receiving duplicate vs contradiction.
	rDone := Refund{Status: RefundSucceeded, Version: 2, Amount: 2000, Currency: "GBP", Reason: "requested_by_customer"}
	opDone := Operation{ID: "op_ref1", Kind: OpRefund, Resolution: ResPositive, Requested: 2000}
	if dd := ObserveRefund(rDone, opDone, Observation{Outcome: ProviderExecutionSuccess, Amount: amt(2000), Currency: "GBP"}); dd.Disposition != Duplicate {
		t.Fatalf("duplicate = %+v", dd)
	}
	if dc := ObserveRefund(rDone, opDone, Observation{Outcome: ProviderDeclinedFinal}); dc.Disposition != Conflict || dc.Case != CaseConflict {
		t.Fatalf("contradiction = %+v", dc)
	}
}

func TestCancelFromRequiresPaymentMethod(t *testing.T) {
	i := Intent{Status: RequiresPaymentMethod, Version: 3, Currency: "GBP"}
	d, err := Cancel(i, 3)
	if err != nil || d.Next.Status != Canceled || d.Reason != "CANCELED_BEFORE_DISPATCH" {
		t.Fatalf("cancel from REQUIRES_PAYMENT_METHOD = %+v, err=%v", d, err)
	}
}
