package http

import (
	"encoding/json"
	"errors"
	"io"
	stdhttp "net/http"
	"slices"
	"strings"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/vault/app"
	"github.com/zoiko/zoikopay/internal/vault/domain"
)

const maxVaultBody = 64 << 10

// Handler exposes strictly separated Public Hosted Fields intake routes (origin + tks_ pinned)
// and Internal mTLS service-to-service routes (tks_ creation, verify/consume, saved-method revoke, rotation).
type Handler struct {
	Svc      *app.Service
	Verifier *serviceauth.Verifier
	CellID   string
	LegalID  string
	// ProcessorSubjects are the SPIFFE IDs (bound to the mTLS client certificate) allowed to receive sealed
	// wallet payloads. Empty means no workload may: Apple Pay stays unprocessable (fail closed).
	ProcessorSubjects []string
}

func writeSecurityHeaders(w stdhttp.ResponseWriter, origin string) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if origin != "" {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Zoiko-Token-Nonce, X-Zoiko-Tenant-Id")
		w.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS")
		w.Header().Set("Vary", "Origin")
	}
}

// PublicRoutes serves browser Hosted Fields tokenization strictly validated by tks_ session + origin + nonce.
func (h *Handler) PublicRoutes() stdhttp.Handler {
	mux := stdhttp.NewServeMux()
	mux.HandleFunc("OPTIONS /v1/vault/tokens", func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		orig := strings.TrimSpace(r.Header.Get("Origin"))
		if orig == "" {
			w.WriteHeader(stdhttp.StatusNoContent)
			return
		}
		writeSecurityHeaders(w, orig)
		w.WriteHeader(stdhttp.StatusNoContent)
	})
	mux.HandleFunc("POST /v1/vault/tokens", h.handlePublicTokenize)
	return mux
}

// InternalRoutes serves D1/D2 mTLS-authenticated vault operations.
func (h *Handler) InternalRoutes() stdhttp.Handler {
	mux := stdhttp.NewServeMux()
	mux.HandleFunc("POST /v1/vault/token_sessions", h.withAuth(h.handleCreateSession))
	mux.HandleFunc("POST /v1/vault/tokens/verify", h.withAuth(h.handleVerifyToken))
	mux.HandleFunc("POST /v1/vault/tokens/instrument", h.withAuth(h.handleDescribeInstrument))
	mux.HandleFunc("GET /v1/vault/payment_methods", h.withAuth(h.handleListMethods))
	mux.HandleFunc("POST /v1/vault/payment_methods/{id}/revoke", h.withAuth(h.handleRevokeMethod))
	mux.HandleFunc("POST /v1/vault/payment_methods/{id}/update_expiry", h.withAuth(h.handleUpdateExpiry))
	mux.HandleFunc("POST /v1/vault/keys/rotate", h.withAuth(h.handleRotateDEKs))
	return mux
}

