// Package http mounts BC-02 terminal configuration and routing endpoints on D2 execution.
package http

import (
	"encoding/json"
	"errors"
	"io"
	stdhttp "net/http"

	"github.com/zoiko/zoikopay/internal/eligibility"
	"github.com/zoiko/zoikopay/internal/eligibility/domain"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
)

// Handler serves BC-02 merchant terminal config and routing evaluation behind D1ToD2ServiceAuth.
type Handler struct {
	Svc      *eligibility.Service
	Verifier *serviceauth.Verifier
}

// Mount attaches terminal and routing routes to mux behind D1ToD2ServiceAuth.
func (h *Handler) Mount(mux *stdhttp.ServeMux) {
	mux.HandleFunc("GET /v1/terminals/current", h.handleGetTerminal)
	mux.HandleFunc("PUT /v1/terminals/current", h.handleUpsertTerminal)
	mux.HandleFunc("POST /v1/routing_decisions", h.handleRoutingDecision)
}

func (h *Handler) authenticate(w stdhttp.ResponseWriter, r *stdhttp.Request) (serviceauth.Claims, string, bool) {
	rid := r.Header.Get(apierror.RequestIDHeader)
	if rid == "" {
		rid = "req_elig"
	}
	if h.Verifier == nil {
		apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
		return serviceauth.Claims{}, rid, false
	}
	claims, err := h.Verifier.VerifyRequest(r)
	if err != nil {
		if errors.Is(err, serviceauth.ErrForbidden) {
			apierror.Write(w, rid, apierror.New(apierror.PermissionDenied, "Service scope is not permitted."))
			return serviceauth.Claims{}, rid, false
		}
		apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
		return serviceauth.Claims{}, rid, false
	}
	return claims, rid, true
}

func tenantOf(c serviceauth.Claims) db.Tenant {
	return db.Tenant{
		Environment:   c.Environment,
		CellID:        c.CellID,
		LegalEntityID: c.LegalEntityID,
		TenantID:      c.TenantID,
	}
}

type terminalView struct {
	ID                        string   `json:"id"`
	MerchantID                string   `json:"merchant_id"`
	Environment               string   `json:"environment"`
	DisplayLabel              string   `json:"display_label"`
	StatementDescriptor       string   `json:"statement_descriptor"`
	MCC                       string   `json:"mcc"`
	AllowedCurrencies         []string `json:"allowed_currencies"`
	AllowedMethods            []string `json:"allowed_methods"`
	DefaultCaptureMethod      string   `json:"default_capture_method"`
	PreferredConnectorID      string   `json:"preferred_connector_id"`
	FallbackConnectorIDs      []string `json:"fallback_connector_ids"`
	MaxRetryAttempts          int      `json:"max_retry_attempts"`
	ResolutionDeadlineSeconds int      `json:"resolution_deadline_seconds"`
	LiveEnabled               bool     `json:"live_enabled"`
	PaymentsEnabled           bool     `json:"payments_enabled"`
	Status                    string   `json:"status"`
	PolicyVersion             string   `json:"policy_version"`
}

func toView(t eligibility.TerminalConfig) terminalView {
	return terminalView{
		ID:                        t.PublicID,
		MerchantID:                t.MerchantID,
		Environment:               t.Environment,
		DisplayLabel:              t.DisplayLabel,
		StatementDescriptor:       t.StatementDescriptor,
		MCC:                       t.MCC,
		AllowedCurrencies:         t.AllowedCurrencies,
		AllowedMethods:            t.AllowedMethods,
		DefaultCaptureMethod:      t.DefaultCaptureMethod,
		PreferredConnectorID:      t.PreferredConnectorID,
		FallbackConnectorIDs:      t.FallbackConnectorIDs,
		MaxRetryAttempts:          t.MaxRetryAttempts,
		ResolutionDeadlineSeconds: t.ResolutionDeadlineSeconds,
		LiveEnabled:               false,
		PaymentsEnabled:           t.PaymentsEnabled,
		Status:                    t.Status,
		PolicyVersion:             t.PolicyVersion,
	}
}

func (h *Handler) handleGetTerminal(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	claims, rid, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	term, err := h.Svc.GetTerminal(r.Context(), tenantOf(claims), claims.MerchantID)
	if err != nil {
		if errors.Is(err, eligibility.ErrLiveDisabled) {
			apierror.Write(w, rid, apierror.New(apierror.PermissionDenied, err.Error()))
			return
		}
		apierror.Write(w, rid, apierror.New(apierror.InternalError, "Unable to load terminal configuration."))
		return
	}
	writeJSON(w, rid, stdhttp.StatusOK, toView(term))
}

