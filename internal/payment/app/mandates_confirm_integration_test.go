//go:build integration

package app_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/payment/app"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	zpmoney "github.com/zoiko/zoikopay/internal/platform/money"
)

// TestMandateConfirmAndConcurrency: the mandate cap applies per charge, so concurrent charges that each fit
// succeed; revoking a mandate stops intents created under it that are not yet confirmed; initiator is derived.
func TestMandateConfirmAndConcurrency(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	pv := &pmVault{active: map[string]string{}}
	e.svc.Vault = pv
	pm := pv.save("mer_a")
	res, err := e.svc.CreateMandate(ctx, A, key(t), mandateReq(pm, e.clk.Now().Add(-time.Hour)))
	if err != nil {
		t.Fatal(err)
	}
	mid := res.Mandate.ID
	charge := func(amount int64) (app.Result, error) {
		return e.svc.CreateIntent(ctx, A, key(t), app.CreateRequest{Amount: zpmoney.Minor(amount), Currency: "GBP",
			CaptureMethod: "automatic", PaymentMethodToken: pm, MandateID: &mid})
	}

	t.Run("two concurrent charges that each fit the per-charge cap both succeed", func(t *testing.T) {
		var wg sync.WaitGroup
		results := make([]app.Result, 2)
		errs := make([]error, 2)
		for i, amt := range []int64{4000, 5000} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				results[i], errs[i] = charge(amt)
			}()
		}
		wg.Wait()
		for i := range results {
			if errs[i] != nil || results[i].Status != 201 {
				t.Fatalf("charge %d: %+v, %v", i, results[i], errs[i])
			}
			if results[i].Intent.Initiator != "merchant" {
				t.Fatalf("charge %d initiator = %q", i, results[i].Intent.Initiator)
			}
		}
		// Both confirm concurrently too.
		ops := make([]error, 2)
		for i := range results {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, ops[i] = e.svc.ConfirmIntent(ctx, A, key(t), results[i].Intent.ID, app.ConfirmRequest{})
			}()
		}
		wg.Wait()
		for i, err := range ops {
			if err != nil {
				t.Fatalf("confirm %d: %v", i, err)
			}
		}
		if plain := create(t, e, A, "automatic"); plain.Initiator != "customer" {
			t.Fatalf("customer-present initiator = %q", plain.Initiator)
		}
	})

	t.Run("confirm after revoke is refused and changes nothing", func(t *testing.T) {
		pending, err := charge(1500)
		if err != nil {
			t.Fatal(err)
		}
		pi := pending.Intent.ID
		before := e.get(A, pi)
		if _, err := e.svc.RevokeMandate(ctx, A, key(t), mid); err != nil {
			t.Fatal(err)
		}
		if _, err := e.svc.ConfirmIntent(ctx, A, key(t), pi, app.ConfirmRequest{}); code(err) != apierror.OperationStateConflict {
			t.Fatalf("confirm under revoked mandate: %v", err)
		}
		after := e.get(A, pi)
		if after.Status != before.Status || after.Revision != before.Revision || after.LatestOperationID != nil {
			t.Fatalf("refused confirm changed the intent: %+v -> %+v", before, after)
		}
		// The merchant can still cancel it.
		if _, err := e.svc.CancelIntent(ctx, A, key(t), pi, app.CancelRequest{}); err != nil {
			t.Fatalf("cancel after revoke: %v", err)
		}
	})

	t.Run("revoke racing confirm: either the confirm wins or it is refused, never both", func(t *testing.T) {
		pm2 := pv.save("mer_a")
		r2, err := e.svc.CreateMandate(ctx, A, key(t), mandateReq(pm2, e.clk.Now().Add(-time.Hour)))
		if err != nil {
			t.Fatal(err)
		}
		mid2 := r2.Mandate.ID
		for i := 0; i < 5; i++ {
			in, err := e.svc.CreateIntent(ctx, A, key(t), app.CreateRequest{Amount: zpmoney.Minor(100), Currency: "GBP",
				CaptureMethod: "automatic", PaymentMethodToken: pm2, MandateID: &mid2})
			if err != nil {
				t.Fatal(err)
			}
			var wg sync.WaitGroup
			var confirmErr error
			wg.Add(2)
			go func() {
				defer wg.Done()
				_, confirmErr = e.svc.ConfirmIntent(ctx, A, key(t), in.Intent.ID, app.ConfirmRequest{})
			}()
			go func() {
				defer wg.Done()
				if i == 4 {
					_, _ = e.svc.RevokeMandate(ctx, A, key(t), mid2)
				}
			}()
			wg.Wait()
			got := e.get(A, in.Intent.ID)
			switch {
			case confirmErr == nil && got.LatestOperationID == nil:
				t.Fatalf("round %d: confirm succeeded but no operation", i)
			case confirmErr != nil && (code(confirmErr) != apierror.OperationStateConflict || got.LatestOperationID != nil):
				t.Fatalf("round %d: confirm err %v, op %v", i, confirmErr, got.LatestOperationID)
			}
		}
	})
}
