package adapters

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/zoiko/zoikopay/internal/connector/domain"
)

// MockPSPAdapter speaks api/openapi/mockpsp.v1.yaml over HTTP and verifies
// signed mockpsp webhook callbacks (SANDBOX / TEST only).
type MockPSPAdapter struct {
	baseURL       string
	webhookSecret string
	client        *http.Client
	profile       domain.AcquirerProfile
	now           func() time.Time
}

// NewMockPSPAdapter creates an HTTP adapter pointing at cmd/mockpsp (e.g. http://localhost:8090).
func NewMockPSPAdapter(baseURL, webhookSecret string, client *http.Client) *MockPSPAdapter {
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	return &MockPSPAdapter{
		baseURL:       strings.TrimRight(baseURL, "/"),
		webhookSecret: webhookSecret,
		client:        client,
		now:           time.Now,
		profile: domain.AcquirerProfile{
			ConnectorID:         "mockpsp-sandbox",
			DisplayName:         "Zoiko MockPSP Sandbox",
			RailType:            domain.RailSandboxMock,
			Environment:         "TEST",
			ProviderAccountID:   "acct_mockpsp_sbx_01",
			SupportedCurrencies: []string{"GBP", "USD", "EUR", "INR"},
			SupportedMethods:    []string{"card", "upi", "bank_transfer", "wallet", "google_pay", "subscription"},
			LiveEnabled:         false,
		},
	}
}

func (m *MockPSPAdapter) Profile() domain.AcquirerProfile { return m.profile }

type mockOpResp struct {
	ProviderInstructionKey string `json:"provider_instruction_key"`
	ProviderReference      string `json:"provider_reference"`
	Status                 string `json:"status"`
	AmountMinor            string `json:"amount_minor"`
	Currency               string `json:"currency"`
	RetryEligible          bool   `json:"retry_eligible"`
	ActionRef              string `json:"action_ref"`
	SandboxOnly            bool   `json:"sandbox_only"`
	Simulated              bool   `json:"simulated"`
}

// scenarioFromSandboxBehavior maps the vault's documented test-card behavior to a mock PSP scenario. Issuer
// declines are final. decline_recurring succeeds while the customer pays and declines merchant-initiated charges
// (a renewal that fails). A 3-D Secure test card is not challenged here: the checkout runs its simulated challenge
// before payment, and merchant-initiated (off-session) charges carry no 3-D Secure.
func scenarioFromSandboxBehavior(behavior string, merchantInitiated bool) string {
	switch behavior {
	case "decline", "insufficient_funds", "expired_card":
		return "declined_final"
	case "decline_recurring":
		if merchantInitiated {
			return "declined_final"
		}
		return ""
	default:
		return ""
	}
}

func scenarioFromToken(tok string) string {
	t := strings.ToLower(tok)
	switch {
	case strings.Contains(t, "declined_retryable"):
		return "declined_retryable"
	case strings.Contains(t, "declined_final"):
		return "declined_final"
	case strings.Contains(t, "pending"):
		return "pending"
	case strings.Contains(t, "unknown") || strings.Contains(t, "timeout"):
		return "unknown"
	case strings.Contains(t, "challenge"):
		return "challenge_required"
	default:
		return ""
	}
}

