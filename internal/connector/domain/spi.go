package domain

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

var (
	ErrUnknownConnector  = errors.New("connector: unknown or disabled connector")
	ErrLiveBlocked       = errors.New("connector: live payment networks are locked disabled")
	ErrInvalidWebhookSig = errors.New("connector: webhook signature verification failed")
	ErrRawPANRejected    = errors.New("connector: raw card numbers are forbidden; pass opaque vault token references")
	// ErrNoRouteForMethod means no registered connector can process the payment method. Simulators never
	// claim Apple Pay, so an Apple Pay attempt without a real TEST processor is refused, never simulated.
	ErrNoRouteForMethod = errors.New("connector: no connector supports this payment method")
	// ErrPayloadUnavailable means the vault did not release the sealed wallet payload; nothing was sent.
	ErrPayloadUnavailable = errors.New("connector: sealed wallet payload unavailable")
	// ErrIgnoredWebhook marks a verified webhook that carries no payment outcome (e.g. a report); it is
	// acknowledged and not applied.
	ErrIgnoredWebhook = errors.New("connector: webhook verified but carries no payment outcome")
)

// MethodApplePay is the canonical Apple Pay method name in AcquirerProfile.SupportedMethods.
const MethodApplePay = "apple_pay"

var rawPANPattern = regexp.MustCompile(`\b(?:\d[ -]*?){12,19}\b`)

// RailType matches connector.v1.yaml RailType.
type RailType string

const (
	RailDirectAcquirer RailType = "direct_acquirer"
	RailCardScheme     RailType = "card_scheme"
	RailUPISwitch      RailType = "upi_switch"
	RailDomesticBank   RailType = "domestic_bank"
	RailSandboxMock    RailType = "sandbox_mock"
)

// Canonical normalized outcomes (PI-INV-21 / com.zoiko.pay.provider.outcome.observed.v1).
const (
	OutcomeChallenge         = "PROVIDER_CHALLENGE"
	OutcomeCustomerComplete  = "CUSTOMER_ACTION_COMPLETE"
	OutcomeCustomerExpired   = "CUSTOMER_ACTION_EXPIRED"
	OutcomeAuthorized        = "PROVIDER_AUTHORIZED"
	OutcomeExecutionSuccess  = "PROVIDER_EXECUTION_SUCCESS"
	OutcomeDeclinedRetryable = "PROVIDER_DECLINED_RETRYABLE"
	OutcomeDeclinedFinal     = "PROVIDER_DECLINED_FINAL"
	OutcomePending           = "PROVIDER_PENDING"
	OutcomeUnknown           = "PROVIDER_OUTCOME_UNKNOWN"
	OutcomeNoEffectProven    = "PROVIDER_NO_EFFECT_PROVEN"
	OutcomeCaptureConfirmed  = "CAPTURE_CONFIRMED_FINAL"
	OutcomeCaptureNoEffect   = "CAPTURE_FAILED_NO_EFFECT"
	OutcomeCaptureUnknown    = "CAPTURE_UNKNOWN"
	OutcomeVoidConfirmed     = "VOID_CONFIRMED"
)

// AcquirerProfile describes one registered acquiring or payment-rail connector.
type AcquirerProfile struct {
	ConnectorID         string
	DisplayName         string
	RailType            RailType
	Environment         string // TEST only until Phase 6 G7
	ProviderAccountID   string
	SupportedCurrencies []string
	SupportedMethods    []string
	LiveEnabled         bool // Locked false
}

// AttemptRequest carries immutable instruction identity and vault token ref to an adapter.
type AttemptRequest struct {
	OperationID            string
	OperationKind          string // CONFIRM | CAPTURE | VOID | REFUND
	ProviderInstructionKey string
	TargetProviderRef      string
	AmountMinor            int64
	Currency               string
	CaptureMethod          string // AUTOMATIC | MANUAL
	PaymentMethodTokenRef  string
	Environment            string

	// Scope and intent of the operation, for adapters that fetch sealed material from the vault.
	PaymentIntentID string
	TenantID        string
	CellID          string
	LegalEntityID   string
	MerchantID      string
	// MethodType is the vault's method type for PaymentMethodTokenRef, when resolved.
	MethodType string
	// WalletPaymentData is the verified, still-encrypted wallet payload (Apple Pay paymentData) the vault
	// released for this intent. Held in memory only: never persisted, logged or put in events.
	WalletPaymentData []byte `json:"-"`
	// SandboxBehavior is the vault's documented TEST-card behavior for the token (empty for other cards). Only
	// simulator connectors read it; it is never sent to a real processor.
	SandboxBehavior string `json:"-"`
	// MerchantInitiated is true for a charge under a mandate (customer not present).
	MerchantInitiated bool `json:"-"`
}

