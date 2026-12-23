// Package domain implements pure bank/acquirer statement parsing and deterministic
// reconciliation matching for BC-06 (no I/O, ADR 0002 / archtest).
package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

var (
	ErrInvalidStatement = errors.New("invalid bank statement")
)

type SourceFormat string

const (
	FormatCSV               SourceFormat = "CSV"
	FormatMT940             SourceFormat = "MT940"
	FormatCAMT053           SourceFormat = "CAMT053"
	FormatSimulatedAcquirer SourceFormat = "SIMULATED_ACQUIRER"
)

type EntryType string

const (
	EntryCredit   EntryType = "CREDIT"
	EntryDebit    EntryType = "DEBIT"
	EntryFee      EntryType = "FEE"
	EntryReversal EntryType = "REVERSAL"
)

type StatementLine struct {
	LineNo          int       `json:"line_no"`
	ExternalRef     string    `json:"external_ref"`
	PaymentIntentID string    `json:"payment_intent_id,omitempty"`
	PayoutID        string    `json:"payout_id,omitempty"`
	EntryType       EntryType `json:"entry_type"`
	AmountMinor     int64     `json:"amount_minor"`
	Currency        string    `json:"currency"`
	BookedAt        time.Time `json:"booked_at"`
}

type ExpectedLedgerRecord struct {
	JournalID       string
	PaymentIntentID string
	PayoutID        string
	Currency        string
	AmountMinor     int64
}

type MatchOutcome struct {
	LineNo           int
	Status           string // MATCHED | EXCEPTION
	MatchedJournalID string
	ExceptionKind    string // AMOUNT_MISMATCH | CURRENCY_MISMATCH | MISSING_IN_LEDGER | DUPLICATE_STATEMENT_LINE
	ExpectedMinor    int64
	ActualMinor      int64
}

