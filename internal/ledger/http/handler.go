package http

import (
	"encoding/json"
	"errors"
	"io"
	stdhttp "net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/zoiko/zoikopay/internal/apigen/financeapi"
	"github.com/zoiko/zoikopay/internal/ledger/app"
	"github.com/zoiko/zoikopay/internal/ledger/domain"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/idempotency"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
)

type Authenticator interface {
	Authenticate(r *stdhttp.Request) (app.Scope, error)
}

// ServiceAuth enforces D1/D2 -> D3 mTLS + short-lived Ed25519 workload assertions.
type ServiceAuth struct {
	Verifier *serviceauth.Verifier
}

var _ Authenticator = (*ServiceAuth)(nil)

func (a *ServiceAuth) Authenticate(r *stdhttp.Request) (app.Scope, error) {
	if a == nil || a.Verifier == nil {
		return app.Scope{}, serviceauth.ErrUnauthenticated
	}
	claims, err := a.Verifier.VerifyRequest(r)
	if err != nil {
		return app.Scope{}, err
	}
	return app.Scope{
		Environment:   claims.Environment,
		CellID:        claims.CellID,
		LegalEntityID: claims.LegalEntityID,
		TenantID:      claims.TenantID,
		MerchantID:    claims.MerchantID,
		PrincipalID:   claims.PrincipalID,
		RequestID:     claims.RequestID,
		CorrelationID: claims.CorrelationID,
	}, nil
}

func WrapAuthMiddleware(a Authenticator, ridFn func(*stdhttp.Request) string, next stdhttp.Handler) stdhttp.Handler {
	return stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		rid := "req_d3"
		if ridFn != nil {
			rid = ridFn(r)
		} else if hdr := strings.TrimSpace(r.Header.Get("X-Request-Id")); hdr != "" {
			rid = hdr
		}
		if a == nil {
			apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
			return
		}
		if _, err := a.Authenticate(r); err != nil {
			if errors.Is(err, serviceauth.ErrForbidden) {
				apierror.Write(w, rid, apierror.New(apierror.PermissionDenied, "Service workload is not permitted for this scope."))
				return
			}
			apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
			return
		}
		next.ServeHTTP(w, r)
	})
}

type Handler struct {
	Svc  *app.Service
	Auth Authenticator
}

var _ financeapi.ServerInterface = (*Handler)(nil)

func (h *Handler) requestID(r *stdhttp.Request) string {
	if rid := strings.TrimSpace(r.Header.Get("X-Request-Id")); rid != "" {
		return rid
	}
	return "req_finance"
}

