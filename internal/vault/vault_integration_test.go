//go:build integration

package vault_test

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-jose/go-jose/v4"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/vault"
	vaultapp "github.com/zoiko/zoikopay/internal/vault/app"
	"github.com/zoiko/zoikopay/internal/vault/domain"
	vaulthttp "github.com/zoiko/zoikopay/internal/vault/http"
)

func TestVaultIsolationCryptoLifecycleAndSingleUseReplay(t *testing.T) {
	ctx := context.Background()
	pg := dbtest.StartVault(t)

	// Run vault migrations strictly on zoikopay_vault.
	r := migrate.Runner{
		Pool:   pg.VaultPool(t, "zp_migrator"),
		Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "vault_migrations")),
	}
	if _, err := r.Up(ctx); err != nil {
		t.Fatal(err)
	}

	// Execution & Gateway roles MUST NOT even be able to connect to zoikopay_vault.
	for _, nonVaultRole := range []string{"zp_execution", "zp_gateway", "zp_finance"} {
		badPool, err := pgxpool.New(ctx, pg.VaultDSN(nonVaultRole))
		if err == nil {
			err = badPool.Ping(ctx)
			badPool.Close()
		}
		if err == nil {
			t.Fatalf("expected non-vault role %s to be denied CONNECT to zoikopay_vault", nonVaultRole)
		}
	}

	vaultPool := pg.VaultPool(t, "zp_vault")
	kek1 := make([]byte, 32)
	kek2 := make([]byte, 32)
	hmacKey := make([]byte, 32)
	_, _ = rand.Read(kek1)
	_, _ = rand.Read(kek2)
	_, _ = rand.Read(hmacKey)
	km, err := domain.NewKeyManager("kek_v1", kek1, hmacKey)
	if err != nil {
		t.Fatal(err)
	}
	svc := &vaultapp.Service{Pool: vaultPool, Keys: km}

	spiffe := "spiffe://zoikopay.test/workload/d2-execution"
	pki, err := serviceauth.GenerateDevPKI(spiffe, "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	verifier, err := serviceauth.NewVerifier(serviceauth.Config{
		Issuer: "https://workload.zoikopay.test", Audience: "zoikopay-d3-vault", Environment: "TEST",
		AllowedSPIFFEIDs: []string{spiffe}, VerifyKeys: map[string]crypto.PublicKey{pki.AssertionID: pki.PublicKey}, RequireMTLS: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	signer := &serviceauth.Signer{
		Issuer: "https://workload.zoikopay.test", Subject: spiffe, KeyID: pki.AssertionID, Alg: jose.EdDSA, Key: pki.PrivateKey,
	}

	h := &vaulthttp.Handler{Svc: svc, Verifier: verifier}
	pubSrv := httptest.NewServer(h.PublicRoutes())
	defer pubSrv.Close()

	intSrv := httptest.NewUnstartedServer(h.InternalRoutes())
	intSrv.TLS = serviceauth.ServerTLSConfig(pki.ServerCert, pki.CAPool)
	intSrv.StartTLS()
	defer intSrv.Close()

	mtlsCli := &http.Client{Transport: &http.Transport{TLSClientConfig: serviceauth.ClientTLSConfig(pki.ClientCert, pki.CAPool)}}
	vaultClient := &vault.Client{BaseURL: intSrv.URL, HTTP: mtlsCli, Signer: signer}

	tenantA := db.Tenant{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_a"}
	tenantB := db.Tenant{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_b"}

	// 1. Mint tks_ session bound strictly to https://checkout.zoikopay.test.
	sess, err := svc.CreateTokenSession(ctx, vaultapp.CreateSessionInput{
		Tenant: tenantA, MerchantID: "mer_a", CheckoutSessionID: "cs_sbx_1234",
		AllowedOrigin: "https://checkout.zoikopay.test", CustomerReference: "cust_1",
		MethodTypes: []domain.MethodType{domain.MethodCard, domain.MethodUPI, domain.MethodBankTransfer},
	})
	if err != nil || !strings.HasPrefix(sess.TokenSessionID, "tks_") {
		t.Fatalf("create session = %+v, err=%v", sess, err)
	}

	// 2. Origin mismatch on public intake fails closed.
	badOrigPayload, _ := json.Marshal(map[string]any{
		"token_session_id": sess.TokenSessionID,
		"method_type":      "card",
		"card":             map[string]any{"number": "4242424242424242", "exp_month": 12, "exp_year": 2028, "cvc": "424"},
	})
	badReq, _ := http.NewRequestWithContext(ctx, http.MethodPost, pubSrv.URL+"/v1/vault/tokens", bytes.NewReader(badOrigPayload))
	badReq.Header.Set("Origin", "https://evil.attacker.test")
	badReq.Header.Set("X-Zoiko-Token-Nonce", sess.CSRFNonce)
	badReq.Header.Set("X-Zoiko-Tenant-Id", "ten_a")
	badResp, err := http.DefaultClient.Do(badReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode == http.StatusCreated {
		t.Fatalf("expected origin mismatch rejection, got %d", badResp.StatusCode)
	}

	// 3. Valid Hosted Fields single-use card tokenization succeeds and stores ZERO PAN/CVC in metadata.
	goodReq, _ := http.NewRequestWithContext(ctx, http.MethodPost, pubSrv.URL+"/v1/vault/tokens", bytes.NewReader(badOrigPayload))
	goodReq.Header.Set("Origin", "https://checkout.zoikopay.test")
	goodReq.Header.Set("X-Zoiko-Token-Nonce", sess.CSRFNonce)
	goodReq.Header.Set("X-Zoiko-Tenant-Id", "ten_a")
	goodResp, err := http.DefaultClient.Do(goodReq)
	if err != nil {
		t.Fatal(err)
	}
	defer goodResp.Body.Close()
	if goodResp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 from public vault intake, got %d", goodResp.StatusCode)
	}
	var tokOut vaultapp.TokenizedOutput
	if err := json.NewDecoder(goodResp.Body).Decode(&tokOut); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(tokOut.TokenRef, "pmt_") || tokOut.Summary.Last4 != "4242" {
		t.Fatalf("unexpected token output: %+v", tokOut)
	}

	// Verify DB summary contains no PAN or CVC.
	var storedSum string
	_ = vaultPool.QueryRow(ctx, `SELECT display_summary::text FROM vault.payment_method_tokens WHERE public_id = $1`, tokOut.TokenRef).Scan(&storedSum)
	if strings.Contains(storedSum, "4242424242424242") || strings.Contains(storedSum, "\"cvc\"") {
		t.Fatalf("sensitive card material leaked into display_summary: %s", storedSum)
	}

	// 4. Cross-tenant verification from ten_b fails closed; valid tenant A verify + consume passes once, then blocks replay.
	scA := vault.Scope{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_a", MerchantID: "mer_a", ClientID: "c1", PrincipalID: "p1"}
	scB := vault.Scope{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_b", MerchantID: "mer_b", ClientID: "c1", PrincipalID: "p1"}
	if err := vaultClient.Verify(ctx, scB, tokOut.TokenRef); !errors.Is(err, vault.ErrTokenRejected) {
		t.Fatalf("expected tenant B token verify rejection, got %v", err)
	}
	if err := vaultClient.Verify(ctx, scA, tokOut.TokenRef); err != nil {
		t.Fatalf("valid Verify failed: %v", err)
	}
	if err := vaultClient.Consume(ctx, scA, tokOut.TokenRef, "pi_0196f300000070008000000000000001"); err != nil {
		t.Fatalf("first Consume failed: %v", err)
	}
	if err := vaultClient.Consume(ctx, scA, tokOut.TokenRef, "pi_0196f300000070008000000000000002"); !errors.Is(err, vault.ErrTokenRejected) {
		t.Fatalf("expected single-use replay ErrTokenRejected, got %v", err)
	}

	// 5. Saved payment method lifecycle (create REUSABLE pm_, rotate DEKs, revoke -> immediate fail-closed).
	sess2, err := svc.CreateTokenSession(ctx, vaultapp.CreateSessionInput{
		Tenant: tenantA, MerchantID: "mer_a", CheckoutSessionID: "cs_sbx_save",
		AllowedOrigin: "https://checkout.zoikopay.test", CustomerReference: "cust_1",
		MethodTypes: []domain.MethodType{domain.MethodCard}, SingleUseOnly: false,
	})
	if err != nil {
		t.Fatal(err)
	}
	savedOut, err := svc.TokenizeFromSession(ctx, tenantA, vaultapp.TokenizeSessionRequest{
		TokenSessionID: sess2.TokenSessionID, RequestOrigin: "https://checkout.zoikopay.test", CSRFNonce: sess2.CSRFNonce,
		MethodType:    domain.MethodCard,
		Card:          &domain.CardInput{Number: "5555555555554444", ExpMonth: 11, ExpYear: 2028, CVC: "555"},
		SaveForFuture: true, ConsentPurpose: "Saved card for merchant recurring checkout",
	})
	if err != nil || !strings.HasPrefix(savedOut.PaymentMethodID, "pm_") {
		t.Fatalf("saved method = %+v, err=%v", savedOut, err)
	}
	if err := km.RegisterAndRotate("kek_v2", kek2); err != nil {
		t.Fatal(err)
	}
	rewrapped, err := svc.RotateTenantDEKs(ctx, tenantA, "mer_a", "security_ops")
	if err != nil || rewrapped < 1 {
		t.Fatalf("rotate DEKs = %d, err=%v", rewrapped, err)
	}
	if err := vaultClient.Verify(ctx, scA, savedOut.PaymentMethodID); err != nil {
		t.Fatalf("saved pm_ should verify after KEK rotation: %v", err)
	}
	if err := svc.RevokePaymentMethod(ctx, tenantA, "mer_a", savedOut.PaymentMethodID, "lost_card", "cust_1"); err != nil {
		t.Fatal(err)
	}
	if err := vaultClient.Verify(ctx, scA, savedOut.PaymentMethodID); !errors.Is(err, vault.ErrTokenRejected) {
		t.Fatalf("revoked pm_ must fail closed immediately, got %v", err)
	}

	// Cross-tenant metadata visibility for tenantB must be empty.
	var crossCount int
	_ = db.InTenantTx(ctx, vaultPool, tenantB, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM vault.payment_methods`).Scan(&crossCount)
	})
	if crossCount != 0 {
		t.Fatalf("expected 0 vault rows visible under tenantB RLS, got %d", crossCount)
	}
}
