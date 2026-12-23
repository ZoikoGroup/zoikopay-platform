package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

var (
	ErrInvalidInput       = errors.New("vault: invalid input")
	ErrRealPANInSandbox   = errors.New("vault: only approved synthetic test card numbers are permitted in TEST mode")
	ErrRawPANNotPermitted = errors.New("vault: raw card PAN must be submitted through Hosted Fields")
	ErrTokenNotFound      = errors.New("vault: token or payment method not found")
	ErrTokenExpired       = errors.New("vault: token or payment method expired")
	ErrTokenRevoked       = errors.New("vault: token or payment method revoked")
	ErrTokenConsumed      = errors.New("vault: single-use token already consumed")
	ErrScopeMismatch      = errors.New("vault: scope mismatch for token")
	ErrLiveBlocked        = errors.New("vault: live tokenization is locked disabled until PCI DSS & scheme certifications complete")
	ErrSessionInvalid     = errors.New("vault: tokenization session missing, expired, or origin mismatch")
	ErrWalletInvalid      = errors.New("vault: wallet payment token failed specification or signature check")
	ErrWalletCertBlocked  = errors.New("vault: production wallet decryption certificates are not enabled")
	ErrCryptoIntegrity    = errors.New("vault: cryptographic integrity or AAD verification failed")
)

type MethodType string

const (
	MethodCard         MethodType = "card"
	MethodApplePay     MethodType = "apple_pay"
	MethodGooglePay    MethodType = "google_pay"
	MethodUPI          MethodType = "upi"
	MethodBankTransfer MethodType = "bank_transfer"
	MethodWallet       MethodType = "wallet"
	MethodSubscription MethodType = "subscription"
)

func (m MethodType) Valid() bool {
	switch m {
	case MethodCard, MethodApplePay, MethodGooglePay, MethodUPI, MethodBankTransfer, MethodWallet, MethodSubscription:
		return true
	}
	return false
}

type UsageMode string

const (
	UsageSingleUse UsageMode = "SINGLE_USE"
	UsageReusable  UsageMode = "REUSABLE"
)

var (
	upiVPARegex   = regexp.MustCompile(`^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$`)
	digitsRegex   = regexp.MustCompile(`^\d{13,19}$`)
	cvcRegex      = regexp.MustCompile(`^\d{3,4}$`)
	bankRailRegex = regexp.MustCompile(`^(FPS|CHAPS|SEPA|ACH|FEDNOW|IMPS|NEFT)$`)
)

// CardInput holds transient Hosted Fields card details tokenized directly inside BC-06.
// CVC is validated strictly in memory and MUST NEVER be persisted or logged.
type CardInput struct {
	Number         string `json:"number"` // Synthetic test PAN in TEST mode
	ExpMonth       int    `json:"exp_month"`
	ExpYear        int    `json:"exp_year"`
	CVC            string `json:"-"` // Transient verification only; never persisted or marshaled
	CardholderName string `json:"cardholder_name,omitempty"`
	FundingHint    string `json:"funding_hint,omitempty"`
}

// UPIInput captures a UPI VPA or intent request for India INR rails.
type UPIInput struct {
	VPA  string `json:"vpa"`
	Flow string `json:"flow,omitempty"` // collect | intent
}

// BankTransferInput captures non-card domestic bank rail instruction details.
type BankTransferInput struct {
	Rail          string `json:"rail"` // FPS | CHAPS | SEPA | ACH | FEDNOW | IMPS | NEFT
	AccountHolder string `json:"account_holder"`
	RoutingCode   string `json:"routing_code,omitempty"`
	AccountNumber string `json:"account_number"` // Tokenized inside Vault; only last4 exposed in summary
}

// InstrumentSummary holds strictly non-sensitive masked display attributes safe for D1/D2.
type InstrumentSummary struct {
	MethodType    MethodType `json:"method_type"`
	Brand         string     `json:"brand,omitempty"`
	Last4         string     `json:"last4,omitempty"`
	ExpMonth      int        `json:"exp_month,omitempty"`
	ExpYear       int        `json:"exp_year,omitempty"`
	Funding       string     `json:"funding,omitempty"`
	MaskedHandle  string     `json:"masked_handle,omitempty"`
	BankRail      string     `json:"bank_rail,omitempty"`
	WalletNetwork string     `json:"wallet_network,omitempty"`
	// SandboxBehavior marks a documented TEST card whose simulated outcome is fixed (decline codes, 3-D Secure
	// challenge), so callers that never see the card number can honor it. Empty for every other card.
	SandboxBehavior string `json:"sandbox_behavior,omitempty"`
}