func (h *Handler) authenticate(w stdhttp.ResponseWriter, r *stdhttp.Request) (app.Scope, bool) {
	if h.Auth == nil {
		apierror.Write(w, h.requestID(r), apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
		return app.Scope{}, false
	}
	scope, err := h.Auth.Authenticate(r)
	if err != nil {
		if errors.Is(err, serviceauth.ErrForbidden) {
			apierror.Write(w, h.requestID(r), apierror.New(apierror.PermissionDenied, "Service workload is not permitted for this scope."))
			return app.Scope{}, false
		}
		apierror.Write(w, h.requestID(r), apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
		return app.Scope{}, false
	}
	return scope, true
}

func (h *Handler) Routes() stdhttp.Handler {
	mux := stdhttp.NewServeMux()
	h.Mount(mux)
	return mux
}

// Mount attaches OpenAPI finance endpoints and extended ledger/payout/dispute routes onto mux.
func (h *Handler) Mount(mux *stdhttp.ServeMux) {
	financeapi.HandlerWithOptions(h, financeapi.StdHTTPServerOptions{
		BaseRouter: mux,
		ErrorHandlerFunc: func(w stdhttp.ResponseWriter, r *stdhttp.Request, err error) {
			var missing *financeapi.RequiredHeaderError
			if errors.As(err, &missing) && strings.EqualFold(missing.ParamName, idempotency.Header) {
				apierror.Write(w, h.requestID(r), apierror.New(apierror.IdempotencyKeyRequired, idempotency.ErrKeyMissing.Error()))
				return
			}
			apierror.Write(w, h.requestID(r), apierror.Validation("Invalid request parameter.",
				apierror.FieldError{Field: "parameters", Reason: err.Error()}))
		},
	})

	mux.HandleFunc(stdhttp.MethodPost+" /v1/ledger_journals/{journal_id}/reverse", h.handleReverseJournal)
	mux.HandleFunc(stdhttp.MethodGet+" /v1/ledger/balances", h.handleGetBalances)
	mux.HandleFunc(stdhttp.MethodPost+" /v1/ledger/payment_events", h.handlePaymentEvent)
	mux.HandleFunc(stdhttp.MethodPost+" /v1/ledger/beneficiaries", h.handleCreateBeneficiary)
	mux.HandleFunc(stdhttp.MethodGet+" /v1/ledger/beneficiaries", h.handleListBeneficiaries)
	mux.HandleFunc(stdhttp.MethodPost+" /v1/ledger/beneficiaries/{beneficiary_id}/verify", h.handleVerifyBeneficiary)
	mux.HandleFunc(stdhttp.MethodPost+" /v1/ledger/settlement_batches", h.handleCreateSettlementBatch)
	mux.HandleFunc(stdhttp.MethodPost+" /v1/ledger/payouts", h.handleRequestPayout)
	mux.HandleFunc(stdhttp.MethodGet+" /v1/ledger/payouts", h.handleListPayouts)
	mux.HandleFunc(stdhttp.MethodPost+" /v1/ledger/payouts/{payout_id}/decide", h.handleDecidePayout)
	mux.HandleFunc(stdhttp.MethodPost+" /v1/ledger/disputes", h.handleOpenDispute)
	mux.HandleFunc(stdhttp.MethodPost+" /v1/ledger/disputes/{dispute_id}/resolve", h.handleResolveDispute)
}

func (h *Handler) PostLedgerJournal(w stdhttp.ResponseWriter, r *stdhttp.Request, _ financeapi.PostLedgerJournalParams) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req financeapi.PostLedgerJournalRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Malformed JSON body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	lines := make([]domain.Line, 0, len(req.Lines))
	for i, l := range req.Lines {
		amt, err := strconv.ParseInt(l.AmountMinor, 10, 64)
		if err != nil {
			apierror.Write(w, h.requestID(r), apierror.Validation("Invalid amount_minor.", apierror.FieldError{Field: "lines", Reason: err.Error()}))
			return
		}
		cat, okCat := domain.CategoryFromAccountCode(l.AccountCode)
		if !okCat {
			apierror.Write(w, h.requestID(r), apierror.Validation("Unrecognized account_code.", apierror.FieldError{Field: "lines[" + strconv.Itoa(i) + "].account_code", Reason: "must match a chart-of-accounts prefix"}))
			return
		}
		merchantID := scope.MerchantID
		if l.MerchantId != nil && *l.MerchantId != "" {
			merchantID = *l.MerchantId
		}
		lines = append(lines, domain.Line{
			AccountCode:     l.AccountCode,
			AccountCategory: cat,
			Direction:       domain.Direction(l.Direction),
			AmountMinor:     amt,
			Currency:        domain.Currency(l.Currency),
			MerchantID:      merchantID,
		})
	}
	in := app.PostJournalInput{
		EconomicEffectID:    req.EconomicEffectId.String(),
		SourceEventType:     req.SourceEventType,
		RoundingPolicyID:    domain.RoundingPolicyID(req.RoundingPolicyId),
		CurrencySpecVersion: req.CurrencySpecVersion,
		Lines:               lines,
	}
	if req.PaymentIntentId != nil {
		in.PaymentIntentID = *req.PaymentIntentId
	}
	if req.RefundId != nil {
		in.RefundID = *req.RefundId
	}
	j, err := h.Svc.PostJournal(r.Context(), scope, in)
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	resp := toOpenAPIJournal(j)
	status := stdhttp.StatusCreated
	if j.IdempotentReplay {
		status = stdhttp.StatusOK
	}
	writeJSON(w, status, resp)
}

func (h *Handler) GetLedgerJournal(w stdhttp.ResponseWriter, r *stdhttp.Request, journalId uuid.UUID) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	j, err := h.Svc.GetJournal(r.Context(), scope, journalId.String())
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, toOpenAPIJournal(j))
}

func (h *Handler) ListRoundingPolicies(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	if _, ok := h.authenticate(w, r); !ok {
		return
	}
	list, err := h.Svc.ListRoundingPolicies(r.Context())
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	data := make([]financeapi.RoundingPolicy, 0, len(list))
	for _, p := range list {
		data = append(data, financeapi.RoundingPolicy{
			Id:     p.ID,
			Mode:   financeapi.RoundingMode(p.Mode),
			Status: financeapi.RoundingPolicyStatus(p.Status),
		})
	}
	writeJSON(w, stdhttp.StatusOK, financeapi.RoundingPolicyList{Data: data})
}

