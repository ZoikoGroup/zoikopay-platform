package domain

import (
	"errors"
	"testing"
)

func sampleTerminal() TerminalConfig {
	return TerminalConfig{
		PublicID:                  "trm_0196f300000070008000000000000001",
		Environment:               "TEST",
		TenantID:                  "ten_1",
		MerchantID:                "mer_1",
		CellID:                    "cell_uk_01",
		LegalEntityID:             "le_uk",
		DisplayLabel:              "Primary Storefront Terminal",
		StatementDescriptor:       "ZOIKOPAY*DEMO",
		MCC:                       "5999",
		AllowedCurrencies:         []string{"GBP", "USD", "EUR", "INR"},
		AllowedMethods:            []string{"card", "upi", "bank_transfer"},
		DefaultCaptureMethod:      "AUTOMATIC",
		PreferredConnectorID:      "mockpsp-sandbox",
		FallbackConnectorIDs:      []string{"direct-bank-sim", "domestic-rail-sim"},
		MaxRetryAttempts:          2,
		ResolutionDeadlineSeconds: 300,
		LiveEnabled:               false,
		PaymentsEnabled:           false,
		Status:                    "ACTIVE",
		PolicyVersion:             "pol_trm_v1",
	}
}

func TestTerminalValidationAndLiveLock(t *testing.T) {
	cfg := sampleTerminal()
	if err := cfg.Validate(); err != nil {
		t.Fatalf("valid terminal rejected: %v", err)
	}
	cfg.LiveEnabled = true
	if err := cfg.Validate(); !errors.Is(err, ErrLiveDisabled) {
		t.Fatalf("expected ErrLiveDisabled, got %v", err)
	}
}

func TestEvaluateRoutingAndFallback(t *testing.T) {
	cfg := sampleTerminal()
	dec := Evaluate(cfg, EvalInput{Environment: "TEST", Action: "payment_intent.confirm", Currency: "INR", Method: "upi", AmountMinor: 2500})
	if !dec.Allowed || len(dec.Routes) != 3 || dec.Routes[0].ConnectorID != "mockpsp-sandbox" {
		t.Fatalf("unexpected decision: %+v", dec)
	}

	// Excluding declined primary falls back deterministically.
	dec2 := Evaluate(cfg, EvalInput{
		Environment:           "TEST",
		Action:                "payment_intent.confirm",
		Currency:              "INR",
		Method:                "upi",
		AmountMinor:           2500,
		PreviousDeclinedRoute: []string{"mockpsp-sandbox"},
	})
	if !dec2.Allowed || len(dec2.Routes) != 2 || dec2.Routes[0].ConnectorID != "direct-bank-sim" {
		t.Fatalf("expected fallback route, got %+v", dec2)
	}

	// LIVE environment stays blocked.
	decLive := Evaluate(cfg, EvalInput{Environment: "LIVE", Action: "payment_intent.confirm", Currency: "GBP", AmountMinor: 1000})
	if decLive.Allowed || decLive.ReasonCode != "LIVE_PAYMENTS_DISABLED" {
		t.Fatalf("LIVE must fail closed: %+v", decLive)
	}
}