func (h *Handler) handlePublicTokenize(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	orig := strings.TrimSpace(r.Header.Get("Origin"))
	nonce := strings.TrimSpace(r.Header.Get("X-Zoiko-Token-Nonce"))
	tenantID := strings.TrimSpace(r.Header.Get("X-Zoiko-Tenant-Id"))
	rid := "req_vault"

	var body struct {
		TokenSessionID string            `json:"token_session_id"`
		TenantID       string            `json:"tenant_id,omitempty"`
		MethodType     domain.MethodType `json:"method_type"`
		Card           *struct {
			Number         string `json:"number"`
			ExpMonth       int    `json:"exp_month"`
			ExpYear        int    `json:"exp_year"`
			CVC            string `json:"cvc,omitempty"` // Transient validation only; dropped after domain check
			CardholderName string `json:"cardholder_name,omitempty"`
			FundingHint    string `json:"funding_hint,omitempty"`
		} `json:"card,omitempty"`
		UPI            *domain.UPIInput             `json:"upi,omitempty"`
		BankTransfer   *domain.BankTransferInput    `json:"bank_transfer,omitempty"`
		ApplePay       *domain.ApplePayPaymentToken `json:"apple_pay,omitempty"`
		GooglePay      *domain.GooglePayToken       `json:"google_pay,omitempty"`
		SaveForFuture  bool                         `json:"save_for_future,omitempty"`
		ConsentPurpose string                       `json:"consent_purpose,omitempty"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, maxVaultBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeSecurityHeaders(w, "")
		apierror.Write(w, rid, apierror.Validation("Malformed tokenization request.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	if tenantID == "" {
		tenantID = body.TenantID
	}
	if orig == "" || nonce == "" || tenantID == "" || body.TokenSessionID == "" {
		writeSecurityHeaders(w, "")
		apierror.Write(w, rid, apierror.New(apierror.PermissionDenied, "Origin, nonce, tenant, and token_session_id are required."))
		return
	}

	var cardIn *domain.CardInput
	if body.Card != nil {
		cardIn = &domain.CardInput{
			Number:         body.Card.Number,
			ExpMonth:       body.Card.ExpMonth,
			ExpYear:        body.Card.ExpYear,
			CVC:            body.Card.CVC,
			CardholderName: body.Card.CardholderName,
			FundingHint:    body.Card.FundingHint,
		}
	}

	t := db.Tenant{Environment: "TEST", CellID: h.cell(), LegalEntityID: h.legal(), TenantID: tenantID}
	out, err := h.Svc.TokenizeFromSession(r.Context(), t, app.TokenizeSessionRequest{
		TokenSessionID: body.TokenSessionID,
		RequestOrigin:  orig,
		CSRFNonce:      nonce,
		MethodType:     body.MethodType,
		Card:           cardIn,
		UPI:            body.UPI,
		BankTransfer:   body.BankTransfer,
		ApplePay:       body.ApplePay,
		GooglePay:      body.GooglePay,
		SaveForFuture:  body.SaveForFuture,
		ConsentPurpose: body.ConsentPurpose,
	})
	if err != nil {
		writeSecurityHeaders(w, orig)
		writeVaultErr(w, rid, err)
		return
	}
	writeSecurityHeaders(w, orig)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(stdhttp.StatusCreated)
	_ = json.NewEncoder(w).Encode(out)
}

func (h *Handler) withAuth(next func(stdhttp.ResponseWriter, *stdhttp.Request, serviceauth.Claims, string)) stdhttp.HandlerFunc {
	return func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		rid := r.Header.Get(apierror.RequestIDHeader)
		if rid == "" {
			rid = "req_vault_int"
		}
		if h.Verifier == nil {
			apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service verifier is required."))
			return
		}
		claims, err := h.Verifier.VerifyRequest(r)
		if err != nil {
			if errors.Is(err, serviceauth.ErrForbidden) {
				apierror.Write(w, rid, apierror.New(apierror.PermissionDenied, "Workload not authorized."))
				return
			}
			apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Invalid service authentication."))
			return
		}
		next(w, r, claims, rid)
	}
}

func (h *Handler) handleCreateSession(w stdhttp.ResponseWriter, r *stdhttp.Request, c serviceauth.Claims, rid string) {
	var body struct {
		CheckoutSessionID string              `json:"checkout_session_id"`
		AllowedOrigin     string              `json:"allowed_origin"`
		CustomerReference string              `json:"customer_reference,omitempty"`
		MethodTypes       []domain.MethodType `json:"method_types"`
		SingleUseOnly     bool                `json:"single_use_only"`
		TTLSeconds        int                 `json:"ttl_seconds,omitempty"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, maxVaultBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		apierror.Write(w, rid, apierror.Validation("Invalid token session payload.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	ttl := 15 * time.Minute
	if body.TTLSeconds > 0 {
		ttl = time.Duration(body.TTLSeconds) * time.Second
	}
	out, err := h.Svc.CreateTokenSession(r.Context(), app.CreateSessionInput{
		Tenant:            db.Tenant{Environment: c.Environment, CellID: c.CellID, LegalEntityID: c.LegalEntityID, TenantID: c.TenantID},
		MerchantID:        c.MerchantID,
		CheckoutSessionID: body.CheckoutSessionID,
		AllowedOrigin:     body.AllowedOrigin,
		CustomerReference: body.CustomerReference,
		MethodTypes:       body.MethodTypes,
		SingleUseOnly:     body.SingleUseOnly,
		TTL:               ttl,
	})
	if err != nil {
		writeVaultErr(w, rid, err)
		return
	}
	writeSecurityHeaders(w, "")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(stdhttp.StatusCreated)
	_ = json.NewEncoder(w).Encode(out)
}

func (h *Handler) handleVerifyToken(w stdhttp.ResponseWriter, r *stdhttp.Request, c serviceauth.Claims, rid string) {
	var body struct {
		TokenRef        string `json:"token_ref"`
		ConsumeIntentID string `json:"consume_intent_id,omitempty"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, maxVaultBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		apierror.Write(w, rid, apierror.Validation("Invalid verify request.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	out, err := h.Svc.VerifyAndConsume(r.Context(), app.VerifyRequest{
		Tenant:          db.Tenant{Environment: c.Environment, CellID: c.CellID, LegalEntityID: c.LegalEntityID, TenantID: c.TenantID},
		MerchantID:      c.MerchantID,
		TokenRef:        body.TokenRef,
		ConsumeIntentID: body.ConsumeIntentID,
		ActorID:         c.Subject,
	})
	if err != nil {
		writeVaultErr(w, rid, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}

func (h *Handler) handleDescribeInstrument(w stdhttp.ResponseWriter, r *stdhttp.Request, c serviceauth.Claims, rid string) {
	var body struct {
		TokenRef string `json:"token_ref"`
		IntentID string `json:"intent_id,omitempty"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, maxVaultBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil || strings.TrimSpace(body.TokenRef) == "" {
		apierror.Write(w, rid, apierror.Validation("Invalid instrument request."))
		return
	}
	out, err := h.Svc.DescribeInstrument(r.Context(), app.InstrumentRequest{
		Tenant:        db.Tenant{Environment: c.Environment, CellID: c.CellID, LegalEntityID: c.LegalEntityID, TenantID: c.TenantID},
		MerchantID:    c.MerchantID,
		TokenRef:      strings.TrimSpace(body.TokenRef),
		IntentID:      strings.TrimSpace(body.IntentID),
		ReleaseWallet: slices.Contains(h.ProcessorSubjects, c.Subject),
		ActorID:       c.Subject,
	})
	if errors.Is(err, app.ErrWalletReleaseDenied) {
		apierror.Write(w, rid, apierror.New(apierror.PermissionDenied, err.Error()))
		return
	}
	if err != nil {
		writeVaultErr(w, rid, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(out)
}

func (h *Handler) handleListMethods(w stdhttp.ResponseWriter, r *stdhttp.Request, c serviceauth.Claims, rid string) {
	cust := strings.TrimSpace(r.URL.Query().Get("customer_reference"))
	if cust == "" {
		apierror.Write(w, rid, apierror.Validation("customer_reference required."))
		return
	}
	list, err := h.Svc.ListCustomerPaymentMethods(r.Context(), db.Tenant{
		Environment: c.Environment, CellID: c.CellID, LegalEntityID: c.LegalEntityID, TenantID: c.TenantID,
	}, c.MerchantID, cust)
	if err != nil {
		writeVaultErr(w, rid, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"data": list})
}

func (h *Handler) handleRevokeMethod(w stdhttp.ResponseWriter, r *stdhttp.Request, c serviceauth.Claims, rid string) {
	id := r.PathValue("id")
	var body struct {
		Reason string `json:"reason"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, maxVaultBody)).Decode(&body)
	err := h.Svc.RevokePaymentMethod(r.Context(), db.Tenant{
		Environment: c.Environment, CellID: c.CellID, LegalEntityID: c.LegalEntityID, TenantID: c.TenantID,
	}, c.MerchantID, id, body.Reason, c.Subject)
	if err != nil {
		writeVaultErr(w, rid, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "status": "REVOKED"})
}

// handleUpdateExpiry changes only the expiry of a saved card. Strict body: a card number, CVC or any other
// field is refused.
func (h *Handler) handleUpdateExpiry(w stdhttp.ResponseWriter, r *stdhttp.Request, c serviceauth.Claims, rid string) {
	var body struct {
		CustomerReference string `json:"customer_reference"`
		ExpMonth          int    `json:"exp_month"`
		ExpYear           int    `json:"exp_year"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		apierror.Write(w, rid, apierror.Validation("Invalid expiry update: only customer_reference, exp_month and exp_year are accepted.",
			apierror.FieldError{Field: "body", Reason: "unknown or malformed field"}))
		return
	}
	out, err := h.Svc.UpdatePaymentMethodExpiry(r.Context(), app.UpdateExpiryRequest{
		Tenant:            db.Tenant{Environment: c.Environment, CellID: c.CellID, LegalEntityID: c.LegalEntityID, TenantID: c.TenantID},
		MerchantID:        c.MerchantID,
		PaymentMethodID:   r.PathValue("id"),
		CustomerReference: body.CustomerReference,
		ExpMonth:          body.ExpMonth,
		ExpYear:           body.ExpYear,
		ActorID:           c.Subject,
	})
	if err != nil {
		writeVaultErr(w, rid, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(out)
}

func (h *Handler) handleRotateDEKs(w stdhttp.ResponseWriter, r *stdhttp.Request, c serviceauth.Claims, rid string) {
	n, err := h.Svc.RotateTenantDEKs(r.Context(), db.Tenant{
		Environment: c.Environment, CellID: c.CellID, LegalEntityID: c.LegalEntityID, TenantID: c.TenantID,
	}, c.MerchantID, c.Subject)
	if err != nil {
		writeVaultErr(w, rid, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"rewrapped_count": n, "active_kek_id": h.Svc.Keys.ActiveKEKID()})
}

func (h *Handler) cell() string {
	if h.CellID != "" {
		return h.CellID
	}
	return "cell_uk_01"
}

func (h *Handler) legal() string {
	if h.LegalID != "" {
		return h.LegalID
	}
	return "le_uk"
}

func writeVaultErr(w stdhttp.ResponseWriter, rid string, err error) {
	switch {
	case errors.Is(err, domain.ErrTokenNotFound):
		apierror.Write(w, rid, apierror.New(apierror.ResourceNotFound, err.Error()))
	case errors.Is(err, domain.ErrLiveBlocked), errors.Is(err, domain.ErrWalletCertBlocked), errors.Is(err, domain.ErrScopeMismatch):
		apierror.Write(w, rid, apierror.New(apierror.PermissionDenied, err.Error()))
	case errors.Is(err, domain.ErrTokenRevoked), errors.Is(err, domain.ErrTokenExpired), errors.Is(err, domain.ErrTokenConsumed):
		apierror.Write(w, rid, apierror.New(apierror.OperationStateConflict, err.Error()))
	case errors.Is(err, domain.ErrSessionInvalid), errors.Is(err, domain.ErrRealPANInSandbox), errors.Is(err, domain.ErrInvalidInput), errors.Is(err, domain.ErrWalletInvalid):
		apierror.Write(w, rid, apierror.Validation(err.Error()))
	default:
		apierror.Write(w, rid, apierror.New(apierror.InternalError, "Vault operation failed."))
	}
}
