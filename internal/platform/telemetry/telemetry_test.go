package telemetry

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestSanitizePathCollapsesIDs(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"/v1/payment_intents/pi_0195a3c4e2d770008000000000000001/confirm", "/v1/payment_intents/{id}/confirm"},
		{"/v1/merchants/mer_0195a3c4e2d770008000000000000001", "/v1/merchants/{id}"},
		{"/v1/operations/550e8400-e29b-41d4-a716-446655440000", "/v1/operations/{id}"},
		{"/api/v1/orders/123456", "/api/v1/orders/{id}"},
		{"/healthz", "/healthz"},
	}
	for _, tc := range cases {
		if got := SanitizePath(tc.in); got != tc.want {
			t.Fatalf("SanitizePath(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestRegistryRecordsConcurrentHTTPAndOutboxMetrics(t *testing.T) {
	reg := NewRegistry()
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			for range 10 {
				reg.RecordHTTPRequest("POST", "/v1/payment_intents/pi_0195a3c4e2d770008000000000000001/confirm", 200, 15*time.Millisecond)
			}
		})
	}
	wg.Wait()
	reg.RecordOutboxStats("payment", 3, 1, 0, 12*time.Second)

	var buf bytes.Buffer
	if err := reg.WritePrometheus(&buf); err != nil {
		t.Fatalf("WritePrometheus: %v", err)
	}
	out := buf.String()
	if !strings.Contains(out, `zoikopay_http_requests_total{method="POST",path="/v1/payment_intents/{id}/confirm",status_class="2xx"} 80`) {
		t.Fatalf("unexpected http counter output:\n%s", out)
	}
	if !strings.Contains(out, `zoikopay_outbox_events_published_total{schema="payment"} 3`) {
		t.Fatalf("unexpected outbox counter output:\n%s", out)
	}
	if !strings.Contains(out, `zoikopay_outbox_oldest_unpublished_seconds{schema="payment"} 12`) {
		t.Fatalf("unexpected outbox gauge output:\n%s", out)
	}

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/metrics", nil)
	rec := httptest.NewRecorder()
	reg.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Header().Get("Content-Type"), "text/plain") {
		t.Fatalf("unexpected /metrics response: code=%d ct=%q", rec.Code, rec.Header().Get("Content-Type"))
	}
}
