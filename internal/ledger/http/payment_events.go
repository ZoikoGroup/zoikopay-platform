package http

import (
	"encoding/json"
	"errors"
	"io"
	stdhttp "net/http"

	"github.com/zoiko/zoikopay/internal/ledger/app"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
)

// handlePaymentEvent is BC-05's inbox for BC-03 outbox events (POST /v1/ledger/payment_events, TEST only). The
// outbox relay delivers each event over mTLS with a service assertion scoped to the event's tenant and merchant.
// Capture and refund confirmations are posted once per economic_effect_id; every other event is acknowledged
// without posting, so the relay marks it delivered. A non-2xx answer makes the relay retry with backoff.
func (h *Handler) handlePaymentEvent(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	scope, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var ev app.PaymentEvent
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&ev); err != nil || ev.ID == "" || ev.Type == "" {
		apierror.Write(w, h.requestID(r), apierror.Validation("Malformed CloudEvents envelope."))
		return
	}
	j, posted, err := h.Svc.PostFromPaymentEvent(r.Context(), scope, ev)
	if errors.Is(err, app.ErrPaymentEventScope) {
		apierror.Write(w, h.requestID(r), apierror.New(apierror.PermissionDenied, "The event is outside the caller's TEST scope."))
		return
	}
	if err != nil {
		h.writeErr(w, r, err)
		return
	}
	if !posted {
		writeJSON(w, stdhttp.StatusAccepted, map[string]string{"event_id": ev.ID, "status": "ignored"})
		return
	}
	status := stdhttp.StatusCreated
	if j.IdempotentReplay {
		status = stdhttp.StatusOK
	}
	writeJSON(w, status, map[string]string{"event_id": ev.ID, "status": "posted", "journal_id": j.JournalID})
}
