//go:build integration

package contract_test

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/zoiko/zoikopay/internal/connector"
	connectorhttp "github.com/zoiko/zoikopay/internal/connector/http"
	"github.com/zoiko/zoikopay/internal/eligibility"
	eligibilityhttp "github.com/zoiko/zoikopay/internal/eligibility/http"
	"github.com/zoiko/zoikopay/internal/mockpsp"
	"github.com/zoiko/zoikopay/internal/payment/app"
	paymentevents "github.com/zoiko/zoikopay/internal/payment/events"
	paymenthttp "github.com/zoiko/zoikopay/internal/payment/http"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/vault"
	vaultapp "github.com/zoiko/zoikopay/internal/vault/app"
	vaultdomain "github.com/zoiko/zoikopay/internal/vault/domain"
	vaulthttp "github.com/zoiko/zoikopay/internal/vault/http"
)

type phase2VaultBridge struct{ c *vault.Client }

// rejected maps the vault client's rejection to the payment module's, as cmd/execution's vaultBridge does.
func rejected(err error) error {
	if errors.Is(err, vault.ErrTokenRejected) {
		return app.ErrTokenRejected
	}
	return err
}

func (b phase2VaultBridge) Verify(ctx context.Context, sc app.Scope, tokenRef string) error {
	return rejected(b.c.Verify(ctx, vault.Scope{
		Environment: sc.Environment, CellID: sc.CellID, LegalEntityID: sc.LegalEntityID,
		TenantID: sc.TenantID, MerchantID: sc.MerchantID, ClientID: sc.ClientID,
		PrincipalID: sc.PrincipalID, CorrelationID: sc.CorrelationID,
	}, tokenRef))
}

func (b phase2VaultBridge) Consume(ctx context.Context, sc app.Scope, tokenRef, intentID string) error {
	return rejected(b.c.Consume(ctx, vault.Scope{
		Environment: sc.Environment, CellID: sc.CellID, LegalEntityID: sc.LegalEntityID,
		TenantID: sc.TenantID, MerchantID: sc.MerchantID, ClientID: sc.ClientID,
		PrincipalID: sc.PrincipalID, CorrelationID: sc.CorrelationID,
	}, tokenRef, intentID))
}

