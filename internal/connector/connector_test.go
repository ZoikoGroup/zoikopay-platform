package connector_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/zoiko/zoikopay/internal/connector"
	"github.com/zoiko/zoikopay/internal/connector/domain"
	"github.com/zoiko/zoikopay/internal/eligibility"
	"github.com/zoiko/zoikopay/internal/mockpsp"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

type failingAdapter struct {
	profile domain.AcquirerProfile
}

func (f failingAdapter) Profile() domain.AcquirerProfile { return f.profile }
func (f failingAdapter) Authorize(context.Context, domain.AttemptRequest) (domain.NormalizedResult, error) {
	return domain.NormalizedResult{}, errors.New("transport unavailable")
}
func (f failingAdapter) Capture(context.Context, domain.AttemptRequest) (domain.NormalizedResult, error) {
	return domain.NormalizedResult{}, errors.New("transport unavailable")
}
func (f failingAdapter) Void(context.Context, domain.AttemptRequest) (domain.NormalizedResult, error) {
	return domain.NormalizedResult{}, errors.New("transport unavailable")
}
func (f failingAdapter) Refund(context.Context, domain.AttemptRequest) (domain.NormalizedResult, error) {
	return domain.NormalizedResult{}, errors.New("transport unavailable")
}
func (f failingAdapter) Inquire(context.Context, domain.InquiryRequest) (domain.NormalizedResult, error) {
	return domain.NormalizedResult{}, errors.New("transport unavailable")
}
func (f failingAdapter) VerifyWebhook(map[string][]string, []byte) (domain.WebhookObservation, error) {
	return domain.WebhookObservation{}, domain.ErrInvalidWebhookSig
}

func TestDispatcherRoutingFallbackWebhooksAndInquiry(t *testing.T) {
	mockSrv := httptest.NewServer(mockpsp.NewHandler("whsec_mock_1").Routes())
	defer mockSrv.Close()

	elig := eligibility.New(nil)
	var delivered int
	disp := connector.NewDispatcher(nil, elig, func(_ context.Context, _ []byte) error {
		delivered++
		return nil
	}, nil)

	// Primary fails -> automatic fallback to direct-bank-sim!
	_ = disp.Register(failingAdapter{profile: domain.AcquirerProfile{
		ConnectorID:         "mockpsp-sandbox",
		DisplayName:         "Unavailable Primary",
		RailType:            domain.RailSandboxMock,
		Environment:         "TEST",
		ProviderAccountID:   "acct_down",
		SupportedCurrencies: []string{"GBP"},
		SupportedMethods:    []string{"card"},
		LiveEnabled:         false,
	}})
	_ = disp.Register(connector.NewDirectBankSimulator("whsec_bank_1"))
	_ = disp.Register(connector.NewDomesticRailSimulator("whsec_upi_1"))

	tenant := db.Tenant{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_1"}
	instrKey := ids.NewInternal()
	res, err := disp.DispatchAttempt(context.Background(), connector.DispatchInput{
		Tenant:                 tenant,
		MerchantID:             "mer_1",
		OperationID:            ids.NewPublic(ids.Operation),
		OperationKind:          "CONFIRM",
		AttemptID:              ids.NewInternal(),
		ProviderInstructionKey: instrKey,
		AmountMinor:            1500,
		Currency:               "GBP",
		CaptureMethod:          "AUTOMATIC",
		PaymentMethodTokenRef:  "tok_visa_1",
		CorrelationID:          "cor_1",
	})
	if err != nil {
		t.Fatalf("fallback dispatch failed: %v", err)
	}
	if res.ConnectorID != "direct-bank-sim" || res.Outcome != domain.OutcomeExecutionSuccess {
		t.Fatalf("unexpected fallback result: %+v", res)
	}
	if delivered != 2 {
		t.Fatalf("expected attempt.dispatched + provider.outcome.observed delivered, got %d", delivered)
	}

	// Signed webhook verification passes for valid HMAC and rejects tampered signature.
	rawWH := []byte(`{"event_id":"evt_1","provider_instruction_key":"` + instrKey + `","operation_id":"op_0196f300000070008000000000000001","provider_reference":"ref_1","outcome":"PROVIDER_EXECUTION_SUCCESS","raw_status":"SETTLED","amount_minor":1500,"currency":"GBP"}`)
	hdr := make(http.Header)
	hdr.Set("X-Zoiko-Sim-Timestamp", "1700000000")
	hdr.Set("X-Zoiko-Sim-Signature", domain.SignHMACSHA256("whsec_bank_1", "1700000000", rawWH))
	obs, err := disp.HandleWebhook(context.Background(), tenant, "direct-bank-sim", hdr, rawWH)
	if err != nil || obs.Outcome != domain.OutcomeExecutionSuccess {
		t.Fatalf("valid webhook err=%v obs=%+v", err, obs)
	}
	hdr.Set("X-Zoiko-Sim-Signature", "sha256=deadbeef")
	if _, err := disp.HandleWebhook(context.Background(), tenant, "direct-bank-sim", hdr, rawWH); !errors.Is(err, domain.ErrInvalidWebhookSig) {
		t.Fatalf("expected ErrInvalidWebhookSig, got %v", err)
	}

	// MockPSP HTTP adapter test.
	disp2 := connector.NewDispatcher(nil, elig, nil, nil)
	_ = disp2.Register(connector.NewMockPSPAdapter(mockSrv.URL, "whsec_mock_1", nil))
	res2, err := disp2.DispatchAttempt(context.Background(), connector.DispatchInput{ //nolint:gosec // synthetic test token reference
		Tenant:                 tenant,
		MerchantID:             "mer_1",
		OperationID:            ids.NewPublic(ids.Operation),
		OperationKind:          "CONFIRM",
		AttemptID:              ids.NewInternal(),
		ProviderInstructionKey: ids.NewInternal(),
		AmountMinor:            2500,
		Currency:               "INR",
		CaptureMethod:          "AUTOMATIC",
		PaymentMethodTokenRef:  "tok_visa_inr",
		PreferredConnectorID:   "mockpsp-sandbox",
	})
	if err != nil || res2.Outcome != domain.OutcomeExecutionSuccess || res2.ConnectorID != "mockpsp-sandbox" {
		t.Fatalf("mockpsp adapter = %+v, err=%v", res2, err)
	}
}
