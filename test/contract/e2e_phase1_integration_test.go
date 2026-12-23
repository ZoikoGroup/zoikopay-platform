//go:build integration

package contract_test

import (
	"bytes"
	"context"
	"crypto"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	jose "github.com/go-jose/go-jose/v4"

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
)

type bridgeElig struct{ svc *eligibility.Service }

func (b bridgeElig) Decide(ctx context.Context, sc app.Scope, a app.Action, r app.PolicyRequest) (app.PolicyDecision, error) {
	dec, err := b.svc.Evaluate(ctx, db.Tenant{
		Environment:   sc.Environment,
		CellID:        sc.CellID,
		LegalEntityID: sc.LegalEntityID,
		TenantID:      sc.TenantID,
	}, sc.MerchantID, eligibility.EvalInput{
		Environment: sc.Environment,
		Action:      string(a),
		Currency:    r.Currency,
		AmountMinor: r.Amount,
	})
	if err != nil {
		return app.PolicyDecision{}, err
	}
	return app.PolicyDecision{Allowed: dec.Allowed, PolicyVersion: dec.PolicyVersion, ReasonCode: dec.ReasonCode}, nil
}

type testVault struct{}

func (testVault) Verify(_ context.Context, _ app.Scope, ref string) error {
	if !strings.HasPrefix(ref, "tok_") || ref == "tok_bad" {
		return app.ErrTokenRejected
	}
	return nil
}

