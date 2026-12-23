package domain

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/ids"
)

func validTerms(now time.Time) MandateTerms {
	return MandateTerms{
		PaymentMethod:     ids.NewPublic(ids.PaymentMethod),
		CustomerReference: "cust_42",
		Currency:          "GBP",
		MaxAmount:         5000,
		Interval:          "month",
		Description:       "Gold plan monthly",
		ConsentText:       "I authorize Example Ltd to charge my saved card up to £50.00 each month.\nCancel any time.",
		ConsentedAt:       now.Add(-time.Minute),
	}
}

func fields(ps []FieldProblem) map[string]bool {
	out := map[string]bool{}
	for _, p := range ps {
		out[p.Field] = true
	}
	return out
}

func TestValidateMandate(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	if ps := ValidateMandate(validTerms(now), now); len(ps) != 0 {
		t.Fatalf("valid terms rejected: %+v", ps)
	}
	ok := validTerms(now)
	ok.ConsentedAt = now // consented exactly now is allowed
	ok.Interval = "year"
	ok.MaxAmount = 999999999999999
	if ps := ValidateMandate(ok, now); len(ps) != 0 {
		t.Fatalf("boundary terms rejected: %+v", ps)
	}

	cases := map[string]struct {
		mut   func(*MandateTerms)
		field string
	}{
		"token not pm_":         {func(m *MandateTerms) { m.PaymentMethod = "tok_visa_1" }, "payment_method"},
		"pmt_ single use":       {func(m *MandateTerms) { m.PaymentMethod = "pmt_" + strings.Repeat("a", 32) }, "payment_method"},
		"pm_ malformed":         {func(m *MandateTerms) { m.PaymentMethod = "pm_abc" }, "payment_method"},
		"empty customer":        {func(m *MandateTerms) { m.CustomerReference = "" }, "customer_reference"},
		"blank customer":        {func(m *MandateTerms) { m.CustomerReference = "   " }, "customer_reference"},
		"long customer":         {func(m *MandateTerms) { m.CustomerReference = strings.Repeat("c", 121) }, "customer_reference"},
		"control in customer":   {func(m *MandateTerms) { m.CustomerReference = "a\x00b" }, "customer_reference"},
		"unsupported currency":  {func(m *MandateTerms) { m.Currency = "JPY" }, "currency"},
		"lowercase currency":    {func(m *MandateTerms) { m.Currency = "gbp" }, "currency"},
		"zero cap":              {func(m *MandateTerms) { m.MaxAmount = 0 }, "max_amount_minor"},
		"negative cap":          {func(m *MandateTerms) { m.MaxAmount = -1 }, "max_amount_minor"},
		"cap over limit":        {func(m *MandateTerms) { m.MaxAmount = 1_000_000_000_000_000 }, "max_amount_minor"},
		"weekly interval":       {func(m *MandateTerms) { m.Interval = "week" }, "interval"},
		"upper interval":        {func(m *MandateTerms) { m.Interval = "MONTH" }, "interval"},
		"empty description":     {func(m *MandateTerms) { m.Description = "" }, "description"},
		"long description":      {func(m *MandateTerms) { m.Description = strings.Repeat("d", 201) }, "description"},
		"newline description":   {func(m *MandateTerms) { m.Description = "a\nb" }, "description"},
		"empty consent":         {func(m *MandateTerms) { m.ConsentText = "" }, "consent_text"},
		"long consent":          {func(m *MandateTerms) { m.ConsentText = strings.Repeat("x", 2001) }, "consent_text"},
		"missing consented_at":  {func(m *MandateTerms) { m.ConsentedAt = time.Time{} }, "consented_at"},
		"future consented_at":   {func(m *MandateTerms) { m.ConsentedAt = now.Add(time.Second) }, "consented_at"},
		"invalid utf8 consent":  {func(m *MandateTerms) { m.ConsentText = "\xff" }, "consent_text"},
		"max consent in runes":  {func(m *MandateTerms) { m.ConsentText = strings.Repeat("é", 2001) }, "consent_text"},
		"max customer in runes": {func(m *MandateTerms) { m.CustomerReference = strings.Repeat("é", 121) }, "customer_reference"},
	}
	for name, c := range cases {
		m := validTerms(now)
		c.mut(&m)
		ps := ValidateMandate(m, now)
		if len(ps) != 1 || !fields(ps)[c.field] {
			t.Errorf("%s: got %+v, want exactly %s", name, ps, c.field)
		}
	}
	// Character (not byte) limits: 2000 two-byte characters are accepted.
	m := validTerms(now)
	m.ConsentText = strings.Repeat("é", 2000)
	if ps := ValidateMandate(m, now); len(ps) != 0 {
		t.Fatalf("2000-character consent rejected: %+v", ps)
	}
}

func TestConsentDigest(t *testing.T) {
	// sha256("abc")
	if got := ConsentDigest("abc"); got != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" {
		t.Fatalf("digest = %s", got)
	}
}

func TestCheckMandateCharge(t *testing.T) {
	pm := ids.NewPublic(ids.PaymentMethod)
	m := MandateCharge{Status: MandateActive, PaymentMethod: pm, Currency: "GBP", MaxAmount: 5000}
	if err := CheckMandateCharge(m, pm, "GBP", 5000); err != nil {
		t.Fatalf("charge at cap rejected: %v", err)
	}
	if err := CheckMandateCharge(m, pm, "GBP", 1); err != nil {
		t.Fatalf("small charge rejected: %v", err)
	}
	for name, c := range map[string]struct {
		m        MandateCharge
		token    string
		currency string
		amount   int64
		want     error
	}{
		"revoked":           {MandateCharge{Status: MandateRevoked, PaymentMethod: pm, Currency: "GBP", MaxAmount: 5000}, pm, "GBP", 100, ErrStateConflict},
		"over cap":          {m, pm, "GBP", 5001, ErrInvalid},
		"currency mismatch": {m, pm, "EUR", 100, ErrInvalid},
		"token mismatch":    {m, ids.NewPublic(ids.PaymentMethod), "GBP", 100, ErrInvalid},
		"single-use token":  {m, "tok_visa_1", "GBP", 100, ErrInvalid},
	} {
		if err := CheckMandateCharge(c.m, c.token, c.currency, c.amount); !errors.Is(err, c.want) {
			t.Errorf("%s: err = %v, want %v", name, err, c.want)
		}
	}
}

func TestRevokeMandate(t *testing.T) {
	if s, changed := RevokeMandate(MandateActive); s != MandateRevoked || !changed {
		t.Fatalf("active -> %s, %v", s, changed)
	}
	if s, changed := RevokeMandate(MandateRevoked); s != MandateRevoked || changed {
		t.Fatalf("revoked -> %s, %v (must be an idempotent no-op)", s, changed)
	}
}
