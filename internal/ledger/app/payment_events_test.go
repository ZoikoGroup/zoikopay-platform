package app

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

// Checks that run before any database access: other event types are acknowledged without posting, and an event
// is posted only inside the caller's verified TEST scope.
func TestPaymentEventGuards(t *testing.T) {
	svc := &Service{} // no pool: none of these cases may reach the database
	scope := Scope{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_a", MerchantID: "mer_a"}
	ev := PaymentEvent{ID: "evt_1", Type: PaymentCaptureConfirmed, TenantID: "ten_a", MerchantID: "mer_a", CellID: "cell_uk_01", LegalEntityID: "le_uk",
		Data: json.RawMessage(`{"payment_intent_id":"pi_0196f3a8000070008000000000000001","economic_effect_id":"0196f3a8-0000-7000-8000-000000000001","amount_minor":"2500","currency":"GBP"}`)}

	other := ev
	other.Type = "com.zoiko.pay.payment.intent.created.v1"
	if _, posted, err := svc.PostFromPaymentEvent(context.Background(), scope, other); posted || err != nil {
		t.Fatalf("other event types are acknowledged, not posted: posted=%v err=%v", posted, err)
	}
	for name, mutate := range map[string]func(*Scope, *PaymentEvent){
		"other tenant":   func(_ *Scope, e *PaymentEvent) { e.TenantID = "ten_b" },
		"other merchant": func(_ *Scope, e *PaymentEvent) { e.MerchantID = "mer_b" },
		"other cell":     func(_ *Scope, e *PaymentEvent) { e.CellID = "cell_in_01" },
		"LIVE":           func(s *Scope, _ *PaymentEvent) { s.Environment = "LIVE" },
	} {
		s, e := scope, ev
		mutate(&s, &e)
		if _, _, err := svc.PostFromPaymentEvent(context.Background(), s, e); !errors.Is(err, ErrPaymentEventScope) {
			t.Fatalf("%s: want ErrPaymentEventScope, got %v", name, err)
		}
	}
	bad := ev
	bad.Data = json.RawMessage(`{"payment_intent_id":"pi_x","economic_effect_id":"0196f3a8-0000-7000-8000-000000000001","amount_minor":"2500","currency":"GBP"}`)
	if _, _, err := svc.PostFromPaymentEvent(context.Background(), scope, bad); err == nil {
		t.Fatal("a malformed payment_intent_id must be refused")
	}
	num := ev
	num.Data = json.RawMessage(`{"payment_intent_id":"pi_0196f3a8000070008000000000000001","economic_effect_id":"0196f3a8-0000-7000-8000-000000000001","amount_minor":2500,"currency":"GBP"}`)
	if _, _, err := svc.PostFromPaymentEvent(context.Background(), scope, num); err == nil {
		t.Fatal("money must be a decimal string (ADR 0001)")
	}
}
