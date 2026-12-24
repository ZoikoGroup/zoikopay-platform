package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
	"time"
)

// The 04-07 §6.2 deterministic vector (fictional). The vector's body is in the
// spec's companion ZIP, not in the repository; its published SHA-256 is enough,
// because the signing base carries only the body digest.
const (
	vecEndpoint  = "we_demo_001"
	vecEvent     = "evt_demo_001"
	vecDelivery  = "dlv_demo_001"
	vecKeyID     = "kid_demo_001"
	vecTimestamp = int64(1794020400)
	vecSecret    = "whsec_TEST_ONLY_NOT_FOR_PRODUCTION_2026" //nolint:gosec // G101: the fictional 04-07 §6.2 test vector, not a credential
	vecBodySHA   = "964c26cc3ae8b940c229457eddcc634d850db62eb0b5779bbd4362b6dd595df5"
	vecSignature = "7UnJkkqiu2UUNVUm1BB7jhyG_1b2uvW6W2-LURilZ1c"
)

func vectorMessage(t *testing.T) Message {
	t.Helper()
	raw, err := hex.DecodeString(vecBodySHA)
	if err != nil || len(raw) != 32 {
		t.Fatal("bad vector digest")
	}
	m := Message{Timestamp: vecTimestamp, EndpointID: vecEndpoint, EventID: vecEvent, DeliveryID: vecDelivery}
	copy(m.BodySHA256[:], raw)
	return m
}

func TestSignMatches0407Vector(t *testing.T) {
	m := vectorMessage(t)
	base, err := SigningBase(m)
	if err != nil {
		t.Fatal(err)
	}
	want := "zoikopay.webhook.v1\n1794020400\nwe_demo_001\nevt_demo_001\ndlv_demo_001\n" + vecBodySHA + "\n"
	if string(base) != want {
		t.Fatalf("signing base = %q", base)
	}
	sig, err := Sign([]byte(vecSecret), m)
	if err != nil || sig != vecSignature {
		t.Fatalf("signature = %q, %v; want the 04-07 §6.2 value", sig, err)
	}
	if h := SignatureHeader(vecTimestamp, vecKeyID, sig); h != "v1,t=1794020400,kid=kid_demo_001,sig="+vecSignature {
		t.Fatalf("header = %q", h)
	}
}

func TestSignUsesTheExactBodyBytes(t *testing.T) {
	body := []byte(`{"id":"evt_demo_001","status":"PROCESSING"}` + "\n")
	m := NewMessage(vecTimestamp, vecEndpoint, vecEvent, vecDelivery, body)
	if m.BodySHA256 != sha256.Sum256(body) {
		t.Fatal("digest not of the raw body")
	}
	a, _ := Sign([]byte(vecSecret), m)
	for _, changed := range [][]byte{
		[]byte(`{"id":"evt_demo_001","status":"SUCCEEDED"}` + "\n"),   // 04-07 §12: status changed
		[]byte(`{"id":"evt_demo_001","status":"PROCESSING"}`),         // trailing LF removed
		[]byte(`{"id": "evt_demo_001","status":"PROCESSING"}` + "\n"), // whitespace
	} {
		b, _ := Sign([]byte(vecSecret), NewMessage(vecTimestamp, vecEndpoint, vecEvent, vecDelivery, changed))
		if a == b {
			t.Fatalf("a changed body %q kept the signature", changed)
		}
	}
}

func TestSigningRefusesInjectedIdentifiers(t *testing.T) {
	for _, id := range []string{"", "we_1\nevt_2", "we 1", "we_1,kid=x", strings.Repeat("a", 65)} {
		if _, err := Sign([]byte(vecSecret), Message{Timestamp: 1, EndpointID: id, EventID: vecEvent, DeliveryID: vecDelivery}); !errors.Is(err, ErrSigningInput) {
			t.Errorf("endpoint id %q: err = %v", id, err)
		}
	}
	if _, err := Sign(nil, vectorMessage(t)); !errors.Is(err, ErrSigningInput) {
		t.Error("empty secret accepted")
	}
	if _, err := Sign([]byte(vecSecret), Message{EndpointID: vecEndpoint, EventID: vecEvent, DeliveryID: vecDelivery}); !errors.Is(err, ErrSigningInput) {
		t.Error("zero timestamp accepted")
	}
}

