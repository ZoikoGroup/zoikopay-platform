package http

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	stdhttp "net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/zoiko/zoikopay/internal/apigen/governanceapi"
	"github.com/zoiko/zoikopay/internal/notify/app"
	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/audit"
	"github.com/zoiko/zoikopay/internal/platform/authz"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/httpauth"
	"github.com/zoiko/zoikopay/internal/platform/idempotency"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/trace"
)

// MerchantTenants says which tenant owns a merchant. Notify does not own
// merchants: under ADR 0009 the gateway's signed authorization context names
// the tenant; until that is accepted, nothing serves these routes and tests
// supply it.
type MerchantTenants interface {
	// TenantOf returns the tenant that owns merchantID in environment, or
	// ok false when there is none.
	TenantOf(ctx context.Context, environment, merchantID string) (tenantID string, ok bool, err error)
}

// Deps are what the webhook API needs.
type Deps struct {
	Service     *app.Service
	Verifier    httpauth.TokenVerifier
	Resolver    httpauth.PrincipalResolver
	Tenants     MerchantTenants
	Audit       audit.Recorder // BC-08 audit log (Q38)
	Log         *slog.Logger
	Environment string // the deployment's, TEST or LIVE
	CellID      string // the deployment's cell
}

// ErrConfig is returned for incomplete dependencies.
var ErrConfig = errors.New("webhook API configuration")

const (
	maxBody         = 16 << 10
	maxEvents       = 50
	detailNotFound  = "The requested resource was not found."
	detailForbidden = "You do not have permission to do this for this merchant."
	routePrefix     = "/v1/merchants/{merchant_id}"
)

// NewHandler returns the webhook API of api/openapi/governance.v1.yaml
// (docs/plans/webhooks.md phase 2A, commit 11). It is not mounted: D4 serves
// it once ADR 0009 is accepted. Every request is authenticated before
// routing, so an unauthenticated caller gets 401 on every path, and every
// request leaves one audit entry (the response is withheld if it cannot be
// written). Permissions (Q45 45.8): WEBHOOK.CONFIG.UPDATE (mdev, mown) to
// manage, WEBHOOK.CONFIG.READ (the Developers area) to view; deny by default;
// a merchant outside the caller's grants is 404.
func NewHandler(d Deps) (stdhttp.Handler, error) {
	switch {
	case d.Service == nil || d.Verifier == nil || d.Resolver == nil || d.Tenants == nil || d.Audit == nil || d.Log == nil:
		return nil, fmt.Errorf("%w: missing dependency", ErrConfig)
	case d.Environment != "TEST" && d.Environment != "LIVE":
		return nil, fmt.Errorf("%w: environment must be TEST or LIVE", ErrConfig)
	case d.CellID == "":
		return nil, fmt.Errorf("%w: cell is required", ErrConfig)
	}
	h := &Handler{svc: d.Service, tenants: d.Tenants, env: d.Environment, cell: d.CellID, log: d.Log}
	api := stdhttp.NewServeMux()
	governanceapi.HandlerWithOptions(h, governanceapi.StdHTTPServerOptions{
		BaseRouter: api, BaseURL: "/v1", ErrorHandlerFunc: paramError,
	})
	api.HandleFunc("/", func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		audit.Describe(r.Context(), "unknownRoute", "", "", "")
		httpauth.WriteProblem(w, r, apierror.New(apierror.ResourceNotFound, detailNotFound))
	})
	authenticated := httpauth.Authenticate(d.Verifier, d.Resolver, d.Log)(api)
	return trace.Middleware(d.Log, audit.Middleware(d.Audit, d.Environment, d.Log)(authenticated)), nil
}

// paramError answers parameters the generated router refused: a missing
// Idempotency-Key is 400, a missing If-Match 428, anything else 404 like an
// unknown resource (Q37 37.5).
func paramError(w stdhttp.ResponseWriter, r *stdhttp.Request, err error) {
	var missing *governanceapi.RequiredHeaderError
	if errors.As(err, &missing) {
		switch missing.ParamName {
		case idempotency.Header:
			httpauth.WriteProblem(w, r, apierror.New(apierror.IdempotencyKeyRequired, "Send an Idempotency-Key header (a quoted UUID)."))
			return
		case "If-Match":
			httpauth.WriteProblem(w, r, apierror.New(apierror.PreconditionRequired, "Send If-Match with the endpoint's ETag."))
			return
		}
	}
	var req *governanceapi.RequiredParamError
	if errors.As(err, &req) {
		httpauth.WriteProblem(w, r, apierror.Validation("A required parameter is missing.", apierror.FieldError{Field: req.ParamName, Reason: "required"}))
		return
	}
	var format *governanceapi.InvalidParamFormatError
	if errors.As(err, &format) && format.ParamName == "limit" {
		httpauth.WriteProblem(w, r, apierror.Validation("limit must be a whole number.", apierror.FieldError{Field: "limit", Reason: "invalid"}))
		return
	}
	httpauth.WriteProblem(w, r, apierror.New(apierror.ResourceNotFound, detailNotFound))
}

