package adapters

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/zoiko/zoikopay/internal/connector/domain"
)

const testHMACHex = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"

// fakeAdyen stands in for checkout-test.adyen.com. Requests still name the TEST host; the transport
// redirects them here.
type fakeAdyen struct {
	mu       sync.Mutex
	requests []recorded
	reply    func(path string, body map[string]any, n int) (int, string)
}

type recorded struct {
	Path, IdemKey, APIKey, Host string
	Body                        map[string]any
}

func (f *fakeAdyen) adapter(t *testing.T, mutate ...func(*AdyenConfig)) *AdyenAdapter {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		f.mu.Lock()
		f.requests = append(f.requests, recorded{Path: r.URL.Path, IdemKey: r.Header.Get("Idempotency-Key"), APIKey: r.Header.Get("X-API-Key"), Host: r.Header.Get("X-Original-Host"), Body: body})
		n := len(f.requests)
		f.mu.Unlock()
		status, out := f.reply(r.URL.Path, body, n)
		w.WriteHeader(status)
		_, _ = io.WriteString(w, out)
	}))
	t.Cleanup(srv.Close)
	target, _ := url.Parse(srv.URL)
	cfg := AdyenConfig{
		APIKey: "test_api_key", MerchantAccount: "ZoikoTEST", HMACKeyHex: testHMACHex,
		Scope:      domain.WebhookScope{Environment: "TEST", TenantID: "ten_1", CellID: "cell_uk_01", LegalEntityID: "le_uk"},
		HTTPClient: &http.Client{Transport: redirect{target: target}},
	}
	for _, m := range mutate {
		m(&cfg)
	}
	a, err := NewAdyenTestAdapter(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

type redirect struct{ target *url.URL }

func (r redirect) RoundTrip(req *http.Request) (*http.Response, error) {
	c := req.Clone(req.Context())
	c.Header.Set("X-Original-Host", req.URL.Host)
	c.URL.Scheme, c.URL.Host = r.target.Scheme, r.target.Host
	return http.DefaultTransport.RoundTrip(c)
}

const instrKey = "0196f300-0000-7000-8000-00000000abcd"

func confirmReq(capture string) domain.AttemptRequest {
	return domain.AttemptRequest{
		OperationID: "op_1", OperationKind: "CONFIRM", ProviderInstructionKey: instrKey, AmountMinor: 1299, Currency: "GBP",
		CaptureMethod: capture, PaymentMethodTokenRef: "pmt_x", Environment: "TEST", MethodType: domain.MethodApplePay,
		WalletPaymentData: []byte(`{"version":"EC_v1","data":"ZGF0YQ==","signature":"c2ln","header":{"transactionId":"ab"}}`),
	}
}

func TestAdyenRefusesNonTestHostAndMissingScope(t *testing.T) {
	base := AdyenConfig{APIKey: "k", MerchantAccount: "ZoikoTEST", HMACKeyHex: testHMACHex,
		Scope: domain.WebhookScope{Environment: "TEST", TenantID: "t", CellID: "c", LegalEntityID: "l"}}
	for name, mut := range map[string]func(*AdyenConfig){
		"live host":   func(c *AdyenConfig) { c.BaseURL = "https://checkout-live.adyen.com/v71" },
		"plain http":  func(c *AdyenConfig) { c.BaseURL = "http://checkout-test.adyen.com/v71" },
		"no scope":    func(c *AdyenConfig) { c.Scope = domain.WebhookScope{} },
		"live scope":  func(c *AdyenConfig) { c.Scope.Environment = "LIVE" },
		"bad hmac":    func(c *AdyenConfig) { c.HMACKeyHex = "zz" },
		"no api key":  func(c *AdyenConfig) { c.APIKey = " " },
		"bad account": func(c *AdyenConfig) { c.MerchantAccount = "a b" },
	} {
		cfg := base
		mut(&cfg)
		if _, err := NewAdyenTestAdapter(cfg); err == nil {
			t.Errorf("%s: expected refusal", name)
		}
	}
	if a, err := NewAdyenTestAdapter(base); err != nil || a.Profile().LiveEnabled || a.Profile().SupportedMethods[0] != domain.MethodApplePay {
		t.Fatalf("valid config refused or wrong profile: %v", err)
	}
}

func TestAdyenAuthorizeWireFormatAndOutcomes(t *testing.T) {
	ctx := context.Background()
	f := &fakeAdyen{reply: func(string, map[string]any, int) (int, string) {
		return 200, `{"pspReference":"PSP1","resultCode":"Authorised","amount":{"currency":"GBP","value":1299}}` //nolint:misspell // Adyen wire value
	}}
	a := f.adapter(t)

	// Without the vault-released payload nothing is sent.
	noPayload := confirmReq("AUTOMATIC")
	noPayload.WalletPaymentData = nil
	if _, err := a.Authorize(ctx, noPayload); !errors.Is(err, domain.ErrPayloadUnavailable) || len(f.requests) != 0 {
		t.Fatalf("payload-less authorize = %v, sent %d", err, len(f.requests))
	}
	card := confirmReq("AUTOMATIC")
	card.MethodType = "card"
	if _, err := a.Authorize(ctx, card); !errors.Is(err, domain.ErrPayloadUnavailable) {
		t.Fatalf("non-Apple Pay authorize = %v", err)
	}

	res, err := a.Authorize(ctx, confirmReq("AUTOMATIC"))
	if err != nil || res.Outcome != domain.OutcomeExecutionSuccess || res.ProviderReference != "PSP1" || res.AmountMinor != 1299 || res.Currency != "GBP" {
		t.Fatalf("authorized = %+v, %v", res, err)
	}
	r := f.requests[0]
	if r.Path != "/v71/payments" || r.IdemKey != instrKey || r.APIKey != "test_api_key" || r.Host != AdyenTestHost {
		t.Fatalf("request = %+v", r)
	}
	pm, _ := r.Body["paymentMethod"].(map[string]any)
	tok, _ := base64.StdEncoding.DecodeString(pm["applePayToken"].(string))
	if pm["type"] != "applepay" || string(tok) != string(confirmReq("").WalletPaymentData) {
		t.Fatalf("paymentMethod = %v", pm)
	}
	if r.Body["reference"] != "zp:A:"+instrKey || r.Body["captureDelayHours"] != float64(0) || r.Body["merchantAccount"] != "ZoikoTEST" {
		t.Fatalf("body = %v", r.Body)
	}

	// Manual capture -> authorized only.
	res, _ = a.Authorize(ctx, confirmReq("MANUAL"))
	if res.Outcome != domain.OutcomeAuthorized {
		t.Fatalf("manual = %+v", res)
	}
	if add, _ := f.requests[1].Body["additionalData"].(map[string]any); add["manualCapture"] != "true" || f.requests[1].Body["reference"] != "zp:M:"+instrKey {
		t.Fatalf("manual body = %v", f.requests[1].Body)
	}

	cases := map[string]struct {
		status int
		body   string
		want   string
	}{
		"refused":           {200, `{"pspReference":"P","resultCode":"Refused","refusalReasonCode":"2"}`, domain.OutcomeDeclinedFinal},
		"error":             {200, `{"pspReference":"P","resultCode":"Error"}`, domain.OutcomeNoEffectProven},
		"pending":           {200, `{"pspReference":"P","resultCode":"Pending"}`, domain.OutcomePending},
		"authorized no amt": {200, `{"pspReference":"P","resultCode":"Authorised"}`, domain.OutcomePending}, //nolint:misspell // Adyen wire value
		"validation 422":    {422, `{"status":422,"message":"Invalid token"}`, domain.OutcomeNoEffectProven},
		"unauthorized 401":  {401, ``, domain.OutcomeNoEffectProven},
		"odd result":        {200, `{"resultCode":"Weird"}`, domain.OutcomeUnknown},
	}
	for name, tc := range cases {
		g := &fakeAdyen{reply: func(string, map[string]any, int) (int, string) { return tc.status, tc.body }}
		res, err := g.adapter(t).Authorize(ctx, confirmReq("AUTOMATIC"))
		if err != nil || res.Outcome != tc.want {
			t.Errorf("%s: got %+v %v, want %s", name, res, err, tc.want)
		}
	}
}

func TestAdyenRetriesOnceWithSameKeyThenUnknown(t *testing.T) {
	ctx := context.Background()
	f := &fakeAdyen{reply: func(string, map[string]any, int) (int, string) { return 503, `{}` }}
	res, err := f.adapter(t).Authorize(ctx, confirmReq("AUTOMATIC"))
	if err != nil || res.Outcome != domain.OutcomeUnknown || len(f.requests) != 2 || f.requests[0].IdemKey != f.requests[1].IdemKey {
		t.Fatalf("5xx twice = %+v %v (%d requests)", res, err, len(f.requests))
	}
	g := &fakeAdyen{reply: func(_ string, _ map[string]any, n int) (int, string) {
		if n == 1 {
			return 500, `{}`
		}
		return 200, `{"pspReference":"PSP9","resultCode":"Authorised","amount":{"currency":"GBP","value":1299}}` //nolint:misspell // Adyen wire value
	}}
	if res, _ := g.adapter(t).Authorize(ctx, confirmReq("AUTOMATIC")); res.Outcome != domain.OutcomeExecutionSuccess || len(g.requests) != 2 {
		t.Fatalf("retry then success = %+v", res)
	}
	// Inquiry never re-sends the payment.
	inq, _ := g.adapter(t).Inquire(ctx, domain.InquiryRequest{ProviderInstructionKey: instrKey, OperationKind: "CONFIRM"})
	if inq.Outcome != domain.OutcomeUnknown {
		t.Fatalf("inquire = %+v", inq)
	}
}

func TestAdyenModifications(t *testing.T) {
	ctx := context.Background()
	f := &fakeAdyen{reply: func(path string, _ map[string]any, _ int) (int, string) {
		return 201, `{"pspReference":"MOD1","status":"received"}`
	}}
	a := f.adapter(t)
	base := domain.AttemptRequest{ProviderInstructionKey: instrKey, AmountMinor: 500, Currency: "GBP", Environment: "TEST"}

	noRef := base
	if _, err := a.Capture(ctx, noRef); err == nil || len(f.requests) != 0 {
		t.Fatal("capture without pspReference must not be sent")
	}
	withRef := base
	withRef.TargetProviderRef = "PSP1"
	for name, call := range map[string]func(context.Context, domain.AttemptRequest) (domain.NormalizedResult, error){
		"captures": a.Capture, "cancels": a.Void, "refunds": a.Refund,
	} {
		res, err := call(ctx, withRef)
		last := f.requests[len(f.requests)-1]
		if err != nil || res.Outcome != domain.OutcomePending || last.Path != "/v71/payments/PSP1/"+name || last.IdemKey != instrKey {
			t.Fatalf("%s = %+v %v %+v", name, res, err, last)
		}
	}
	g := &fakeAdyen{reply: func(string, map[string]any, int) (int, string) { return 422, `{"message":"not capturable"}` }}
	if res, _ := g.adapter(t).Capture(ctx, withRef); res.Outcome != domain.OutcomeCaptureNoEffect {
		t.Fatalf("rejected capture = %+v", res)
	}
	h := &fakeAdyen{reply: func(string, map[string]any, int) (int, string) { return 502, `` }}
	if res, _ := h.adapter(t).Capture(ctx, withRef); res.Outcome != domain.OutcomeCaptureUnknown {
		t.Fatalf("unanswered capture = %+v", res)
	}
}

func notification(t *testing.T, live, account, ref, event, success string, sign bool) []byte {
	t.Helper()
	item := map[string]any{
		"pspReference": "PSP1", "merchantAccountCode": account, "merchantReference": ref,
		"amount": map[string]any{"value": float64(1299), "currency": "GBP"}, "eventCode": event, "success": success,
	}
	key, _ := hex.DecodeString(testHMACHex)
	sig := "AAAA"
	if sign {
		sig = AdyenHMACSignature(item, key)
	}
	item["additionalData"] = map[string]any{"hmacSignature": sig}
	raw, _ := json.Marshal(map[string]any{"live": live, "notificationItems": []any{map[string]any{"NotificationRequestItem": item}}})
	return raw
}

func TestAdyenWebhookVerification(t *testing.T) {
	a := (&fakeAdyen{reply: func(string, map[string]any, int) (int, string) { return 200, `{}` }}).adapter(t)
	ok := func(ref, event, success string) domain.WebhookObservation {
		t.Helper()
		obs, err := a.VerifyWebhook(nil, notification(t, "false", "ZoikoTEST", ref, event, success, true))
		if err != nil {
			t.Fatalf("%s %s: %v", ref, event, err)
		}
		return obs
	}
	obs := ok("zp:A:"+instrKey, "AUTHORISATION", "true")
	if obs.Outcome != domain.OutcomeExecutionSuccess || obs.ProviderInstructionKey != instrKey || obs.AmountMinor != 1299 || obs.ProviderReference != "PSP1" || obs.OperationID != "" {
		t.Fatalf("auth webhook = %+v", obs)
	}
	for _, tc := range []struct{ ref, event, success, want string }{
		{"zp:M:" + instrKey, "AUTHORISATION", "true", domain.OutcomeAuthorized},
		{"zp:A:" + instrKey, "AUTHORISATION", "false", domain.OutcomeDeclinedFinal},
		{"zp:C:" + instrKey, "CAPTURE", "true", domain.OutcomeCaptureConfirmed},
		{"zp:C:" + instrKey, "CAPTURE_FAILED", "true", domain.OutcomeCaptureNoEffect},
		{"zp:V:" + instrKey, "CANCELLATION", "true", domain.OutcomeVoidConfirmed},
		{"zp:R:" + instrKey, "REFUND", "true", domain.OutcomeExecutionSuccess},
		{"zp:R:" + instrKey, "REFUND", "false", domain.OutcomeDeclinedFinal},
		{"zp:R:" + instrKey, "REFUND_FAILED", "true", domain.OutcomeDeclinedFinal},
	} {
		if got := ok(tc.ref, tc.event, tc.success); got.Outcome != tc.want {
			t.Errorf("%s %s %s = %s, want %s", tc.ref, tc.event, tc.success, got.Outcome, tc.want)
		}
	}
	if _, err := a.VerifyWebhook(nil, notification(t, "false", "ZoikoTEST", "zp:A:"+instrKey, "AUTHORISATION", "true", false)); !errors.Is(err, domain.ErrInvalidWebhookSig) {
		t.Fatalf("bad HMAC = %v", err)
	}
	if _, err := a.VerifyWebhook(nil, notification(t, "true", "ZoikoTEST", "zp:A:"+instrKey, "AUTHORISATION", "true", true)); !errors.Is(err, domain.ErrLiveBlocked) {
		t.Fatalf("live = %v", err)
	}
	if _, err := a.VerifyWebhook(nil, notification(t, "false", "OtherAccount", "zp:A:"+instrKey, "AUTHORISATION", "true", true)); !errors.Is(err, domain.ErrInvalidWebhookSig) {
		t.Fatalf("foreign account = %v", err)
	}
	if _, err := a.VerifyWebhook(nil, notification(t, "false", "ZoikoTEST", "order-123", "AUTHORISATION", "true", true)); !errors.Is(err, domain.ErrIgnoredWebhook) {
		t.Fatalf("non-Zoiko reference = %v", err)
	}
	if _, err := a.VerifyWebhook(nil, notification(t, "false", "ZoikoTEST", "zp:A:"+instrKey, "REPORT_AVAILABLE", "true", true)); !errors.Is(err, domain.ErrIgnoredWebhook) {
		t.Fatalf("report = %v", err)
	}
	if _, err := a.VerifyWebhook(nil, []byte(`{"live":"false","notificationItems":[]}`)); !errors.Is(err, domain.ErrInvalidWebhookSig) {
		t.Fatalf("empty batch = %v", err)
	}
	if string(a.WebhookAck()) != "[accepted]" {
		t.Fatal("ack body")
	}
	if sc := a.WebhookScope(); sc.TenantID != "ten_1" || sc.Environment != "TEST" {
		t.Fatalf("scope = %+v", sc)
	}
}

func TestLoadAdyenTestConfigFromEnv(t *testing.T) {
	dir := t.TempDir()
	write := func(name, v string, mode os.FileMode) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(v), mode); err != nil {
			t.Fatal(err)
		}
		return p
	}
	key := write("api", "secret\n", 0o600)
	hmacFile := write("hmac", testHMACHex, 0o600)
	loose := write("loose", "secret", 0o644)
	env := map[string]string{}
	get := func(k string) string { return env[k] }

	if cfg, err := LoadAdyenTestConfigFromEnv(get); cfg != nil || err != nil {
		t.Fatalf("unset = %v %v", cfg, err)
	}
	env["ZP_ADYEN_MERCHANT_ACCOUNT"] = "ZoikoTEST"
	if _, err := LoadAdyenTestConfigFromEnv(get); err == nil || !strings.Contains(err.Error(), "set all") {
		t.Fatalf("partial = %v", err)
	}
	env["ZP_ADYEN_API_KEY_FILE"], env["ZP_ADYEN_HMAC_KEY_FILE"] = loose, hmacFile
	env["ZP_ADYEN_TENANT_ID"], env["ZP_ADYEN_TENANT_CELL_ID"], env["ZP_ADYEN_TENANT_LEGAL_ENTITY_ID"] = "ten_1", "cell_uk_01", "le_uk"
	if _, err := LoadAdyenTestConfigFromEnv(get); err == nil || !strings.Contains(err.Error(), "0600") {
		t.Fatalf("world-readable key = %v", err)
	}
	env["ZP_ADYEN_API_KEY_FILE"] = key
	cfg, err := LoadAdyenTestConfigFromEnv(get)
	if err != nil || cfg.APIKey != "secret" || cfg.Scope.TenantID != "ten_1" || cfg.Scope.Environment != "TEST" {
		t.Fatalf("full = %+v %v", cfg, err)
	}
}