func (h *Handler) handleUpsertTerminal(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	claims, rid, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var body struct {
		DisplayLabel              string   `json:"display_label"`
		StatementDescriptor       string   `json:"statement_descriptor"`
		MCC                       string   `json:"mcc"`
		AllowedCurrencies         []string `json:"allowed_currencies"`
		AllowedMethods            []string `json:"allowed_methods"`
		DefaultCaptureMethod      string   `json:"default_capture_method"`
		PreferredConnectorID      string   `json:"preferred_connector_id"`
		FallbackConnectorIDs      []string `json:"fallback_connector_ids"`
		MaxRetryAttempts          int      `json:"max_retry_attempts"`
		ResolutionDeadlineSeconds int      `json:"resolution_deadline_seconds"`
		LiveEnabled               bool     `json:"live_enabled"`
		PaymentsEnabled           bool     `json:"payments_enabled"`
		Status                    string   `json:"status"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		apierror.Write(w, rid, apierror.Validation("Invalid terminal configuration body.", apierror.FieldError{Field: "body", Reason: err.Error()}))
		return
	}
	if body.LiveEnabled {
		apierror.Write(w, rid, apierror.New(apierror.PermissionDenied, domain.ErrLiveDisabled.Error()))
		return
	}
	if body.ResolutionDeadlineSeconds == 0 {
		body.ResolutionDeadlineSeconds = 300
	}
	if body.Status == "" {
		body.Status = "ACTIVE"
	}
	saved, err := h.Svc.UpsertTerminal(r.Context(), tenantOf(claims), eligibility.TerminalConfig{
		Environment:               claims.Environment,
		TenantID:                  claims.TenantID,
		MerchantID:                claims.MerchantID,
		CellID:                    claims.CellID,
		LegalEntityID:             claims.LegalEntityID,
		DisplayLabel:              body.DisplayLabel,
		StatementDescriptor:       body.StatementDescriptor,
		MCC:                       body.MCC,
		AllowedCurrencies:         body.AllowedCurrencies,
		AllowedMethods:            body.AllowedMethods,
		DefaultCaptureMethod:      body.DefaultCaptureMethod,
		PreferredConnectorID:      body.PreferredConnectorID,
		FallbackConnectorIDs:      body.FallbackConnectorIDs,
		MaxRetryAttempts:          body.MaxRetryAttempts,
		ResolutionDeadlineSeconds: body.ResolutionDeadlineSeconds,
		LiveEnabled:               false,
		PaymentsEnabled:           body.PaymentsEnabled,
		Status:                    body.Status,
	})
	if err != nil {
		if errors.Is(err, eligibility.ErrInvalidTerminal) || errors.Is(err, eligibility.ErrLiveDisabled) {
			apierror.Write(w, rid, apierror.Validation(err.Error()))
			return
		}
		apierror.Write(w, rid, apierror.New(apierror.InternalError, "Unable to save terminal configuration."))
		return
	}
	writeJSON(w, rid, stdhttp.StatusOK, toView(saved))
}

func (h *Handler) handleRoutingDecision(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	claims, rid, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var body struct {
		Action                string   `json:"action"`
		Currency              string   `json:"currency"`
		Method                string   `json:"method"`
		AmountMinor           int64    `json:"amount_minor"`
		PreviousDeclinedRoute []string `json:"previous_declined_routes"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		apierror.Write(w, rid, apierror.Validation("Invalid routing evaluation body."))
		return
	}
	res, err := h.Svc.Evaluate(r.Context(), tenantOf(claims), claims.MerchantID, eligibility.EvalInput{
		Environment:           claims.Environment,
		Action:                body.Action,
		Currency:              body.Currency,
		Method:                body.Method,
		AmountMinor:           body.AmountMinor,
		PreviousDeclinedRoute: body.PreviousDeclinedRoute,
	})
	if err != nil {
		apierror.Write(w, rid, apierror.New(apierror.InternalError, "Unable to evaluate routing decision."))
		return
	}
	writeJSON(w, rid, stdhttp.StatusOK, res)
}

func writeJSON(w stdhttp.ResponseWriter, rid string, status int, v any) {
	w.Header().Set(apierror.RequestIDHeader, rid)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
