// Package domain implements the pure double-entry accounting, deterministic rounding,
// settlement calculation, payout maker-checker rules, and beneficiary masking logic for BC-05.
// This package performs no I/O (ADR 0002 / archtest).
package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
)

const MaxMinorAmount int64 = 999_999_999_999_999

var (
	ErrInvalidJournal        = errors.New("invalid ledger journal")
	ErrUnbalancedJournal     = errors.New("journal entries do not balance per currency")
	ErrUnsupportedCurr       = errors.New("unsupported currency")
	ErrUnsupportedRounding   = errors.New("unsupported rounding policy or inexact amount")
	ErrMakerCheckerViolation = errors.New("maker-checker separation violated")
	ErrUnverifiedBeneficiary = errors.New("beneficiary is not verified")
	ErrLivePayoutBlocked     = errors.New("live payouts are disabled until external licensing and bank rails are authorized")
)

type Currency string

const (
	EUR Currency = "EUR"
	GBP Currency = "GBP"
	INR Currency = "INR"
	USD Currency = "USD"
)

func (c Currency) Valid() bool {
	return c == EUR || c == GBP || c == INR || c == USD
}

type Direction string

const (
	Debit  Direction = "debit"
	Credit Direction = "credit"
)

func (d Direction) Valid() bool {
	return d == Debit || d == Credit
}

func (d Direction) Opposite() Direction {
	if d == Debit {
		return Credit
	}
	return Debit
}

type AccountCategory string

const (
	CatMerchantPayable    AccountCategory = "MERCHANT_PAYABLE"
	CatMerchantClearing   AccountCategory = "MERCHANT_CLEARING"
	CatFeeRevenue         AccountCategory = "FEE_REVENUE"
	CatTaxPayable         AccountCategory = "TAX_PAYABLE"
	CatReserve            AccountCategory = "RESERVE"
	CatSettlementClearing AccountCategory = "SETTLEMENT_CLEARING"
	CatFXClearing         AccountCategory = "FX_CLEARING"
)

func (c AccountCategory) Valid() bool {
	switch c {
	case CatMerchantPayable, CatMerchantClearing, CatFeeRevenue, CatTaxPayable, CatReserve, CatSettlementClearing, CatFXClearing:
		return true
	default:
		return false
	}
}

// NormalBalance returns the normal accounting balance direction for an account category.
func (c AccountCategory) NormalBalance() Direction {
	switch c {
	case CatMerchantClearing, CatSettlementClearing:
		return Debit
	default:
		return Credit
	}
}

// CategoryFromAccountCode resolves the account category from well-known ledger account codes.
func CategoryFromAccountCode(code string) (AccountCategory, bool) {
	c := strings.ToLower(strings.TrimSpace(code))
	switch {
	case c == "merchant_payable" || strings.HasPrefix(c, "merchant_payable."):
		return CatMerchantPayable, true
	case c == "merchant_clearing" || strings.HasPrefix(c, "merchant_clearing."):
		return CatMerchantClearing, true
	case c == "fee_revenue" || strings.HasPrefix(c, "fee_revenue.") || c == "platform_fees" || strings.HasPrefix(c, "platform_fees."):
		return CatFeeRevenue, true
	case c == "tax_payable" || strings.HasPrefix(c, "tax_payable."):
		return CatTaxPayable, true
	case c == "reserve" || strings.HasPrefix(c, "reserve.") || c == "rolling_reserve" || strings.HasPrefix(c, "dispute_reserve"):
		return CatReserve, true
	case c == "settlement_clearing" || strings.HasPrefix(c, "settlement_clearing.") || c == "payout_clearing" || strings.HasPrefix(c, "payout_clearing."):
		return CatSettlementClearing, true
	case c == "fx_clearing" || strings.HasPrefix(c, "fx_clearing."):
		return CatFXClearing, true
	default:
		return "", false
	}
}

type RoundingPolicyID string

const (
	RoundingHalfEven RoundingPolicyID = "round_v1_half_even"
	RoundingExact    RoundingPolicyID = "exact_no_rounding"
)

func (r RoundingPolicyID) Valid() bool {
	return r == RoundingHalfEven || r == RoundingExact
}

