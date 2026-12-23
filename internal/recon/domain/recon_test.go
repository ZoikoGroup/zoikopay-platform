package domain

import (
	"testing"
	"time"
)

func TestParseAndReconcileStatement(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	csv := "external_ref,entity_id,entry_type,amount_minor,currency\n" +
		"acq_1,pi_1111,CREDIT,10000,GBP\n" +
		"acq_2,pi_2222,CREDIT,5000,GBP\n" +
		"acq_3,pi_3333,CREDIT,2500,GBP\n" +
		"acq_1,pi_1111,CREDIT,10000,GBP\n"

	lines, err := ParseStatementLines(FormatCSV, "GBP", csv, now)
	if err != nil {
		t.Fatalf("ParseStatementLines: %v", err)
	}
	if len(lines) != 4 {
		t.Fatalf("expected 4 lines, got %d", len(lines))
	}

	expected := []ExpectedLedgerRecord{
		{JournalID: "jrn_1", PaymentIntentID: "pi_1111", Currency: "GBP", AmountMinor: 10000},
		{JournalID: "jrn_2", PaymentIntentID: "pi_2222", Currency: "GBP", AmountMinor: 4900}, // mismatch
	}
	out := ReconcileLines(lines, expected)
	if out[0].Status != "MATCHED" || out[0].MatchedJournalID != "jrn_1" {
		t.Fatalf("expected line 1 MATCHED, got %+v", out[0])
	}
	if out[1].ExceptionKind != "AMOUNT_MISMATCH" {
		t.Fatalf("expected line 2 AMOUNT_MISMATCH, got %+v", out[1])
	}
	if out[2].ExceptionKind != "MISSING_IN_LEDGER" {
		t.Fatalf("expected line 3 MISSING_IN_LEDGER, got %+v", out[2])
	}
	if out[3].ExceptionKind != "DUPLICATE_STATEMENT_LINE" {
		t.Fatalf("expected line 4 DUPLICATE_STATEMENT_LINE, got %+v", out[3])
	}
}