// sandboxTestCardBehaviors are the documented TEST cards with a fixed simulated outcome. Exact numbers only; the
// published checkout hint and the console's local sandbox vault use the same list.
var sandboxTestCardBehaviors = map[string]string{
	"4000000000000002": "decline",
	"4000000000009995": "insufficient_funds",
	"4000000000000069": "expired_card",
	"4000000000003220": "three_ds_challenge",
	"4000000000000341": "decline_recurring", // the customer's own payment succeeds; merchant-initiated renewals decline
}

// SealedPayload is the structured JSON encrypted inside vault.encrypted_instruments.
// Intentionally omits any CVV/CVC/security code field.
type SealedPayload struct {
	MethodType   MethodType `json:"method_type"`
	PrimaryValue string     `json:"primary_value,omitempty"` // PAN / VPA / AccountNo / WalletCryptogramRef
	HolderName   string     `json:"holder_name,omitempty"`
	RoutingCode  string     `json:"routing_code,omitempty"`
	ExpMonth     int        `json:"exp_month,omitempty"`
	ExpYear      int        `json:"exp_year,omitempty"`
	Brand        string     `json:"brand,omitempty"`
	WalletTxID   string     `json:"wallet_tx_id,omitempty"`
	// WalletPaymentData is the verified, still-encrypted wallet payload (Apple Pay paymentData) that
	// the payment processor decrypts; it never contains clear card data.
	WalletPaymentData json.RawMessage `json:"wallet_payment_data,omitempty"`
}

// ValidateExpiryUpdate checks a new expiry for a saved card: month 1..12, not before the current month, and at
// most 20 years ahead. It sees only the date; no card number is involved.
func ValidateExpiryUpdate(month, year int, now time.Time) error {
	now = now.UTC()
	if month < 1 || month > 12 {
		return fmt.Errorf("%w: exp_month must be 1 to 12", ErrInvalidInput)
	}
	if year < now.Year() || (year == now.Year() && month < int(now.Month())) {
		return fmt.Errorf("%w: expiry date is in the past", ErrInvalidInput)
	}
	if year > now.Year()+20 {
		return fmt.Errorf("%w: exp_year is more than 20 years ahead", ErrInvalidInput)
	}
	return nil
}

// ValidateCardInput enforces Luhn, expiry, transient CVC format, and TEST-mode synthetic PAN policy.
func ValidateCardInput(in CardInput, env string, now time.Time) (InstrumentSummary, SealedPayload, error) {
	if env != "TEST" {
		return InstrumentSummary{}, SealedPayload{}, ErrLiveBlocked
	}
	num := strings.ReplaceAll(strings.ReplaceAll(strings.TrimSpace(in.Number), " ", ""), "-", "")
	if !digitsRegex.MatchString(num) || !luhnValid(num) {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: card number failed format or Luhn check", ErrInvalidInput)
	}
	if !isApprovedSyntheticTestPAN(num) {
		return InstrumentSummary{}, SealedPayload{}, ErrRealPANInSandbox
	}
	if in.ExpMonth < 1 || in.ExpMonth > 12 || in.ExpYear < now.Year() || in.ExpYear > now.Year()+25 {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: invalid card expiry", ErrInvalidInput)
	}
	if in.ExpYear == now.Year() && in.ExpMonth < int(now.Month()) {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: card is expired", ErrInvalidInput)
	}
	if strings.TrimSpace(in.CVC) != "" && !cvcRegex.MatchString(strings.TrimSpace(in.CVC)) {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: invalid security code format", ErrInvalidInput)
	}
	brand := detectCardBrand(num)
	funding := strings.ToLower(strings.TrimSpace(in.FundingHint))
	if funding == "" {
		funding = "credit"
	}
	last4 := num[len(num)-4:]
	summary := InstrumentSummary{
		MethodType:      MethodCard,
		Brand:           brand,
		Last4:           last4,
		ExpMonth:        in.ExpMonth,
		ExpYear:         in.ExpYear,
		Funding:         funding,
		SandboxBehavior: sandboxTestCardBehaviors[num],
	}
	sealed := SealedPayload{
		MethodType:   MethodCard,
		PrimaryValue: num,
		HolderName:   strings.TrimSpace(in.CardholderName),
		ExpMonth:     in.ExpMonth,
		ExpYear:      in.ExpYear,
		Brand:        brand,
	}
	return summary, sealed, nil
}

