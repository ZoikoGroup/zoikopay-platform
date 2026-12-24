package app

import (
	"mime"
	"testing"

	"github.com/zoiko/zoikopay/internal/notify/domain"
)

// TestDeliveryHeaders pins the headers of one delivery attempt (04-07 §5, §6.1).
func TestDeliveryHeaders(t *testing.T) {
	const ts = 1794020400
	h := deliveryHeaders(ts, "kid_a", "c2lnbmF0dXJl", "evt_a", "dlv_a", "we_a")
	want := map[string]string{
		"Content-Type":          "application/json; charset=utf-8",
		"User-Agent":            "ZoikoPay-Webhooks/1",
		domain.HeaderSignature:  domain.SignatureHeader(ts, "kid_a", "c2lnbmF0dXJl"),
		domain.HeaderEventID:    "evt_a",
		domain.HeaderDeliveryID: "dlv_a",
		domain.HeaderEndpointID: "we_a",
	}
	if len(h) != len(want) {
		t.Errorf("got %d headers; want exactly %d", len(h), len(want))
	}
	for name, v := range want {
		if got := h.Values(name); len(got) != 1 || got[0] != v {
			t.Errorf("%s = %q; want %q once", name, got, v)
		}
	}
	// 04-07 §5: JSON in UTF-8, said explicitly.
	mt, params, err := mime.ParseMediaType(h.Get("Content-Type"))
	if err != nil || mt != "application/json" || params["charset"] != "utf-8" || len(params) != 1 {
		t.Errorf("Content-Type parses as %q %v (%v); want application/json with charset=utf-8 only", mt, params, err)
	}
}