// ApplyRounding performs deterministic integer rounding (banker's half-to-even or exact-only).
// Numerator and denominator are signed integers where denominator > 0.
func ApplyRounding(numerator int64, denominator int64, policy RoundingPolicyID) (rounded int64, remainder int64, err error) {
	if !policy.Valid() {
		return 0, 0, fmt.Errorf("%w: unknown policy %q", ErrUnsupportedRounding, policy)
	}
	if denominator <= 0 {
		return 0, 0, fmt.Errorf("%w: denominator must be positive", ErrUnsupportedRounding)
	}
	q := numerator / denominator
	rem := numerator % denominator
	if rem == 0 {
		return q, 0, nil
	}
	if policy == RoundingExact {
		return 0, 0, fmt.Errorf("%w: exact_no_rounding rejected remainder %d/%d", ErrUnsupportedRounding, rem, denominator)
	}

	absRem := rem
	if absRem < 0 {
		absRem = -absRem
	}
	sign := int64(1)
	if numerator < 0 {
		sign = -1
	}

	doubled := absRem * 2
	switch {
	case doubled > denominator:
		q += sign
	case doubled == denominator:
		// Half-even: round toward nearest even integer.
		if q%2 != 0 {
			q += sign
		}
	}
	actualRem := numerator - q*denominator
	return q, actualRem, nil
}

type Line struct {
	AccountCode     string
	AccountCategory AccountCategory
	Direction       Direction
	AmountMinor     int64
	Currency        Currency
	MerchantID      string
}

// CurrencyTotals holds debits and credits per currency.
type CurrencyTotals struct {
	Currency    Currency
	DebitMinor  int64
	CreditMinor int64
}

// ValidateJournalLines validates structure and double-entry zero-sum balance per currency.
func ValidateJournalLines(lines []Line) (map[Currency]CurrencyTotals, error) {
	if len(lines) < 2 {
		return nil, fmt.Errorf("%w: at least 2 lines required, got %d", ErrInvalidJournal, len(lines))
	}
	totals := make(map[Currency]CurrencyTotals)
	for i, l := range lines {
		if !l.Currency.Valid() {
			return nil, fmt.Errorf("%w: line %d currency %q", ErrUnsupportedCurr, i, l.Currency)
		}
		if !l.Direction.Valid() {
			return nil, fmt.Errorf("%w: line %d invalid direction %q", ErrInvalidJournal, i, l.Direction)
		}
		if l.AmountMinor <= 0 || l.AmountMinor > MaxMinorAmount {
			return nil, fmt.Errorf("%w: line %d amount_minor %d out of bounds", ErrInvalidJournal, i, l.AmountMinor)
		}
		if strings.TrimSpace(l.AccountCode) == "" {
			return nil, fmt.Errorf("%w: line %d missing account_code", ErrInvalidJournal, i)
		}
		cat := l.AccountCategory
		if cat == "" {
			resolved, ok := CategoryFromAccountCode(l.AccountCode)
			if !ok {
				return nil, fmt.Errorf("%w: line %d unrecognized account_code %q", ErrInvalidJournal, i, l.AccountCode)
			}
			cat = resolved
		}
		if !cat.Valid() {
			return nil, fmt.Errorf("%w: line %d invalid account_category %q", ErrInvalidJournal, i, cat)
		}
		ct := totals[l.Currency]
		ct.Currency = l.Currency
		if l.Direction == Debit {
			ct.DebitMinor += l.AmountMinor
		} else {
			ct.CreditMinor += l.AmountMinor
		}
		totals[l.Currency] = ct
	}

	currencies := slices.Sorted(maps.Keys(totals))
	for _, cur := range currencies {
		ct := totals[cur]
		if ct.DebitMinor != ct.CreditMinor {
			return nil, fmt.Errorf("%w: currency %s debit=%d credit=%d", ErrUnbalancedJournal, cur, ct.DebitMinor, ct.CreditMinor)
		}
	}
	return totals, nil
}

