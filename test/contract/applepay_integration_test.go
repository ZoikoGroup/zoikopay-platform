//go:build integration

package contract_test

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/zoiko/zoikopay/internal/connector"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/vault"
	vaultapp "github.com/zoiko/zoikopay/internal/vault/app"
)

const fakeAdyenHMACHex = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"

// vaultInstruments is cmd/execution's resolver: BC-04 asks the vault (over mTLS) what a token is and receives
// Apple's sealed paymentData only if the vault allowlists this workload.
type vaultInstruments struct{ c *vault.Client }

func (v vaultInstruments) ResolveInstrument(ctx context.Context, tenant db.Tenant, merchantID, tokenRef, intentID string) (string, []byte, error) {
	ins, err := v.c.DescribeInstrument(ctx, vault.Scope{
		Environment: tenant.Environment, CellID: tenant.CellID, LegalEntityID: tenant.LegalEntityID,
		TenantID: tenant.TenantID, MerchantID: merchantID, ClientID: "d2-execution", PrincipalID: "bc04-connector",
	}, tokenRef, intentID)
	return ins.MethodType, ins.WalletPaymentData, err
}

type adyenCall struct {
	Path, IdemKey, APIKey, Host string
	Body                        map[string]any
}

// fakeAdyen is a local stand-in for checkout-test.adyen.com that answers only as each scenario instructs.
type fakeAdyen struct {
	mu    sync.Mutex
	calls []adyenCall
	srv   *httptest.Server
	// payments answers POST /payments; nil means "authorized for the requested amount".
	payments func(call adyenCall) (int, string)
}

func newFakeAdyen(t *testing.T) *fakeAdyen {
	f := &fakeAdyen{}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		c := adyenCall{Path: r.URL.Path, IdemKey: r.Header.Get("Idempotency-Key"), APIKey: r.Header.Get("X-API-Key"), Host: r.Header.Get("X-Original-Host")}
		_ = json.Unmarshal(raw, &c.Body)
		f.mu.Lock()
		f.calls = append(f.calls, c)
		n := len(f.calls)
		answer := f.payments
		f.mu.Unlock()
		status, body := 201, fmt.Sprintf(`{"pspReference":"MOD%04d","status":"received"}`, n)
		if c.Path == "/v71/payments" {
			if answer != nil {
				status, body = answer(c)
			} else {
				am, _ := json.Marshal(c.Body["amount"])
				status, body = 200, fmt.Sprintf(`{"pspReference":"PSP%04d","resultCode":"Authorised","amount":%s}`, n, am) //nolint:misspell // Adyen wire value
			}
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeAdyen) client() *http.Client {
	target, _ := url.Parse(f.srv.URL)
	return &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		c := req.Clone(req.Context())
		c.Header.Set("X-Original-Host", req.URL.Host)
		c.URL.Scheme, c.URL.Host = target.Scheme, target.Host
		return http.DefaultTransport.RoundTrip(c)
	})}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func (f *fakeAdyen) count(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if strings.HasPrefix(c.Path, path) {
			n++
		}
	}
	return n
}

// find returns the idx-th call whose path starts with prefix.
func (f *fakeAdyen) find(t *testing.T, prefix string, idx int) adyenCall {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.calls {
		if strings.HasPrefix(c.Path, prefix) {
			if idx == 0 {
				return c
			}
			idx--
		}
	}
	t.Fatalf("no Adyen call %q", prefix)
	return adyenCall{}
}

func (f *fakeAdyen) last(t *testing.T, suffix string) adyenCall {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := len(f.calls) - 1; i >= 0; i-- {
		if strings.HasSuffix(f.calls[i].Path, suffix) {
			return f.calls[i]
		}
	}
	t.Fatalf("no Adyen call ending %q", suffix)
	return adyenCall{}
}

