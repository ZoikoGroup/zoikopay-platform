package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/money"
)

// MandateStatus is the lifecycle of a recurring payment mandate (TEST only).
// A mandate is the customer's stored-credential consent; it references the
// vault's saved payment method (pm_...) but is not the token itself.
type MandateStatus string

const (
	MandateActive  MandateStatus = "ACTIVE"
	MandateRevoked MandateStatus = "REVOKED"
)

// Mandate limits (execution.v1.yaml CreateMandateRequest).
const (
	MaxCustomerReferenceLen = 120
	MaxMandateDescription   = 200
	MaxConsentText          = 2000
)

// MandateTerms are the customer-accepted terms of a new mandate.
type MandateTerms struct {
	PaymentMethod     string
	CustomerReference string
	Currency          string
	MaxAmount         int64
	Interval          string // "month" | "year"
	Description       string
	ConsentText       string
	ConsentedAt       time.Time
}

// FieldProblem is one invalid field of a command (mapped to a 422 by the app layer).
type FieldProblem struct {
	Field  string
	Reason string
}

// ValidateMandate checks new mandate terms against now; it returns every invalid field.
func ValidateMandate(t MandateTerms, now time.Time) []FieldProblem {
	var out []FieldProblem
	add := func(f, r string) { out = append(out, FieldProblem{Field: f, Reason: r}) }
	if _, err := ids.Parse(ids.PaymentMethod, t.PaymentMethod); err != nil {
		add("payment_method", "must be a saved payment method id (pm_...)")
	}
	if r := checkText(t.CustomerReference, MaxCustomerReferenceLen, false); r != "" {
		add("customer_reference", r)
	}
	cur, curErr := money.ParseCurrency(t.Currency)
	if curErr != nil {
		add("currency", "unsupported currency")
	}
	switch {
	case t.MaxAmount <= 0:
		add("max_amount_minor", "must be positive")
	case curErr == nil:
		if err := (money.Money{Amount: money.Minor(t.MaxAmount), Currency: cur}).ValidateTransaction(); err != nil {
			add("max_amount_minor", err.Error())
		}
	}
	if t.Interval != "month" && t.Interval != "year" {
		add("interval", "must be month or year")
	}
	if r := checkText(t.Description, MaxMandateDescription, false); r != "" {
		add("description", r)
	}
	if r := checkText(t.ConsentText, MaxConsentText, true); r != "" {
		add("consent_text", r)
	}
	switch {
	case t.ConsentedAt.IsZero():
		add("consented_at", "required")
	case t.ConsentedAt.After(now):
		add("consented_at", "must not be in the future")
	}
	return out
}

// checkText bounds a text field in characters and rejects control characters
// (newlines and tabs are allowed in multi-line text).
func checkText(s string, maxLen int, multiline bool) string {
	n := utf8.RuneCountInString(s)
	if !utf8.ValidString(s) || n == 0 || n > maxLen || strings.TrimSpace(s) == "" {
		return fmt.Sprintf("1 to %d characters", maxLen)
	}
	for _, r := range s {
		if multiline && (r == '\n' || r == '\r' || r == '\t') {
			continue
		}
		if !unicode.IsPrint(r) && r != ' ' {
			return "printable characters only"
		}
	}
	return ""
}

// ConsentDigest is the lowercase hex SHA-256 of the exact consent text (UTF-8).
func ConsentDigest(consentText string) string {
	h := sha256.Sum256([]byte(consentText))
	return hex.EncodeToString(h[:])
}

// MandateCharge is a proposed merchant-initiated intent under a mandate.
type MandateCharge struct {
	Status        MandateStatus
	PaymentMethod string // mandate's pm_
	Currency      string // mandate's currency
	MaxAmount     int64  // mandate's per-charge cap
}

// CheckMandateCharge decides whether an intent of amount in currency, using
// token, may be created under m. A revoked mandate is a state conflict; a
// mismatch of method, currency or amount is an invalid command.
func CheckMandateCharge(m MandateCharge, token, currency string, amount int64) error {
	if m.Status != MandateActive {
		return fmt.Errorf("%w: mandate is %s", ErrStateConflict, strings.ToLower(string(m.Status)))
	}
	if token != m.PaymentMethod {
		return fmt.Errorf("%w: payment_method_token must equal the mandate's payment_method", ErrInvalid)
	}
	if currency != m.Currency {
		return fmt.Errorf("%w: currency must equal the mandate's currency", ErrInvalid)
	}
	if amount > m.MaxAmount {
		return fmt.Errorf("%w: amount_minor exceeds the mandate's max_amount_minor", ErrInvalid)
	}
	return nil
}

// RevokeMandate returns the status after a revoke and whether it changed.
// Revoking a revoked mandate is a no-op (idempotent).
func RevokeMandate(s MandateStatus) (MandateStatus, bool) {
	if s == MandateRevoked {
		return MandateRevoked, false
	}
	return MandateRevoked, true
}
