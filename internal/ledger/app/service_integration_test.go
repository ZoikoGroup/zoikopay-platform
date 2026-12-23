//go:build integration

package app_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/ledger/app"
	"github.com/zoiko/zoikopay/internal/ledger/domain"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
)

func setupLedgerTest(t *testing.T) (*dbtest.Instance, *app.Service) {
	t.Helper()
	pg := dbtest.Start(t)
	r := migrate.Runner{Pool: pg.Pool(t, "zp_migrator"), Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "migrations"))}
	if _, err := r.Up(context.Background()); err != nil {
		t.Fatalf("apply migrations: %v", err)
	}
	finPool := pg.Pool(t, "zp_finance")
	return pg, app.NewService(finPool)
}

func TestLedger_DoubleEntry_Idempotency_Reversal_And_RLS(t *testing.T) {
	pg, svc := setupLedgerTest(t)
	ctx := context.Background()

	scopeA := app.Scope{
		Environment:   "TEST",
		CellID:        "cell_uk_1",
		LegalEntityID: "le_uk_ltd",
		TenantID:      "ten_alpha",
		MerchantID:    "mer_0196f3a8000070008000000000000001",
		PrincipalID:   "usr_fin_maker",
		RequestID:     "req_1",
		CorrelationID: "corr_1",
	}
	scopeB := scopeA
	scopeB.TenantID = "ten_beta"
	scopeB.MerchantID = "mer_0196f3a8000070008000000000000002"

	effectID := ids.NewInternal()
	pi := ids.NewPublic(ids.PaymentIntent)

	j, err := svc.PostCapture(ctx, scopeA, effectID, pi, domain.CapturePostingInput{
		MerchantID:   scopeA.MerchantID,
		Currency:     domain.GBP,
		GrossMinor:   10000,
		FeeMinor:     250,
		TaxMinor:     50,
		ReserveMinor: 500,
	})
	if err != nil {
		t.Fatalf("PostCapture: %v", err)
	}

	// Idempotent replay returns same journal ID cleanly.
	replay, err := svc.PostCapture(ctx, scopeA, effectID, pi, domain.CapturePostingInput{
		MerchantID:   scopeA.MerchantID,
		Currency:     domain.GBP,
		GrossMinor:   10000,
		FeeMinor:     250,
		TaxMinor:     50,
		ReserveMinor: 500,
	})
	if err != nil || !replay.IdempotentReplay || replay.JournalID != j.JournalID {
		t.Fatalf("expected idempotent replay of %s, got %+v err=%v", j.JournalID, replay, err)
	}

	// Conflicting payload on same economic_effect_id fails.
	_, err = svc.PostCapture(ctx, scopeA, effectID, pi, domain.CapturePostingInput{
		MerchantID: scopeA.MerchantID,
		Currency:   domain.GBP,
		GrossMinor: 9999,
		FeeMinor:   250,
	})
	if !errors.Is(err, app.ErrIdempotencyConflict) {
		t.Fatalf("expected ErrIdempotencyConflict, got %v", err)
	}

	// Verify merchant payable available = 10000 - 250 - 50 - 500 = 9200.
	bal, err := svc.GetMerchantBalances(ctx, scopeA, scopeA.MerchantID, domain.GBP)
	if err != nil {
		t.Fatalf("GetMerchantBalances: %v", err)
	}
	if bal.PayableAvailableMinor != 9200 || bal.ClearingMinor != 10000 || bal.ReserveHeldMinor != 500 {
		t.Fatalf("unexpected balances: %+v", bal)
	}

	// RLS isolation: Tenant B cannot read Tenant A's journal.
	if _, err := svc.GetJournal(ctx, scopeB, j.JournalID); !errors.Is(err, app.ErrNotFound) {
		t.Fatalf("expected RLS tenant isolation ErrNotFound, got %v", err)
	}

	// Direct DB append-only trigger prevents modifying or deleting posted journals/entries.
	finPool := pg.Pool(t, "zp_finance")
	tenantCtx := db.Tenant{Environment: "TEST", CellID: "cell_uk_1", LegalEntityID: "le_uk_ltd", TenantID: "ten_alpha"}
	if delErr := db.InTenantTx(ctx, finPool, tenantCtx, func(tx pgx.Tx) error {
		_, e := tx.Exec(ctx, `DELETE FROM ledger.journals WHERE journal_id = $1::uuid`, j.JournalID)
		return e
	}); delErr == nil {
		t.Fatalf("expected DELETE on ledger.journals to fail")
	}

	// Compensating reversal creates a second journal and restores balance to 0 without deleting original.
	rev, err := svc.ReverseJournal(ctx, scopeA, j.JournalID, ids.NewInternal(), "ledger.audit.reversal")
	if err != nil {
		t.Fatalf("ReverseJournal: %v", err)
	}
	if rev.ReversesJournalID != j.JournalID {
		t.Fatalf("expected reversal to reference %s, got %s", j.JournalID, rev.ReversesJournalID)
	}
	balAfter, err := svc.GetMerchantBalances(ctx, scopeA, scopeA.MerchantID, domain.GBP)
	if err != nil {
		t.Fatalf("GetMerchantBalances after reversal: %v", err)
	}
	if balAfter.PayableAvailableMinor != 0 || balAfter.ClearingMinor != 0 || balAfter.ReserveHeldMinor != 0 {
		t.Fatalf("expected zeroed balances after full reversal, got %+v", balAfter)
	}

	// DB deferred balance trigger rejects unbalanced entries even when bypassing domain validation.
	unbalErr := db.InTenantTx(ctx, finPool, tenantCtx, func(tx pgx.Tx) error {
		jid := ids.NewInternal()
		eid := ids.NewInternal()
		var acctID string
		if qErr := tx.QueryRow(ctx, `SELECT account_id::text FROM ledger.accounts LIMIT 1`).Scan(&acctID); qErr != nil {
			return qErr
		}
		if _, e := tx.Exec(ctx, `INSERT INTO ledger.journals (journal_id, environment, tenant_id, merchant_id, cell_id, legal_entity_id, economic_effect_id, source_event_type, rounding_policy_id, currency_spec_version, payload_sha256, posted_at_utc) VALUES ($1::uuid, 'TEST', 'ten_alpha', $2, 'cell_uk_1', 'le_uk_ltd', $3::uuid, 'direct_test', 'exact_no_rounding', 'iso4217-2026-01', repeat('a', 64), now())`, jid, scopeA.MerchantID, eid); e != nil {
			return e
		}
		if _, e := tx.Exec(ctx, `INSERT INTO ledger.entries (entry_id, journal_id, line_no, environment, tenant_id, merchant_id, account_id, account_code, account_category, direction, amount_minor, currency, created_at_utc) VALUES ($1::uuid, $2::uuid, 1, 'TEST', 'ten_alpha', $3, $4::uuid, 'merchant_clearing.default', 'MERCHANT_CLEARING', 'debit', 500, 'GBP', now())`, ids.NewInternal(), jid, scopeA.MerchantID, acctID); e != nil {
			return e
		}
		_, e := tx.Exec(ctx, `INSERT INTO ledger.entries (entry_id, journal_id, line_no, environment, tenant_id, merchant_id, account_id, account_code, account_category, direction, amount_minor, currency, created_at_utc) VALUES ($1::uuid, $2::uuid, 2, 'TEST', 'ten_alpha', $3, $4::uuid, 'merchant_payable.available', 'MERCHANT_PAYABLE', 'credit', 499, 'GBP', now())`, ids.NewInternal(), jid, scopeA.MerchantID, acctID)
		return e
	})
	if unbalErr == nil {
		t.Fatalf("expected PostgreSQL deferred trigger to reject unbalanced journal")
	}
}

