package domain

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

var (
	ErrInvalidTerminal = errors.New("eligibility: invalid terminal configuration")
	ErrLiveDisabled    = errors.New("eligibility: live processing is permanently disabled pending licensing and bank certifications")
	ErrNotPermitted    = errors.New("eligibility: payment parameters not permitted by terminal policy")
)

var (
	mccPattern         = regexp.MustCompile(`^[0-9]{4}$`)
	connectorIDPattern = regexp.MustCompile(`^[a-z0-9_-]{3,64}$`)
)

// SupportedCurrencies mirrors money.SpecVersion iso-2026-12-r1.
var SupportedCurrencies = []string{"EUR", "GBP", "INR", "USD"}

// SupportedMethods lists canonical sandbox/acquiring payment methods.
var SupportedMethods = []string{"card", "upi", "bank_transfer", "wallet", "apple_pay", "google_pay", "subscription"}

// TerminalConfig is the immutable/versioned policy state of one merchant terminal.
type TerminalConfig struct {
	PublicID                  string
	Environment               string // TEST | LIVE
	TenantID                  string
	MerchantID                string
	CellID                    string
	LegalEntityID             string
	DisplayLabel              string
	StatementDescriptor       string
	MCC                       string
	AllowedCurrencies         []string
	AllowedMethods            []string
	DefaultCaptureMethod      string // AUTOMATIC | MANUAL
	PreferredConnectorID      string
	FallbackConnectorIDs      []string
	MaxRetryAttempts          int
	ResolutionDeadlineSeconds int
	LiveEnabled               bool // Must always stay false until Phase 6 G7 sign-off
	PaymentsEnabled           bool
	Status                    string // ACTIVE | SUSPENDED | DRAFT
	PolicyVersion             string
}

// Validate checks terminal invariants and enforces liveEnabled=false.
func (c TerminalConfig) Validate() error {
	if c.LiveEnabled {
		return ErrLiveDisabled
	}
	if c.Environment != "TEST" && c.Environment != "LIVE" {
		return fmt.Errorf("%w: environment must be TEST or LIVE", ErrInvalidTerminal)
	}
	if c.Environment == "LIVE" && c.PaymentsEnabled {
		return ErrLiveDisabled
	}
	if l := len(strings.TrimSpace(c.DisplayLabel)); l < 2 || l > 120 {
		return fmt.Errorf("%w: display_label must be 2..120 chars", ErrInvalidTerminal)
	}
	if l := len(strings.TrimSpace(c.StatementDescriptor)); l < 2 || l > 32 {
		return fmt.Errorf("%w: statement_descriptor must be 2..32 chars", ErrInvalidTerminal)
	}
	if !mccPattern.MatchString(c.MCC) {
		return fmt.Errorf("%w: mcc must be 4 digits", ErrInvalidTerminal)
	}
	if len(c.AllowedCurrencies) == 0 {
		return fmt.Errorf("%w: at least one currency is required", ErrInvalidTerminal)
	}
	for _, cur := range c.AllowedCurrencies {
		if !slices.Contains(SupportedCurrencies, cur) {
			return fmt.Errorf("%w: unsupported currency %q", ErrInvalidTerminal, cur)
		}
	}
	if len(c.AllowedMethods) == 0 {
		return fmt.Errorf("%w: at least one payment method is required", ErrInvalidTerminal)
	}
	for _, m := range c.AllowedMethods {
		if !slices.Contains(SupportedMethods, m) {
			return fmt.Errorf("%w: unsupported method %q", ErrInvalidTerminal, m)
		}
	}
	if c.DefaultCaptureMethod != "AUTOMATIC" && c.DefaultCaptureMethod != "MANUAL" {
		return fmt.Errorf("%w: default_capture_method must be AUTOMATIC or MANUAL", ErrInvalidTerminal)
	}
	if !connectorIDPattern.MatchString(c.PreferredConnectorID) {
		return fmt.Errorf("%w: invalid preferred_connector_id %q", ErrInvalidTerminal, c.PreferredConnectorID)
	}
	for _, fb := range c.FallbackConnectorIDs {
		if !connectorIDPattern.MatchString(fb) || fb == c.PreferredConnectorID {
			return fmt.Errorf("%w: invalid fallback_connector_id %q", ErrInvalidTerminal, fb)
		}
	}
	if c.MaxRetryAttempts < 0 || c.MaxRetryAttempts > 5 {
		return fmt.Errorf("%w: max_retry_attempts must be 0..5", ErrInvalidTerminal)
	}
	if c.ResolutionDeadlineSeconds < 30 || c.ResolutionDeadlineSeconds > 86400 {
		return fmt.Errorf("%w: resolution_deadline_seconds must be 30..86400", ErrInvalidTerminal)
	}
	if c.Status != "ACTIVE" && c.Status != "SUSPENDED" && c.Status != "DRAFT" {
		return fmt.Errorf("%w: invalid status %q", ErrInvalidTerminal, c.Status)
	}
	return nil
}

