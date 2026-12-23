package adapters

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/zoiko/zoikopay/internal/connector/domain"
)

type simEntry struct {
	ref      string
	kind     string
	amount   int64
	currency string
	outcome  string
	raw      string
}

// LocalBankSimulator provides deterministic local simulation for direct acquiring banks
// and domestic instant-payment switches without calling external banking networks.
type LocalBankSimulator struct {
	profile       domain.AcquirerProfile
	webhookSecret string
	mu            sync.Mutex
	ops           map[string]simEntry
	now           func() time.Time
}

// NewDirectBankSimulator returns a deterministic direct-acquirer bank simulator.
func NewDirectBankSimulator(webhookSecret string) *LocalBankSimulator {
	return &LocalBankSimulator{
		profile: domain.AcquirerProfile{
			ConnectorID:         "direct-bank-sim",
			DisplayName:         "Zoiko Direct Acquirer Simulator",
			RailType:            domain.RailDirectAcquirer,
			Environment:         "TEST",
			ProviderAccountID:   "acct_direct_bank_sbx_01",
			SupportedCurrencies: []string{"GBP", "EUR", "USD", "INR"},
			SupportedMethods:    []string{"card", "wallet", "google_pay"},
			LiveEnabled:         false,
		},
		webhookSecret: webhookSecret,
		ops:           make(map[string]simEntry),
		now:           time.Now,
	}
}

// NewDomesticRailSimulator returns a deterministic local UPI/domestic rail simulator.
func NewDomesticRailSimulator(webhookSecret string) *LocalBankSimulator {
	return &LocalBankSimulator{
		profile: domain.AcquirerProfile{
			ConnectorID:         "domestic-rail-sim",
			DisplayName:         "Zoiko Domestic Rail / UPI Simulator",
			RailType:            domain.RailUPISwitch,
			Environment:         "TEST",
			ProviderAccountID:   "acct_upi_switch_sbx_01",
			SupportedCurrencies: []string{"INR", "GBP", "EUR"},
			SupportedMethods:    []string{"upi", "bank_transfer"},
			LiveEnabled:         false,
		},
		webhookSecret: webhookSecret,
		ops:           make(map[string]simEntry),
		now:           time.Now,
	}
}

func (s *LocalBankSimulator) Profile() domain.AcquirerProfile { return s.profile }