func (m *MockPSPAdapter) Authorize(ctx context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	if err := domain.AssertNoRawPAN(req.PaymentMethodTokenRef); err != nil {
		return domain.NormalizedResult{}, err
	}
	if req.Environment != "TEST" || m.profile.LiveEnabled {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	payload := map[string]any{
		"provider_instruction_key": req.ProviderInstructionKey,
		"amount_minor":             strconv.FormatInt(req.AmountMinor, 10),
		"currency":                 req.Currency,
		"capture_mode":             strings.ToLower(req.CaptureMethod),
		"token_ref":                req.PaymentMethodTokenRef,
	}
	if sc := scenarioFromToken(req.PaymentMethodTokenRef); sc != "" {
		payload["scenario"] = sc
	} else if sc := scenarioFromSandboxBehavior(req.SandboxBehavior, req.MerchantInitiated); sc != "" {
		payload["scenario"] = sc
	}
	return m.postOp(ctx, "/v1/mock_charges", req.OperationKind, req.ProviderInstructionKey, payload)
}

func (m *MockPSPAdapter) Capture(ctx context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	if req.Environment != "TEST" || m.profile.LiveEnabled {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	payload := map[string]any{
		"provider_instruction_key": req.ProviderInstructionKey,
		"amount_minor":             strconv.FormatInt(req.AmountMinor, 10),
		"currency":                 req.Currency,
		"capture_mode":             "automatic",
		"token_ref":                "tok_capture_" + req.OperationID,
		"scenario":                 "succeeded",
	}
	return m.postOp(ctx, "/v1/mock_charges", "CAPTURE", req.ProviderInstructionKey, payload)
}

func (m *MockPSPAdapter) Void(ctx context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	if req.Environment != "TEST" || m.profile.LiveEnabled {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	return domain.NormalizedResult{
		ConnectorID:       m.profile.ConnectorID,
		ProviderAccountID: m.profile.ProviderAccountID,
		ProviderReference: "mpsp_void_" + strings.ReplaceAll(req.ProviderInstructionKey, "-", "")[:16],
		Outcome:           domain.OutcomeVoidConfirmed,
		RawStatus:         "void_confirmed",
		AmountMinor:       req.AmountMinor,
		Currency:          req.Currency,
		EvidenceDigest:    domain.DigestEvidence(m.profile.ConnectorID, req.ProviderInstructionKey, "void_confirmed"),
		ObservedAt:        m.now().UTC(),
	}, nil
}

func (m *MockPSPAdapter) Refund(ctx context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	if req.Environment != "TEST" || m.profile.LiveEnabled {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	target := req.TargetProviderRef
	if target == "" {
		target = "mpsp_ref_" + req.OperationID
	}
	payload := map[string]any{
		"provider_instruction_key":  req.ProviderInstructionKey,
		"target_provider_reference": target,
		"amount_minor":              strconv.FormatInt(req.AmountMinor, 10),
		"currency":                  req.Currency,
	}
	if sc := scenarioFromToken(req.PaymentMethodTokenRef); sc != "" {
		payload["scenario"] = sc
	}
	return m.postOp(ctx, "/v1/mock_refunds", "REFUND", req.ProviderInstructionKey, payload)
}

func (m *MockPSPAdapter) Inquire(ctx context.Context, req domain.InquiryRequest) (domain.NormalizedResult, error) {
	if req.Environment != "TEST" || m.profile.LiveEnabled {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, m.baseURL+"/v1/mock_operations/"+req.ProviderInstructionKey, nil)
	if err != nil {
		return domain.NormalizedResult{}, err
	}
	resp, err := m.client.Do(httpReq)
	if err != nil {
		return domain.NormalizedResult{}, fmt.Errorf("mockpsp inquiry: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode == http.StatusNotFound {
		return domain.NormalizedResult{
			ConnectorID:       m.profile.ConnectorID,
			ProviderAccountID: m.profile.ProviderAccountID,
			Outcome:           domain.OutcomeNoEffectProven,
			RawStatus:         "not_found",
			RetryEligible:     true,
			EvidenceDigest:    domain.DigestEvidence(m.profile.ConnectorID, req.ProviderInstructionKey, "404"),
			ObservedAt:        m.now().UTC(),
		}, nil
	}
	if resp.StatusCode >= 400 {
		return domain.NormalizedResult{}, fmt.Errorf("mockpsp inquiry status %d", resp.StatusCode)
	}
	return m.parseResp(req.OperationKind, req.ProviderInstructionKey, raw)
}

func (m *MockPSPAdapter) postOp(ctx context.Context, path, opKind, instrKey string, payload map[string]any) (domain.NormalizedResult, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return domain.NormalizedResult{}, err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, m.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return domain.NormalizedResult{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Idempotency-Key", `"`+instrKey+`"`)
	resp, err := m.client.Do(httpReq)
	if err != nil {
		return domain.NormalizedResult{}, fmt.Errorf("mockpsp post %s: %w", path, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode >= 500 {
		return domain.NormalizedResult{
			ConnectorID:       m.profile.ConnectorID,
			ProviderAccountID: m.profile.ProviderAccountID,
			Outcome:           domain.OutcomeUnknown,
			RawStatus:         fmt.Sprintf("http_%d", resp.StatusCode),
			EvidenceDigest:    domain.DigestEvidence(m.profile.ConnectorID, instrKey, string(raw)),
			ObservedAt:        m.now().UTC(),
		}, nil
	}
	if resp.StatusCode >= 400 {
		return domain.NormalizedResult{}, fmt.Errorf("mockpsp rejected (%d): %s", resp.StatusCode, string(raw))
	}
	return m.parseResp(opKind, instrKey, raw)
}

func (m *MockPSPAdapter) parseResp(opKind, instrKey string, raw []byte) (domain.NormalizedResult, error) {
	var r mockOpResp
	if err := json.Unmarshal(raw, &r); err != nil {
		return domain.NormalizedResult{}, fmt.Errorf("decode mockpsp response: %w", err)
	}
	amt, err := strconv.ParseInt(r.AmountMinor, 10, 64)
	if err != nil {
		return domain.NormalizedResult{}, fmt.Errorf("invalid mockpsp amount %q: %w", r.AmountMinor, err)
	}
	norm := mapMockPSPOutcome(opKind, r.Status)
	res := domain.NormalizedResult{
		ConnectorID:       m.profile.ConnectorID,
		ProviderAccountID: m.profile.ProviderAccountID,
		ProviderReference: r.ProviderReference,
		Outcome:           norm,
		RawStatus:         r.Status,
		AmountMinor:       amt,
		Currency:          r.Currency,
		RetryEligible:     r.RetryEligible,
		ActionRef:         r.ActionRef,
		EvidenceDigest:    domain.DigestEvidence(string(raw)),
		ObservedAt:        m.now().UTC(),
	}
	if r.ActionRef != "" {
		exp := m.now().UTC().Add(15 * time.Minute)
		res.ActionExpiresAt = &exp
	}
	return res, nil
}

func mapMockPSPOutcome(opKind, status string) string {
	switch strings.ToLower(status) {
	case "succeeded":
		if strings.EqualFold(opKind, "CAPTURE") {
			return domain.OutcomeCaptureConfirmed
		}
		return domain.OutcomeExecutionSuccess
	case "authorized":
		return domain.OutcomeAuthorized
	case "challenge_required":
		return domain.OutcomeChallenge
	case "declined_retryable":
		return domain.OutcomeDeclinedRetryable
	case "declined_final":
		return domain.OutcomeDeclinedFinal
	case "pending":
		return domain.OutcomePending
	case "unknown":
		if strings.EqualFold(opKind, "CAPTURE") {
			return domain.OutcomeCaptureUnknown
		}
		return domain.OutcomeUnknown
	default:
		return domain.OutcomeUnknown
	}
}

func (m *MockPSPAdapter) VerifyWebhook(headers map[string][]string, rawBody []byte) (domain.WebhookObservation, error) {
	ts := domain.HeaderValue(headers, "X-MockPSP-Timestamp")
	sig := domain.HeaderValue(headers, "X-MockPSP-Signature")
	if err := domain.VerifyHMACSHA256(m.webhookSecret, ts, rawBody, sig); err != nil {
		return domain.WebhookObservation{}, err
	}
	var p struct {
		EventID                string `json:"event_id"`
		ProviderInstructionKey string `json:"provider_instruction_key"`
		OperationID            string `json:"operation_id"`
		OperationKind          string `json:"operation_kind"`
		ProviderReference      string `json:"provider_reference"`
		Status                 string `json:"status"`
		AmountMinor            string `json:"amount_minor"`
		Currency               string `json:"currency"`
		RetryEligible          bool   `json:"retry_eligible"`
	}
	if err := json.Unmarshal(rawBody, &p); err != nil {
		return domain.WebhookObservation{}, fmt.Errorf("decode mockpsp webhook: %w", err)
	}
	amt, err := strconv.ParseInt(p.AmountMinor, 10, 64)
	if err != nil {
		return domain.WebhookObservation{}, fmt.Errorf("mockpsp webhook amount: %w", err)
	}
	return domain.WebhookObservation{
		ProviderEventID:        p.EventID,
		ProviderInstructionKey: p.ProviderInstructionKey,
		OperationID:            p.OperationID,
		ProviderAccountID:      m.profile.ProviderAccountID,
		ProviderReference:      p.ProviderReference,
		Outcome:                mapMockPSPOutcome(p.OperationKind, p.Status),
		RawStatus:              p.Status,
		AmountMinor:            amt,
		Currency:               p.Currency,
		RetryEligible:          p.RetryEligible,
		ObservedAt:             m.now().UTC(),
		PayloadSHA256:          domain.DigestEvidence(string(rawBody)),
	}, nil
}
