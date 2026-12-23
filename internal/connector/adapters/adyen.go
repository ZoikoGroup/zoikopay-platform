package adapters

// Adyen Checkout API connector for Apple Pay, TEST only (OPEN_QUESTIONS Q43: provisional processor while the
// pilot PSP, Q8, is undecided; every other connector stays independent of it).
//
// Official sources:
//   - CheckoutService v71 OpenAPI (github.com/Adyen/adyen-openapi); test server https://checkout-test.adyen.com/v71.
//   - Apple Pay with the merchant's own certificate: POST /payments with paymentMethod {type: "applepay",
//     applePayToken} where applePayToken is the Base64 of the stringified paymentData (docs.adyen.com).
//   - Manual capture per payment: additionalData.manualCapture; automatic: captureDelayHours 0.
//   - Modifications: POST /payments/{pspReference}/captures | /cancels | /refunds. The reply only says the request
//     was received; the outcome arrives as a CAPTURE / CANCELLATION / REFUND webhook.
//   - Idempotency-Key header (max 64 chars, kept at least 7 days): Zoiko's provider_instruction_key.
//   - Webhook HMAC: HMAC-SHA256 with the hex-decoded key over
//     pspReference:originalReference:merchantAccountCode:merchantReference:value:currency:eventCode:success,
//     Base64, in additionalData.hmacSignature.
//
// The request reference is "zp:<K>:<provider_instruction_key>", where K is A (authorize, automatic capture),
// M (authorize, manual capture), C (capture), V (void) or R (refund). Webhooks echo it as merchantReference, so a
// notification maps to its operation kind and instruction without trusting anything unsigned.

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/zoiko/zoikopay/internal/connector/domain"
)

// AdyenTestHost is the only Adyen host this connector will call.
const AdyenTestHost = "checkout-test.adyen.com"

// Adyen resultCode values, spelled as Adyen sends them.
const (
	adyenResultAuthorised = "Authorised" //nolint:misspell // Adyen wire value
	adyenResultCancelled  = "Cancelled"  //nolint:misspell // Adyen wire value
)

// AdyenConnectorID is the connector ID registered for the Adyen TEST adapter.
const AdyenConnectorID = "adyen-test"

const adyenDefaultBaseURL = "https://" + AdyenTestHost + "/v71"

// AdyenConfig configures the Adyen TEST connector.
type AdyenConfig struct {
	BaseURL         string // defaults to https://checkout-test.adyen.com/v71; any other host is refused
	APIKey          string
	MerchantAccount string
	HMACKeyHex      string
	// Scope binds this provider account's webhooks to one Zoiko TEST tenant (Adyen sends no Zoiko identifiers).
	Scope domain.WebhookScope
	// HTTPClient is optional; tests inject a transport. Requests always name the TEST host.
	HTTPClient *http.Client
	Timeout    time.Duration
}

var (
	reMerchantAccount = regexp.MustCompile(`^[A-Za-z0-9_.-]{2,80}$`)
	reHexKey          = regexp.MustCompile(`^(?:[0-9a-fA-F]{2}){16,}$`)
)

// AdyenAdapter implements domain.AcquirerAdapter for Apple Pay through Adyen's TEST Checkout API.
type AdyenAdapter struct {
	cfg     AdyenConfig
	base    *url.URL
	hmacKey []byte
	client  *http.Client
	profile domain.AcquirerProfile
	now     func() time.Time
}

