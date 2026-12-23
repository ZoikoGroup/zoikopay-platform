// Package http exposes BC-04 connector health, internal CloudEvents dispatch,
// and signed incoming provider webhook endpoints.
package http

import (
	"encoding/json"
	"errors"
	"io"
	stdhttp "net/http"

	"github.com/zoiko/zoikopay/internal/connector"
	"github.com/zoiko/zoikopay/internal/connector/domain"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
)

// Handler serves BC-04 connector endpoints on cmd/execution.
type Handler struct {
	Dispatcher *connector.Dispatcher
	Verifier   *serviceauth.Verifier
	DefaultEnv string
}

// Mount registers connector endpoints on mux.
func (h *Handler) Mount(mux *stdhttp.ServeMux) {
	mux.HandleFunc("GET /v1/connectors/health", h.handleHealth)
	mux.HandleFunc("POST /v1/internal/connector/events", h.handleInternalEvent)
	mux.HandleFunc("POST /v1/connector/webhooks/{connector_id}", h.handleWebhook)
}

func (h *Handler) handleHealth(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	rid := r.Header.Get(apierror.RequestIDHeader)
	if rid == "" {
		rid = "req_conn"
	}
	if h.Verifier == nil {
		apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
		return
	}
	if _, err := h.Verifier.VerifyRequest(r); err != nil {
		if errors.Is(err, serviceauth.ErrForbidden) {
			apierror.Write(w, rid, apierror.New(apierror.PermissionDenied, "Forbidden."))
			return
		}
		apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
		return
	}
	writeJSON(w, rid, stdhttp.StatusOK, map[string]any{"connectors": h.Dispatcher.Health()})
}

func (h *Handler) handleInternalEvent(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	rid := r.Header.Get(apierror.RequestIDHeader)
	if rid == "" {
		rid = "req_conn_evt"
	}
	if h.Verifier == nil {
		apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
		return
	}
	claims, err := h.Verifier.VerifyRequest(r)
	if err != nil {
		apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 64<<10))
	if err != nil {
		apierror.Write(w, rid, apierror.Validation("Could not read event payload."))
		return
	}
	var ev outbox.Event
	if err := json.Unmarshal(raw, &ev); err != nil || ev.Validate() != nil {
		apierror.Write(w, rid, apierror.Validation("Malformed CloudEvent envelope."))
		return
	}
	switch ev.Type {
	case "com.zoiko.pay.payment.attempt.requested.v1":
		var payload struct {
			PaymentIntentID        string `json:"payment_intent_id"`
			OperationID            string `json:"operation_id"`
			OperationKind          string `json:"operation_kind"`
			AttemptID              string `json:"attempt_id"`
			ProviderInstructionKey string `json:"provider_instruction_key"`
			Amount                 string `json:"amount_minor"`
			Currency               string `json:"currency"`
			CaptureMethod          string `json:"capture_method"`
			PaymentMethodTokenRef  string `json:"payment_method_token_ref"`
			Environment            string `json:"environment"`
		}
		if err := json.Unmarshal(ev.Data, &payload); err != nil {
			apierror.Write(w, rid, apierror.Validation("Malformed attempt.requested payload."))
			return
		}
		amt, err := parseInt64(payload.Amount)
		if err != nil {
			apierror.Write(w, rid, apierror.Validation("Invalid amount_minor."))
			return
		}
		res, err := h.Dispatcher.DispatchAttempt(r.Context(), connector.DispatchInput{
			Tenant: db.Tenant{
				Environment:   payload.Environment,
				CellID:        ev.CellID,
				LegalEntityID: ev.LegalEntityID,
				TenantID:      ev.TenantID,
			},
			MerchantID:             claims.MerchantID,
			PaymentIntentID:        payload.PaymentIntentID,
			OperationID:            payload.OperationID,
			OperationKind:          payload.OperationKind,
			AttemptID:              payload.AttemptID,
			ProviderInstructionKey: payload.ProviderInstructionKey,
			AmountMinor:            amt,
			Currency:               payload.Currency,
			CaptureMethod:          payload.CaptureMethod,
			PaymentMethodTokenRef:  payload.PaymentMethodTokenRef,
			CorrelationID:          ev.CorrelationID,
		})
		if err != nil {
			apierror.Write(w, rid, apierror.New(apierror.TemporarilyUnavailable, err.Error()))
			return
		}
		writeJSON(w, rid, stdhttp.StatusAccepted, res)
	case "com.zoiko.pay.payment.refund.requested.v1":
		var payload struct {
			RefundID               string `json:"refund_id"`
			PaymentIntentID        string `json:"payment_intent_id"`
			OperationID            string `json:"operation_id"`
			ProviderInstructionKey string `json:"provider_instruction_key"`
			Amount                 string `json:"amount_minor"`
			Currency               string `json:"currency"`
			Environment            string `json:"environment"`
		}
		if err := json.Unmarshal(ev.Data, &payload); err != nil {
			apierror.Write(w, rid, apierror.Validation("Malformed refund.requested payload."))
			return
		}
		amt, err := parseInt64(payload.Amount)
		if err != nil {
			apierror.Write(w, rid, apierror.Validation("Invalid amount_minor."))
			return
		}
		res, err := h.Dispatcher.DispatchAttempt(r.Context(), connector.DispatchInput{
			Tenant: db.Tenant{
				Environment:   payload.Environment,
				CellID:        ev.CellID,
				LegalEntityID: ev.LegalEntityID,
				TenantID:      ev.TenantID,
			},
			MerchantID:             claims.MerchantID,
			PaymentIntentID:        payload.PaymentIntentID,
			OperationID:            payload.OperationID,
			OperationKind:          "REFUND",
			AttemptID:              payload.ProviderInstructionKey,
			ProviderInstructionKey: payload.ProviderInstructionKey,
			AmountMinor:            amt,
			Currency:               payload.Currency,
			CaptureMethod:          "AUTOMATIC",
			CorrelationID:          ev.CorrelationID,
		})
		if err != nil {
			apierror.Write(w, rid, apierror.New(apierror.TemporarilyUnavailable, err.Error()))
			return
		}
		writeJSON(w, rid, stdhttp.StatusAccepted, res)
	default:
		apierror.Write(w, rid, apierror.Validation("Unsupported internal connector event type."))
	}
}

