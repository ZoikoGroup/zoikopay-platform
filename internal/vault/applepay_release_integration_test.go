//go:build integration

package vault_test

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/vault"
	vaultapp "github.com/zoiko/zoikopay/internal/vault/app"
	"github.com/zoiko/zoikopay/internal/vault/domain"
	vaulthttp "github.com/zoiko/zoikopay/internal/vault/http"
)

// TestApplePayPayloadReleaseIsGated checks that cmd/vault hands Apple's sealed paymentData only to an allowlisted
// processor workload, only after BC-03 consumed the token for that very intent, and never card data.
func TestApplePayPayloadReleaseIsGated(t *testing.T) {
	ctx := context.Background()
	pg := dbtest.StartVault(t)
	if _, err := (migrate.Runner{
		Pool:   pg.VaultPool(t, "zp_migrator"),
		Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "vault_migrations")),
	}).Up(ctx); err != nil {
		t.Fatal(err)
	}

	dir := filepath.Join("domain", "testdata", "applepay")
	read := func(name string) []byte {
		b, err := os.ReadFile(filepath.Join(dir, name)) //nolint:gosec // fixed fixture path
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	block, _ := pem.Decode(read("test-root.pem"))
	root, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	var meta struct {
		SigningTime time.Time `json:"signingTime"`
	}
	_ = json.Unmarshal(read("meta.json"), &meta)
	var tokens []domain.ApplePayPaymentToken
	if err := json.Unmarshal(read("tokens.json"), &tokens); err != nil {
		t.Fatal(err)
	}

	kek, hmacKey := make([]byte, 32), make([]byte, 32)
	_, _ = rand.Read(kek)
	_, _ = rand.Read(hmacKey)
	km, _ := domain.NewKeyManager("kek_ap_1", kek, hmacKey)
	svc := &vaultapp.Service{Pool: pg.VaultPool(t, "zp_vault"), Keys: km, WalletConfig: domain.WalletVerifyConfig{
		AppleTrustedRoots: []*x509.Certificate{root}, AppleSigningTimeTolerance: time.Since(meta.SigningTime) + time.Hour,
	}}

	tenant := db.Tenant{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_ap_release"}
	const merchant = "mer_ap_release"
	tokenize := func(req vaultapp.TokenizeSessionRequest) vaultapp.TokenizedOutput {
		t.Helper()
		sess, err := svc.CreateTokenSession(ctx, vaultapp.CreateSessionInput{
			Tenant: tenant, MerchantID: merchant, CheckoutSessionID: "cs_sbx_ap_release", AllowedOrigin: "https://pay.zoikopay.test",
			CustomerReference: "cust_ap", MethodTypes: []domain.MethodType{domain.MethodApplePay, domain.MethodCard},
		})
		if err != nil {
			t.Fatal(err)
		}
		req.TokenSessionID, req.RequestOrigin, req.CSRFNonce = sess.TokenSessionID, "https://pay.zoikopay.test", sess.CSRFNonce
		out, err := svc.TokenizeFromSession(ctx, tenant, req)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	apTok := tokenize(vaultapp.TokenizeSessionRequest{MethodType: domain.MethodApplePay, ApplePay: &tokens[0]})
	cardTok := tokenize(vaultapp.TokenizeSessionRequest{MethodType: domain.MethodCard, Card: &domain.CardInput{
		Number: "4242424242424242", ExpMonth: 12, ExpYear: 2030, CVC: "424",
	}})

	// Two workloads: the processor (allowlisted for release) and the console BFF (authenticated, not allowlisted).
	procID, bffID := "spiffe://zoikopay.test/workload/d2-execution", "spiffe://zoikopay.test/workload/d1-gateway"
	procPKI, _ := serviceauth.GenerateDevPKI(procID, "127.0.0.1")
	bffPKI, _ := serviceauth.GenerateDevPKI(bffID, "127.0.0.1")
	verifier, err := serviceauth.NewVerifier(serviceauth.Config{
		Issuer: "https://workload.zoikopay.test", Audience: "zoikopay-d3-vault", Environment: "TEST",
		AllowedSPIFFEIDs: []string{procID, bffID}, RequireMTLS: true,
		VerifyKeys: map[string]crypto.PublicKey{"proc-key": procPKI.PublicKey, "bff-key": bffPKI.PublicKey},
	})
	if err != nil {
		t.Fatal(err)
	}
	h := &vaulthttp.Handler{Svc: svc, Verifier: verifier, ProcessorSubjects: []string{procID}}
	// One listener per dev CA; both serve the same vault handler.
	client := func(p *serviceauth.DevPKI, id, kid string) *vault.Client {
		srv := httptest.NewUnstartedServer(h.InternalRoutes())
		srv.TLS = serviceauth.ServerTLSConfig(p.ServerCert, p.CAPool)
		srv.StartTLS()
		t.Cleanup(srv.Close)
		return &vault.Client{
			BaseURL: srv.URL,
			HTTP:    &http.Client{Transport: &http.Transport{TLSClientConfig: serviceauth.ClientTLSConfig(p.ClientCert, p.CAPool)}},
			Signer:  &serviceauth.Signer{Issuer: "https://workload.zoikopay.test", Subject: id, KeyID: kid, Alg: jose.EdDSA, Key: p.PrivateKey, Lifetime: 30 * time.Second},
		}
	}
	proc, bff := client(procPKI, procID, "proc-key"), client(bffPKI, bffID, "bff-key")
	refused := func(err error, status string) bool {
		return errors.Is(err, vault.ErrTokenRejected) && strings.Contains(err.Error(), "answered "+status)
	}
	scope := vault.Scope{Environment: "TEST", CellID: tenant.CellID, LegalEntityID: tenant.LegalEntityID, TenantID: tenant.TenantID, MerchantID: merchant, ClientID: "d2-execution", PrincipalID: "bc04-connector"}

	// Before consumption: refused even to the processor.
	if _, err := proc.DescribeInstrument(ctx, scope, apTok.TokenRef, "pi_one"); !refused(err, "409") {
		t.Fatalf("release before consume = %v", err)
	}
	if _, err := svc.VerifyAndConsume(ctx, vaultapp.VerifyRequest{Tenant: tenant, MerchantID: merchant, TokenRef: apTok.TokenRef, ConsumeIntentID: "pi_one"}); err != nil {
		t.Fatal(err)
	}
	// Consumed by pi_one: another intent gets nothing; the BFF gets nothing.
	if _, err := proc.DescribeInstrument(ctx, scope, apTok.TokenRef, "pi_two"); !refused(err, "409") {
		t.Fatalf("release to another intent = %v", err)
	}
	if _, err := bff.DescribeInstrument(ctx, scope, apTok.TokenRef, "pi_one"); !refused(err, "403") {
		t.Fatalf("release to the console BFF = %v", err)
	}
	// Another merchant's scope cannot see it.
	other := scope
	other.MerchantID = "mer_other"
	if _, err := proc.DescribeInstrument(ctx, other, apTok.TokenRef, "pi_one"); !refused(err, "403") {
		t.Fatalf("cross-merchant release = %v", err)
	}
	ins, err := proc.DescribeInstrument(ctx, scope, apTok.TokenRef, "pi_one")
	if err != nil || ins.MethodType != "apple_pay" {
		t.Fatalf("processor release = %+v %v", ins, err)
	}
	var released, original map[string]any
	_ = json.Unmarshal(ins.WalletPaymentData, &released)
	raw, _ := json.Marshal(tokens[0].PaymentData)
	_ = json.Unmarshal(raw, &original)
	if released["signature"] != original["signature"] || released["data"] != original["data"] {
		t.Fatal("released paymentData differs from what Apple signed")
	}

	// Card tokens: method type only, to any authenticated workload; never card data.
	cardIns, err := bff.DescribeInstrument(ctx, scope, cardTok.TokenRef, "")
	if err != nil || cardIns.MethodType != "card" || len(cardIns.WalletPaymentData) != 0 {
		t.Fatalf("card describe = %+v %v", cardIns, err)
	}

	// Every release is audited.
	var n int
	if err := db.InTenantTx(ctx, svc.Pool, tenant, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM vault.token_audit_events WHERE event_type = 'token.wallet_payload_released'`).Scan(&n)
	}); err != nil || n != 1 {
		t.Fatalf("release audit rows = %d %v", n, err)
	}
}
