//go:build integration

package app_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	ledgerroot "github.com/zoiko/zoikopay/internal/ledger"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
	reconroot "github.com/zoiko/zoikopay/internal/recon"
	"github.com/zoiko/zoikopay/internal/recon/app"
	"github.com/zoiko/zoikopay/internal/recon/domain"
)

func TestRecon_EndToEnd_StatementImport_MismatchException_And_Adjustment(t *testing.T) {
	pg := dbtest.Start(t)
	r := migrate.Runner{Pool: pg.Pool(t, "zp_migrator"), Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "migrations"))}
	if _, err := r.Up(context.Background()); err != nil {
		t.Fatalf("apply migrations: %v", err)
	}
	finPool := pg.Pool(t, "zp_finance")
	ledgerSvc := ledgerroot.NewService(finPool)
	reconSvc := reconroot.NewService(finPool, ledgerSvc)

	ctx := context.Background()
	merchantID := "mer_0196f3a8000070008000000000000050"
	lScope := ledgerroot.Scope{
		Environment:   "TEST",
		CellID:        "cell_uk_1",
		LegalEntityID: "le_uk_ltd",
		TenantID:      "ten_recon",
		MerchantID:    merchantID,
		PrincipalID:   "usr_recon",
		RequestID:     "req_r1",
		CorrelationID: "corr_r1",
	}
	rScope := app.Scope{
		Environment:   "TEST",
		CellID:        "cell_uk_1",
		LegalEntityID: "le_uk_ltd",
		TenantID:      "ten_recon",
		MerchantID:    merchantID,
		PrincipalID:   "usr_recon",
		RequestID:     "req_r1",
		CorrelationID: "corr_r1",
	}

	piMatched := ids.NewPublic(ids.PaymentIntent)
	piMismatch := ids.NewPublic(ids.PaymentIntent)

	if _, err := ledgerSvc.PostCapture(ctx, lScope, ids.NewInternal(), piMatched, ledgerroot.CapturePostingInput{
		MerchantID: merchantID, Currency: ledgerroot.GBP, GrossMinor: 10000, FeeMinor: 200,
	}); err != nil {
		t.Fatalf("PostCapture 1: %v", err)
	}
	if _, err := ledgerSvc.PostCapture(ctx, lScope, ids.NewInternal(), piMismatch, ledgerroot.CapturePostingInput{
		MerchantID: merchantID, Currency: ledgerroot.GBP, GrossMinor: 5000, FeeMinor: 100,
	}); err != nil {
		t.Fatalf("PostCapture 2: %v", err)
	}

	csv := "external_ref,entity_id,entry_type,amount_minor,currency\n" +
		"bank_ref_1," + piMatched + ",CREDIT,10000,GBP\n" +
		"bank_ref_2," + piMismatch + ",CREDIT,4800,GBP\n"

	stmt, excs, err := reconSvc.ImportAndReconcile(ctx, rScope, app.ImportStatementInput{
		MerchantID:   merchantID,
		SourceFormat: domain.FormatCSV,
		AcquirerName: "Simulated UK FPS Acquirer",
		StatementRef: "stmt_20261219_001",
		Currency:     "GBP",
		RawContent:   csv,
	})
	if err != nil {
		t.Fatalf("ImportAndReconcile: %v", err)
	}
	if stmt.MatchedCount != 1 || stmt.ExceptionCount != 1 || len(excs) != 1 {
		t.Fatalf("expected 1 matched + 1 exception, got stmt=%+v excs=%+v", stmt, excs)
	}
	if excs[0].ExceptionKind != "AMOUNT_MISMATCH" {
		t.Fatalf("expected AMOUNT_MISMATCH, got %+v", excs[0])
	}

	resolved, err := reconSvc.ResolveException(ctx, rScope, excs[0].PublicID, true, "bank short-settled fee", ids.NewInternal())
	if err != nil {
		t.Fatalf("ResolveException: %v", err)
	}
	if resolved.Status != "RESOLVED_ADJUSTED" || resolved.ResolutionJournalID == "" {
		t.Fatalf("expected RESOLVED_ADJUSTED with journal id, got %+v", resolved)
	}
}
