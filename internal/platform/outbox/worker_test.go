package outbox

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestParseDestinationsSecurityRules(t *testing.T) {
	if m, err := ParseDestinations("", "LIVE"); err != nil || len(m) != 0 {
		t.Fatalf("empty raw should return empty map, got %v err=%v", m, err)
	}
	m, err := ParseDestinations("payment=http://127.0.0.1:8082/events/,merchant=https://notify.example.com/hook", "TEST")
	if err != nil {
		t.Fatalf("unexpected error in TEST: %v", err)
	}
	if m["payment"] != "http://127.0.0.1:8082/events" || m["merchant"] != "https://notify.example.com/hook" {
		t.Fatalf("unexpected map: %#v", m)
	}
	if _, err := ParseDestinations("payment=http://127.0.0.1:8082/events", "LIVE"); err == nil {
		t.Fatal("expected LIVE http loopback to be refused")
	}
	if _, err := ParseDestinations("payment=http://remote.example.com/events", "TEST"); err == nil {
		t.Fatal("expected remote http in TEST to be refused")
	}
	if _, err := ParseDestinations("payment=https://user:pass@example.com/events", "LIVE"); err == nil {
		t.Fatal("expected userinfo in URL to be refused")
	}
}

func TestHTTPPublisherDeliveryAndFailClosed(t *testing.T) {
	var gotBody, gotID, gotType string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotID = r.Header.Get("Zoiko-Event-Id")
		gotType = r.Header.Get("Zoiko-Event-Type")
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.WriteHeader(http.StatusAccepted)
	}))
	defer srv.Close()

	pub := HTTPPublisher{
		Destinations: map[string]string{"payment": srv.URL},
	}
	err := pub.Publish(context.Background(), Message{
		EventID:     "ev-1",
		Type:        "com.zoiko.pay.payment.intent.created.v1",
		AggregateID: "pi_1",
		Envelope:    []byte(`{"specversion":"1.0"}`),
	})
	if err != nil {
		t.Fatalf("Publish failed: %v", err)
	}
	if gotID != "ev-1" || gotType != "com.zoiko.pay.payment.intent.created.v1" || gotBody != `{"specversion":"1.0"}` {
		t.Fatalf("unexpected received headers/body: id=%q type=%q body=%q", gotID, gotType, gotBody)
	}

	errMissing := pub.Publish(context.Background(), Message{
		EventID: "ev-2",
		Type:    "com.zoiko.pay.ledger.entry.posted.v1",
	})
	if !errors.Is(errMissing, errNoDestination) {
		t.Fatalf("expected errNoDestination, got %v", errMissing)
	}
}