func (h *Handler) handleReverseJournal(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req struct {
		EconomicEffectID string `json:"economic_effect_id"`
		Reason           string `json:"reason"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Invalid reversal request.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	if req.EconomicEffectID == "" {
		req.EconomicEffectID = ids.NewInternal()
	}
	j, err := h.Svc.ReverseJournal(r.Context(), scope, r.PathValue("journal_id"), req.EconomicEffectID, req.Reason)
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusCreated, j)
}

func (h *Handler) handleGetBalances(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	merchantID := r.URL.Query().Get("merchant_id")
	if merchantID == "" {
		merchantID = scope.MerchantID
	}
	currency := domain.Currency(r.URL.Query().Get("currency"))
	if currency == "" {
		currency = domain.GBP
	}
	if !currency.Valid() {
		apierror.Write(w, h.requestID(r), apierror.Validation("Unsupported currency.", apierror.FieldError{Field: "currency", Reason: "must be EUR, GBP, INR or USD"}))
		return
	}
	sum, err := h.Svc.GetMerchantBalances(r.Context(), scope, merchantID, currency)
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, sum)
}

func (h *Handler) handleCreateBeneficiary(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req struct {
		MerchantID    string          `json:"merchant_id"`
		Rail          string          `json:"rail"`
		Currency      domain.Currency `json:"currency"`
		BankName      string          `json:"bank_name"`
		AccountHolder string          `json:"account_holder"`
		AccountNumber string          `json:"account_number"`
		RoutingCode   string          `json:"routing_code"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Invalid JSON body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	if req.MerchantID == "" {
		req.MerchantID = scope.MerchantID
	}
	ben, err := h.Svc.CreateBeneficiary(r.Context(), scope, app.CreateBeneficiaryInput{
		MerchantID:    req.MerchantID,
		Rail:          req.Rail,
		Currency:      req.Currency,
		BankName:      req.BankName,
		AccountHolder: req.AccountHolder,
		AccountNumber: req.AccountNumber,
		RoutingCode:   req.RoutingCode,
	})
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusCreated, ben)
}

func (h *Handler) handleListBeneficiaries(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	merchantID := r.URL.Query().Get("merchant_id")
	if merchantID == "" {
		merchantID = scope.MerchantID
	}
	items, err := h.Svc.ListBeneficiaries(r.Context(), scope, merchantID)
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, map[string]any{"data": items})
}

func (h *Handler) handleVerifyBeneficiary(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req struct {
		Approve bool   `json:"approve"`
		Note    string `json:"note"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Invalid JSON body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	ben, err := h.Svc.VerifyBeneficiary(r.Context(), scope, r.PathValue("beneficiary_id"), req.Approve, req.Note)
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, ben)
}

func (h *Handler) handleCreateSettlementBatch(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req struct {
		MerchantID       string          `json:"merchant_id"`
		Currency         domain.Currency `json:"currency"`
		PeriodStart      time.Time       `json:"period_start"`
		PeriodEnd        time.Time       `json:"period_end"`
		EconomicEffectID string          `json:"economic_effect_id"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Invalid JSON body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	if req.MerchantID == "" {
		req.MerchantID = scope.MerchantID
	}
	if req.EconomicEffectID == "" {
		req.EconomicEffectID = ids.NewInternal()
	}
	batch, err := h.Svc.CalculateSettlementBatch(r.Context(), scope, app.CreateSettlementInput{
		MerchantID:       req.MerchantID,
		Currency:         req.Currency,
		PeriodStart:      req.PeriodStart,
		PeriodEnd:        req.PeriodEnd,
		EconomicEffectID: req.EconomicEffectID,
	})
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusCreated, batch)
}

func (h *Handler) handleRequestPayout(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req struct {
		MerchantID        string          `json:"merchant_id"`
		BeneficiaryID     string          `json:"beneficiary_id"`
		SettlementBatchID string          `json:"settlement_batch_id"`
		Currency          domain.Currency `json:"currency"`
		AmountMinor       int64           `json:"amount_minor"`
		EconomicEffectID  string          `json:"economic_effect_id"`
		ScheduledFor      time.Time       `json:"scheduled_for"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Invalid JSON body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	if req.MerchantID == "" {
		req.MerchantID = scope.MerchantID
	}
	if req.EconomicEffectID == "" {
		req.EconomicEffectID = ids.NewInternal()
	}
	po, err := h.Svc.RequestPayout(r.Context(), scope, app.RequestPayoutInput{
		MerchantID:        req.MerchantID,
		BeneficiaryID:     req.BeneficiaryID,
		SettlementBatchID: req.SettlementBatchID,
		Currency:          req.Currency,
		AmountMinor:       req.AmountMinor,
		EconomicEffectID:  req.EconomicEffectID,
		ScheduledFor:      req.ScheduledFor,
	})
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusCreated, po)
}

func (h *Handler) handleListPayouts(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	merchantID := r.URL.Query().Get("merchant_id")
	if merchantID == "" {
		merchantID = scope.MerchantID
	}
	items, err := h.Svc.ListPayouts(r.Context(), scope, merchantID)
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, map[string]any{"data": items})
}

func (h *Handler) handleDecidePayout(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req struct {
		Approve bool   `json:"approve"`
		Reason  string `json:"reason"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Invalid JSON body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	po, err := h.Svc.DecidePayout(r.Context(), scope, r.PathValue("payout_id"), req.Approve, req.Reason)
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, po)
}