func TestParseSignatureHeaderGrammar(t *testing.T) {
	good := "v1,t=1794020400,kid=kid_demo_001,sig=" + vecSignature
	if p, err := ParseSignatureHeader(good); err != nil || p.Timestamp != vecTimestamp || p.KeyID != vecKeyID || p.Sig != vecSignature {
		t.Fatalf("good header: %+v, %v", p, err)
	}
	bad := map[string]string{
		"empty":             "",
		"no version":        "t=1794020400,kid=kid_demo_001,sig=" + vecSignature,
		"other version":     "v2,t=1794020400,kid=kid_demo_001,sig=" + vecSignature,
		"duplicate t":       "v1,t=1794020400,t=1794020401,sig=" + vecSignature,
		"duplicate sig":     "v1,t=1794020400,sig=" + vecSignature + ",sig=" + vecSignature,
		"extra field":       good + ",alg=sha1",
		"missing kid":       "v1,t=1794020400,x=1,sig=" + vecSignature,
		"empty kid":         "v1,t=1794020400,kid=,sig=" + vecSignature,
		"negative t":        "v1,t=-1794020400,kid=kid_demo_001,sig=" + vecSignature,
		"plus t":            "v1,t=+1794020400,kid=kid_demo_001,sig=" + vecSignature,
		"leading zero t":    "v1,t=01794020400,kid=kid_demo_001,sig=" + vecSignature,
		"padded sig":        "v1,t=1794020400,kid=kid_demo_001,sig=" + vecSignature + "=",
		"hex sig":           "v1,t=1794020400,kid=kid_demo_001,sig=" + strings.Repeat("ab", 32),
		"spaces":            "v1, t=1794020400, kid=kid_demo_001, sig=" + vecSignature,
		"too long":          good + strings.Repeat("x", 300),
		"stripe-style form": "t=1794020400,v1=" + strings.Repeat("ab", 32),
	}
	for name, h := range bad {
		if _, err := ParseSignatureHeader(h); !errors.Is(err, ErrSignatureMalformed) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

func TestVerifyAsAReceiver(t *testing.T) {
	body := []byte(`{"id":"evt_demo_001"}`)
	now := time.Unix(vecTimestamp, 0)
	sig, err := Sign([]byte(vecSecret), NewMessage(vecTimestamp, vecEndpoint, vecEvent, vecDelivery, body))
	if err != nil {
		t.Fatal(err)
	}
	ok := Receipt{Header: SignatureHeader(vecTimestamp, vecKeyID, sig), EndpointID: vecEndpoint, EventID: vecEvent, DeliveryID: vecDelivery, Body: body}
	secrets := map[string][]byte{vecKeyID: []byte(vecSecret)}
	if err := Verify(ok, secrets, now); err != nil {
		t.Fatalf("valid request rejected: %v", err)
	}
	// Both keys accepted during a roll (45.3): the receiver knows both key IDs.
	if err := Verify(ok, map[string][]byte{"kid_new": []byte("whsec_other"), vecKeyID: []byte(vecSecret)}, now); err != nil {
		t.Fatalf("overlap: %v", err)
	}

	cases := map[string]struct {
		r       Receipt
		secrets map[string][]byte
		now     time.Time
		want    error
	}{
		"wrong endpoint id (04-07 §12)": {with(ok, func(r *Receipt) { r.EndpointID = "we_demo_002" }), secrets, now, ErrSignatureMismatch},
		"wrong delivery id":             {with(ok, func(r *Receipt) { r.DeliveryID = "dlv_demo_002" }), secrets, now, ErrSignatureMismatch},
		"wrong event id":                {with(ok, func(r *Receipt) { r.EventID = "evt_demo_002" }), secrets, now, ErrSignatureMismatch},
		"changed body":                  {with(ok, func(r *Receipt) { r.Body = []byte(`{"id":"evt_demo_002"}`) }), secrets, now, ErrSignatureMismatch},
		"wrong secret":                  {ok, map[string][]byte{vecKeyID: []byte("whsec_wrong")}, now, ErrSignatureMismatch},
		"revoked key":                   {ok, map[string][]byte{"kid_other": []byte(vecSecret)}, now, ErrSignatureKey},
		"older than 300 s":              {ok, secrets, now.Add(301 * time.Second), ErrSignatureStale},
		"from the future":               {ok, secrets, now.Add(-301 * time.Second), ErrSignatureStale},
	}
	for name, c := range cases {
		if err := Verify(c.r, c.secrets, c.now); !errors.Is(err, c.want) {
			t.Errorf("%s: err = %v, want %v", name, err, c.want)
		}
	}
	if err := Verify(ok, secrets, now.Add(300*time.Second)); err != nil {
		t.Errorf("exactly 300 s old must pass: %v", err)
	}
}

func with(r Receipt, f func(*Receipt)) Receipt { f(&r); return r }
