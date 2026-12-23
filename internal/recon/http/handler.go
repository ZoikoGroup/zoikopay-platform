package http

import (
	"encoding/json"
	"errors"
	"io"
	stdhttp "net/http"
	"strings"

	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/recon/app"
	"github.com/zoiko/zoikopay/internal/recon/domain"
)

type Authenticator interface {
	Authenticate(r *stdhttp.Request) (app.Scope, error)
}

type ServiceAuth struct {
	Verifier *serviceauth.Verifier
}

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

type Handler struct {
	Svc  *app.Service
	Auth Authenticator
}

func (h *Handler) Mount(mux *stdhttp.ServeMux) {
	mux.HandleFunc(stdhttp.MethodPost+" /v1/recon/statements", h.handleImportStatement)
	mux.HandleFunc(stdhttp.MethodGet+" /v1/recon/exceptions", h.handleListExceptions)
	mux.HandleFunc(stdhttp.MethodPost+" /v1/recon/exceptions/{exception_id}/resolve", h.handleResolveException)
}

func (h *Handler) requestID(r *stdhttp.Request) string {
	if rid := strings.TrimSpace(r.Header.Get("X-Request-Id")); rid != "" {
		return rid
	}
	return "req_recon"
}

func (h *Handler) authenticate(w stdhttp.ResponseWriter, r *stdhttp.Request) (app.Scope, bool) {
	if h.Auth == nil {
		apierror.Write(w, h.requestID(r), apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
		return app.Scope{}, false
	}
	scope, err := h.Auth.Authenticate(r)
	if err != nil {
		if errors.Is(err, serviceauth.ErrForbidden) {
			apierror.Write(w, h.requestID(r), apierror.New(apierror.PermissionDenied, "Service workload is not permitted."))
			return app.Scope{}, false
		}
		apierror.Write(w, h.requestID(r), apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
		return app.Scope{}, false
	}
	return scope, true
}

func (h *Handler) handleImportStatement(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req struct {
		MerchantID          string              `json:"merchant_id"`
		SourceFormat        domain.SourceFormat `json:"source_format"`
		AcquirerName        string              `json:"acquirer_name"`
		StatementRef        string              `json:"statement_ref"`
		Currency            string              `json:"currency"`
		OpeningBalanceMinor int64               `json:"opening_balance_minor"`
		ClosingBalanceMinor int64               `json:"closing_balance_minor"`
		RawContent          string              `json:"raw_content"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 4<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Invalid statement body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	if req.MerchantID == "" {
		req.MerchantID = scope.MerchantID
	}
	stmt, exceptions, err := h.Svc.ImportAndReconcile(r.Context(), scope, app.ImportStatementInput{
		MerchantID:          req.MerchantID,
		SourceFormat:        req.SourceFormat,
		AcquirerName:        req.AcquirerName,
		StatementRef:        req.StatementRef,
		Currency:            req.Currency,
		OpeningBalanceMinor: req.OpeningBalanceMinor,
		ClosingBalanceMinor: req.ClosingBalanceMinor,
		RawContent:          req.RawContent,
	})
	if err != nil {
		if errors.Is(err, domain.ErrInvalidStatement) {
			apierror.Write(w, h.requestID(r), apierror.Validation(err.Error()))
			return
		}
		apierror.Write(w, h.requestID(r), apierror.New(apierror.InternalError, "Reconciliation import failed."))
		return
	}
	writeJSON(w, stdhttp.StatusCreated, map[string]any{"statement": stmt, "exceptions": exceptions})
}

func (h *Handler) handleListExceptions(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	merchantID := r.URL.Query().Get("merchant_id")
	if merchantID == "" {
		merchantID = scope.MerchantID
	}
	items, err := h.Svc.ListExceptions(r.Context(), scope, merchantID)
	if err != nil {
		apierror.Write(w, h.requestID(r), apierror.New(apierror.InternalError, "Failed to list exceptions."))
		return
	}
	writeJSON(w, stdhttp.StatusOK, map[string]any{"data": items})
}

func (h *Handler) handleResolveException(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req struct {
		PostAdjustment   bool   `json:"post_adjustment"`
		Note             string `json:"note"`
		EconomicEffectID string `json:"economic_effect_id"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		apierror.Write(w, h.requestID(r), apierror.Validation("Invalid JSON body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	if req.EconomicEffectID == "" {
		req.EconomicEffectID = ids.NewInternal()
	}
	exc, err := h.Svc.ResolveException(r.Context(), scope, r.PathValue("exception_id"), req.PostAdjustment, req.Note, req.EconomicEffectID)
	if err != nil {
		if errors.Is(err, app.ErrNotFound) {
			apierror.Write(w, h.requestID(r), apierror.New(apierror.ResourceNotFound, err.Error()))
			return
		}
		if errors.Is(err, app.ErrInvalidResolution) {
			apierror.Write(w, h.requestID(r), apierror.New(apierror.OperationStateConflict, err.Error()))
			return
		}
		apierror.Write(w, h.requestID(r), apierror.New(apierror.InternalError, "Exception resolution failed."))
		return
	}
	writeJSON(w, stdhttp.StatusOK, exc)
}

func writeJSON(w stdhttp.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