// EvalInput carries one payment action for BC-02 policy evaluation.
type EvalInput struct {
	Environment           string
	Action                string
	Currency              string
	Method                string // optional on create/confirm if empty -> defaults to terminal card/first allowed
	AmountMinor           int64
	PreviousDeclinedRoute []string
}

// RouteChoice is one candidate acquiring connector ordered by priority.
type RouteChoice struct {
	ConnectorID string
	Priority    int
}

// Decision is BC-02's deterministic routing & eligibility outcome.
type Decision struct {
	Allowed                   bool
	PolicyVersion             string
	ReasonCode                string
	MaxRetryAttempts          int
	ResolutionDeadlineSeconds int
	Routes                    []RouteChoice
}

// Evaluate computes an audited routing & eligibility decision against terminal policy t.
func Evaluate(t TerminalConfig, in EvalInput) Decision {
	if in.Environment != "TEST" || t.Environment != "TEST" || t.LiveEnabled {
		return Decision{Allowed: false, PolicyVersion: t.PolicyVersion, ReasonCode: "LIVE_PAYMENTS_DISABLED"}
	}
	if t.Status != "ACTIVE" {
		return Decision{Allowed: false, PolicyVersion: t.PolicyVersion, ReasonCode: "TERMINAL_NOT_ACTIVE"}
	}
	if in.AmountMinor <= 0 {
		return Decision{Allowed: false, PolicyVersion: t.PolicyVersion, ReasonCode: "INVALID_AMOUNT"}
	}
	if !slices.Contains(t.AllowedCurrencies, in.Currency) {
		return Decision{Allowed: false, PolicyVersion: t.PolicyVersion, ReasonCode: "CURRENCY_NOT_ENABLED_ON_TERMINAL"}
	}
	if in.Method != "" && !slices.Contains(t.AllowedMethods, in.Method) {
		return Decision{Allowed: false, PolicyVersion: t.PolicyVersion, ReasonCode: "METHOD_NOT_ENABLED_ON_TERMINAL"}
	}

	candidates := make([]string, 0, 1+len(t.FallbackConnectorIDs))
	candidates = append(candidates, t.PreferredConnectorID)
	for _, fb := range t.FallbackConnectorIDs {
		if !slices.Contains(candidates, fb) {
			candidates = append(candidates, fb)
		}
	}
	routes := make([]RouteChoice, 0, len(candidates))
	priority := 1
	for _, cid := range candidates {
		if slices.Contains(in.PreviousDeclinedRoute, cid) {
			continue
		}
		routes = append(routes, RouteChoice{ConnectorID: cid, Priority: priority})
		priority++
	}
	if len(routes) == 0 {
		return Decision{
			Allowed:                   false,
			PolicyVersion:             t.PolicyVersion,
			ReasonCode:                "RETRY_BUDGET_EXHAUSTED",
			MaxRetryAttempts:          t.MaxRetryAttempts,
			ResolutionDeadlineSeconds: t.ResolutionDeadlineSeconds,
		}
	}
	return Decision{
		Allowed:                   true,
		PolicyVersion:             t.PolicyVersion,
		ReasonCode:                "ELIGIBLE",
		MaxRetryAttempts:          t.MaxRetryAttempts,
		ResolutionDeadlineSeconds: t.ResolutionDeadlineSeconds,
		Routes:                    routes,
	}
}
