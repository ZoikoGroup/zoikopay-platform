//go:build integration

package http_test

import (
	"strings"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/ids"
)

func TestHTTPMandates(t *testing.T) {
	s := server(t, headerAuth{})
	pm := ids.NewPublic(ids.PaymentMethod)
	at := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)
	body := `{"payment_method":"` + pm + `","customer_reference":"cust_42","currency":"GBP","max_amount_minor":"5000",` +
		`"interval":"month","description":"Gold plan monthly","consent_text":"I authorize monthly charges up to 50.00 GBP.",` +
		`"consented_at":"` + at + `"}`
	k := `"21111111-1111-4111-8111-111111111111"`

	t.Run("strict body and required key", func(t *testing.T) {
		if r := call(t, s, "POST", "/v1/mandates", "a", "", body); r.status != 400 || r.body["code"] != "idempotency_key_required" {
			t.Fatalf("no key: %d %s", r.status, r.raw)
		}
		for i, c := range []struct{ name, body string }{
			{"numeric cap", strings.Replace(body, `"max_amount_minor":"5000"`, `"max_amount_minor":5000`, 1)},
			{"unknown field", strings.Replace(body, `{`, `{"merchant_id":"mer_evil",`, 1)},
			{"bad interval", strings.Replace(body, `"month"`, `"week"`, 1)},
			{"missing time", strings.Replace(body, `,"consented_at":"`+at+`"`, ``, 1)},
		} {
			r := call(t, s, "POST", "/v1/mandates", "a", `"31111111-1111-4111-8111-11111111111`+string(rune('0'+i))+`"`, c.body)
			if r.status != 422 || r.body["code"] != "validation_error" {
				t.Errorf("%s: %d %s", c.name, r.status, r.raw)
			}
		}
	})

	r := call(t, s, "POST", "/v1/mandates", "a", k, body)
	if r.status != 201 || r.body["object"] != "mandate" || r.body["status"] != "active" || r.body["max_amount_minor"] != "5000" ||
		r.body["livemode"] != false || r.body["revoked_at"] != nil || r.body["payment_method"] != pm {
		t.Fatalf("create: %d %s", r.status, r.raw)
	}
	if _, has := r.body["consent_text"]; has {
		t.Fatalf("create response must not echo consent_text: %s", r.raw)
	}
	id, _ := r.body["id"].(string)
	if r.header.Get("Location") != "/v1/mandates/"+id {
		t.Fatalf("Location = %q", r.header.Get("Location"))
	}
	if again := call(t, s, "POST", "/v1/mandates", "a", k, body); again.status != 201 || again.body["id"] != id {
		t.Fatalf("replay: %d %s", again.status, again.raw)
	}
	if mm := call(t, s, "POST", "/v1/mandates", "a", k, strings.Replace(body, `"5000"`, `"6000"`, 1)); mm.status != 422 ||
		mm.body["code"] != "idempotency_fingerprint_mismatch" {
		t.Fatalf("mismatch: %d %s", mm.status, mm.raw)
	}

	g := call(t, s, "GET", "/v1/mandates/"+id, "a", "", "")
	if g.status != 200 || g.body["consent_text"] != "I authorize monthly charges up to 50.00 GBP." {
		t.Fatalf("get: %d %s", g.status, g.raw)
	}
	if o := call(t, s, "GET", "/v1/mandates/"+id, "b", "", ""); o.status != 404 || o.body["code"] != "resource_not_found" {
		t.Fatalf("other tenant get: %d %s", o.status, o.raw)
	}

	intent := `{"amount_minor":"4999","currency":"GBP","capture_method":"automatic","payment_method_token":"` + pm + `","mandate_id":"` + id + `"}`
	pi := call(t, s, "POST", "/v1/payment_intents", "a", `"41111111-1111-4111-8111-111111111111"`, intent)
	if pi.status != 201 || pi.body["mandate_id"] != id {
		t.Fatalf("intent with mandate: %d %s", pi.status, pi.raw)
	}
	plain := call(t, s, "POST", "/v1/payment_intents", "a", `"41111111-1111-4111-8111-111111111112"`, createBody)
	if v, has := plain.body["mandate_id"]; plain.status != 201 || !has || v != nil {
		t.Fatalf("plain intent mandate_id: %d %s", plain.status, plain.raw)
	}
	over := strings.Replace(intent, `"4999"`, `"5001"`, 1)
	if o := call(t, s, "POST", "/v1/payment_intents", "a", `"41111111-1111-4111-8111-111111111113"`, over); o.status != 422 || o.body["code"] != "validation_error" {
		t.Fatalf("over cap: %d %s", o.status, o.raw)
	}

	if nk := call(t, s, "POST", "/v1/mandates/"+id+"/revoke", "a", "", ""); nk.status != 400 || nk.body["code"] != "idempotency_key_required" {
		t.Fatalf("revoke without key: %d %s", nk.status, nk.raw)
	}
	rv := call(t, s, "POST", "/v1/mandates/"+id+"/revoke", "a", `"51111111-1111-4111-8111-111111111111"`, "")
	if rv.status != 200 || rv.body["status"] != "revoked" || rv.body["revoked_at"] == nil {
		t.Fatalf("revoke: %d %s", rv.status, rv.raw)
	}
	rv2 := call(t, s, "POST", "/v1/mandates/"+id+"/revoke", "a", `"51111111-1111-4111-8111-111111111112"`, "")
	if rv2.status != 200 || rv2.body["status"] != "revoked" || rv2.body["revoked_at"] != rv.body["revoked_at"] {
		t.Fatalf("second revoke: %d %s", rv2.status, rv2.raw)
	}
	if c := call(t, s, "POST", "/v1/payment_intents", "a", `"41111111-1111-4111-8111-111111111114"`, intent); c.status != 409 ||
		c.body["code"] != "operation_state_conflict" {
		t.Fatalf("intent under revoked mandate: %d %s", c.status, c.raw)
	}
	if bad := call(t, s, "GET", "/v1/mandates/mdt_nope", "a", "", ""); bad.status != 404 {
		t.Fatalf("malformed id: %d %s", bad.status, bad.raw)
	}
}