// Handler implements the webhook operations.
type Handler struct {
	svc     *app.Service
	tenants MerchantTenants
	env     string
	cell    string
	log     *slog.Logger
}

var _ governanceapi.ServerInterface = (*Handler)(nil)

// call is one authorized request.
type call struct {
	p        authz.Principal
	scope    db.Tenant
	merchant string
	action   string
	resType  string
	resID    string
}

// access authorizes perm for the merchant. The merchant's tenant comes from
// MerchantTenants, never from the request; a merchant the caller's grants do
// not cover is 404, one they cover without perm is 403 (Q37 37.5, 37.7).
func (h *Handler) access(w stdhttp.ResponseWriter, r *stdhttp.Request, perm authz.Permission, merchantID,
	action, resType, resID string) (call, bool) {
	ctx := r.Context()
	audit.Describe(ctx, action, resType, resID, "")
	p, ok := httpauth.PrincipalFrom(ctx)
	if !ok { // only reachable without NewHandler's middleware
		httpauth.WriteProblem(w, r, apierror.New(apierror.AuthenticationRequired, "A valid access token is required."))
		return call{}, false
	}
	if _, err := ids.Parse(ids.Merchant, merchantID); err != nil {
		httpauth.WriteProblem(w, r, apierror.New(apierror.ResourceNotFound, detailNotFound))
		return call{}, false
	}
	tenant, found, err := h.tenants.TenantOf(ctx, h.env, merchantID)
	if err != nil {
		h.unavailable(w, r, "merchant tenant lookup failed", err)
		return call{}, false
	}
	if !found || !p.Covers(tenant, merchantID) {
		httpauth.WriteProblem(w, r, apierror.New(apierror.ResourceNotFound, detailNotFound))
		return call{}, false
	}
	audit.Describe(ctx, action, resType, resID, tenant) // the caller's own tenant (Q38 38.10)
	if !p.Can(perm, tenant, merchantID) {
		httpauth.WriteProblem(w, r, apierror.New(apierror.PermissionDenied, detailForbidden))
		return call{}, false
	}
	return call{
		p: p, merchant: merchantID, action: action, resType: resType, resID: resID,
		scope: db.Tenant{Environment: h.env, CellID: h.cell, LegalEntityID: authz.NoScope, TenantID: tenant},
	}, true
}

func (c call) ref(endpointID string) app.EndpointRef {
	return app.EndpointRef{Scope: c.scope, MerchantID: c.merchant, EndpointID: endpointID}
}

// command makes the next use-case call idempotent under the request's key.
func (c call) command(w stdhttp.ResponseWriter, r *stdhttp.Request, header, route, kind string, path map[string]string,
	body map[string]any, status int) (context.Context, bool) {
	key, err := idempotency.ParseHeader([]string{header})
	if err != nil {
		httpauth.WriteProblem(w, r, apierror.New(apierror.IdempotencyKeyRequired, "Send Idempotency-Key as a quoted UUID."))
		return nil, false
	}
	if path == nil {
		path = map[string]string{}
	}
	path["merchant_id"] = c.merchant
	return app.WithCommand(r.Context(), &app.Command{
		Key: key, ClientID: c.p.Identity.Issuer, PrincipalID: c.p.Identity.Issuer + " " + c.p.Identity.Subject,
		MerchantID: c.merchant, Route: route, Kind: kind, PathParams: path, Body: body, Status: status,
	}), true
}

// replayed reports a recorded result of an idempotent command.
func replayed(err error) (*app.Replayed, bool) {
	var rp *app.Replayed
	return rp, errors.As(err, &rp)
}

