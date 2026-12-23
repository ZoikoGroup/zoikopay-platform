package http

import (
	"errors"
	stdhttp "net/http"

	"github.com/zoiko/zoikopay/internal/payment/app"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
)

// ServiceAuth implements Authenticator using D1ToD2ServiceAuth (mTLS 1.3 +
// short-lived signed EdDSA/ES256 workload assertion, ADR 0009 §2.4).
type ServiceAuth struct {
	Verifier *serviceauth.Verifier
}

var _ Authenticator = (*ServiceAuth)(nil)

// Authenticate verifies peer mTLS SPIFFE identity and request-bound assertion,
// returning an app.Scope derived solely from cryptographic claims.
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
		ClientID:      claims.ClientID,
		PrincipalID:   claims.PrincipalID,
		RequestID:     claims.RequestID,
		CorrelationID: claims.CorrelationID,
	}, nil
}

// WrapAuthMiddleware protects any internal D2 handler with D1ToD2ServiceAuth,
// returning RFC 9457 401/403 problem details on failure before inner handlers run.
func WrapAuthMiddleware(a Authenticator, ridFn func(*stdhttp.Request) string, next stdhttp.Handler) stdhttp.Handler {
	return stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		rid := "req_d2"
		if ridFn != nil {
			rid = ridFn(r)
		}
		if a == nil {
			apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
			return
		}
		if _, err := a.Authenticate(r); err != nil {
			if errors.Is(err, serviceauth.ErrForbidden) {
				apierror.Write(w, rid, apierror.New(apierror.PermissionDenied, "Service workload is not permitted for this scope or environment."))
				return
			}
			apierror.Write(w, rid, apierror.New(apierror.AuthenticationRequired, "Service authentication is required."))
			return
		}
		next.ServeHTTP(w, r)
	})
}
