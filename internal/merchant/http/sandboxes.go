package http

import (
	"errors"
	stdhttp "net/http"

	"github.com/zoiko/zoikopay/internal/apigen/publicapi"
	"github.com/zoiko/zoikopay/internal/merchant/app"
	"github.com/zoiko/zoikopay/internal/merchant/domain"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/audit"
	"github.com/zoiko/zoikopay/internal/platform/httpauth"
	"github.com/zoiko/zoikopay/internal/platform/trace"
)

// CreateTestSandbox serves POST /v1/test_sandboxes (OPEN_QUESTIONS Q42): the
// caller's one instant TEST sandbox. The audit entry names the new
// tenant only once it exists and is the caller's own (Q38 38.10).
func (h *Handler) CreateTestSandbox(w stdhttp.ResponseWriter, r *stdhttp.Request, params publicapi.CreateTestSandboxParams) {
	p, ok := principal(w, r)
	if !ok {
		return
	}
	audit.Describe(r.Context(), "createTestSandbox", "", "", "")
	key, ok := idemKey(w, r, params.IdempotencyKey)
	if !ok {
		return
	}
	var body publicapi.TestSandboxCreate
	if !readJSON(w, r, &body) {
		return
	}
	in := domain.SandboxAnswers{BusinessName: body.BusinessName, Country: deref(body.Country), Website: deref(body.Website),
		Description: deref(body.Description)}
	for _, v := range body.Products {
		in.Products = append(in.Products, string(v))
	}
	if body.SetupPath != nil {
		in.SetupPath = string(*body.SetupPath)
	}
	sb, err := h.sandboxes.Create(r.Context(), p, in, key)
	if err != nil {
		h.sandboxFail(w, r, err)
		return
	}
	audit.Describe(r.Context(), "createTestSandbox", "tenant", sb.TenantID, sb.TenantID)
	out := publicapi.TestSandbox{
		Object: "test_sandbox", TenantId: sb.TenantID, MerchantId: sb.MerchantID, MembershipId: sb.MembershipID,
		Environment: "test", BusinessName: sb.Answers.BusinessName, Country: optional(sb.Answers.Country),
		Website: optional(sb.Answers.Website), Description: optional(sb.Answers.Description),
		Products:  make([]publicapi.TestSandboxProducts, 0, len(sb.Answers.Products)),
		CreatedAt: utc(sb.CreatedAt), GrantExpiresAt: utc(sb.GrantExpiresAt),
	}
	for _, v := range sb.Answers.Products {
		out.Products = append(out.Products, publicapi.TestSandboxProducts(v))
	}
	if sb.Answers.SetupPath != "" {
		sp := publicapi.TestSandboxSetupPath(sb.Answers.SetupPath)
		out.SetupPath = &sp
	}
	// 201 on a replay too: the same key and body get the same answer (04-08).
	writeJSON(w, stdhttp.StatusCreated, "", out)
}

func (h *Handler) sandboxFail(w stdhttp.ResponseWriter, r *stdhttp.Request, err error) {
	var inv *app.InvalidError
	switch {
	case errors.As(err, &inv):
		httpauth.WriteProblem(w, r, apierror.Validation("The request is not valid.", apierror.FieldError{Field: inv.Field, Reason: inv.Reason}))
	case errors.Is(err, app.ErrSandboxTestOnly):
		httpauth.WriteProblem(w, r, apierror.New(apierror.PermissionDenied,
			"Instant sandboxes exist only in TEST. Going live needs a verified business."))
	case errors.Is(err, app.ErrSandboxExists):
		httpauth.WriteProblem(w, r, apierror.New(apierror.OperationStateConflict, "You already have a TEST sandbox. Each person gets one."))
	case errors.Is(err, app.ErrAlreadyMember):
		httpauth.WriteProblem(w, r, apierror.New(apierror.OperationStateConflict,
			"You already have access to a Zoiko Pay account, so no sandbox is created."))
	case errors.Is(err, app.ErrSandboxLimit):
		httpauth.WriteProblem(w, r, apierror.New(apierror.RateLimitExceeded, "Too many sandboxes were created today. Try again later."))
	case errors.Is(err, app.ErrKeyReuse):
		httpauth.WriteProblem(w, r, apierror.New(apierror.IdempotencyFingerprintMismatch, "This Idempotency-Key was used with a different request."))
	default:
		h.log.ErrorContext(r.Context(), "test sandbox creation failed", "trace_id", trace.ID(r.Context()), "error", err)
		httpauth.WriteProblem(w, r, apierror.New(apierror.TemporarilyUnavailable,
			"The service is temporarily unavailable. Retry later and quote the trace ID if it persists."))
	}
}