// NewAdyenTestAdapter validates cfg and returns the adapter. It refuses any host but Adyen's TEST endpoint.
func NewAdyenTestAdapter(cfg AdyenConfig) (*AdyenAdapter, error) {
	if cfg.BaseURL == "" {
		cfg.BaseURL = adyenDefaultBaseURL
	}
	base, err := url.Parse(strings.TrimRight(cfg.BaseURL, "/"))
	if err != nil || base.Scheme != "https" || base.Host != AdyenTestHost {
		return nil, fmt.Errorf("adyen: base URL must be https://%s/v71 (TEST only)", AdyenTestHost)
	}
	if strings.TrimSpace(cfg.APIKey) == "" {
		return nil, errors.New("adyen: API key is required")
	}
	if !reMerchantAccount.MatchString(cfg.MerchantAccount) {
		return nil, errors.New("adyen: merchant account is invalid")
	}
	if !reHexKey.MatchString(cfg.HMACKeyHex) {
		return nil, errors.New("adyen: HMAC key must be hexadecimal")
	}
	key, _ := hex.DecodeString(cfg.HMACKeyHex)
	sc := cfg.Scope
	if sc.Environment != "TEST" || sc.TenantID == "" || sc.CellID == "" || sc.LegalEntityID == "" {
		return nil, errors.New("adyen: a TEST tenant scope (tenant, cell, legal entity) is required for webhooks")
	}
	timeout := cfg.Timeout
	if timeout <= 0 {
		timeout = 20 * time.Second
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: timeout}
	}
	return &AdyenAdapter{
		cfg:     cfg,
		base:    base,
		hmacKey: key,
		client:  client,
		now:     time.Now,
		profile: domain.AcquirerProfile{
			ConnectorID:         AdyenConnectorID,
			DisplayName:         "Adyen (TEST) — Apple Pay",
			RailType:            domain.RailDirectAcquirer,
			Environment:         "TEST",
			ProviderAccountID:   cfg.MerchantAccount,
			SupportedCurrencies: []string{"GBP", "EUR", "USD", "INR"},
			SupportedMethods:    []string{domain.MethodApplePay},
			LiveEnabled:         false,
		},
	}, nil
}

// LoadAdyenTestConfigFromEnv reads the Adyen TEST connector settings. It returns (nil, nil) when the connector is
// not configured at all, so the deployable runs without it; a partial or unsafe configuration is an error.
func LoadAdyenTestConfigFromEnv(getenv func(string) string) (*AdyenConfig, error) {
	names := []string{"ZP_ADYEN_MERCHANT_ACCOUNT", "ZP_ADYEN_API_KEY_FILE", "ZP_ADYEN_HMAC_KEY_FILE",
		"ZP_ADYEN_TENANT_ID", "ZP_ADYEN_TENANT_CELL_ID", "ZP_ADYEN_TENANT_LEGAL_ENTITY_ID"}
	set := 0
	for _, n := range names {
		if strings.TrimSpace(getenv(n)) != "" {
			set++
		}
	}
	if set == 0 {
		return nil, nil
	}
	if set != len(names) {
		return nil, fmt.Errorf("adyen: set all of %s", strings.Join(names, ", "))
	}
	apiKey, err := readPrivateSecret(getenv("ZP_ADYEN_API_KEY_FILE"))
	if err != nil {
		return nil, fmt.Errorf("adyen API key: %w", err)
	}
	hmacKey, err := readPrivateSecret(getenv("ZP_ADYEN_HMAC_KEY_FILE"))
	if err != nil {
		return nil, fmt.Errorf("adyen HMAC key: %w", err)
	}
	return &AdyenConfig{
		BaseURL:         strings.TrimSpace(getenv("ZP_ADYEN_CHECKOUT_URL")),
		APIKey:          apiKey,
		MerchantAccount: strings.TrimSpace(getenv("ZP_ADYEN_MERCHANT_ACCOUNT")),
		HMACKeyHex:      hmacKey,
		Scope: domain.WebhookScope{
			Environment:   "TEST",
			TenantID:      strings.TrimSpace(getenv("ZP_ADYEN_TENANT_ID")),
			CellID:        strings.TrimSpace(getenv("ZP_ADYEN_TENANT_CELL_ID")),
			LegalEntityID: strings.TrimSpace(getenv("ZP_ADYEN_TENANT_LEGAL_ENTITY_ID")),
		},
	}, nil
}

// readPrivateSecret reads a secret file that only its owner may read (mode 0600 or stricter).
func readPrivateSecret(path string) (string, error) {
	st, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if !st.Mode().IsRegular() || st.Mode().Perm()&0o077 != 0 {
		return "", fmt.Errorf("%s must be a regular file with mode 0600", path)
	}
	b, err := os.ReadFile(path) //nolint:gosec // operator-configured secret path
	if err != nil {
		return "", err
	}
	v := strings.TrimSpace(string(b))
	if v == "" {
		return "", fmt.Errorf("%s is empty", path)
	}
	return v, nil
}

// Profile implements domain.AcquirerAdapter.
func (a *AdyenAdapter) Profile() domain.AcquirerProfile { return a.profile }

// ReferenceBoundFollowUps marks that capture, void and refund must use this connector and its pspReference.
func (a *AdyenAdapter) ReferenceBoundFollowUps() {}

// WebhookScope implements domain.WebhookScopeBinder.
func (a *AdyenAdapter) WebhookScope() domain.WebhookScope { return a.cfg.Scope }

