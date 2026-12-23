package http_test

import (
	"context"
	"encoding/json"
	"errors"
	stdhttp "net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/zoiko/zoikopay/internal/payment/app"
	paymenthttp "github.com/zoiko/zoikopay/internal/payment/http"
)

type fixedAuth struct{}

func (fixedAuth) Authenticate(r *stdhttp.Request) (app.Scope, error) {
	if r.Header.Get("X-Service-Verified") != "ok" {
		return app.Scope{}, errors.New("unauthenticated")
	}
	return app.Scope{
		Environment:   "TEST",
		CellID:        "cell_uk_01",
		LegalEntityID: "le_uk",
		TenantID:      "ten_test",
		MerchantID:    "mer_test",
		ClientID:      "app_1",
		PrincipalID:   "sub_1",
	}, nil
}

func TestPhase0RefundContractStubsFailClosed(t *testing.T) {
	h := &paymenthttp.Handler{Auth: fixedAuth{}}
	routes := h.Routes()
	pi := "pi_" + strings.Repeat("a", 12) + "7" + strings.Repeat("b", 19)
	re := "re_" + strings.Repeat("a", 12) + "7" + strings.Repeat("b", 19)
	key := `"11111111-1111-4111-8111-111111111111"`

	t.Run("createRefund requires auth", func(t *testing.T) {
		req := httptest.NewRequestWithContext(context.Background(), stdhttp.MethodPost, "/v1/payment_intents/"+pi+"/refunds", strings.NewReader(`{"amount_minor":"500","reason":"requested_by_customer"}`))
		req.Header.Set("Idempotency-Key", key)
		w := httptest.NewRecorder()
		routes.ServeHTTP(w, req)
		if w.Code != stdhttp.StatusUnauthorized {
			t.Fatalf("status = %d; want 401 (%s)", w.Code, w.Body.String())
		}
	})

	t.Run("createRefund requires Idempotency-Key", func(t *testing.T) {
		req := httptest.NewRequestWithContext(context.Background(), stdhttp.MethodPost, "/v1/payment_intents/"+pi+"/refunds", strings.NewReader(`{"amount_minor":"500","reason":"requested_by_customer"}`))
		req.Header.Set("X-Service-Verified", "ok")
		w := httptest.NewRecorder()
		routes.ServeHTTP(w, req)
		if w.Code != stdhttp.StatusBadRequest {
			t.Fatalf("status = %d; want 400 (%s)", w.Code, w.Body.String())
		}
	})

	t.Run("createRefund returns 503 problem in Phase 0 until Phase 1", func(t *testing.T) {
		req := httptest.NewRequestWithContext(context.Background(), stdhttp.MethodPost, "/v1/payment_intents/"+pi+"/refunds", strings.NewReader(`{"amount_minor":"500","reason":"requested_by_customer"}`))
		req.Header.Set("X-Service-Verified", "ok")
		req.Header.Set("Idempotency-Key", key)
		w := httptest.NewRecorder()
		routes.ServeHTTP(w, req)
		if w.Code != stdhttp.StatusServiceUnavailable || w.Header().Get("Content-Type") != "application/problem+json" {
			t.Fatalf("status = %d ct=%q (%s)", w.Code, w.Header().Get("Content-Type"), w.Body.String())
		}
		var body map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body["code"] != "temporarily_unavailable" {
			t.Fatalf("unexpected problem body: %v (%s)", err, w.Body.String())
		}
	})

	t.Run("getRefund requires auth and returns 503 problem when authenticated", func(t *testing.T) {
		req := httptest.NewRequestWithContext(context.Background(), stdhttp.MethodGet, "/v1/refunds/"+re, nil)
		w := httptest.NewRecorder()
		routes.ServeHTTP(w, req)
		if w.Code != stdhttp.StatusUnauthorized {
			t.Fatalf("unauthenticated status = %d; want 401", w.Code)
		}

		req2 := httptest.NewRequestWithContext(context.Background(), stdhttp.MethodGet, "/v1/refunds/"+re, nil)
		req2.Header.Set("X-Service-Verified", "ok")
		w2 := httptest.NewRecorder()
		routes.ServeHTTP(w2, req2)
		if w2.Code != stdhttp.StatusServiceUnavailable || w2.Header().Get("Content-Type") != "application/problem+json" {
			t.Fatalf("status = %d ct=%q (%s)", w2.Code, w2.Header().Get("Content-Type"), w2.Body.String())
		}
	})
}