// sendWebhook posts a signed Adyen notification to BC-04's webhook route.
func (f *fakeAdyen) sendWebhook(t *testing.T, ctx context.Context, cli *http.Client, base string, item map[string]any, sign bool) (int, string) {
	t.Helper()
	item["merchantAccountCode"] = "ZoikoPayTEST"
	key, _ := hex.DecodeString(fakeAdyenHMACHex)
	sig := connector.AdyenHMACSignature(item, key)
	if !sign {
		sig = "Zm9yZ2VkLXNpZ25hdHVyZS1mb3JnZWQtc2lnbmF0dXJlLTEyMzQ="
	}
	item["additionalData"] = map[string]any{"hmacSignature": sig}
	raw, _ := json.Marshal(map[string]any{"live": "false", "notificationItems": []any{map[string]any{"NotificationRequestItem": item}}})
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, base+"/v1/connector/webhooks/"+connector.AdyenConnectorID, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	// Unsigned tenant headers must be ignored: the connector's binding decides the tenant.
	req.Header.Set("X-Zoiko-Tenant-Id", "ten_attacker")
	resp, err := cli.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

func loadApplePayTokens(t *testing.T, dir string) []map[string]any {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, "tokens.json")) //nolint:gosec // fixed fixture path
	if err != nil {
		t.Fatal(err)
	}
	var out []map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

type applePayHarness struct {
	doExec   func(method, path, body, idem string) (int, map[string]any)
	tokenize func(map[string]any) vaultapp.TokenizedOutput
	adyen    *fakeAdyen
	apTokens []map[string]any
	webhook  func(item map[string]any) (int, string)
	forged   func(item map[string]any) (int, string)
}

func idem(n int) string { return fmt.Sprintf("0196f300-0000-7000-8000-a%011d", n) }