func TestLedger_VerifiedBeneficiary_MakerCheckerPayouts_Disputes_And_Settlement(t *testing.T) {
	_, svc := setupLedgerTest(t)
	ctx := context.Background()

	makerScope := app.Scope{
		Environment:   "TEST",
		CellID:        "cell_uk_1",
		LegalEntityID: "le_uk_ltd",
		TenantID:      "ten_merchant",
		MerchantID:    "mer_0196f3a8000070008000000000000010",
		PrincipalID:   "usr_fin_maker",
		RequestID:     "req_10",
		CorrelationID: "corr_10",
	}
	checkerScope := makerScope
	checkerScope.PrincipalID = "usr_fin_checker"

	// Credit merchant balance via capture.
	pi := ids.NewPublic(ids.PaymentIntent)
	if _, err := svc.PostCapture(ctx, makerScope, ids.NewInternal(), pi, domain.CapturePostingInput{
		MerchantID:   makerScope.MerchantID,
		Currency:     domain.GBP,
		GrossMinor:   50000,
		FeeMinor:     1500,
		TaxMinor:     300,
		ReserveMinor: 2000,
	}); err != nil {
		t.Fatalf("PostCapture: %v", err)
	}

	// Calculate settlement batch.
	batch, err := svc.CalculateSettlementBatch(ctx, makerScope, app.CreateSettlementInput{
		MerchantID:       makerScope.MerchantID,
		Currency:         domain.GBP,
		PeriodStart:      time.Now().UTC().Add(-time.Hour),
		PeriodEnd:        time.Now().UTC().Add(time.Hour),
		EconomicEffectID: ids.NewInternal(),
	})
	if err != nil {
		t.Fatalf("CalculateSettlementBatch: %v", err)
	}
	if batch.NetPayableMinor != 46200 {
		t.Fatalf("expected net_payable=46200, got %d", batch.NetPayableMinor)
	}

	// Create beneficiary (unverified initially).
	ben, err := svc.CreateBeneficiary(ctx, makerScope, app.CreateBeneficiaryInput{
		MerchantID:    makerScope.MerchantID,
		Rail:          "FPS",
		Currency:      domain.GBP,
		BankName:      "Northwind Bank",
		AccountHolder: "Acme Trading Ltd",
		AccountNumber: "12349876",
		RoutingCode:   "200000",
	})
	if err != nil {
		t.Fatalf("CreateBeneficiary: %v", err)
	}
	if ben.AccountLast4 != "9876" {
		t.Fatalf("expected masked last4=9876, got %q", ben.AccountLast4)
	}

	// Maker cannot verify own beneficiary.
	if _, err := svc.VerifyBeneficiary(ctx, makerScope, ben.PublicID, true, "self"); !errors.Is(err, domain.ErrMakerCheckerViolation) {
		t.Fatalf("expected ErrMakerCheckerViolation on self-verify, got %v", err)
	}

	// Payout to unverified beneficiary fails.
	if _, err := svc.RequestPayout(ctx, makerScope, app.RequestPayoutInput{
		MerchantID:       makerScope.MerchantID,
		BeneficiaryID:    ben.PublicID,
		Currency:         domain.GBP,
		AmountMinor:      10000,
		EconomicEffectID: ids.NewInternal(),
	}); err == nil {
		t.Fatalf("expected payout to unverified beneficiary to fail")
	}

	// Independent checker verifies beneficiary.
	ben, err = svc.VerifyBeneficiary(ctx, checkerScope, ben.PublicID, true, "verified sort code")
	if err != nil || ben.VerificationStatus != "VERIFIED" {
		t.Fatalf("VerifyBeneficiary: %+v err=%v", ben, err)
	}

	// Payout exceeding available balance fails.
	if _, err := svc.RequestPayout(ctx, makerScope, app.RequestPayoutInput{
		MerchantID:       makerScope.MerchantID,
		BeneficiaryID:    ben.PublicID,
		Currency:         domain.GBP,
		AmountMinor:      99999,
		EconomicEffectID: ids.NewInternal(),
	}); !errors.Is(err, app.ErrInsufficientBalance) {
		t.Fatalf("expected ErrInsufficientBalance, got %v", err)
	}

	// Request valid payout -> locks reserve in SETTLEMENT_CLEARING.
	po, err := svc.RequestPayout(ctx, makerScope, app.RequestPayoutInput{
		MerchantID:        makerScope.MerchantID,
		BeneficiaryID:     ben.PublicID,
		SettlementBatchID: batch.BatchID,
		Currency:          domain.GBP,
		AmountMinor:       20000,
		EconomicEffectID:  ids.NewInternal(),
	})
	if err != nil {
		t.Fatalf("RequestPayout: %v", err)
	}
	if po.LiveEnabled || po.Status != "REQUIRES_APPROVAL" {
		t.Fatalf("unexpected payout state: %+v", po)
	}

	// Maker cannot approve own payout.
	if _, err := svc.DecidePayout(ctx, makerScope, po.PublicID, true, "self approve"); !errors.Is(err, domain.ErrMakerCheckerViolation) {
		t.Fatalf("expected ErrMakerCheckerViolation on self payout approval, got %v", err)
	}

	// Checker approves payout -> simulated settlement with live_enabled=false.
	po, err = svc.DecidePayout(ctx, checkerScope, po.PublicID, true, "approved by finance checker")
	if err != nil || po.Status != "SETTLED_SIMULATED" || po.LiveEnabled {
		t.Fatalf("DecidePayout approve failed: %+v err=%v", po, err)
	}

	// Open and win a dispute -> reserve is held then reversed back to merchant_payable.
	dsp, err := svc.OpenDispute(ctx, checkerScope, app.OpenDisputeInput{
		MerchantID:       makerScope.MerchantID,
		PaymentIntentID:  pi,
		Currency:         domain.GBP,
		AmountMinor:      5000,
		FeeMinor:         1500,
		ReasonCode:       "fraudulent",
		EconomicEffectID: ids.NewInternal(),
	})
	if err != nil {
		t.Fatalf("OpenDispute: %v", err)
	}
	dsp, err = svc.ResolveDispute(ctx, makerScope, dsp.PublicID, "WON", "3DS proof submitted", ids.NewInternal())
	if err != nil || dsp.Status != "WON" {
		t.Fatalf("ResolveDispute WON failed: %+v err=%v", dsp, err)
	}

	bal, err := svc.GetMerchantBalances(ctx, makerScope, makerScope.MerchantID, domain.GBP)
	if err != nil {
		t.Fatalf("GetMerchantBalances final: %v", err)
	}
	// Initial payable 46200 - payout 20000 - dispute hold 6500 + dispute WON reversal 6500 = 26200
	if bal.PayableAvailableMinor != 26200 {
		t.Fatalf("expected final payable 26200, got %+v", bal)
	}
}

