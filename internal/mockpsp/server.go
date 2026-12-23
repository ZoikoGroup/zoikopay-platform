// Package mockpsp implements ZoikoPay's deterministic local sandbox processor
// against api/openapi/mockpsp.v1.yaml. Live monetary movement is disabled.
package mockpsp

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	stdhttp "net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/zoiko/zoikopay/internal/apigen/mockpspapi"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/idempotency"
	"github.com/zoiko/zoikopay/internal/platform/money"
)

var rawPANPattern = regexp.MustCompile(`\b(?:\d[ -]*?){12,19}\b`)

type storedOp struct {
	fp     string
	result mockpspapi.MockOperationResult
	target string // for refunds: parent charge reference
}

// Handler serves api/openapi/mockpsp.v1.yaml in memory with deterministic outcomes,
// idempotent replay/conflict enforcement, and optional HMAC-signed webhook callbacks.
type Handler struct {
	WebhookSecret   string
	WebhookCallback string
	HTTPClient      *stdhttp.Client
	Now             func() time.Time

	mu     sync.Mutex
	byKey  map[string]storedOp
	byIdem map[string]storedOp
}

var _ mockpspapi.ServerInterface = (*Handler)(nil)

// NewHandler constructs a sandbox-only MockPSP handler.
func NewHandler(webhookSecret string) *Handler {
	return &Handler{
		WebhookSecret: webhookSecret,
		HTTPClient:    &stdhttp.Client{Timeout: 5 * time.Second},
		Now:           time.Now,
		byKey:         make(map[string]storedOp),
		byIdem:        make(map[string]storedOp),
	}
}

// Routes returns the generated HTTP mux for mockpsp.v1.yaml plus deterministic
// sandbox resolution trigger endpoints for async webhook testing.
func (h *Handler) Routes() stdhttp.Handler {
	mux := stdhttp.NewServeMux()
	h.Mount(mux)
	return mux
}

// Mount attaches all mockpsp endpoints onto mux.
func (h *Handler) Mount(mux *stdhttp.ServeMux) {
	mockpspapi.HandlerWithOptions(h, mockpspapi.StdHTTPServerOptions{
		BaseRouter: mux,
		ErrorHandlerFunc: func(w stdhttp.ResponseWriter, r *stdhttp.Request, err error) {
			var missing *mockpspapi.RequiredHeaderError
			if errors.As(err, &missing) && strings.EqualFold(missing.ParamName, idempotency.Header) {
				apierror.Write(w, requestID(r), apierror.New(apierror.IdempotencyKeyRequired, idempotency.ErrKeyMissing.Error()))
				return
			}
			apierror.Write(w, requestID(r), apierror.Validation("A request parameter is not valid.",
				apierror.FieldError{Field: "parameters", Reason: err.Error()}))
		},
	})
	mux.HandleFunc("POST /v1/mock_operations/{provider_instruction_key}/resolve", h.handleResolveWebhook)
}

func requestID(r *stdhttp.Request) string {
	if id := r.Header.Get(apierror.RequestIDHeader); id != "" && len(id) <= 128 {
		return id
	}
	return "req_mockpsp"
}

func (h *Handler) now() time.Time {
	if h.Now != nil {
		return h.Now().UTC()
	}
	return time.Now().UTC()
}

