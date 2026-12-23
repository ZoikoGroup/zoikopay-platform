package connector_test

import (
	"context"
	"testing"

	"github.com/zoiko/zoikopay/internal/connector"
	"github.com/zoiko/zoikopay/internal/connector/domain"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

// behaviorInstruments is a vault stand-in that also reports the TEST-card behavior of a token.
type behaviorInstruments struct {
	fakeInstruments
	behavior      string
	behaviorCalls int
}

func (b *behaviorInstruments) ResolveSandboxBehavior(context.Context, db.Tenant, string, string, string) (string, error) {
	b.behaviorCalls++
	return b.behavior, nil
}

func savedCardInput(env string) connector.DispatchInput {
	in := applePayInput()
	in.Tenant.Environment = env
	in.PaymentMethodTokenRef = "pm_saved_decline"
	return in
}

// A saved decline test card charged under a mandate (merchant-initiated renewal) must decline in BC-04 just like a
// one-off payment: the simulator connector receives the vault's sandbox behavior.
func TestSavedTestCardBehaviorReachesSimulatorConnector(t *testing.T) {
	disp := connector.NewDispatcher(nil, nil, func(context.Context, []byte) error { return nil }, nil)
	sim := &recordingAdapter{profile: profile("card-sim", "card")}
	_ = disp.Register(sim)
	ins := &behaviorInstruments{fakeInstruments: fakeInstruments{method: "card"}, behavior: "decline"}
	disp.Instruments = ins

	if _, err := disp.DispatchAttempt(context.Background(), savedCardInput("TEST")); err != nil {
		t.Fatal(err)
	}
	if len(sim.got) != 1 || sim.got[0].SandboxBehavior != "decline" || sim.got[0].PaymentMethodTokenRef != "pm_saved_decline" || sim.got[0].MerchantInitiated {
		t.Fatalf("simulator request = %+v", sim.got)
	}

	// A renewal under a mandate reaches the connector marked merchant-initiated.
	renewal := savedCardInput("TEST")
	renewal.MerchantInitiated = true
	renewal.OperationID, renewal.ProviderInstructionKey = "op_2", "0196f300-0000-7000-8000-0000000000ab"
	if _, err := disp.DispatchAttempt(context.Background(), renewal); err != nil {
		t.Fatal(err)
	}
	if len(sim.got) != 2 || !sim.got[1].MerchantInitiated {
		t.Fatalf("renewal request = %+v", sim.got)
	}
}

func TestSandboxBehaviorNeverLookedUpForWalletTokens(t *testing.T) {
	disp := connector.NewDispatcher(nil, nil, func(context.Context, []byte) error { return nil }, nil)
	proc := &recordingAdapter{profile: profile("wallet-proc", domain.MethodApplePay)}
	_ = disp.Register(proc)
	ins := &behaviorInstruments{fakeInstruments: fakeInstruments{method: domain.MethodApplePay, payload: []byte(`{"version":"EC_v1"}`)}, behavior: "decline"}
	disp.Instruments = ins
	if _, err := disp.DispatchAttempt(context.Background(), applePayInput()); err != nil {
		t.Fatal(err)
	}
	if ins.behaviorCalls != 0 || proc.got[0].SandboxBehavior != "" {
		t.Fatalf("wallet token: behavior calls=%d request=%+v", ins.behaviorCalls, proc.got[0])
	}
}