// BC-03 capture and refund confirmations delivered by the outbox relay are posted once each, balance the
// merchant's payable, and give BC-06 the clearing expectation it matches statement lines against.
func TestLedger_PostsBC03PaymentEventsOnce(t *testing.T) {
	_, svc := setupLedgerTest(t)
	ctx := context.Background()
	scope := app.Scope{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_events",
		MerchantID: "mer_0196f3a8000070008000000000000009", PrincipalID: "outbox-relay", RequestID: "req_ev", CorrelationID: "corr_ev"}
	pi := ids.NewPublic(ids.PaymentIntent)
	env := func(typ, data string) app.PaymentEvent {
		return app.PaymentEvent{ID: ids.NewInternal(), Type: typ, TenantID: scope.TenantID, MerchantID: scope.MerchantID,
			CellID: scope.CellID, LegalEntityID: scope.LegalEntityID, Data: []byte(data)}
	}
	capEffect, refEffect := ids.NewInternal(), ids.NewInternal()
	capture := env(app.PaymentCaptureConfirmed, `{"payment_intent_id":"`+pi+`","operation_id":"op","economic_effect_id":"`+capEffect+`","amount_minor":"2500","currency":"GBP","observation_id":"obs"}`)

	j, posted, err := svc.PostFromPaymentEvent(ctx, scope, capture)
	if err != nil || !posted || j.PaymentIntentID != pi {
		t.Fatalf("capture: posted=%v err=%v journal=%+v", posted, err, j)
	}
	again, posted, err := svc.PostFromPaymentEvent(ctx, scope, capture)
	if err != nil || !posted || !again.IdempotentReplay || again.JournalID != j.JournalID {
		t.Fatalf("redelivery must replay the same journal: %+v err=%v", again, err)
	}
	refund := env(app.PaymentRefundConfirmed, `{"refund_id":"`+ids.NewPublic(ids.Refund)+`","payment_intent_id":"`+pi+`","operation_id":"op2","economic_effect_id":"`+refEffect+`","amount_minor":"1000","currency":"GBP","observation_id":"obs2"}`)
	if _, posted, err := svc.PostFromPaymentEvent(ctx, scope, refund); err != nil || !posted {
		t.Fatalf("refund: posted=%v err=%v", posted, err)
	}
	bal, err := svc.GetMerchantBalances(ctx, scope, scope.MerchantID, domain.GBP)
	if err != nil || bal.PayableAvailableMinor != 1500 {
		t.Fatalf("payable after capture 2500 and refund 1000 = %+v err=%v", bal, err)
	}
	exp, err := svc.ListReconciliationExpectations(ctx, scope, scope.MerchantID, domain.GBP)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, e := range exp {
		if e.PaymentIntentID == pi && e.JournalID == j.JournalID && e.AmountMinor == 2500 {
			found = true
		}
	}
	if !found {
		t.Fatalf("capture expectation for %s missing: %+v", pi, exp)
	}
}