// BuildReversalLines constructs exact compensating lines by inverting every line's direction.
func BuildReversalLines(original []Line) ([]Line, error) {
	if _, err := ValidateJournalLines(original); err != nil {
		return nil, err
	}
	out := make([]Line, len(original))
	for i, l := range original {
		out[i] = Line{
			AccountCode:     l.AccountCode,
			AccountCategory: l.AccountCategory,
			Direction:       l.Direction.Opposite(),
			AmountMinor:     l.AmountMinor,
			Currency:        l.Currency,
			MerchantID:      l.MerchantID,
		}
	}
	return out, nil
}

type CapturePostingInput struct {
	MerchantID   string
	Currency     Currency
	GrossMinor   int64
	FeeMinor     int64
	TaxMinor     int64
	ReserveMinor int64
}

// BuildCaptureJournal generates balanced double-entry lines for a confirmed payment capture.
func BuildCaptureJournal(in CapturePostingInput) ([]Line, error) {
	if in.GrossMinor <= 0 || in.FeeMinor < 0 || in.TaxMinor < 0 || in.ReserveMinor < 0 {
		return nil, fmt.Errorf("%w: negative components in capture posting", ErrInvalidJournal)
	}
	netMerchant := in.GrossMinor - in.FeeMinor - in.TaxMinor - in.ReserveMinor
	if netMerchant < 0 {
		return nil, fmt.Errorf("%w: fees+tax+reserve exceed gross amount", ErrInvalidJournal)
	}
	lines := []Line{
		{
			AccountCode:     "merchant_clearing.default",
			AccountCategory: CatMerchantClearing,
			Direction:       Debit,
			AmountMinor:     in.GrossMinor,
			Currency:        in.Currency,
			MerchantID:      in.MerchantID,
		},
	}
	if netMerchant > 0 {
		lines = append(lines, Line{
			AccountCode:     "merchant_payable.available",
			AccountCategory: CatMerchantPayable,
			Direction:       Credit,
			AmountMinor:     netMerchant,
			Currency:        in.Currency,
			MerchantID:      in.MerchantID,
		})
	}
	if in.FeeMinor > 0 {
		lines = append(lines, Line{
			AccountCode:     "fee_revenue.processing",
			AccountCategory: CatFeeRevenue,
			Direction:       Credit,
			AmountMinor:     in.FeeMinor,
			Currency:        in.Currency,
			MerchantID:      "mer_platform",
		})
	}
	if in.TaxMinor > 0 {
		lines = append(lines, Line{
			AccountCode:     "tax_payable.platform",
			AccountCategory: CatTaxPayable,
			Direction:       Credit,
			AmountMinor:     in.TaxMinor,
			Currency:        in.Currency,
			MerchantID:      "mer_platform",
		})
	}
	if in.ReserveMinor > 0 {
		lines = append(lines, Line{
			AccountCode:     "reserve.rolling",
			AccountCategory: CatReserve,
			Direction:       Credit,
			AmountMinor:     in.ReserveMinor,
			Currency:        in.Currency,
			MerchantID:      in.MerchantID,
		})
	}
	if _, err := ValidateJournalLines(lines); err != nil {
		return nil, err
	}
	return lines, nil
}

// BuildRefundJournal generates balanced double-entry lines for a confirmed refund.
func BuildRefundJournal(merchantID string, currency Currency, grossRefundMinor, feeReversalMinor int64) ([]Line, error) {
	if grossRefundMinor <= 0 || feeReversalMinor < 0 || feeReversalMinor > grossRefundMinor {
		return nil, fmt.Errorf("%w: invalid refund amounts", ErrInvalidJournal)
	}
	merchantDebit := grossRefundMinor - feeReversalMinor
	lines := []Line{
		{
			AccountCode:     "merchant_clearing.default",
			AccountCategory: CatMerchantClearing,
			Direction:       Credit,
			AmountMinor:     grossRefundMinor,
			Currency:        currency,
			MerchantID:      merchantID,
		},
	}
	if merchantDebit > 0 {
		lines = append(lines, Line{
			AccountCode:     "merchant_payable.available",
			AccountCategory: CatMerchantPayable,
			Direction:       Debit,
			AmountMinor:     merchantDebit,
			Currency:        currency,
			MerchantID:      merchantID,
		})
	}
	if feeReversalMinor > 0 {
		lines = append(lines, Line{
			AccountCode:     "fee_revenue.processing",
			AccountCategory: CatFeeRevenue,
			Direction:       Debit,
			AmountMinor:     feeReversalMinor,
			Currency:        currency,
			MerchantID:      "mer_platform",
		})
	}
	if _, err := ValidateJournalLines(lines); err != nil {
		return nil, err
	}
	return lines, nil
}