func (h *Handler) handleOpenDispute(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req struct {
		MerchantID       string          `json:"merchant_id"`
		PaymentIntentID  string          `json:"payment_intent_id"`
		Currency         domain.Currency `json:"currency"`
		AmountMinor      int64           `json:"amount_minor"`
		FeeMinor         int64           `json:"fee_minor"`
		ReasonCode       string          `json:"reason_code"`
		EconomicEffectID string          `json:"economic_effect_id"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Invalid JSON body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	if req.MerchantID == "" {
		req.MerchantID = scope.MerchantID
	}
	if req.EconomicEffectID == "" {
		req.EconomicEffectID = ids.NewInternal()
	}
	dsp, err := h.Svc.OpenDispute(r.Context(), scope, app.OpenDisputeInput{
		MerchantID:       req.MerchantID,
		PaymentIntentID:  req.PaymentIntentID,
		Currency:         req.Currency,
		AmountMinor:      req.AmountMinor,
		FeeMinor:         req.FeeMinor,
		ReasonCode:       req.ReasonCode,
		EconomicEffectID: req.EconomicEffectID,
	})
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusCreated, dsp)
}

func (h *Handler) handleResolveDispute(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req struct {
		Outcome          string `json:"outcome"`
		EvidenceSummary  string `json:"evidence_summary"`
		EconomicEffectID string `json:"economic_effect_id"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Invalid JSON body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	if req.EconomicEffectID == "" {
		req.EconomicEffectID = ids.NewInternal()
	}
	dsp, err := h.Svc.ResolveDispute(r.Context(), scope, r.PathValue("dispute_id"), req.Outcome, req.EvidenceSummary, req.EconomicEffectID)
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, dsp)
}

func (h *Handler) writeErr(w stdhttp.ResponseWriter, r *stdhttp.Request, err error) {
	rid := h.requestID(r)
	switch {
	case errors.Is(err, app.ErrNotFound):
		apierror.Write(w, rid, apierror.New(apierror.ResourceNotFound, err.Error()))
	case errors.Is(err, app.ErrIdempotencyConflict):
		apierror.Write(w, rid, apierror.New(apierror.IdempotencyFingerprintMismatch, err.Error()))
	case errors.Is(err, app.ErrAlreadyReversed), errors.Is(err, app.ErrInvalidTransition):
		apierror.Write(w, rid, apierror.New(apierror.OperationStateConflict, err.Error()))
	case errors.Is(err, domain.ErrMakerCheckerViolation):
		apierror.Write(w, rid, apierror.New(apierror.SoDConflict, err.Error()))
	case errors.Is(err, domain.ErrUnverifiedBeneficiary), errors.Is(err, domain.ErrLivePayoutBlocked):
		apierror.Write(w, rid, apierror.New(apierror.CapabilityNotAvailable, err.Error()))
	case errors.Is(err, domain.ErrUnbalancedJournal), errors.Is(err, domain.ErrInvalidJournal),
		errors.Is(err, domain.ErrUnsupportedCurr), errors.Is(err, domain.ErrUnsupportedRounding),
		errors.Is(err, app.ErrInsufficientBalance):
		apierror.Write(w, rid, apierror.Validation(err.Error()))
	default:
		apierror.Write(w, rid, apierror.New(apierror.InternalError, "Ledger processing failed."))
	}
}

func toOpenAPIJournal(j app.Journal) financeapi.LedgerJournal {
	jid, _ := uuid.Parse(j.JournalID)
	eid, _ := uuid.Parse(j.EconomicEffectID)
	lines := make([]financeapi.JournalLine, 0, len(j.Lines))
	for _, l := range j.Lines {
		mid := l.MerchantID
		lines = append(lines, financeapi.JournalLine{
			AccountCode: l.AccountCode,
			Direction:   financeapi.LedgerDirection(l.Direction),
			AmountMinor: strconv.FormatInt(l.AmountMinor, 10),
			Currency:    financeapi.Currency(l.Currency),
			MerchantId:  &mid,
		})
	}
	return financeapi.LedgerJournal{
		JournalId:        jid,
		EconomicEffectId: eid,
		RoundingPolicyId: financeapi.LedgerJournalRoundingPolicyId(j.RoundingPolicyID),
		Lines:            lines,
		PostedAt:         j.PostedAt,
	}
}

func decodeJSON(body io.Reader, dst any) error {
	dec := json.NewDecoder(io.LimitReader(body, 1<<20))
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

func writeJSON(w stdhttp.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