func TestEndToEndExecutionWithMTLSConnectorAndMockPSP(t *testing.T) {
	pg := dbtest.Start(t)
	runner := migrate.Runner{Pool: pg.Pool(t, "zp_migrator"), Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "migrations"))}
	if _, err := runner.Up(context.Background()); err != nil {
		t.Fatal(err)
	}
	execPool := pg.Pool(t, "zp_execution")

	mockSrv := httptest.NewServer(mockpsp.NewHandler("whsec_e2e_1").Routes())
	defer mockSrv.Close()

	spiffe := "spiffe://zoikopay.test/workload/d1-gateway"
	pki, err := serviceauth.GenerateDevPKI(spiffe, "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	verifier, err := serviceauth.NewVerifier(serviceauth.Config{
		Issuer:           "https://workload.zoikopay.test",
		Audience:         "zoikopay-d2-execution",
		Environment:      "TEST",
		AllowedSPIFFEIDs: []string{spiffe},
		VerifyKeys:       map[string]crypto.PublicKey{pki.AssertionID: pki.PublicKey},
		RequireMTLS:      true,
	})
	if err != nil {
		t.Fatal(err)
	}
	signer := &serviceauth.Signer{
		Issuer:   "https://workload.zoikopay.test",
		Subject:  spiffe,
		KeyID:    pki.AssertionID,
		Alg:      jose.EdDSA,
		Key:      pki.PrivateKey,
		Lifetime: 30 * time.Second,
	}

	eligSvc := eligibility.New(execPool)
	var paySvc *app.Service
	disp := connector.NewDispatcher(execPool, eligSvc, func(ctx context.Context, env []byte) error {
		return paySvc.HandleEvent(ctx, env)
	}, nil)
	if err := disp.Register(connector.NewMockPSPAdapter(mockSrv.URL, "whsec_e2e_1", nil)); err != nil {
		t.Fatal(err)
	}
	if err := disp.Register(connector.NewDirectBankSimulator("whsec_e2e_bank")); err != nil {
		t.Fatal(err)
	}
	if err := connector.SyncProfiles(context.Background(), disp); err != nil {
		t.Fatal(err)
	}

	paySvc = &app.Service{
		Pool:        execPool,
		Eligibility: bridgeElig{svc: eligSvc},
		Vault:       testVault{},
		Dispatch: func(ctx context.Context, tenant db.Tenant, merchantID, corrID string, ev outbox.Event) {
			switch ev.Type {
			case paymentevents.TypeAttemptRequested:
				var req paymentevents.AttemptRequested
				_ = json.Unmarshal(ev.Data, &req)
				_, _ = disp.DispatchAttempt(ctx, connector.DispatchInput{
					Tenant: tenant, MerchantID: merchantID, OperationID: req.OperationID, OperationKind: req.OperationKind,
					AttemptID: req.AttemptID, ProviderInstructionKey: req.ProviderInstructionKey,
					AmountMinor: int64(req.Amount), Currency: req.Currency, CaptureMethod: req.CaptureMethod,
					PaymentMethodTokenRef: req.PaymentMethodTokenRef, CorrelationID: corrID,
				})
			case paymentevents.TypeRefundRequested:
				var req paymentevents.RefundRequested
				_ = json.Unmarshal(ev.Data, &req)
				_, _ = disp.DispatchAttempt(ctx, connector.DispatchInput{
					Tenant: tenant, MerchantID: merchantID, OperationID: req.OperationID, OperationKind: "REFUND",
					AttemptID: req.ProviderInstructionKey, ProviderInstructionKey: req.ProviderInstructionKey,
					AmountMinor: int64(req.Amount), Currency: req.Currency, CaptureMethod: "AUTOMATIC", CorrelationID: corrID,
				})
			}
		},
	}

	auth := &paymenthttp.ServiceAuth{Verifier: verifier}
	payH := &paymenthttp.Handler{Svc: paySvc, Auth: auth}
	eligH := &eligibilityhttp.Handler{Svc: eligSvc, Verifier: verifier}
	connH := &connectorhttp.Handler{Dispatcher: disp, Verifier: verifier, DefaultEnv: "TEST"}

	mux := http.NewServeMux()
	mux.Handle("/v1/payment_intents", payH.Routes())
	mux.Handle("/v1/payment_intents/", payH.Routes())
	mux.Handle("/v1/refunds/", payH.Routes())
	mux.Handle("/v1/operations/", payH.Routes())
	eligH.Mount(mux)
	connH.Mount(mux)

	d2Srv := httptest.NewUnstartedServer(mux)
	d2Srv.TLS = serviceauth.ServerTLSConfig(pki.ServerCert, pki.CAPool)
	d2Srv.StartTLS()
	defer d2Srv.Close()

	cli := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: serviceauth.ClientTLSConfig(pki.ClientCert, pki.CAPool),
		},
	}

	doSigned := func(method, path, body, idem string) (int, map[string]any) {
		t.Helper()
		tok, err := signer.Sign(serviceauth.Claims{
			Audience:      "zoikopay-d2-execution",
			Environment:   "TEST",
			TenantID:      "ten_0196f300000070008000000000000001",
			MerchantID:    "mer_0196f300000070008000000000000001",
			CellID:        "cell_uk_01",
			LegalEntityID: "le_uk",
			PrincipalID:   "sub_e2e_1",
			ClientID:      "d1-gateway",
			GrantVersion:  "mbr_1",
			RequestID:     ids.NewInternal(),
			CorrelationID: "cor_e2e",
		})
		if err != nil {
			t.Fatal(err)
		}
		var rdr *bytes.Reader
		if body != "" {
			rdr = bytes.NewReader([]byte(body))
		} else {
			rdr = bytes.NewReader(nil)
		}
		req, _ := http.NewRequestWithContext(context.Background(), method, d2Srv.URL+path, rdr)
		req.Header.Set(serviceauth.AssertionHeader, tok)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if idem != "" {
			req.Header.Set("Idempotency-Key", `"`+idem+`"`)
		}
		resp, err := cli.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}

	// 1. Configure merchant terminal (mockpsp-sandbox -> direct-bank-sim).
	stTerm, termBody := doSigned(http.MethodPut, "/v1/terminals/current", `{
		"display_label":"E2E Terminal",
		"statement_descriptor":"ZOIKOPAY*E2E",
		"mcc":"5999",
		"allowed_currencies":["INR","GBP"],
		"allowed_methods":["card","upi"],
		"default_capture_method":"AUTOMATIC",
		"preferred_connector_id":"mockpsp-sandbox",
		"fallback_connector_ids":["direct-bank-sim"],
		"max_retry_attempts":2,
		"live_enabled":false,
		"payments_enabled":false,
		"status":"ACTIVE"
	}`, "")
	if stTerm != http.StatusOK || termBody["live_enabled"] != false {
		t.Fatalf("PUT terminal = %d %v", stTerm, termBody)
	}

	// 2. Create -> confirm -> succeeded payment intent in INR via MockPSP.
	stC, cBody := doSigned(http.MethodPost, "/v1/payment_intents",
		`{"amount_minor":"4000","currency":"INR","capture_method":"automatic","payment_method_token":"tok_e2e_ok"}`,
		"0196f300-0000-7000-8000-100000000001")
	if stC != http.StatusCreated {
		t.Fatalf("create = %d %v", stC, cBody)
	}
	piID := cBody["id"].(string)

	stConf, confBody := doSigned(http.MethodPost, "/v1/payment_intents/"+piID+"/confirm", `{}`, "0196f300-0000-7000-8000-100000000002")
	if stConf != http.StatusAccepted {
		t.Fatalf("confirm = %d %v", stConf, confBody)
	}
	stGet, getBody := doSigned(http.MethodGet, "/v1/payment_intents/"+piID, "", "")
	if stGet != http.StatusOK || getBody["status"] != "succeeded" || getBody["amount_captured_minor"] != "4000" {
		t.Fatalf("get after confirm = %d %v", stGet, getBody)
	}

	// 3. Partial refund succeeds through MockPSP.
	stRef, refBody := doSigned(http.MethodPost, "/v1/payment_intents/"+piID+"/refunds",
		`{"amount_minor":"1500","reason":"requested_by_customer"}`, "0196f300-0000-7000-8000-100000000003")
	if stRef != http.StatusAccepted {
		t.Fatalf("create refund = %d %v", stRef, refBody)
	}
	reID := refBody["id"].(string)
	stGetRef, getRefBody := doSigned(http.MethodGet, "/v1/refunds/"+reID, "", "")
	if stGetRef != http.StatusOK || getRefBody["status"] != "succeeded" {
		t.Fatalf("get refund = %d %v", stGetRef, getRefBody)
	}

	// 4. Unknown outcome + inquiry recovery path.
	_, uBody := doSigned(http.MethodPost, "/v1/payment_intents",
		`{"amount_minor":"1200","currency":"GBP","capture_method":"automatic","payment_method_token":"tok_unknown_e2e"}`,
		"0196f300-0000-7000-8000-100000000004")
	uPiID := uBody["id"].(string)
	_, uConf := doSigned(http.MethodPost, "/v1/payment_intents/"+uPiID+"/confirm", `{}`, "0196f300-0000-7000-8000-100000000005")
	uOpID := uConf["id"].(string)

	_, uSnap := doSigned(http.MethodGet, "/v1/payment_intents/"+uPiID, "", "")
	if uSnap["operation_resolution"] != "unknown" {
		t.Fatalf("expected unknown resolution before inquiry, got %v", uSnap)
	}
	act := &app.RecoveryActivities{Svc: paySvc, Inquirer: disp, EscalationHorizon: time.Minute, BatchSize: 20}
	if _, err := act.InquirePendingOperations(context.Background()); err != nil {
		t.Fatal(err)
	}
	_, uSnapAfter := doSigned(http.MethodGet, "/v1/payment_intents/"+uPiID, "", "")
	if uSnapAfter["status"] != "succeeded" {
		t.Fatalf("expected succeeded after recovery inquiry on %s, got %v", uOpID, uSnapAfter)
	}
}