// WebhookAck is the body Adyen expects in reply to a notification.
func (a *AdyenAdapter) WebhookAck() []byte { return []byte("[accepted]") }

type adyenReply struct {
	status int
	body   map[string]any
}

// post sends one request, retrying once with the same Idempotency-Key on transport errors, timeouts and 5xx.
// ok=false means the outcome is unknown.
func (a *AdyenAdapter) post(ctx context.Context, path string, payload any, idemKey string) (adyenReply, bool) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return adyenReply{}, false
	}
	for attempt := 0; attempt < 2; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.base.String()+path, bytes.NewReader(raw))
		if err != nil {
			return adyenReply{}, false
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-API-Key", a.cfg.APIKey)
		req.Header.Set("Idempotency-Key", idemKey)
		resp, err := a.client.Do(req)
		if err != nil {
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		_ = resp.Body.Close()
		if resp.StatusCode >= 500 {
			continue
		}
		var parsed map[string]any
		if len(body) > 0 && json.Unmarshal(body, &parsed) != nil {
			continue
		}
		return adyenReply{status: resp.StatusCode, body: parsed}, true
	}
	return adyenReply{}, false
}

func str(m map[string]any, k string) string {
	if v, ok := m[k].(string); ok {
		return v
	}
	return ""
}

func adyenAmount(m map[string]any) (int64, string, bool) {
	am, ok := m["amount"].(map[string]any)
	if !ok {
		return 0, "", false
	}
	v, ok := am["value"].(float64)
	cur, _ := am["currency"].(string)
	if !ok || v <= 0 || v != float64(int64(v)) || cur == "" {
		return 0, "", false
	}
	return int64(v), cur, true
}

func (a *AdyenAdapter) result(req domain.AttemptRequest, outcome, raw, psp string, amount int64, currency string, evidence ...string) domain.NormalizedResult {
	return domain.NormalizedResult{
		ConnectorID:       a.profile.ConnectorID,
		ProviderAccountID: a.profile.ProviderAccountID,
		ProviderReference: psp,
		Outcome:           outcome,
		RawStatus:         raw,
		AmountMinor:       amount,
		Currency:          currency,
		EvidenceDigest:    domain.DigestEvidence(append([]string{a.profile.ConnectorID, req.ProviderInstructionKey, raw}, evidence...)...),
		ObservedAt:        a.now().UTC(),
	}
}

func reference(kind byte, instrKey string) string { return "zp:" + string(kind) + ":" + instrKey }