func (s *LocalBankSimulator) Authorize(_ context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	if err := domain.AssertNoRawPAN(req.PaymentMethodTokenRef); err != nil {
		return domain.NormalizedResult{}, err
	}
	if req.Environment != "TEST" || s.profile.LiveEnabled {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	if existing, ok := s.ops[req.ProviderInstructionKey]; ok {
		return s.toResult(req.ProviderInstructionKey, existing), nil
	}

	tok := strings.ToLower(req.PaymentMethodTokenRef)
	outcome := domain.OutcomeExecutionSuccess
	raw := "APPROVED"
	if req.CaptureMethod == "MANUAL" {
		outcome = domain.OutcomeAuthorized
		raw = "AUTHORIZED"
	}
	switch {
	case strings.Contains(tok, "declined_retryable"):
		outcome, raw = domain.OutcomeDeclinedRetryable, "SOFT_DECLINE_RETRY"
	case strings.Contains(tok, "declined_final"):
		outcome, raw = domain.OutcomeDeclinedFinal, "DO_NOT_HONOR"
	case strings.Contains(tok, "timeout") || strings.Contains(tok, "unknown"):
		outcome, raw = domain.OutcomeUnknown, "GATEWAY_TIMEOUT"
	case strings.Contains(tok, "pending"):
		outcome, raw = domain.OutcomePending, "PENDING_CLEARING"
	case strings.Contains(tok, "challenge"):
		outcome, raw = domain.OutcomeChallenge, "3DS_CHALLENGE_REQUIRED"
	}

	entry := simEntry{
		ref:      fmt.Sprintf("%s_tx_%s", s.profile.ConnectorID, strings.ReplaceAll(req.ProviderInstructionKey, "-", "")[:16]),
		kind:     req.OperationKind,
		amount:   req.AmountMinor,
		currency: req.Currency,
		outcome:  outcome,
		raw:      raw,
	}
	s.ops[req.ProviderInstructionKey] = entry
	res := s.toResult(req.ProviderInstructionKey, entry)
	if outcome == domain.OutcomeChallenge {
		exp := s.now().UTC().Add(15 * time.Minute)
		res.ActionRef = "act_" + entry.ref
		res.ActionExpiresAt = &exp
	}
	return res, nil
}

func (s *LocalBankSimulator) Capture(_ context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	if req.Environment != "TEST" || s.profile.LiveEnabled {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.ops[req.ProviderInstructionKey]; ok {
		return s.toResult(req.ProviderInstructionKey, existing), nil
	}
	entry := simEntry{
		ref:      fmt.Sprintf("%s_cap_%s", s.profile.ConnectorID, strings.ReplaceAll(req.ProviderInstructionKey, "-", "")[:16]),
		kind:     req.OperationKind,
		amount:   req.AmountMinor,
		currency: req.Currency,
		outcome:  domain.OutcomeCaptureConfirmed,
		raw:      "CAPTURED",
	}
	s.ops[req.ProviderInstructionKey] = entry
	return s.toResult(req.ProviderInstructionKey, entry), nil
}

func (s *LocalBankSimulator) Void(_ context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	if req.Environment != "TEST" || s.profile.LiveEnabled {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	entry := simEntry{
		ref:      fmt.Sprintf("%s_void_%s", s.profile.ConnectorID, strings.ReplaceAll(req.ProviderInstructionKey, "-", "")[:16]),
		kind:     req.OperationKind,
		amount:   req.AmountMinor,
		currency: req.Currency,
		outcome:  domain.OutcomeVoidConfirmed,
		raw:      "VOIDED",
	}
	s.ops[req.ProviderInstructionKey] = entry
	return s.toResult(req.ProviderInstructionKey, entry), nil
}

func (s *LocalBankSimulator) Refund(_ context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	if req.Environment != "TEST" || s.profile.LiveEnabled {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.ops[req.ProviderInstructionKey]; ok {
		return s.toResult(req.ProviderInstructionKey, existing), nil
	}
	entry := simEntry{
		ref:      fmt.Sprintf("%s_ref_%s", s.profile.ConnectorID, strings.ReplaceAll(req.ProviderInstructionKey, "-", "")[:16]),
		kind:     req.OperationKind,
		amount:   req.AmountMinor,
		currency: req.Currency,
		outcome:  domain.OutcomeExecutionSuccess,
		raw:      "REFUND_SETTLED",
	}
	s.ops[req.ProviderInstructionKey] = entry
	return s.toResult(req.ProviderInstructionKey, entry), nil
}

func (s *LocalBankSimulator) Inquire(_ context.Context, req domain.InquiryRequest) (domain.NormalizedResult, error) {
	if req.Environment != "TEST" || s.profile.LiveEnabled {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.ops[req.ProviderInstructionKey]
	if !ok {
		return domain.NormalizedResult{
			ConnectorID:       s.profile.ConnectorID,
			ProviderAccountID: s.profile.ProviderAccountID,
			Outcome:           domain.OutcomeNoEffectProven,
			RawStatus:         "NOT_FOUND_NO_EFFECT",
			RetryEligible:     true,
			EvidenceDigest:    domain.DigestEvidence(s.profile.ConnectorID, req.ProviderInstructionKey, "NOT_FOUND"),
			ObservedAt:        s.now().UTC(),
		}, nil
	}
	// Deterministic recovery: transient PENDING/UNKNOWN resolves positively on inquiry.
	if entry.outcome == domain.OutcomeUnknown || entry.outcome == domain.OutcomePending {
		if req.OperationKind == "CAPTURE" {
			entry.outcome = domain.OutcomeCaptureConfirmed
			entry.raw = "RECOVERED_CAPTURED"
		} else {
			entry.outcome = domain.OutcomeExecutionSuccess
			entry.raw = "RECOVERED_SUCCEEDED"
		}
		s.ops[req.ProviderInstructionKey] = entry
	}
	return s.toResult(req.ProviderInstructionKey, entry), nil
}

func (s *LocalBankSimulator) VerifyWebhook(headers map[string][]string, rawBody []byte) (domain.WebhookObservation, error) {
	ts := domain.HeaderValue(headers, "X-Zoiko-Sim-Timestamp")
	sig := domain.HeaderValue(headers, "X-Zoiko-Sim-Signature")
	if err := domain.VerifyHMACSHA256(s.webhookSecret, ts, rawBody, sig); err != nil {
		return domain.WebhookObservation{}, err
	}
	var p struct {
		EventID                string `json:"event_id"`
		ProviderInstructionKey string `json:"provider_instruction_key"`
		OperationID            string `json:"operation_id"`
		ProviderReference      string `json:"provider_reference"`
		Outcome                string `json:"outcome"`
		RawStatus              string `json:"raw_status"`
		AmountMinor            int64  `json:"amount_minor"`
		Currency               string `json:"currency"`
		RetryEligible          bool   `json:"retry_eligible"`
	}
	if err := json.Unmarshal(rawBody, &p); err != nil {
		return domain.WebhookObservation{}, fmt.Errorf("decode simulator webhook: %w", err)
	}
	return domain.WebhookObservation{
		ProviderEventID:        p.EventID,
		ProviderInstructionKey: p.ProviderInstructionKey,
		OperationID:            p.OperationID,
		ProviderAccountID:      s.profile.ProviderAccountID,
		ProviderReference:      p.ProviderReference,
		Outcome:                p.Outcome,
		RawStatus:              p.RawStatus,
		AmountMinor:            p.AmountMinor,
		Currency:               p.Currency,
		RetryEligible:          p.RetryEligible,
		ObservedAt:             s.now().UTC(),
		PayloadSHA256:          domain.DigestEvidence(string(rawBody)),
	}, nil
}

func (s *LocalBankSimulator) toResult(instrKey string, entry simEntry) domain.NormalizedResult {
	return domain.NormalizedResult{
		ConnectorID:       s.profile.ConnectorID,
		ProviderAccountID: s.profile.ProviderAccountID,
		ProviderReference: entry.ref,
		Outcome:           entry.outcome,
		RawStatus:         entry.raw,
		AmountMinor:       entry.amount,
		Currency:          entry.currency,
		RetryEligible:     entry.outcome == domain.OutcomeDeclinedRetryable || entry.outcome == domain.OutcomeNoEffectProven,
		EvidenceDigest:    domain.DigestEvidence(s.profile.ConnectorID, instrKey, entry.ref, entry.raw),
		ObservedAt:        s.now().UTC(),
	}
}