// ValidateUPI validates a synthetic/sandbox UPI VPA and returns masked summary + vault payload.
func ValidateUPI(in UPIInput, env string) (InstrumentSummary, SealedPayload, error) {
	if env != "TEST" {
		return InstrumentSummary{}, SealedPayload{}, ErrLiveBlocked
	}
	vpa := strings.ToLower(strings.TrimSpace(in.VPA))
	if !upiVPARegex.MatchString(vpa) {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: invalid UPI VPA", ErrInvalidInput)
	}
	user, bank, _ := strings.Cut(vpa, "@")
	masked := user[:1] + "***@" + bank
	return InstrumentSummary{
			MethodType:   MethodUPI,
			Brand:        "UPI",
			MaskedHandle: masked,
		}, SealedPayload{
			MethodType:   MethodUPI,
			PrimaryValue: vpa,
			Brand:        "UPI",
		}, nil
}

// ValidateBankTransfer validates non-card domestic bank rail parameters.
func ValidateBankTransfer(in BankTransferInput, env string) (InstrumentSummary, SealedPayload, error) {
	if env != "TEST" {
		return InstrumentSummary{}, SealedPayload{}, ErrLiveBlocked
	}
	rail := strings.ToUpper(strings.TrimSpace(in.Rail))
	if !bankRailRegex.MatchString(rail) {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: unsupported bank rail %q", ErrInvalidInput, in.Rail)
	}
	acct := strings.ReplaceAll(strings.TrimSpace(in.AccountNumber), " ", "")
	if len(acct) < 6 || len(acct) > 34 {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: invalid bank account/IBAN length", ErrInvalidInput)
	}
	holder := strings.TrimSpace(in.AccountHolder)
	if len(holder) < 2 || len(holder) > 120 {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: account holder name required", ErrInvalidInput)
	}
	last4 := acct[len(acct)-4:]
	return InstrumentSummary{
			MethodType: MethodBankTransfer,
			Brand:      rail,
			BankRail:   rail,
			Last4:      last4,
		}, SealedPayload{
			MethodType:   MethodBankTransfer,
			PrimaryValue: acct,
			HolderName:   holder,
			RoutingCode:  strings.TrimSpace(in.RoutingCode),
			Brand:        rail,
		}, nil
}

func luhnValid(digits string) bool {
	sum := 0
	dbl := false
	for i := len(digits) - 1; i >= 0; i-- {
		d := int(digits[i] - '0')
		if dbl {
			d *= 2
			if d > 9 {
				d -= 9
			}
		}
		sum += d
		dbl = !dbl
	}
	return sum%10 == 0
}

func detectCardBrand(num string) string {
	switch {
	case strings.HasPrefix(num, "4"):
		return "visa"
	case strings.HasPrefix(num, "5"), strings.HasPrefix(num, "2221"):
		return "mastercard"
	case strings.HasPrefix(num, "34"), strings.HasPrefix(num, "37"):
		return "amex"
	case strings.HasPrefix(num, "60"), strings.HasPrefix(num, "65"):
		return "discover"
	case strings.HasPrefix(num, "35"):
		return "jcb"
	default:
		return "card"
	}
}

func isApprovedSyntheticTestPAN(num string) bool {
	prefixes := []string{
		"424242", "400005", "400000", "411111", "401288",
		"555555", "510510", "520082", "222300",
		"378282", "371449", "340000",
		"601111", "650000", "353011", "356600",
	}
	for _, p := range prefixes {
		if strings.HasPrefix(num, p) {
			return true
		}
	}
	return false
}