func applePayLifecycle(t *testing.T, h applePayHarness) {
	t.Helper()
	next := 0
	newIntent := func(amount, capture string) (string, string) {
		t.Helper()
		tok := h.tokenize(map[string]any{"method_type": "apple_pay", "apple_pay": h.apTokens[next]})
		next++
		st, pi := h.doExec(http.MethodPost, "/v1/payment_intents",
			`{"amount_minor":"`+amount+`","currency":"GBP","capture_method":"`+capture+`","payment_method_token":"`+tok.TokenRef+`"}`, idem(100+next))
		if st != http.StatusCreated {
			t.Fatalf("create Apple Pay intent = %d %v", st, pi)
		}
		return pi["id"].(string), tok.TokenRef
	}
	status := func(id string) string {
		_, got := h.doExec(http.MethodGet, "/v1/payment_intents/"+id, "", "")
		return fmt.Sprint(got["status"])
	}
	ref := func(c adyenCall) string { return strings.SplitN(fmt.Sprint(c.Body["reference"]), ":", 3)[2] }

	t.Run("manual capture, capture webhook, refunds with cap and idempotency", func(t *testing.T) {
		id, tokRef := newIntent("4000", "manual")
		if st, _ := h.doExec(http.MethodPost, "/v1/payment_intents/"+id+"/confirm", `{}`, idem(1)); st != http.StatusAccepted {
			t.Fatalf("confirm = %d", st)
		}
		auth := h.adyen.last(t, "/payments")
		if add, _ := auth.Body["additionalData"].(map[string]any); add["manualCapture"] != "true" {
			t.Fatalf("manual capture not requested: %v", auth.Body)
		}
		if s := status(id); s != "requires_capture" {
			t.Fatalf("after authorization = %s", s)
		}
		// Confirm replay with the same key: same answer, no second charge.
		before := h.adyen.count("/v71/payments")
		if st, _ := h.doExec(http.MethodPost, "/v1/payment_intents/"+id+"/confirm", `{}`, idem(1)); st >= 400 {
			t.Fatalf("confirm replay = %d", st)
		}
		if h.adyen.count("/v71/payments") != before {
			t.Fatal("confirm replay reached the processor again")
		}
		// The single-use token cannot pay a second intent.
		if st, _ := h.doExec(http.MethodPost, "/v1/payment_intents",
			`{"amount_minor":"100","currency":"GBP","capture_method":"automatic","payment_method_token":"`+tokRef+`"}`, idem(2)); st == http.StatusCreated {
			t.Fatal("consumed Apple Pay token was accepted again")
		}

		if st, body := h.doExec(http.MethodPost, "/v1/payment_intents/"+id+"/capture", `{"amount_minor":"4000"}`, idem(3)); st != http.StatusAccepted {
			t.Fatalf("capture = %d %v", st, body)
		}
		capCall := h.adyen.last(t, "/captures")
		if !strings.HasPrefix(capCall.Path, "/v71/payments/PSP") || capCall.Body["amount"].(map[string]any)["value"] != float64(4000) {
			t.Fatalf("capture request = %+v", capCall)
		}
		pspAuth := strings.TrimSuffix(strings.TrimPrefix(capCall.Path, "/v71/payments/"), "/captures")
		if s := status(id); s == "succeeded" {
			t.Fatal("capture must wait for the CAPTURE webhook")
		}
		if st, body := h.webhook(map[string]any{"pspReference": "CAPPSP1", "originalReference": pspAuth, "merchantReference": "zp:C:" + ref(capCall),
			"amount": map[string]any{"value": 4000, "currency": "GBP"}, "eventCode": "CAPTURE", "success": "true"}); st != 200 || body != "[accepted]" {
			t.Fatalf("capture webhook = %d %s", st, body)
		}
		if s := status(id); s != "succeeded" {
			t.Fatalf("after CAPTURE webhook = %s", s)
		}

		st, r1 := h.doExec(http.MethodPost, "/v1/payment_intents/"+id+"/refunds", `{"amount_minor":"2500","reason":"requested_by_customer"}`, idem(4))
		if st != http.StatusAccepted {
			t.Fatalf("refund = %d %v", st, r1)
		}
		refCall := h.adyen.last(t, "/refunds")
		if refCall.Path != "/v71/payments/"+pspAuth+"/refunds" {
			t.Fatalf("refund sent to %s", refCall.Path)
		}
		// Same key replays the same refund; nothing new reaches the processor.
		refunds := h.adyen.count("/v71/payments/" + pspAuth + "/refunds")
		if st2, r1b := h.doExec(http.MethodPost, "/v1/payment_intents/"+id+"/refunds", `{"amount_minor":"2500","reason":"requested_by_customer"}`, idem(4)); st2 >= 400 || r1b["id"] != r1["id"] {
			t.Fatalf("refund replay = %d %v", st2, r1b)
		}
		if h.adyen.count("/v71/payments/"+pspAuth+"/refunds") != refunds {
			t.Fatal("refund replay reached the processor again")
		}
		// 2500 pending + 2000 would exceed 4000: refused before reaching the processor.
		if st3, _ := h.doExec(http.MethodPost, "/v1/payment_intents/"+id+"/refunds", `{"amount_minor":"2000","reason":"requested_by_customer"}`, idem(5)); st3 < 400 {
			t.Fatalf("over-refund accepted (%d)", st3)
		}
		if h.adyen.count("/v71/payments/"+pspAuth+"/refunds") != refunds {
			t.Fatal("over-refund reached the processor")
		}
		if st, body := h.webhook(map[string]any{"pspReference": "REFPSP1", "originalReference": pspAuth, "merchantReference": "zp:R:" + ref(refCall),
			"amount": map[string]any{"value": 2500, "currency": "GBP"}, "eventCode": "REFUND", "success": "true"}); st != 200 {
			t.Fatalf("refund webhook = %d %s", st, body)
		}
		_, rGot := h.doExec(http.MethodGet, "/v1/refunds/"+fmt.Sprint(r1["id"]), "", "")
		if rGot["status"] != "succeeded" {
			t.Fatalf("refund after webhook = %v", rGot)
		}
		// Redelivered webhook is acknowledged and ignored.
		if st, _ := h.webhook(map[string]any{"pspReference": "REFPSP1", "originalReference": pspAuth, "merchantReference": "zp:R:" + ref(refCall),
			"amount": map[string]any{"value": 2500, "currency": "GBP"}, "eventCode": "REFUND", "success": "true"}); st != 200 {
			t.Fatalf("duplicate webhook = %d", st)
		}
	})

	t.Run("issuer refusal fails the payment", func(t *testing.T) {
		h.adyen.mu.Lock()
		h.adyen.payments = func(adyenCall) (int, string) {
			return 200, `{"pspReference":"PSPREF","resultCode":"Refused","refusalReason":"Refused","refusalReasonCode":"2"}`
		}
		h.adyen.mu.Unlock()
		defer func() { h.adyen.mu.Lock(); h.adyen.payments = nil; h.adyen.mu.Unlock() }()
		id, _ := newIntent("1500", "automatic")
		h.doExec(http.MethodPost, "/v1/payment_intents/"+id+"/confirm", `{}`, idem(10))
		if s := status(id); s != "failed" {
			t.Fatalf("refused payment status = %s", s)
		}
	})

	t.Run("processor timeout stays unknown until the AUTHORISATION webhook", func(t *testing.T) {
		h.adyen.mu.Lock()
		h.adyen.payments = func(adyenCall) (int, string) { return 503, `{}` }
		h.adyen.mu.Unlock()
		id, _ := newIntent("2100", "automatic")
		before := h.adyen.count("/v71/payments")
		h.doExec(http.MethodPost, "/v1/payment_intents/"+id+"/confirm", `{}`, idem(20))
		h.adyen.mu.Lock()
		h.adyen.payments = nil
		h.adyen.mu.Unlock()
		if got := h.adyen.count("/v71/payments") - before; got != 2 {
			t.Fatalf("want one retry with the same key, got %d calls", got)
		}
		retry1, retry2 := h.adyen.find(t, "/v71/payments", before), h.adyen.find(t, "/v71/payments", before+1)
		if retry1.IdemKey != retry2.IdemKey {
			t.Fatal("retry used a different Idempotency-Key")
		}
		if s := status(id); s == "succeeded" || s == "failed" {
			t.Fatalf("unknown outcome resolved without evidence: %s", s)
		}
		// Unknown instruction keys are not acknowledged (Adyen retries later).
		if st, _ := h.webhook(map[string]any{"pspReference": "PSPX", "merchantReference": "zp:A:0196f300-0000-7000-8000-ffffffffffff",
			"amount": map[string]any{"value": 2100, "currency": "GBP"}, "eventCode": "AUTHORISATION", "success": "true"}); st == 200 {
			t.Fatal("webhook for an unknown instruction was acknowledged")
		}
		if st, body := h.webhook(map[string]any{"pspReference": "PSPLATE", "merchantReference": "zp:A:" + ref(retry1),
			"amount": map[string]any{"value": 2100, "currency": "GBP"}, "eventCode": "AUTHORISATION", "success": "true"}); st != 200 {
			t.Fatalf("authorisation webhook = %d %s", st, body)
		}
		if s := status(id); s != "succeeded" {
			t.Fatalf("after AUTHORISATION webhook = %s", s)
		}
	})

	t.Run("forged webhook is refused and changes nothing", func(t *testing.T) {
		id, _ := newIntent("900", "automatic")
		h.adyen.mu.Lock()
		h.adyen.payments = func(adyenCall) (int, string) { return 200, `{"pspReference":"PSPPEND","resultCode":"Pending"}` }
		h.adyen.mu.Unlock()
		h.doExec(http.MethodPost, "/v1/payment_intents/"+id+"/confirm", `{}`, idem(30))
		h.adyen.mu.Lock()
		h.adyen.payments = nil
		h.adyen.mu.Unlock()
		pending := h.adyen.last(t, "/payments")
		item := map[string]any{"pspReference": "PSPPEND", "merchantReference": "zp:A:" + ref(pending),
			"amount": map[string]any{"value": 900, "currency": "GBP"}, "eventCode": "AUTHORISATION", "success": "true"}
		if st, _ := h.forged(item); st == 200 {
			t.Fatal("forged webhook acknowledged")
		}
		if s := status(id); s == "succeeded" {
			t.Fatal("forged webhook changed the payment")
		}
	})
}
