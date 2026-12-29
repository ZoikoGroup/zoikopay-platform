package http

import (
	"errors"
	"io"
	stdhttp "net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/zoiko/zoikopay/internal/merchant/app"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/audit"
	"github.com/zoiko/zoikopay/internal/platform/authz"
	"github.com/zoiko/zoikopay/internal/platform/httpauth"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/platform/trace"
)

// ExecutionProxy forwards authenticated merchant payment, mandate, refund, and terminal
// requests from D1 (gateway) to D2 (cmd/execution) using D1ToD2ServiceAuth
// (mTLS 1.3 + short-lived signed workload assertion).
type ExecutionProxy struct {
	BaseURL       string
	Client        *stdhttp.Client
	Signer        *serviceauth.Signer
	Environment   string
	CellID        string
	LegalEntityID string
	ClientID      string
}

func (p *ExecutionProxy) enabled() bool {
	return p != nil && p.BaseURL != "" && p.Signer != nil && p.Client != nil
}

func (h *Handler) mountExecutionProxy(api *stdhttp.ServeMux) {
	readPersonas := []authz.Persona{authz.MOWN, authz.MOPS, authz.MFIN, authz.MVIEW}
	writePersonas := []authz.Persona{authz.MOWN, authz.MOPS, authz.MDEV}
	opsPersonas := []authz.Persona{authz.MOWN, authz.MOPS}
	refundPersonas := []authz.Persona{authz.MOWN, authz.MOPS, authz.MFIN}
	termWritePersonas := []authz.Persona{authz.MOWN, authz.MDEV}

	api.HandleFunc("POST /v1/payment_intents", h.proxyToD2("createPaymentIntent", "payment_intent", writePersonas))
	api.HandleFunc("GET /v1/payment_intents", h.proxyToD2("listPaymentIntents", "payment_intent", readPersonas))
	api.HandleFunc("GET /v1/payment_intents/{payment_intent_id}", h.proxyToD2("getPaymentIntent", "payment_intent", readPersonas))
	api.HandleFunc("POST /v1/payment_intents/{payment_intent_id}/confirm", h.proxyToD2("confirmPaymentIntent", "payment_intent", writePersonas))
	api.HandleFunc("POST /v1/payment_intents/{payment_intent_id}/capture", h.proxyToD2("capturePaymentIntent", "payment_intent", opsPersonas))
	api.HandleFunc("POST /v1/payment_intents/{payment_intent_id}/cancel", h.proxyToD2("cancelPaymentIntent", "payment_intent", opsPersonas))
	api.HandleFunc("POST /v1/payment_intents/{payment_intent_id}/refunds", h.proxyToD2("createRefund", "refund", refundPersonas))
	api.HandleFunc("GET /v1/refunds/{refund_id}", h.proxyToD2("getRefund", "refund", readPersonas))
	api.HandleFunc("GET /v1/operations/{operation_id}", h.proxyToD2("getOperation", "operation", readPersonas))
	api.HandleFunc("GET /v1/terminals/current", h.proxyToD2("getTerminal", "terminal", readPersonas))
	api.HandleFunc("PUT /v1/terminals/current", h.proxyToD2("updateTerminal", "terminal", termWritePersonas))

	// BC-03 recurring mandates (TEST only). Creating or revoking a mandate authorizes or stops future
	// merchant-initiated charges, so it needs the same personas as creating a payment intent; reading
	// a mandate is a payments read.
	api.HandleFunc("POST /v1/mandates", h.testOnly("createMandate", h.proxyToD2("createMandate", "mandate", writePersonas)))
	api.HandleFunc("GET /v1/mandates/{mandate_id}", h.testOnly("getMandate", h.proxyToD2("getMandate", "mandate", readPersonas)))
	api.HandleFunc("POST /v1/mandates/{mandate_id}/revoke", h.testOnly("revokeMandate", h.proxyToD2("revokeMandate", "mandate", writePersonas)))
}

// testOnly refuses a TEST-only capability when the gateway's execution link is not configured for TEST.
// D2 refuses LIVE mandates as well; this keeps the refusal at the edge.
func (h *Handler) testOnly(action string, next stdhttp.HandlerFunc) stdhttp.HandlerFunc {
	return func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		if h.execProxy == nil || h.execProxy.Environment != "TEST" {
			audit.Describe(r.Context(), action, "mandate", "", "")
			httpauth.WriteProblem(w, r, apierror.New(apierror.CapabilityNotAvailable, "Recurring mandates are available in TEST mode only."))
			return
		}
		next(w, r)
	}
}

// requestedMerchant names the merchant a payment call is for: the X-Zoiko-Merchant-Id header or, without
// it, the one merchant that the principal's merchant grants name. It never picks a tenant. The tenant
// comes from the merchant's stored record (03-05 §2.2, AUTHZ-005; OPEN_QUESTIONS Q46).
func requestedMerchant(p authz.Principal, header string) (string, bool) {
	if header != "" {
		return header, true
	}
	merchant := ""
	for _, g := range p.Grants() {
		if g.MerchantID == "" {
			continue
		}
		if merchant != "" && merchant != g.MerchantID {
			return "", false // several merchants: the caller must name one
		}
		merchant = g.MerchantID
	}
	return merchant, merchant != ""
}

// paymentGrant returns the first grant (in resolver order) that lets the principal take a payment action
// on merchantID, where tenantID is that merchant's stored tenant. Only a grant in that tenant counts, either
// tenant-wide or for that merchant, so a grant in another tenant is never borrowed (02-02 AT-007, AUTHZ-007).
// Its ID is the grant version D2 receives (36.9).
func paymentGrant(p authz.Principal, tenantID, merchantID string, allowed []authz.Persona) (authz.Grant, bool) {
	if tenantID == "" || merchantID == "" {
		return authz.Grant{}, false
	}
	for _, g := range p.Grants() {
		if g.TenantID == tenantID && (g.MerchantID == "" || g.MerchantID == merchantID) && slices.Contains(allowed, g.Persona) {
			return g, true
		}
	}
	return authz.Grant{}, false
}