func (h *Handler) handleWebhook(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	rid := r.Header.Get(apierror.RequestIDHeader)
	if rid == "" {
		rid = "req_conn_wh"
	}
	connectorID := r.PathValue("connector_id")
	rawBody, err := io.ReadAll(io.LimitReader(r.Body, 128<<10))
	if err != nil {
		apierror.Write(w, rid, apierror.Validation("Unable to read webhook body."))
		return
	}
	env := h.DefaultEnv
	if env == "" {
		env = "TEST"
	}
	// Scope headers come from provider lookup / verified tenant mapping; never trust unsigned bodies.
	tenant := db.Tenant{
		Environment:   env,
		CellID:        r.Header.Get("X-Zoiko-Tenant-Cell"),
		LegalEntityID: r.Header.Get("X-Zoiko-Tenant-Entity"),
		TenantID:      r.Header.Get("X-Zoiko-Tenant-Id"),
	}
	obs, err := h.Dispatcher.HandleWebhook(r.Context(), tenant, connectorID, r.Header, rawBody)
	if errors.Is(err, domain.ErrIgnoredWebhook) {
		writeWebhookAck(w, rid, h.Dispatcher.WebhookAck(connectorID), obs)
		return
	}
	if err != nil {
		if errors.Is(err, domain.ErrInvalidWebhookSig) {
			apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Invalid webhook signature."))
			return
		}
		if errors.Is(err, domain.ErrUnknownConnector) {
			apierror.Write(w, rid, apierror.New(apierror.ResourceNotFound, "Unknown connector."))
			return
		}
		apierror.Write(w, rid, apierror.Validation(err.Error()))
		return
	}
	writeWebhookAck(w, rid, h.Dispatcher.WebhookAck(connectorID), obs)
}

// writeWebhookAck replies in the form the provider expects (e.g. Adyen's "[accepted]"), else JSON.
func writeWebhookAck(w stdhttp.ResponseWriter, rid string, ack []byte, obs domain.WebhookObservation) {
	if ack != nil {
		w.Header().Set(apierror.RequestIDHeader, rid)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.WriteHeader(stdhttp.StatusOK)
		_, _ = w.Write(ack) //nolint:gosec // fixed acknowledgement bytes from the adapter, sent as text/plain
		return
	}
	writeJSON(w, rid, stdhttp.StatusOK, map[string]any{"accepted": true, "outcome": obs.Outcome, "event_id": obs.ProviderEventID})
}

func parseInt64(s string) (int64, error) {
	var v int64
	for _, ch := range s {
		if ch < '0' || ch > '9' {
			return 0, errors.New("non-digit")
		}
		v = v*10 + int64(ch-'0')
	}
	if v <= 0 {
		return 0, errors.New("must be positive")
	}
	return v, nil
}

func writeJSON(w stdhttp.ResponseWriter, rid string, status int, v any) {
	w.Header().Set(apierror.RequestIDHeader, rid)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