// WebhookScope is the tenant a connector's webhooks belong to. Providers do not send Zoiko tenant
// identifiers, so a connector bound to one TEST provider account reports its tenant here.
type WebhookScope struct {
	Environment   string
	CellID        string
	LegalEntityID string
	TenantID      string
}

// WebhookAcknowledger is implemented by adapters whose provider expects a specific reply body.
type WebhookAcknowledger interface {
	WebhookAck() []byte
}

// WebhookScopeBinder is implemented by adapters whose webhooks carry no trustworthy tenant headers.
type WebhookScopeBinder interface {
	WebhookScope() WebhookScope
}

// InquiryRequest asks an adapter for authoritative state under original provider_instruction_key.
type InquiryRequest struct {
	OperationID            string
	OperationKind          string
	ProviderInstructionKey string
	Environment            string
}

// NormalizedResult is an adapter's provider-agnostic outcome.
type NormalizedResult struct {
	ConnectorID       string
	ProviderAccountID string
	ProviderReference string
	Outcome           string
	RawStatus         string
	AmountMinor       int64
	Currency          string
	RetryEligible     bool
	ActionRef         string
	ActionExpiresAt   *time.Time
	EvidenceDigest    string
	ObservedAt        time.Time
}

// WebhookObservation is the verified normalized payload from an incoming provider callback.
type WebhookObservation struct {
	ProviderEventID        string
	ProviderInstructionKey string
	OperationID            string
	ProviderAccountID      string
	ProviderReference      string
	Outcome                string
	RawStatus              string
	AmountMinor            int64
	Currency               string
	RetryEligible          bool
	ObservedAt             time.Time
	PayloadSHA256          string
}

// AcquirerAdapter is Zoiko Pay's extensible SPI for direct acquiring banks, card
// schemes, UPI switches, domestic bank rails, and deterministic sandbox simulators.
type AcquirerAdapter interface {
	Profile() AcquirerProfile
	Authorize(ctx context.Context, req AttemptRequest) (NormalizedResult, error)
	Capture(ctx context.Context, req AttemptRequest) (NormalizedResult, error)
	Void(ctx context.Context, req AttemptRequest) (NormalizedResult, error)
	Refund(ctx context.Context, req AttemptRequest) (NormalizedResult, error)
	Inquire(ctx context.Context, req InquiryRequest) (NormalizedResult, error)
	VerifyWebhook(headers map[string][]string, rawBody []byte) (WebhookObservation, error)
}

// HeaderValue reads a case-insensitive single header value from headers.
func HeaderValue(headers map[string][]string, key string) string {
	if vals, ok := headers[key]; ok && len(vals) > 0 {
		return vals[0]
	}
	for k, vals := range headers {
		if strings.EqualFold(k, key) && len(vals) > 0 {
			return vals[0]
		}
	}
	return ""
}

// AssertNoRawPAN ensures raw card numbers never cross the BC-04 connector boundary.
func AssertNoRawPAN(tokenRef string) error {
	if rawPANPattern.MatchString(strings.TrimSpace(tokenRef)) {
		return ErrRawPANRejected
	}
	return nil
}

// DigestEvidence computes deterministic SHA-256 hex evidence digest for non-empty payloads.
func DigestEvidence(parts ...string) string {
	h := sha256.New()
	for _, p := range parts {
		_, _ = h.Write([]byte(p))
		_, _ = h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// VerifyHMACSHA256 checks standard timestamp.body HMAC-SHA256 webhook signatures in constant time.
func VerifyHMACSHA256(secret string, timestamp string, rawBody []byte, headerSig string) error {
	if secret == "" || headerSig == "" {
		return ErrInvalidWebhookSig
	}
	sigHex := strings.TrimPrefix(strings.TrimSpace(headerSig), "sha256=")
	got, err := hex.DecodeString(sigHex)
	if err != nil || len(got) != sha256.Size {
		return ErrInvalidWebhookSig
	}
	mac := hmac.New(sha256.New, []byte(secret))
	if timestamp != "" {
		_, _ = mac.Write([]byte(timestamp))
		_, _ = mac.Write([]byte("."))
	}
	_, _ = mac.Write(rawBody)
	expected := mac.Sum(nil)
	if !hmac.Equal(got, expected) {
		return ErrInvalidWebhookSig
	}
	return nil
}

// SignHMACSHA256 creates a deterministic sha256=<hex> webhook signature.
func SignHMACSHA256(secret, timestamp string, rawBody []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	if timestamp != "" {
		_, _ = mac.Write([]byte(timestamp))
		_, _ = mac.Write([]byte("."))
	}
	_, _ = mac.Write(rawBody)
	return fmt.Sprintf("sha256=%x", mac.Sum(nil))
}