// Authorize sends the Apple Pay token released by the vault to Adyen. Nothing is sent without it.
func (a *AdyenAdapter) Authorize(ctx context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	if req.Environment != "TEST" {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	if req.MethodType != domain.MethodApplePay || len(req.WalletPaymentData) == 0 || !json.Valid(req.WalletPaymentData) {
		return domain.NormalizedResult{}, domain.ErrPayloadUnavailable
	}
	manual := strings.EqualFold(req.CaptureMethod, "MANUAL")
	kind := byte('A')
	body := map[string]any{
		"merchantAccount":    a.cfg.MerchantAccount,
		"amount":             map[string]any{"currency": req.Currency, "value": req.AmountMinor},
		"paymentMethod":      map[string]any{"type": "applepay", "applePayToken": base64.StdEncoding.EncodeToString(req.WalletPaymentData)},
		"shopperInteraction": "Ecommerce",
	}
	if manual {
		kind = 'M'
		body["additionalData"] = map[string]any{"manualCapture": "true"}
	} else {
		body["captureDelayHours"] = 0
	}
	body["reference"] = reference(kind, req.ProviderInstructionKey)

	rep, ok := a.post(ctx, "/payments", body, req.ProviderInstructionKey)
	if !ok {
		return a.result(req, domain.OutcomeUnknown, "no_response", "", 0, ""), nil
	}
	psp := str(rep.body, "pspReference")
	if rep.status >= 400 {
		// Adyen rejected the request: no payment exists.
		return a.result(req, domain.OutcomeNoEffectProven, fmt.Sprintf("http_%d", rep.status), psp, 0, ""), nil
	}
	code := str(rep.body, "resultCode")
	switch code {
	case adyenResultAuthorised:
		amt, cur, has := adyenAmount(rep.body)
		if psp == "" || !has {
			// Positive evidence must carry the provider's reference and amount; wait for the webhook.
			return a.result(req, domain.OutcomePending, code, psp, 0, ""), nil
		}
		out := domain.OutcomeExecutionSuccess
		if manual {
			out = domain.OutcomeAuthorized
		}
		return a.result(req, out, code, psp, amt, cur, psp, strconv.FormatInt(amt, 10), cur), nil
	case "Refused", adyenResultCancelled:
		return a.result(req, domain.OutcomeDeclinedFinal, code+":"+str(rep.body, "refusalReasonCode"), psp, 0, ""), nil
	case "Error":
		return a.result(req, domain.OutcomeNoEffectProven, code, psp, 0, ""), nil
	case "Pending", "Received", "RedirectShopper", "IdentifyShopper", "ChallengeShopper", "PresentToShopper":
		// Apple Pay authenticates on the device; anything still open is settled by the AUTHORISATION webhook.
		return a.result(req, domain.OutcomePending, code, psp, 0, ""), nil
	default:
		return a.result(req, domain.OutcomeUnknown, "result_"+code, psp, 0, ""), nil
	}
}

func (a *AdyenAdapter) modification(ctx context.Context, req domain.AttemptRequest, path string, kind byte, withAmount bool, rejected, unknown string) (domain.NormalizedResult, error) {
	if req.Environment != "TEST" {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	if strings.TrimSpace(req.TargetProviderRef) == "" {
		return domain.NormalizedResult{}, errors.New("adyen: the authorization's pspReference is unknown; nothing was sent")
	}
	body := map[string]any{"merchantAccount": a.cfg.MerchantAccount, "reference": reference(kind, req.ProviderInstructionKey)}
	if withAmount {
		body["amount"] = map[string]any{"currency": req.Currency, "value": req.AmountMinor}
	}
	rep, ok := a.post(ctx, "/payments/"+url.PathEscape(req.TargetProviderRef)+path, body, req.ProviderInstructionKey)
	if !ok {
		return a.result(req, unknown, "no_response", "", 0, ""), nil
	}
	psp := str(rep.body, "pspReference")
	if rep.status >= 400 || psp == "" || str(rep.body, "status") != "received" {
		return a.result(req, rejected, fmt.Sprintf("http_%d", rep.status), psp, 0, ""), nil
	}
	return a.result(req, domain.OutcomePending, "received", psp, 0, ""), nil
}

// Capture requests capture of an authorization; the CAPTURE webhook confirms it.
func (a *AdyenAdapter) Capture(ctx context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	return a.modification(ctx, req, "/captures", 'C', true, domain.OutcomeCaptureNoEffect, domain.OutcomeCaptureUnknown)
}

// Void cancels an authorization; the CANCELLATION webhook confirms it.
func (a *AdyenAdapter) Void(ctx context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	return a.modification(ctx, req, "/cancels", 'V', false, domain.OutcomeNoEffectProven, domain.OutcomeUnknown)
}

// Refund requests a refund of a captured payment; the REFUND webhook confirms it.
func (a *AdyenAdapter) Refund(ctx context.Context, req domain.AttemptRequest) (domain.NormalizedResult, error) {
	return a.modification(ctx, req, "/refunds", 'R', true, domain.OutcomeNoEffectProven, domain.OutcomeUnknown)
}

// Inquire cannot ask Adyen: the Checkout API has no payment-status lookup. The outcome stays unknown until the
// signed webhook arrives; re-sending the payment would not be an inquiry.
func (a *AdyenAdapter) Inquire(_ context.Context, req domain.InquiryRequest) (domain.NormalizedResult, error) {
	out := domain.OutcomeUnknown
	if strings.EqualFold(req.OperationKind, "CAPTURE") {
		out = domain.OutcomeCaptureUnknown
	}
	return domain.NormalizedResult{
		ConnectorID:       a.profile.ConnectorID,
		ProviderAccountID: a.profile.ProviderAccountID,
		Outcome:           out,
		RawStatus:         "inquiry_unsupported_await_webhook",
		EvidenceDigest:    domain.DigestEvidence(a.profile.ConnectorID, req.ProviderInstructionKey, "inquiry"),
		ObservedAt:        a.now().UTC(),
	}, nil
}

// AdyenHMACSignature computes Adyen's notification HMAC (Base64 HMAC-SHA256 over the eight colon-joined fields).
func AdyenHMACSignature(item map[string]any, key []byte) string {
	s := func(v any) string {
		switch t := v.(type) {
		case nil:
			return ""
		case string:
			return t
		case float64:
			return strconv.FormatFloat(t, 'f', -1, 64)
		case bool:
			return strconv.FormatBool(t)
		default:
			return fmt.Sprint(t)
		}
	}
	am, _ := item["amount"].(map[string]any)
	payload := strings.Join([]string{
		s(item["pspReference"]), s(item["originalReference"]), s(item["merchantAccountCode"]), s(item["merchantReference"]),
		s(am["value"]), s(am["currency"]), s(item["eventCode"]), s(item["success"]),
	}, ":")
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(payload))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

var reZPReference = regexp.MustCompile(`^zp:([AMCVR]):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`)

// VerifyWebhook checks the HMAC, the TEST flag and the merchant account, then maps the event to an outcome.
// Adyen sends one notification item per standard webhook; a batch of several is refused (Adyen retries).
func (a *AdyenAdapter) VerifyWebhook(_ map[string][]string, rawBody []byte) (domain.WebhookObservation, error) {
	var env struct {
		Live              any `json:"live"`
		NotificationItems []struct {
			Item map[string]any `json:"NotificationRequestItem"`
		} `json:"notificationItems"`
	}
	if err := json.Unmarshal(rawBody, &env); err != nil || len(env.NotificationItems) != 1 || env.NotificationItems[0].Item == nil {
		return domain.WebhookObservation{}, domain.ErrInvalidWebhookSig
	}
	if fmt.Sprint(env.Live) != "false" {
		return domain.WebhookObservation{}, domain.ErrLiveBlocked
	}
	item := env.NotificationItems[0].Item
	add, _ := item["additionalData"].(map[string]any)
	given, _ := add["hmacSignature"].(string)
	want := AdyenHMACSignature(item, a.hmacKey)
	if given == "" || !hmac.Equal([]byte(given), []byte(want)) {
		return domain.WebhookObservation{}, domain.ErrInvalidWebhookSig
	}
	if str(item, "merchantAccountCode") != a.cfg.MerchantAccount {
		return domain.WebhookObservation{}, domain.ErrInvalidWebhookSig
	}

	event := str(item, "eventCode")
	success := fmt.Sprint(item["success"]) == "true"
	psp := str(item, "pspReference")
	m := reZPReference.FindStringSubmatch(str(item, "merchantReference"))
	if m == nil {
		return domain.WebhookObservation{}, domain.ErrIgnoredWebhook // not a Zoiko-initiated operation
	}
	kind, instrKey := m[1], m[2]
	var outcome string
	switch {
	case event == "AUTHORISATION" && (kind == "A" || kind == "M"):
		switch {
		case !success:
			outcome = domain.OutcomeDeclinedFinal
		case kind == "M":
			outcome = domain.OutcomeAuthorized
		default:
			outcome = domain.OutcomeExecutionSuccess
		}
	case event == "CAPTURE" && kind == "C":
		outcome = domain.OutcomeCaptureConfirmed
		if !success {
			outcome = domain.OutcomeCaptureNoEffect
		}
	case event == "CAPTURE_FAILED" && kind == "C":
		outcome = domain.OutcomeCaptureNoEffect
	case (event == "CANCELLATION" || event == "TECHNICAL_CANCEL") && kind == "V":
		outcome = domain.OutcomeVoidConfirmed
		if !success {
			outcome = domain.OutcomeNoEffectProven
		}
	case event == "REFUND" && kind == "R":
		outcome = domain.OutcomeExecutionSuccess
		if !success {
			outcome = domain.OutcomeDeclinedFinal
		}
	case (event == "REFUND_FAILED" || event == "REFUNDED_REVERSED") && kind == "R":
		// After a confirmed refund this is a conflict; BC-03 records it for reconciliation.
		outcome = domain.OutcomeDeclinedFinal
	default:
		return domain.WebhookObservation{}, domain.ErrIgnoredWebhook
	}
	var amt int64
	var cur string
	if v, c, ok := adyenAmount(item); ok {
		amt, cur = v, c
	}
	return domain.WebhookObservation{
		ProviderEventID:        event + ":" + psp + ":" + strconv.FormatBool(success),
		ProviderInstructionKey: instrKey,
		ProviderAccountID:      a.profile.ProviderAccountID,
		ProviderReference:      psp,
		Outcome:                outcome,
		RawStatus:              event + ":" + strconv.FormatBool(success),
		AmountMinor:            amt,
		Currency:               cur,
		ObservedAt:             a.now().UTC(),
		PayloadSHA256:          domain.DigestEvidence(string(rawBody)),
	}, nil
}
