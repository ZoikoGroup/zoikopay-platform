package domain

import (
	"strings"
	"testing"
	"time"
)

func TestCatalogIsWellFormed(t *testing.T) {
	if err := CheckCatalog(Catalog); err != nil {
		t.Fatal(err)
	}
	ok := Catalog[0]
	for name, bad := range map[string][]CatalogEntry{
		"repeated key":           {ok, {Key: ok.Key, Name: "other.created", Group: "G", Reason: "r"}},
		"repeated name":          {ok, {Key: "other.thing", Name: ok.Name, Group: "G", Reason: "r"}},
		"malformed key":          {{Key: "Payment", Name: "x.y", Group: "G", Reason: "r"}},
		"malformed name":         {{Key: "a.b", Name: "Payment.Created", Group: "G", Reason: "r"}},
		"the test event's name":  {{Key: "a.b", Name: TestEventType, Group: "G", Reason: "r"}},
		"no group":               {{Key: "a.b", Name: "a.b", Reason: "r"}},
		"available, no source":   {{Key: "a.b", Name: "a.b", Group: "G", Available: true, Object: "o", IDField: "f", Meaning: "m", NotMeaning: "n"}},
		"unavailable, no reason": {{Key: "a.b", Name: "a.b", Group: "G"}},
		"source used twice":      {ok, func() CatalogEntry { e := ok; e.Key, e.Name = "a.b", "a.b"; return e }()},
		"source internal-only":   {func() CatalogEntry { e := ok; e.Source = "com.zoiko.pay.payment.attempt.requested"; return e }()},
	} {
		if err := CheckCatalog(bad); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestRoute(t *testing.T) {
	for typ, want := range map[string]string{
		"com.zoiko.pay.payment.intent.created.v1":          "payment_intent.created",
		"com.zoiko.pay.payment.authorization.confirmed.v1": "payment_intent.authorization_confirmed",
		"com.zoiko.pay.payment.capture.confirmed.v1":       "payment_intent.capture_confirmed",
		"com.zoiko.pay.payment.outcome.unknown.v1":         "payment_intent.outcome_unknown",
	} {
		if r, e := Route(typ); r != RoutePublic || e.Name != want {
			t.Errorf("%s: %v %q; want public %q", typ, r, e.Name, want)
		}
	}
	if r, _ := Route("com.zoiko.pay.payment.attempt.requested.v1"); r != RouteInternal {
		t.Errorf("attempt.requested: %v; want internal-only", r)
	}
	for _, typ := range []string{
		"com.zoiko.pay.payment.intent.created.v2", // another major: the payload may differ
		"com.zoiko.pay.payment.refund.requested.v1",
		"com.zoiko.pay.payment.intent.created",
		"payment_intent.created",
	} {
		if r, _ := Route(typ); r != RouteUnknown {
			t.Errorf("%s: %v; want unknown", typ, r)
		}
	}
}

func TestPublicEventBodyRefusesUnavailableAndBadInput(t *testing.T) {
	now := time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC)
	created, _ := EntryByName("payment_intent.created")
	failed, _ := EntryByName("payment_intent.failed")
	if _, err := PublicEventBody(failed, "evt_1", "pi_1", "2026-12-19", "TEST", now); err == nil {
		t.Error("an unavailable entry made a body")
	}
	for _, c := range [][4]string{{"evt 1", "pi_1", "2026-12-19", "TEST"}, {"evt_1", "pi\n1", "2026-12-19", "TEST"}, {"evt_1", "pi_1", "", "TEST"}, {"evt_1", "pi_1", "2026-12-19", "test"}} {
		if _, err := PublicEventBody(created, c[0], c[1], c[2], c[3], now); err == nil {
			t.Errorf("%q: accepted", c)
		}
	}
	b, err := PublicEventBody(created, "evt_1", "pi_1", "2026-12-19", "LIVE", now)
	if err != nil || strings.Contains(string(b), "aggregate_version") || !strings.Contains(string(b), `"environment":"live"`) {
		t.Errorf("body = %s, %v", b, err)
	}
}
