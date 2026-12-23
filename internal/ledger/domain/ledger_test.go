package domain

import (
	"errors"
	"testing"
)

func TestValidateJournalLines_ZeroSumAndErrors(t *testing.T) {
	lines, err := BuildCaptureJournal(CapturePostingInput{
		MerchantID:   "mer_0196f3a8000070008000000000000001",
		Currency:     GBP,
		GrossMinor:   10000,
		FeeMinor:     250,
		TaxMinor:     50,
		ReserveMinor: 500,
	})
	if err != nil {
		t.Fatalf("BuildCaptureJournal unexpected error: %v", err)
	}
	totals, err := ValidateJournalLines(lines)
	if err != nil {
		t.Fatalf("ValidateJournalLines unexpected error: %v", err)
	}
	if totals[GBP].DebitMinor != 10000 || totals[GBP].CreditMinor != 10000 {
		t.Fatalf("unexpected totals: %+v", totals[GBP])
	}

	// Single-sided journal must fail
	_, err = ValidateJournalLines([]Line{{AccountCode: "merchant_clearing.default", Direction: Debit, AmountMinor: 100, Currency: GBP}})
	if !errors.Is(err, ErrInvalidJournal) {
		t.Fatalf("expected ErrInvalidJournal, got %v", err)
	}

	// Unbalanced journal must fail
	_, err = ValidateJournalLines([]Line{
		{AccountCode: "merchant_clearing.default", Direction: Debit, AmountMinor: 1000, Currency: USD},
		{AccountCode: "merchant_payable.available", Direction: Credit, AmountMinor: 999, Currency: USD},
	})
	if !errors.Is(err, ErrUnbalancedJournal) {
		t.Fatalf("expected ErrUnbalancedJournal, got %v", err)
	}
}

func TestBuildReversalLines(t *testing.T) {
	orig, err := BuildPayoutReserveJournal("mer_test", EUR, 4500)
	if err != nil {
		t.Fatalf("BuildPayoutReserveJournal: %v", err)
	}
	rev, err := BuildReversalLines(orig)
	if err != nil {
		t.Fatalf("BuildReversalLines: %v", err)
	}
	if rev[0].Direction != Credit || rev[1].Direction != Debit {
		t.Fatalf("reversal directions not inverted: %+v", rev)
	}
	if _, err := ValidateJournalLines(rev); err != nil {
		t.Fatalf("reversal does not balance: %v", err)
	}
}

func TestApplyRounding_HalfEvenAndExact(t *testing.T) {
	// 5/2 = 2.5 -> banker's round half-to-even = 2
	r, rem, err := ApplyRounding(5, 2, RoundingHalfEven)
	if err != nil || r != 2 || rem != 1 {
		t.Fatalf("expected 2 rem 1 for 5/2 half-even, got r=%d rem=%d err=%v", r, rem, err)
	}
	// 7/2 = 3.5 -> banker's round half-to-even = 4
	r, rem, err = ApplyRounding(7, 2, RoundingHalfEven)
	if err != nil || r != 4 || rem != -1 {
		t.Fatalf("expected 4 rem -1 for 7/2 half-even, got r=%d rem=%d err=%v", r, rem, err)
	}
	// exact_no_rounding rejects remainder
	if _, _, err := ApplyRounding(5, 2, RoundingExact); !errors.Is(err, ErrUnsupportedRounding) {
		t.Fatalf("expected ErrUnsupportedRounding for inexact exact_no_rounding, got %v", err)
	}
	// exact_no_rounding accepts exact division
	if r, rem, err := ApplyRounding(100, 4, RoundingExact); err != nil || r != 25 || rem != 0 {
		t.Fatalf("expected 25 rem 0, got r=%d rem=%d err=%v", r, rem, err)
	}
}

func TestMaskBankAccount(t *testing.T) {
	last4, mask, fp, err := MaskBankAccount("FPS", "GBP", "12345678", "20-00-00")
	if err != nil {
		t.Fatalf("MaskBankAccount failed: %v", err)
	}
	if last4 != "5678" {
		t.Fatalf("expected last4=5678, got %q", last4)
	}
	if mask == "20-00-00" || len(fp) != 64 {
		t.Fatalf("expected masked routing & 64-char sha256 fingerprint, got mask=%q len=%d", mask, len(fp))
	}
}
