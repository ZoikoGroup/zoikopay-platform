package connector_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/zoiko/zoikopay/internal/connector"
	"github.com/zoiko/zoikopay/internal/connector/domain"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

type fakeInstruments struct {
	method  string
	payload []byte
	err     error
	calls   int
}

func (f *fakeInstruments) ResolveInstrument(context.Context, db.Tenant, string, string, string) (string, []byte, error) {
	f.calls++
	return f.method, f.payload, f.err
}

// recordingAdapter records what it was asked to do and answers authorized.
type recordingAdapter struct {
	profile domain.AcquirerProfile
	got     []domain.AttemptRequest
}

func (r *recordingAdapter) Profile() domain.AcquirerProfile { return r.profile }
func (r *recordingAdapter) ok(req domain.AttemptRequest) (domain.NormalizedResult, error) {
	r.got = append(r.got, req)
	return domain.NormalizedResult{ConnectorID: r.profile.ConnectorID, ProviderAccountID: r.profile.ProviderAccountID, Outcome: domain.OutcomePending}, nil
}
func (r *recordingAdapter) Authorize(_ context.Context, q domain.AttemptRequest) (domain.NormalizedResult, error) {
	return r.ok(q)
}
func (r *recordingAdapter) Capture(_ context.Context, q domain.AttemptRequest) (domain.NormalizedResult, error) {
	return r.ok(q)
}
func (r *recordingAdapter) Void(_ context.Context, q domain.AttemptRequest) (domain.NormalizedResult, error) {
	return r.ok(q)
}
func (r *recordingAdapter) Refund(_ context.Context, q domain.AttemptRequest) (domain.NormalizedResult, error) {
	return r.ok(q)
}
func (r *recordingAdapter) Inquire(context.Context, domain.InquiryRequest) (domain.NormalizedResult, error) {
	return domain.NormalizedResult{Outcome: domain.OutcomeUnknown}, nil
}
func (r *recordingAdapter) VerifyWebhook(map[string][]string, []byte) (domain.WebhookObservation, error) {
	return domain.WebhookObservation{}, domain.ErrInvalidWebhookSig
}

func profile(id string, methods ...string) domain.AcquirerProfile {
	return domain.AcquirerProfile{ConnectorID: id, DisplayName: id, RailType: domain.RailSandboxMock, Environment: "TEST",
		ProviderAccountID: "acct_" + id, SupportedCurrencies: []string{"GBP"}, SupportedMethods: methods}
}

func applePayInput() connector.DispatchInput {
	return connector.DispatchInput{
		Tenant:     db.Tenant{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_1"},
		MerchantID: "mer_1", OperationID: "op_1", OperationKind: "CONFIRM", PaymentIntentID: "pi_1", AttemptID: "att_1",
		ProviderInstructionKey: "0196f300-0000-7000-8000-0000000000aa", AmountMinor: 1299, Currency: "GBP",
		CaptureMethod: "AUTOMATIC", PaymentMethodTokenRef: "pmt_apple",
	}
}

func TestApplePayIsNeverRoutedToSimulators(t *testing.T) {
	var events []outbox.Event
	disp := connector.NewDispatcher(nil, nil, func(_ context.Context, raw []byte) error {
		var ev outbox.Event
		_ = json.Unmarshal(raw, &ev)
		events = append(events, ev)
		return nil
	}, nil)
	sim := &recordingAdapter{profile: profile("card-sim", "card", "google_pay")}
	if err := disp.Register(sim); err != nil {
		t.Fatal(err)
	}
	disp.Instruments = &fakeInstruments{method: domain.MethodApplePay, payload: []byte(`{"version":"EC_v1"}`)}

	res, err := disp.DispatchAttempt(context.Background(), applePayInput())
	if !errors.Is(err, domain.ErrNoRouteForMethod) || res.Outcome != domain.OutcomeNoEffectProven || len(sim.got) != 0 {
		t.Fatalf("no Apple Pay processor: res=%+v err=%v sent=%d", res, err, len(sim.got))
	}
	if len(events) != 2 {
		t.Fatalf("want dispatched + observed(no effect) events, got %d", len(events))
	}
	var obs struct {
		Outcome string `json:"outcome"`
	}
	_ = json.Unmarshal(events[1].Data, &obs)
	if obs.Outcome != domain.OutcomeNoEffectProven {
		t.Fatalf("observed = %s", obs.Outcome)
	}
}

func TestApplePayRoutesOnlyToProcessorWithPayload(t *testing.T) {
	disp := connector.NewDispatcher(nil, nil, func(context.Context, []byte) error { return nil }, nil)
	sim := &recordingAdapter{profile: profile("card-sim", "card")}
	proc := &recordingAdapter{profile: profile("wallet-proc", domain.MethodApplePay)}
	_ = disp.Register(sim)
	_ = disp.Register(proc)
	ins := &fakeInstruments{method: domain.MethodApplePay, payload: []byte(`{"version":"EC_v1"}`)}
	disp.Instruments = ins

	if _, err := disp.DispatchAttempt(context.Background(), applePayInput()); err != nil {
		t.Fatal(err)
	}
	if len(sim.got) != 0 || len(proc.got) != 1 {
		t.Fatalf("routing: sim=%d proc=%d", len(sim.got), len(proc.got))
	}
	got := proc.got[0]
	if got.MethodType != domain.MethodApplePay || string(got.WalletPaymentData) != `{"version":"EC_v1"}` || got.PaymentIntentID != "pi_1" || got.TenantID != "ten_1" {
		t.Fatalf("request = %+v", got)
	}

	// A card token still goes to the card connector.
	ins.method, ins.payload = "card", nil
	if _, err := disp.DispatchAttempt(context.Background(), applePayInput()); err != nil || len(sim.got) != 1 {
		t.Fatalf("card routing: err=%v sim=%d", err, len(sim.got))
	}

	// When the vault does not answer, nothing is sent anywhere.
	ins.err = errors.New("vault down")
	before := len(sim.got) + len(proc.got)
	if _, err := disp.DispatchAttempt(context.Background(), applePayInput()); !errors.Is(err, domain.ErrPayloadUnavailable) || len(sim.got)+len(proc.got) != before {
		t.Fatalf("vault down: err=%v", err)
	}

	// Mock tokens (tok_) never consult the vault.
	ins.err, ins.calls = nil, 0
	in := applePayInput()
	in.PaymentMethodTokenRef = "tok_card_ok_1"
	_, _ = disp.DispatchAttempt(context.Background(), in)
	if ins.calls != 0 {
		t.Fatal("tok_ refs must not be resolved through the vault")
	}
}

func TestSimulatorsDoNotClaimApplePay(t *testing.T) {
	for _, a := range []connector.AcquirerAdapter{
		connector.NewMockPSPAdapter("http://127.0.0.1:1", "s", nil),
		connector.NewDirectBankSimulator("s"),
		connector.NewDomesticRailSimulator("s"),
	} {
		for _, m := range a.Profile().SupportedMethods {
			if m == domain.MethodApplePay {
				t.Fatalf("%s claims apple_pay", a.Profile().ConnectorID)
			}
		}
	}
}