// fail answers a use-case error. A 404 never names a tenant (Q38 38.10).
func (h *Handler) fail(w stdhttp.ResponseWriter, r *stdhttp.Request, c call, err error) {
	conflict := func(detail string) {
		httpauth.WriteProblem(w, r, apierror.New(apierror.OperationStateConflict, detail))
	}
	switch {
	case errors.Is(err, app.ErrNotFound), errors.Is(err, app.ErrDeliveryNotFound), errors.Is(err, app.ErrEventNotFound),
		errors.Is(err, app.ErrKeyNotFound):
		audit.Describe(r.Context(), c.action, c.resType, c.resID, "")
		httpauth.WriteProblem(w, r, apierror.New(apierror.ResourceNotFound, detailNotFound))
	case errors.Is(err, app.ErrUnsafeURL):
		httpauth.WriteProblem(w, r, apierror.Validation(refusedReason(err), apierror.FieldError{Field: "url", Reason: "not_allowed"}))
	case errors.Is(err, app.ErrConfirmation):
		httpauth.WriteProblem(w, r, apierror.Validation("confirm_host must be the endpoint's host.",
			apierror.FieldError{Field: "confirm_host", Reason: "mismatch"}))
	case errors.Is(err, app.ErrInvalidInput):
		httpauth.WriteProblem(w, r, apierror.Validation(publicReason(err)))
	case errors.Is(err, app.ErrStepUpRequired):
		httpauth.WriteProblem(w, r, apierror.New(apierror.StepUpRequired,
			"This action needs step-up authentication, which is not available yet on this deployment."))
	case errors.Is(err, app.ErrConflict):
		httpauth.WriteProblem(w, r, apierror.New(apierror.VersionConflict, "The endpoint has changed. Read it again and retry."))
	case errors.Is(err, app.ErrDuplicateURL):
		conflict("An endpoint with this URL already exists for this merchant.")
	case errors.Is(err, app.ErrEndpointState):
		conflict("Not allowed while the endpoint is in its current status.")
	case errors.Is(err, app.ErrDeliveryState):
		conflict("Only a finished event delivery with nothing else on its way can be resent.")
	case errors.Is(err, app.ErrResendCap):
		conflict("The resend limit is reached.")
	case errors.Is(err, app.ErrRollPending):
		conflict("A roll is already waiting for confirmation.")
	case errors.Is(err, app.ErrNoRoll):
		conflict("There is no next signing secret.")
	case errors.Is(err, app.ErrNotConfirmed):
		conflict("Send a test event signed with the next secret, and have it acknowledged, first.")
	case errors.Is(err, app.ErrKeyState):
		conflict("Not allowed for a signing secret in its current state.")
	case errors.Is(err, app.ErrInProgress):
		httpauth.WriteProblem(w, r, apierror.New(apierror.OperationInProgress, "The same Idempotency-Key is still being processed."))
	case errors.Is(err, app.ErrKeyReuse):
		httpauth.WriteProblem(w, r, apierror.New(apierror.IdempotencyFingerprintMismatch, "This Idempotency-Key was used with a different request."))
	default:
		h.unavailable(w, r, "webhook request failed", err)
	}
}

func (h *Handler) unavailable(w stdhttp.ResponseWriter, r *stdhttp.Request, msg string, err error) {
	h.log.ErrorContext(r.Context(), msg, "trace_id", trace.ID(r.Context()), "error", err)
	httpauth.WriteProblem(w, r, apierror.New(apierror.TemporarilyUnavailable,
		"The service is temporarily unavailable. Retry later and quote the trace ID if it persists."))
}

// urlRefused is the one public reason for a refused URL: it never says what
// an address resolved to.
const urlRefused = "The URL is not allowed: use https on an allowed port, with no credentials or fragment, " +
	"on a host whose every address is public."

// refusedReason is the public reason for a refused URL. A reserved name (.test,
// .example, .local, .internal and the like) is decided from the URL alone,
// before any lookup, so it is named; every other refusal keeps urlRefused.
func refusedReason(err error) string {
	var rh domain.ReservedHostError
	if !errors.As(err, &rh) {
		return urlRefused
	}
	what := "names ending in ." + rh.Suffix + " are reserved and never reach"
	if rh.Exact {
		what = rh.Suffix + " is a reserved name and never reaches"
	}
	return "The URL is not allowed: " + what + " the public internet. Use your server's public host name."
}

// publicReason is the use-case message without its error-chain prefix. Use
// cases name the field and the rule only, never a secret or a URL.
func publicReason(err error) string {
	msg := err.Error()
	if i := strings.LastIndex(msg, app.ErrInvalidInput.Error()+": "); i >= 0 {
		return strings.TrimSpace(msg[i+len(app.ErrInvalidInput.Error())+2:])
	}
	return "The request is not valid."
}

// readJSON decodes a JSON body strictly: unknown fields and trailing data are refused.
func readJSON(w stdhttp.ResponseWriter, r *stdhttp.Request, v any) bool {
	dec := json.NewDecoder(io.LimitReader(r.Body, maxBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil || dec.More() {
		httpauth.WriteProblem(w, r, apierror.Validation("The request body is not valid JSON for this operation."))
		return false
	}
	return true
}

func writeJSON(w stdhttp.ResponseWriter, status int, etag string, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if etag != "" {
		w.Header().Set("ETag", etag)
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

var etagFormat = regexp.MustCompile(`^"webhook-endpoint-v([1-9][0-9]{0,17})"$`)

func endpointETag(version int64) string { return fmt.Sprintf(`"webhook-endpoint-v%d"`, version) }

func parseIfMatch(v string) (int64, bool) {
	m := etagFormat.FindStringSubmatch(strings.TrimSpace(v))
	if m == nil {
		return 0, false
	}
	n, err := strconv.ParseInt(m[1], 10, 64)
	return n, err == nil
}

func page(limit *int, after *string) app.Page {
	p := app.Page{}
	if limit != nil {
		p.Limit = *limit
	}
	if after != nil {
		p.StartingAfter = *after
	}
	return p
}

func strs(v []string) []any {
	out := make([]any, len(v))
	for i, s := range v {
		out[i] = s
	}
	return out
}