func decodeStrict(w stdhttp.ResponseWriter, rid string, r *stdhttp.Request, dst any) bool {
	dec := json.NewDecoder(io.LimitReader(r.Body, 32<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		apierror.Write(w, rid, apierror.Validation("Invalid request JSON.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return false
	}
	if dec.More() {
		apierror.Write(w, rid, apierror.Validation("Trailing JSON data not permitted.", apierror.FieldError{Field: "body", Reason: "trailing data"}))
		return false
	}
	return true
}

// CreateMockCharge handles POST /v1/mock_charges.
func (h *Handler) CreateMockCharge(w stdhttp.ResponseWriter, r *stdhttp.Request, _ mockpspapi.CreateMockChargeParams) {
	rid := requestID(r)
	idemKey, err := idempotency.ParseHeader(r.Header.Values(idempotency.Header))
	if err != nil {
		apierror.Write(w, rid, apierror.New(apierror.IdempotencyKeyRequired, err.Error()))
		return
	}
	var req mockpspapi.MockChargeRequest
	if !decodeStrict(w, rid, r, &req) {
		return
	}
	if !req.Currency.Valid() || !req.CaptureMode.Valid() || strings.TrimSpace(req.TokenRef) == "" {
		apierror.Write(w, rid, apierror.Validation("currency, capture_mode, and token_ref are required."))
		return
	}
	if rawPANPattern.MatchString(req.TokenRef) {
		apierror.Write(w, rid, apierror.Validation("Real card PANs are forbidden in sandbox mode; send an opaque token_ref."))
		return
	}
	amt, err := money.ParseMinor(req.AmountMinor)
	if err != nil || amt <= 0 {
		apierror.Write(w, rid, apierror.Validation("amount_minor must be a positive integer string."))
		return
	}
	if err := (money.Money{Amount: amt, Currency: money.Currency(req.Currency)}).ValidateTransaction(); err != nil {
		apierror.Write(w, rid, apierror.Validation(err.Error()))
		return
	}
	if req.Scenario != nil && !req.Scenario.Valid() {
		apierror.Write(w, rid, apierror.Validation("Invalid scenario."))
		return
	}

	instrStr := req.ProviderInstructionKey.String()
	fp := fmt.Sprintf("charge:%s:%s:%s:%s:%s", instrStr, req.AmountMinor, req.Currency, req.CaptureMode, req.TokenRef)

	h.mu.Lock()
	defer h.mu.Unlock()
	if prev, ok := h.byIdem[string(idemKey)]; ok {
		if prev.fp != fp {
			apierror.Write(w, rid, apierror.New(apierror.IdempotencyFingerprintMismatch, "Idempotency-Key reused with different request parameters."))
			return
		}
		writeJSON(w, rid, stdhttp.StatusOK, prev.result)
		return
	}
	if prev, ok := h.byKey[instrStr]; ok {
		if prev.fp != fp {
			apierror.Write(w, rid, apierror.New(apierror.OperationStateConflict, "provider_instruction_key already recorded with different payload."))
			return
		}
		writeJSON(w, rid, stdhttp.StatusOK, prev.result)
		return
	}

	status := resolveChargeStatus(req)
	retryEligible := status == mockpspapi.DeclinedRetryable
	var actionRef *string
	if status == mockpspapi.ChallengeRequired {
		ref := "act_mpsp_" + strings.ReplaceAll(instrStr, "-", "")[:16]
		actionRef = &ref
	}
	res := mockpspapi.MockOperationResult{
		ProviderInstructionKey: req.ProviderInstructionKey,
		ProviderReference:      "mpsp_ch_" + strings.ReplaceAll(instrStr, "-", "")[:18],
		Status:                 status,
		AmountMinor:            req.AmountMinor,
		Currency:               req.Currency,
		RetryEligible:          &retryEligible,
		ActionRef:              actionRef,
		SandboxOnly:            true,
		Simulated:              true,
	}
	entry := storedOp{fp: fp, result: res}
	h.byIdem[string(idemKey)] = entry
	h.byKey[instrStr] = entry
	writeJSON(w, rid, stdhttp.StatusOK, res)
}

func resolveChargeStatus(req mockpspapi.MockChargeRequest) mockpspapi.SimulationScenario {
	if req.Scenario != nil {
		return *req.Scenario
	}
	tok := strings.ToLower(req.TokenRef)
	switch {
	case strings.Contains(tok, "declined_retryable"):
		return mockpspapi.DeclinedRetryable
	case strings.Contains(tok, "declined_final"):
		return mockpspapi.DeclinedFinal
	case strings.Contains(tok, "pending"):
		return mockpspapi.Pending
	case strings.Contains(tok, "unknown") || strings.Contains(tok, "timeout"):
		return mockpspapi.Unknown
	case strings.Contains(tok, "challenge"):
		return mockpspapi.ChallengeRequired
	case req.CaptureMode == mockpspapi.Manual:
		return mockpspapi.Authorized
	default:
		return mockpspapi.Succeeded
	}
}

// CreateMockRefund handles POST /v1/mock_refunds.
func (h *Handler) CreateMockRefund(w stdhttp.ResponseWriter, r *stdhttp.Request, _ mockpspapi.CreateMockRefundParams) {
	rid := requestID(r)
	idemKey, err := idempotency.ParseHeader(r.Header.Values(idempotency.Header))
	if err != nil {
		apierror.Write(w, rid, apierror.New(apierror.IdempotencyKeyRequired, err.Error()))
		return
	}
	var req mockpspapi.MockRefundRequest
	if !decodeStrict(w, rid, r, &req) {
		return
	}
	if !req.Currency.Valid() || strings.TrimSpace(req.TargetProviderReference) == "" {
		apierror.Write(w, rid, apierror.Validation("currency and target_provider_reference are required."))
		return
	}
	amt, err := money.ParseMinor(req.AmountMinor)
	if err != nil || amt <= 0 {
		apierror.Write(w, rid, apierror.Validation("amount_minor must be a positive integer string."))
		return
	}
	if req.Scenario != nil && !req.Scenario.Valid() {
		apierror.Write(w, rid, apierror.Validation("Invalid scenario."))
		return
	}

	instrStr := req.ProviderInstructionKey.String()
	fp := fmt.Sprintf("refund:%s:%s:%s:%s", instrStr, req.TargetProviderReference, req.AmountMinor, req.Currency)

	h.mu.Lock()
	defer h.mu.Unlock()
	if prev, ok := h.byIdem[string(idemKey)]; ok {
		if prev.fp != fp {
			apierror.Write(w, rid, apierror.New(apierror.IdempotencyFingerprintMismatch, "Idempotency-Key reused with different refund parameters."))
			return
		}
		writeJSON(w, rid, stdhttp.StatusOK, prev.result)
		return
	}
	if prev, ok := h.byKey[instrStr]; ok {
		if prev.fp != fp {
			apierror.Write(w, rid, apierror.New(apierror.OperationStateConflict, "provider_instruction_key already recorded."))
			return
		}
		writeJSON(w, rid, stdhttp.StatusOK, prev.result)
		return
	}

	status := mockpspapi.Succeeded
	if req.Scenario != nil {
		status = *req.Scenario
	}
	retryEligible := status == mockpspapi.DeclinedRetryable
	res := mockpspapi.MockOperationResult{
		ProviderInstructionKey: req.ProviderInstructionKey,
		ProviderReference:      "mpsp_re_" + strings.ReplaceAll(instrStr, "-", "")[:18],
		Status:                 status,
		AmountMinor:            req.AmountMinor,
		Currency:               req.Currency,
		RetryEligible:          &retryEligible,
		SandboxOnly:            true,
		Simulated:              true,
	}
	entry := storedOp{fp: fp, result: res, target: req.TargetProviderReference}
	h.byIdem[string(idemKey)] = entry
	h.byKey[instrStr] = entry
	writeJSON(w, rid, stdhttp.StatusOK, res)
}

// GetMockOperation handles GET /v1/mock_operations/{provider_instruction_key}.
func (h *Handler) GetMockOperation(w stdhttp.ResponseWriter, r *stdhttp.Request, providerInstructionKey openapi_types.UUID) {
	rid := requestID(r)
	instrStr := providerInstructionKey.String()

	h.mu.Lock()
	defer h.mu.Unlock()
	entry, ok := h.byKey[instrStr]
	if !ok {
		apierror.Write(w, rid, apierror.New(apierror.ResourceNotFound, "No mock operation found for provider_instruction_key."))
		return
	}
	// When an operation entered as pending or unknown, inquiry returns deterministic resolution.
	if entry.result.Status == mockpspapi.Pending || entry.result.Status == mockpspapi.Unknown {
		entry.result.Status = mockpspapi.Succeeded
		h.byKey[instrStr] = entry
	}
	writeJSON(w, rid, stdhttp.StatusOK, entry.result)
}

func (h *Handler) handleResolveWebhook(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	rid := requestID(r)
	instrKey := r.PathValue("provider_instruction_key")
	var body struct {
		OperationID   string                        `json:"operation_id"`
		OperationKind string                        `json:"operation_kind"`
		Status        mockpspapi.SimulationScenario `json:"status"`
		CallbackURL   string                        `json:"callback_url"`
	}
	if !decodeStrict(w, rid, r, &body) {
		return
	}
	if !body.Status.Valid() {
		apierror.Write(w, rid, apierror.Validation("invalid scenario status"))
		return
	}

	h.mu.Lock()
	entry, ok := h.byKey[instrKey]
	if !ok {
		h.mu.Unlock()
		apierror.Write(w, rid, apierror.New(apierror.ResourceNotFound, "Unknown mock operation."))
		return
	}
	entry.result.Status = body.Status
	h.byKey[instrKey] = entry
	h.mu.Unlock()

	targetURL := body.CallbackURL
	if targetURL == "" {
		targetURL = h.WebhookCallback
	}
	if targetURL != "" && h.WebhookSecret != "" {
		if err := h.emitWebhook(r.Context(), targetURL, body.OperationID, body.OperationKind, entry.result); err != nil {
			apierror.Write(w, rid, apierror.New(apierror.TemporarilyUnavailable, err.Error()))
			return
		}
	}
	writeJSON(w, rid, stdhttp.StatusOK, entry.result)
}

func (h *Handler) emitWebhook(ctx context.Context, callbackURL, opID, opKind string, res mockpspapi.MockOperationResult) error {
	payload, err := json.Marshal(map[string]any{
		"event_id":                 "evt_mpsp_" + strconv.FormatInt(h.now().UnixNano(), 10),
		"provider_instruction_key": res.ProviderInstructionKey.String(),
		"operation_id":             opID,
		"operation_kind":           opKind,
		"provider_reference":       res.ProviderReference,
		"status":                   string(res.Status),
		"amount_minor":             res.AmountMinor,
		"currency":                 string(res.Currency),
		"retry_eligible":           res.Status == mockpspapi.DeclinedRetryable,
	})
	if err != nil {
		return err
	}
	ts := strconv.FormatInt(h.now().Unix(), 10)
	mac := hmac.New(sha256.New, []byte(h.WebhookSecret))
	_, _ = mac.Write([]byte(ts))
	_, _ = mac.Write([]byte("."))
	_, _ = mac.Write(payload)
	sig := fmt.Sprintf("sha256=%x", mac.Sum(nil))

	req, err := stdhttp.NewRequestWithContext(ctx, stdhttp.MethodPost, callbackURL, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-MockPSP-Timestamp", ts)
	req.Header.Set("X-MockPSP-Signature", sig)
	resp, err := h.HTTPClient.Do(req)
	if err != nil {
		return fmt.Errorf("deliver mockpsp webhook: %w", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode >= 400 {
		return fmt.Errorf("mockpsp webhook rejected with status %d", resp.StatusCode)
	}
	return nil
}

func writeJSON(w stdhttp.ResponseWriter, rid string, status int, v any) {
	w.Header().Set(apierror.RequestIDHeader, rid)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