// BuildPayoutReserveJournal locks merchant payable funds into settlement clearing on payout request.
func BuildPayoutReserveJournal(merchantID string, currency Currency, amountMinor int64) ([]Line, error) {
	lines := []Line{
		{
			AccountCode:     "merchant_payable.available",
			AccountCategory: CatMerchantPayable,
			Direction:       Debit,
			AmountMinor:     amountMinor,
			Currency:        currency,
			MerchantID:      merchantID,
		},
		{
			AccountCode:     "settlement_clearing.pending_payout",
			AccountCategory: CatSettlementClearing,
			Direction:       Credit,
			AmountMinor:     amountMinor,
			Currency:        currency,
			MerchantID:      merchantID,
		},
	}
	if _, err := ValidateJournalLines(lines); err != nil {
		return nil, err
	}
	return lines, nil
}

// BuildDisputeHoldJournal moves disputed principal (and optional dispute fee) into reserve.
func BuildDisputeHoldJournal(merchantID string, currency Currency, disputeMinor, feeMinor int64) ([]Line, error) {
	if disputeMinor <= 0 || feeMinor < 0 {
		return nil, fmt.Errorf("%w: invalid dispute amounts", ErrInvalidJournal)
	}
	lines := []Line{
		{
			AccountCode:     "merchant_payable.available",
			AccountCategory: CatMerchantPayable,
			Direction:       Debit,
			AmountMinor:     disputeMinor + feeMinor,
			Currency:        currency,
			MerchantID:      merchantID,
		},
		{
			AccountCode:     "reserve.dispute_hold",
			AccountCategory: CatReserve,
			Direction:       Credit,
			AmountMinor:     disputeMinor,
			Currency:        currency,
			MerchantID:      merchantID,
		},
	}
	if feeMinor > 0 {
		lines = append(lines, Line{
			AccountCode:     "fee_revenue.dispute",
			AccountCategory: CatFeeRevenue,
			Direction:       Credit,
			AmountMinor:     feeMinor,
			Currency:        currency,
			MerchantID:      "mer_platform",
		})
	}
	if _, err := ValidateJournalLines(lines); err != nil {
		return nil, err
	}
	return lines, nil
}

// MaskBankAccount computes a non-sensitive last4 + masked routing reference and SHA-256 fingerprint.
// Full account numbers / IBANs are never returned or stored in plaintext.
func MaskBankAccount(rail, currency, accountNumber, routingCode string) (last4 string, routingMask string, fingerprintHex string, err error) {
	acct := strings.ReplaceAll(strings.TrimSpace(accountNumber), " ", "")
	rt := strings.ReplaceAll(strings.TrimSpace(routingCode), " ", "")
	if len(acct) < 4 {
		return "", "", "", fmt.Errorf("%w: bank account number must have at least 4 characters", ErrInvalidJournal)
	}
	if len(rt) < 3 {
		return "", "", "", fmt.Errorf("%w: routing code must have at least 3 characters", ErrInvalidJournal)
	}
	last4 = acct[len(acct)-4:]
	// Keep only numeric digits check on last4 per DB schema constraint
	for _, ch := range last4 {
		if ch < '0' || ch > '9' {
			return "", "", "", fmt.Errorf("%w: bank account last4 must be numeric", ErrInvalidJournal)
		}
	}
	routingMask = rt[:2] + strings.Repeat("*", min(8, len(rt)-2))
	if len(rt) >= 4 {
		routingMask = rt[:2] + "***" + rt[len(rt)-2:]
	}
	h := sha256.Sum256([]byte(strings.ToUpper(rail) + "|" + strings.ToUpper(currency) + "|" + acct + "|" + strings.ToUpper(rt)))
	return last4, routingMask, hex.EncodeToString(h[:]), nil
}
