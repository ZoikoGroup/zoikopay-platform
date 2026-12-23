package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

func TestParseAudiences(t *testing.T) {
	got, err := parseAudiences(" payment=zoikopay-d3-finance , ")
	if err != nil || got["payment"] != "zoikopay-d3-finance" || len(got) != 1 {
		t.Fatalf("got %v err %v", got, err)
	}
	if _, err := parseAudiences("payment"); err == nil {
		t.Fatal("an entry without an audience must be refused")
	}
	if got, err := parseAudiences(""); err != nil || len(got) != 0 {
		t.Fatalf("empty: %v %v", got, err)
	}
}

func TestPublisherAuthorizesEachDelivery(t *testing.T) {
	var gotAuth, gotType string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth, gotType = r.Header.Get("X-Zoiko-Service-Assertion"), r.Header.Get("Zoiko-Event-Type")
		w.WriteHeader(http.StatusAccepted)
	}))
	defer srv.Close()
	pub := outbox.HTTPPublisher{
		Destinations: map[string]string{"payment": srv.URL},
		Authorize: func(req *http.Request, domain string, m outbox.Message) error {
			req.Header.Set("X-Zoiko-Service-Assertion", "signed-for-"+domain+"-"+m.EventID)
			return nil
		},
	}
	err := pub.Publish(context.Background(), outbox.Message{EventID: "evt_1", Type: "com.zoiko.pay.payment.capture.confirmed.v1", Envelope: []byte(`{}`)})
	if err != nil || gotAuth != "signed-for-payment-evt_1" || gotType != "com.zoiko.pay.payment.capture.confirmed.v1" {
		t.Fatalf("err=%v auth=%q type=%q", err, gotAuth, gotType)
	}
	pub.Authorize = func(*http.Request, string, outbox.Message) error { return context.DeadlineExceeded }
	if err := pub.Publish(context.Background(), outbox.Message{EventID: "evt_2", Type: "com.zoiko.pay.payment.capture.confirmed.v1", Envelope: []byte(`{}`)}); err == nil {
		t.Fatal("a delivery that cannot be authorized must fail (and be retried)")
	}
}