func ContentDigest(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// ParseStatementLines parses CSV (`ref,pi_or_po,type,amount_minor,currency,iso_time`)
// or simplified MT940 (`:61:YYMMDD[C|D]amount,ref`) statements deterministically.
func ParseStatementLines(format SourceFormat, defaultCurrency, raw string, fallbackTime time.Time) ([]StatementLine, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, fmt.Errorf("%w: empty statement body", ErrInvalidStatement)
	}
	var out []StatementLine
	lineNum := 0
	for rawLine := range strings.SplitSeq(raw, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if format == FormatCSV || format == FormatSimulatedAcquirer {
			if strings.HasPrefix(strings.ToLower(line), "external_ref,") {
				continue
			}
			parts := strings.Split(line, ",")
			if len(parts) < 5 {
				return nil, fmt.Errorf("%w: CSV row %q must have >= 5 columns", ErrInvalidStatement, line)
			}
			amt, err := strconv.ParseInt(strings.TrimSpace(parts[3]), 10, 64)
			if err != nil || amt <= 0 {
				return nil, fmt.Errorf("%w: invalid amount in row %q", ErrInvalidStatement, line)
			}
			ts := fallbackTime
			if len(parts) >= 6 && strings.TrimSpace(parts[5]) != "" {
				if parsed, tErr := time.Parse(time.RFC3339, strings.TrimSpace(parts[5])); tErr == nil {
					ts = parsed.UTC()
				}
			}
			lineNum++
			sl := StatementLine{
				LineNo:      lineNum,
				ExternalRef: strings.TrimSpace(parts[0]),
				EntryType:   EntryType(strings.ToUpper(strings.TrimSpace(parts[2]))),
				AmountMinor: amt,
				Currency:    strings.ToUpper(strings.TrimSpace(parts[4])),
				BookedAt:    ts,
			}
			refID := strings.TrimSpace(parts[1])
			if strings.HasPrefix(refID, "pi_") {
				sl.PaymentIntentID = refID
			} else if strings.HasPrefix(refID, "po_") {
				sl.PayoutID = refID
			}
			out = append(out, sl)
			continue
		}
		if format == FormatMT940 && strings.HasPrefix(line, ":61:") {
			// Minimal deterministic MT940 :61:YYMMDD[C|D]<minor>,<ext_ref>|<pi_or_po>
			body := strings.TrimPrefix(line, ":61:")
			parts := strings.Split(body, ",")
			if len(parts) < 2 || len(parts[0]) < 8 {
				return nil, fmt.Errorf("%w: invalid MT940 :61: tag %q", ErrInvalidStatement, line)
			}
			dc := parts[0][6]
			et := EntryCredit
			if dc == 'D' {
				et = EntryDebit
			}
			amt, err := strconv.ParseInt(parts[0][7:], 10, 64)
			if err != nil || amt <= 0 {
				return nil, fmt.Errorf("%w: invalid MT940 amount in %q", ErrInvalidStatement, line)
			}
			refParts := strings.Split(parts[1], "|")
			lineNum++
			sl := StatementLine{
				LineNo:      lineNum,
				ExternalRef: strings.TrimSpace(refParts[0]),
				EntryType:   et,
				AmountMinor: amt,
				Currency:    strings.ToUpper(defaultCurrency),
				BookedAt:    fallbackTime,
			}
			if len(refParts) > 1 {
				id := strings.TrimSpace(refParts[1])
				if strings.HasPrefix(id, "pi_") {
					sl.PaymentIntentID = id
				} else if strings.HasPrefix(id, "po_") {
					sl.PayoutID = id
				}
			}
			out = append(out, sl)
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: no statement lines found", ErrInvalidStatement)
	}
	return out, nil
}

// ReconcileLines matches imported bank statement lines deterministically against expected ledger postings.
func ReconcileLines(lines []StatementLine, expected []ExpectedLedgerRecord) []MatchOutcome {
	byRef := make(map[string]ExpectedLedgerRecord, len(expected))
	for _, rec := range expected {
		if rec.PaymentIntentID != "" {
			byRef[rec.PaymentIntentID] = rec
		}
		if rec.PayoutID != "" {
			byRef[rec.PayoutID] = rec
		}
	}

	seenExtRefs := make(map[string]bool)
	outcomes := make([]MatchOutcome, 0, len(lines))
	for _, line := range lines {
		if seenExtRefs[line.ExternalRef] {
			outcomes = append(outcomes, MatchOutcome{
				LineNo:        line.LineNo,
				Status:        "EXCEPTION",
				ExceptionKind: "DUPLICATE_STATEMENT_LINE",
				ActualMinor:   line.AmountMinor,
			})
			continue
		}
		seenExtRefs[line.ExternalRef] = true

		key := line.PaymentIntentID
		if key == "" {
			key = line.PayoutID
		}
		rec, found := byRef[key]
		if !found || key == "" {
			outcomes = append(outcomes, MatchOutcome{
				LineNo:        line.LineNo,
				Status:        "EXCEPTION",
				ExceptionKind: "MISSING_IN_LEDGER",
				ActualMinor:   line.AmountMinor,
			})
			continue
		}
		if !strings.EqualFold(rec.Currency, line.Currency) {
			outcomes = append(outcomes, MatchOutcome{
				LineNo:        line.LineNo,
				Status:        "EXCEPTION",
				ExceptionKind: "CURRENCY_MISMATCH",
				ExpectedMinor: rec.AmountMinor,
				ActualMinor:   line.AmountMinor,
			})
			continue
		}
		if rec.AmountMinor != line.AmountMinor {
			outcomes = append(outcomes, MatchOutcome{
				LineNo:        line.LineNo,
				Status:        "EXCEPTION",
				ExceptionKind: "AMOUNT_MISMATCH",
				ExpectedMinor: rec.AmountMinor,
				ActualMinor:   line.AmountMinor,
			})
			continue
		}
		outcomes = append(outcomes, MatchOutcome{
			LineNo:           line.LineNo,
			Status:           "MATCHED",
			MatchedJournalID: rec.JournalID,
			ExpectedMinor:    rec.AmountMinor,
			ActualMinor:      line.AmountMinor,
		})
	}
	return outcomes
}