func (h *Handler) proxyToD2(action, resType string, allowed []authz.Persona) stdhttp.HandlerFunc {
	return func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		ctx := r.Context()
		p, ok := httpauth.PrincipalFrom(ctx)
		if !ok {
			httpauth.WriteProblem(w, r, apierror.New(apierror.AuthenticationRequired, "A valid access token is required."))
			return
		}
		reqMerch := strings.TrimSpace(r.Header.Get("X-Zoiko-Merchant-Id"))
		merchantID, ok := requestedMerchant(p, reqMerch)
		if !ok {
			audit.Describe(ctx, action, resType, reqMerch, "")
			httpauth.WriteProblem(w, r, apierror.New(apierror.ResourceNotFound, detailNotFound))
			return
		}
		// The merchant's stored record, read under RLS only in tenants whose grants cover it, decides the
		// tenant. A 404 is audited with no tenant; a 403 names the caller's own tenant (Q38 38.10).
		rec, err := h.merchants.Get(ctx, p, merchantID)
		if err != nil {
			audit.Describe(ctx, action, resType, merchantID, rec.TenantID)
			switch {
			case errors.Is(err, app.ErrNotFound):
				httpauth.WriteProblem(w, r, apierror.New(apierror.ResourceNotFound, detailNotFound))
			case errors.Is(err, app.ErrForbidden):
				httpauth.WriteProblem(w, r, apierror.New(apierror.PermissionDenied, "You do not have permission for this merchant."))
			default:
				httpauth.WriteProblem(w, r, apierror.New(apierror.TemporarilyUnavailable, "Unable to verify merchant scope."))
			}
			return
		}
		tenantID := rec.TenantID
		grant, ok := paymentGrant(p, tenantID, merchantID, allowed)
		if !ok {
			audit.Describe(ctx, action, resType, merchantID, tenantID)
			httpauth.WriteProblem(w, r, apierror.New(apierror.PermissionDenied, "Your role does not permit this payment action."))
			return
		}
		audit.Describe(ctx, action, resType, merchantID, tenantID)

		if !h.execProxy.enabled() {
			httpauth.WriteProblem(w, r, apierror.New(apierror.TemporarilyUnavailable, "Payment execution service is not configured."))
			return
		}
		reqID := r.Header.Get(apierror.RequestIDHeader)
		if reqID == "" {
			reqID = "req_d1_" + trace.ID(ctx)
		}
		corrID := trace.ID(ctx)
		if corrID == "" {
			corrID = reqID
		}
		token, err := h.execProxy.Signer.Sign(serviceauth.Claims{
			Audience:      "zoikopay-d2-execution",
			Environment:   h.execProxy.Environment,
			TenantID:      tenantID,
			MerchantID:    merchantID,
			CellID:        h.execProxy.CellID,
			LegalEntityID: h.execProxy.LegalEntityID,
			PrincipalID:   p.Identity.Subject,
			ClientID:      h.execProxy.ClientID,
			GrantVersion:  grant.ID,
			RequestID:     reqID,
			CorrelationID: corrID,
		})
		if err != nil {
			h.log.ErrorContext(ctx, "sign d1->d2 service assertion", "error", err)
			httpauth.WriteProblem(w, r, apierror.New(apierror.InternalError, "Unable to authorize internal execution call."))
			return
		}

		baseParsed, err := url.Parse(strings.TrimRight(h.execProxy.BaseURL, "/"))
		if err != nil {
			httpauth.WriteProblem(w, r, apierror.New(apierror.InternalError, "Execution service URL is invalid."))
			return
		}
		target := baseParsed.ResolveReference(&url.URL{Path: r.URL.Path, RawQuery: r.URL.RawQuery}).String()
		fwdReq, err := stdhttp.NewRequestWithContext(ctx, r.Method, target, io.LimitReader(r.Body, 32<<10))
		if err != nil {
			httpauth.WriteProblem(w, r, apierror.New(apierror.InternalError, "Unable to construct execution request."))
			return
		}
		fwdReq.Header.Set(serviceauth.AssertionHeader, token)
		fwdReq.Header.Set(apierror.RequestIDHeader, reqID)
		if ct := r.Header.Get("Content-Type"); ct != "" {
			fwdReq.Header.Set("Content-Type", ct)
		}
		if ik := r.Header.Get("Idempotency-Key"); ik != "" {
			fwdReq.Header.Set("Idempotency-Key", ik)
		}

		client := h.execProxy.Client
		if client.Timeout == 0 {
			client.Timeout = 10 * time.Second
		}
		resp, err := client.Do(fwdReq) //nolint:gosec // G704: target is pinned to server-configured D2 ExecutionProxy.BaseURL.
		if err != nil {
			h.log.WarnContext(ctx, "execution upstream unavailable", "trace_id", trace.ID(ctx), "error", err)
			httpauth.WriteProblem(w, r, apierror.New(apierror.TemporarilyUnavailable, "Payment execution service is temporarily unavailable."))
			return
		}
		defer resp.Body.Close()

		for _, hdr := range []string{"Content-Type", "Cache-Control", "Location", apierror.RequestIDHeader} {
			if v := resp.Header.Get(hdr); v != "" {
				w.Header().Set(hdr, v)
			}
		}
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, io.LimitReader(resp.Body, 256<<10))
	}
}