func TestPhase2EndToEndVaultWalletsMultiMethodAndIsolation(t *testing.T) {
	ctx := context.Background()

	// Physically separate DB instances: D3 Vault (zoikopay_vault) vs D2 Execution (zoikopay).
	vaultPG := dbtest.StartVault(t)
	if _, err := (migrate.Runner{
		Pool:   vaultPG.VaultPool(t, "zp_migrator"),
		Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "vault_migrations")),
	}).Up(ctx); err != nil {
		t.Fatal(err)
	}

	execPG := dbtest.Start(t)
	if _, err := (migrate.Runner{
		Pool:   execPG.Pool(t, "zp_migrator"),
		Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "migrations")),
	}).Up(ctx); err != nil {
		t.Fatal(err)
	}

	mockSrv := httptest.NewServer(mockpsp.NewHandler("whsec_p2_e2e").Routes())
	defer mockSrv.Close()

	spiffe := "spiffe://zoikopay.test/workload/d1-gateway"
	pki, err := serviceauth.GenerateDevPKI(spiffe, "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	signer := &serviceauth.Signer{
		Issuer: "https://workload.zoikopay.test", Subject: spiffe, KeyID: pki.AssertionID, Alg: jose.EdDSA, Key: pki.PrivateKey, Lifetime: 30 * time.Second,
	}
	mtlsCli := &http.Client{Transport: &http.Transport{TLSClientConfig: serviceauth.ClientTLSConfig(pki.ClientCert, pki.CAPool)}}

	// Configure D3 Vault with Apple Pay & Google Pay sandbox verification material. The Apple Pay token is a
	// CMS-signed fixture (backend/test/fixtures/applepay/generate.mjs) chained to a TEST root; the tolerance
	// only stretches the replay window to cover the fixture's age.
	apFixtureDir := filepath.Join("..", "..", "internal", "vault", "domain", "testdata", "applepay")
	apRootPEM, err := os.ReadFile(filepath.Join(apFixtureDir, "test-root.pem")) //nolint:gosec // fixed fixture path
	if err != nil {
		t.Fatal(err)
	}
	apRootBlock, _ := pem.Decode(apRootPEM)
	apRoot, err := x509.ParseCertificate(apRootBlock.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	var apMeta struct {
		SigningTime time.Time `json:"signingTime"`
	}
	apMetaRaw, _ := os.ReadFile(filepath.Join(apFixtureDir, "meta.json")) //nolint:gosec // fixed fixture path
	if err := json.Unmarshal(apMetaRaw, &apMeta); err != nil {
		t.Fatal(err)
	}
	var apToken map[string]any
	apTokenRaw, _ := os.ReadFile(filepath.Join(apFixtureDir, "token.json")) //nolint:gosec // fixed fixture path
	if err := json.Unmarshal(apTokenRaw, &apToken); err != nil {
		t.Fatal(err)
	}
	googleRootPriv, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	kek := make([]byte, 32)
	hmacKey := make([]byte, 32)
	_, _ = rand.Read(kek)
	_, _ = rand.Read(hmacKey)
	km, _ := vaultdomain.NewKeyManager("kek_p2_1", kek, hmacKey)
	vaultSvc := &vaultapp.Service{
		Pool: vaultPG.VaultPool(t, "zp_vault"),
		Keys: km,
		WalletConfig: vaultdomain.WalletVerifyConfig{
			AppleTrustedRoots:         []*x509.Certificate{apRoot},
			AppleSigningTimeTolerance: time.Since(apMeta.SigningTime) + time.Hour,
			GoogleRootVerifyKeys:      []*ecdsa.PublicKey{&googleRootPriv.PublicKey},
			RecipientID:               "merchant:mer_0196f300000070008000000000000001",
		},
	}
	vaultVerifier, _ := serviceauth.NewVerifier(serviceauth.Config{
		Issuer: "https://workload.zoikopay.test", Audience: "zoikopay-d3-vault", Environment: "TEST",
		AllowedSPIFFEIDs: []string{spiffe}, VerifyKeys: map[string]crypto.PublicKey{pki.AssertionID: pki.PublicKey}, RequireMTLS: true,
	})
	// Only the execution workload may receive sealed Apple Pay payloads (here every workload shares one SPIFFE ID).
	vaultHandler := &vaulthttp.Handler{Svc: vaultSvc, Verifier: vaultVerifier, ProcessorSubjects: []string{spiffe}}
	vaultPubSrv := httptest.NewServer(vaultHandler.PublicRoutes())
	defer vaultPubSrv.Close()
	vaultIntSrv := httptest.NewUnstartedServer(vaultHandler.InternalRoutes())
	vaultIntSrv.TLS = serviceauth.ServerTLSConfig(pki.ServerCert, pki.CAPool)
	vaultIntSrv.StartTLS()
	defer vaultIntSrv.Close()

	// Configure D2 Execution.
	execPool := execPG.Pool(t, "zp_execution")
	eligSvc := eligibility.New(execPool)
	var paySvc *app.Service
	disp := connector.NewDispatcher(execPool, eligSvc, func(ctx context.Context, env []byte) error {
		return paySvc.HandleEvent(ctx, env)
	}, nil)
	_ = disp.Register(connector.NewMockPSPAdapter(mockSrv.URL, "whsec_p2_e2e", nil))
	_ = disp.Register(connector.NewDirectBankSimulator("whsec_p2_bank"))
	_ = disp.Register(connector.NewDomesticRailSimulator("whsec_p2_upi"))

	// Adyen TEST connector against a local stand-in for checkout-test.adyen.com. The adapter still addresses the
	// TEST host; the transport redirects. The stand-in only answers what the test tells it to: nothing is assumed.
	adyen := newFakeAdyen(t)
	adyenAdapter, err := connector.NewAdyenTestAdapter(connector.AdyenConfig{
		APIKey: "test_api_key", MerchantAccount: "ZoikoPayTEST", HMACKeyHex: fakeAdyenHMACHex,
		Scope: connector.WebhookScope{Environment: "TEST", TenantID: "ten_0196f300000070008000000000000001",
			CellID: "cell_uk_01", LegalEntityID: "le_uk"},
		HTTPClient: adyen.client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := disp.Register(adyenAdapter); err != nil {
		t.Fatal(err)
	}
	if err := connector.SyncProfiles(ctx, disp); err != nil {
		t.Fatal(err)
	}

	vaultCli := &vault.Client{BaseURL: vaultIntSrv.URL, HTTP: mtlsCli, Signer: signer}
	disp.Instruments = vaultInstruments{c: vaultCli}
	paySvc = &app.Service{
		Pool: execPool, Eligibility: bridgeElig{svc: eligSvc}, Vault: phase2VaultBridge{c: vaultCli},
		Dispatch: func(ctx context.Context, tenant db.Tenant, merchantID, corrID string, ev outbox.Event) {
			switch ev.Type {
			case paymentevents.TypeAttemptRequested:
				var req paymentevents.AttemptRequested
				_ = json.Unmarshal(ev.Data, &req)
				_, _ = disp.DispatchAttempt(ctx, connector.DispatchInput{
					Tenant: tenant, MerchantID: merchantID, OperationID: req.OperationID, OperationKind: req.OperationKind,
					PaymentIntentID: req.PaymentIntentID, AttemptID: req.AttemptID, ProviderInstructionKey: req.ProviderInstructionKey,
					AmountMinor: int64(req.Amount), Currency: req.Currency, CaptureMethod: strings.ToUpper(req.CaptureMethod),
					PaymentMethodTokenRef: req.PaymentMethodTokenRef, CorrelationID: corrID,
				})
			case paymentevents.TypeRefundRequested:
				var req paymentevents.RefundRequested
				_ = json.Unmarshal(ev.Data, &req)
				_, _ = disp.DispatchAttempt(ctx, connector.DispatchInput{
					Tenant: tenant, MerchantID: merchantID, OperationID: req.OperationID, OperationKind: "REFUND",
					PaymentIntentID: req.PaymentIntentID, AttemptID: req.ProviderInstructionKey, ProviderInstructionKey: req.ProviderInstructionKey,
					AmountMinor: int64(req.Amount), Currency: req.Currency, CaptureMethod: "AUTOMATIC", CorrelationID: corrID,
				})
			}
		},
	}

	execVerifier, _ := serviceauth.NewVerifier(serviceauth.Config{
		Issuer: "https://workload.zoikopay.test", Audience: "zoikopay-d2-execution", Environment: "TEST",
		AllowedSPIFFEIDs: []string{spiffe}, VerifyKeys: map[string]crypto.PublicKey{pki.AssertionID: pki.PublicKey}, RequireMTLS: true,
	})
	mux := http.NewServeMux()
	payH := &paymenthttp.Handler{Svc: paySvc, Auth: &paymenthttp.ServiceAuth{Verifier: execVerifier}}
	mux.Handle("/v1/payment_intents", payH.Routes())
	mux.Handle("/v1/payment_intents/", payH.Routes())
	mux.Handle("/v1/refunds/", payH.Routes())
	mux.Handle("/v1/mandates", payH.Routes())
	mux.Handle("/v1/mandates/", payH.Routes())
	(&eligibilityhttp.Handler{Svc: eligSvc, Verifier: execVerifier}).Mount(mux)
	(&connectorhttp.Handler{Dispatcher: disp, Verifier: execVerifier, DefaultEnv: "TEST"}).Mount(mux)

	d2Srv := httptest.NewUnstartedServer(mux)
	d2Srv.TLS = serviceauth.ServerTLSConfig(pki.ServerCert, pki.CAPool)
	d2Srv.StartTLS()
	defer d2Srv.Close()

	tenantID := "ten_0196f300000070008000000000000001"
	merchID := "mer_0196f300000070008000000000000001"
	tenant := db.Tenant{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: tenantID}

	doExec := func(method, path, body, idem string) (int, map[string]any) {
		t.Helper()
		tok, _ := signer.Sign(serviceauth.Claims{
			Audience: "zoikopay-d2-execution", Environment: "TEST", TenantID: tenantID, MerchantID: merchID,
			CellID: "cell_uk_01", LegalEntityID: "le_uk", PrincipalID: "sub_p2", ClientID: "d1-gateway", GrantVersion: "mbr_1",
			RequestID: ids.NewInternal(), CorrelationID: "cor_p2",
		})
		req, _ := http.NewRequestWithContext(ctx, method, d2Srv.URL+path, bytes.NewReader([]byte(body)))
		req.Header.Set(serviceauth.AssertionHeader, tok)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if idem != "" {
			req.Header.Set("Idempotency-Key", `"`+idem+`"`)
		}
		resp, err := mtlsCli.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}

	// Enable all Phase 2 methods on terminal including apple_pay and google_pay.
	stTerm, termResp := doExec(http.MethodPut, "/v1/terminals/current", `{
		"display_label":"Phase 2 Terminal","statement_descriptor":"ZOIKOPAY*P2","mcc":"5999",
		"allowed_currencies":["GBP","INR","USD","EUR"],
		"allowed_methods":["card","upi","bank_transfer","apple_pay","google_pay"],
		"default_capture_method":"AUTOMATIC","preferred_connector_id":"mockpsp-sandbox",
		"fallback_connector_ids":["direct-bank-sim","domestic-rail-sim"],"max_retry_attempts":2,
		"live_enabled":false,"payments_enabled":false,"status":"ACTIVE"
	}`, "")
	if stTerm != http.StatusOK {
		t.Fatalf("PUT terminal = %d %v", stTerm, termResp)
	}

	// Helper: tokenize via public Hosted Fields intake endpoint.
	tokenize := func(payload map[string]any) vaultapp.TokenizedOutput {
		t.Helper()
		sess, err := vaultSvc.CreateTokenSession(ctx, vaultapp.CreateSessionInput{
			Tenant: tenant, MerchantID: merchID, CheckoutSessionID: "cs_sbx_e2e_p2",
			AllowedOrigin: "https://pay.zoikopay.test", CustomerReference: "cust_p2",
			MethodTypes: []vaultdomain.MethodType{
				vaultdomain.MethodCard, vaultdomain.MethodApplePay, vaultdomain.MethodGooglePay, vaultdomain.MethodUPI, vaultdomain.MethodBankTransfer,
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		payload["token_session_id"] = sess.TokenSessionID
		raw, _ := json.Marshal(payload)
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, vaultPubSrv.URL+"/v1/vault/tokens", bytes.NewReader(raw))
		req.Header.Set("Origin", "https://pay.zoikopay.test")
		req.Header.Set("X-Zoiko-Token-Nonce", sess.CSRFNonce)
		req.Header.Set("X-Zoiko-Tenant-Id", tenantID)
		resp, err := http.DefaultClient.Do(req)
		if err != nil || resp.StatusCode != http.StatusCreated {
			t.Fatalf("tokenize failed status=%v err=%v", resp, err)
		}
		defer resp.Body.Close()
		var out vaultapp.TokenizedOutput
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return out
	}

	// A. Hosted Fields single-use card -> succeeds, then replay fails.
	cardTok := tokenize(map[string]any{
		"method_type": "card",
		"card":        map[string]any{"number": "4242424242424242", "exp_month": 12, "exp_year": 2028, "cvc": "424"},
	})
	st, pi := doExec(http.MethodPost, "/v1/payment_intents",
		`{"amount_minor":"2500","currency":"GBP","capture_method":"automatic","payment_method_token":"`+cardTok.TokenRef+`"}`,
		"0196f300-0000-7000-8000-200000000001")
	if st != http.StatusCreated {
		t.Fatalf("create card intent = %d %v", st, pi)
	}
	piID := pi["id"].(string)
	stConf, _ := doExec(http.MethodPost, "/v1/payment_intents/"+piID+"/confirm", `{}`, "0196f300-0000-7000-8000-200000000002")
	if stConf != http.StatusAccepted {
		t.Fatalf("confirm card intent = %d", stConf)
	}
	_, got := doExec(http.MethodGet, "/v1/payment_intents/"+piID, "", "")
	if got["status"] != "succeeded" {
		t.Fatalf("expected card succeeded, got %v", got)
	}
	// Replay of consumed single-use card token on a second intent must fail.
	stReplay, _ := doExec(http.MethodPost, "/v1/payment_intents",
		`{"amount_minor":"1000","currency":"GBP","capture_method":"automatic","payment_method_token":"`+cardTok.TokenRef+`"}`,
		"0196f300-0000-7000-8000-200000000003")
	if stReplay == http.StatusCreated {
		t.Fatalf("expected consumed single-use token rejection, got 201")
	}

	// Raw PAN rejected at execution boundary.
	stPAN, _ := doExec(http.MethodPost, "/v1/payment_intents",
		`{"amount_minor":"1000","currency":"GBP","capture_method":"automatic","payment_method_token":"4242424242424242"}`,
		"0196f300-0000-7000-8000-200000000004")
	if stPAN == http.StatusCreated {
		t.Fatalf("raw PAN must never be accepted at execution API")
	}

	// B. Saved pm_ method -> succeeds -> revoke -> fails closed.
	savedTok := tokenize(map[string]any{
		"method_type": "card", "save_for_future": true, "consent_purpose": "Saved customer checkout method",
		"card": map[string]any{"number": "5555555555554444", "exp_month": 12, "exp_year": 2028, "cvc": "555"},
	})
	stS, piS := doExec(http.MethodPost, "/v1/payment_intents",
		`{"amount_minor":"1800","currency":"USD","capture_method":"automatic","payment_method_token":"`+savedTok.PaymentMethodID+`"}`,
		"0196f300-0000-7000-8000-200000000005")
	if stS != http.StatusCreated {
		t.Fatalf("saved method intent = %d %v", stS, piS)
	}
	// B2. Recurring mandate on the saved pm_ through the real vault verify, then a merchant-initiated intent.
	mandateBody := `{"payment_method":"` + savedTok.PaymentMethodID + `","customer_reference":"cust_p2","currency":"USD",` +
		`"max_amount_minor":"2000","interval":"month","description":"P2 monthly","consent_text":"I agree to monthly charges up to 20.00 USD.",` +
		`"consented_at":"` + time.Now().UTC().Add(-time.Minute).Format(time.RFC3339) + `"}`
	stM, mdt := doExec(http.MethodPost, "/v1/mandates", mandateBody, "0196f300-0000-7000-8000-200000000015")
	if stM != http.StatusCreated || mdt["status"] != "active" {
		t.Fatalf("mandate on saved pm_ = %d %v", stM, mdt)
	}
	mdtID, _ := mdt["id"].(string)
	stMI, piM := doExec(http.MethodPost, "/v1/payment_intents",
		`{"amount_minor":"1500","currency":"USD","capture_method":"automatic","payment_method_token":"`+savedTok.PaymentMethodID+`","mandate_id":"`+mdtID+`"}`,
		"0196f300-0000-7000-8000-200000000016")
	if stMI != http.StatusCreated || piM["mandate_id"] != mdtID {
		t.Fatalf("merchant-initiated intent = %d %v", stMI, piM)
	}
	_ = vaultSvc.RevokePaymentMethod(ctx, tenant, merchID, savedTok.PaymentMethodID, "revoked_by_customer", "cust_p2")
	stS2, _ := doExec(http.MethodPost, "/v1/payment_intents",
		`{"amount_minor":"1800","currency":"USD","capture_method":"automatic","payment_method_token":"`+savedTok.PaymentMethodID+`"}`,
		"0196f300-0000-7000-8000-200000000006")
	if stS2 == http.StatusCreated {
		t.Fatalf("revoked pm_ must be rejected")
	}
	if stM2, _ := doExec(http.MethodPost, "/v1/mandates", strings.Replace(mandateBody, "cust_p2", "cust_p2b", 1),
		"0196f300-0000-7000-8000-200000000017"); stM2 != http.StatusUnprocessableEntity {
		t.Fatalf("mandate on revoked pm_ = %d, want 422", stM2)
	}

	// C. Apple Pay & Google Pay & UPI & Bank Transfer end-to-end.
	apTok := tokenize(map[string]any{"method_type": "apple_pay", "apple_pay": apToken})
	gInter, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	gSPKI, _ := x509.MarshalPKIXPublicKey(&gInter.PublicKey)
	skRaw, _ := json.Marshal(map[string]string{
		"keyValue": base64.StdEncoding.EncodeToString(gSPKI), "keyExpiration": strconv.FormatInt(time.Now().Add(time.Hour).UnixMilli(), 10),
	})
	lenPref := func(parts ...string) []byte {
		var b []byte
		var lb [4]byte
		for _, p := range parts {
			binary.LittleEndian.PutUint32(lb[:], uint32(len(p))) //nolint:gosec // test helper
			b = append(b, lb[:]...)
			b = append(b, p...)
		}
		return b
	}
	rSum := sha256.Sum256(lenPref("Google", "ECv2", string(skRaw)))
	rSig, _ := ecdsa.SignASN1(rand.Reader, googleRootPriv, rSum[:])
	smRaw := `{"encryptedMessage":"ZW5j","ephemeralPublicKey":"ZXBo","tag":"dGFn"}`
	mSum := sha256.Sum256(lenPref("Google", "merchant:"+merchID, "ECv2", smRaw))
	mSig, _ := ecdsa.SignASN1(rand.Reader, gInter, mSum[:])
	gpTok := tokenize(map[string]any{
		"method_type": "google_pay",
		"google_pay": map[string]any{
			"protocolVersion": "ECv2", "signedMessage": smRaw, "signature": base64.StdEncoding.EncodeToString(mSig),
			"intermediateSigningKey": map[string]any{"signedKey": string(skRaw), "signatures": []string{base64.StdEncoding.EncodeToString(rSig)}},
			"networkHint":            "visa", "last4Hint": "4242",
		},
	})
	upiTok := tokenize(map[string]any{"method_type": "upi", "upi": map[string]any{"vpa": "buyer@okaxis", "flow": "collect"}})
	bankTok := tokenize(map[string]any{
		"method_type":   "bank_transfer",
		"bank_transfer": map[string]any{"rail": "FPS", "account_holder": "Test Buyer", "routing_code": "040004", "account_number": "12345678"},
	})

	for idx, tc := range []struct {
		tok      string
		currency string
	}{
		{apTok.TokenRef, "GBP"},
		{gpTok.TokenRef, "EUR"},
		{upiTok.TokenRef, "INR"},
		{bankTok.TokenRef, "GBP"},
	} {
		idemBase := "0196f300-0000-7000-8000-30000000000" + strconv.Itoa(idx+1)
		stM, piM := doExec(http.MethodPost, "/v1/payment_intents",
			`{"amount_minor":"3200","currency":"`+tc.currency+`","capture_method":"automatic","payment_method_token":"`+tc.tok+`"}`,
			idemBase)
		if stM != http.StatusCreated {
			t.Fatalf("create %s = %d %v", tc.tok, stM, piM)
		}
		mID := piM["id"].(string)
		stMC, _ := doExec(http.MethodPost, "/v1/payment_intents/"+mID+"/confirm", `{}`, "0196f300-0000-7000-8000-40000000000"+strconv.Itoa(idx+1))
		if stMC != http.StatusAccepted {
			t.Fatalf("confirm %s = %d", tc.tok, stMC)
		}
		_, gotM := doExec(http.MethodGet, "/v1/payment_intents/"+mID, "", "")
		if gotM["status"] != "succeeded" {
			t.Fatalf("method %s status = %v; want succeeded", tc.tok, gotM["status"])
		}
	}
	_ = errors.New

	// The Apple Pay payment above went vault -> BC-03 consume -> BC-04 -> Adyen with the verified paymentData.
	first := adyen.find(t, "/v71/payments", 0)
	pm, _ := first.Body["paymentMethod"].(map[string]any)
	sent, _ := base64.StdEncoding.DecodeString(fmt.Sprint(pm["applePayToken"]))
	var sentPD, fixturePD any
	_ = json.Unmarshal(sent, &sentPD)
	fixtureRaw, _ := json.Marshal(apToken["paymentData"])
	_ = json.Unmarshal(fixtureRaw, &fixturePD)
	if pm["type"] != "applepay" || !reflect.DeepEqual(sentPD, fixturePD) || first.APIKey != "test_api_key" || first.Host != "checkout-test.adyen.com" {
		t.Fatalf("Adyen did not receive the verified Apple Pay paymentData: %+v", first)
	}

	applePayLifecycle(t, applePayHarness{
		doExec: doExec, tokenize: tokenize, adyen: adyen, apTokens: loadApplePayTokens(t, apFixtureDir)[1:],
		webhook: func(item map[string]any) (int, string) {
			return adyen.sendWebhook(t, ctx, mtlsCli, d2Srv.URL, item, true)
		},
		forged: func(item map[string]any) (int, string) {
			return adyen.sendWebhook(t, ctx, mtlsCli, d2Srv.URL, item, false)
		},
	})
}
