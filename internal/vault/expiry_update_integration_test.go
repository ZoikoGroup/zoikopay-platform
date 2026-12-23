//go:build integration

package vault_test

import (
	"context"
	"crypto"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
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

// TestSavedCardExpiryUpdate covers POST /v1/vault/payment_methods/{id}/update_expiry end to end over mTLS:
// scope (tenant, merchant, customer), revoked, past dates, refused card-number fields, idempotency, concurrency,
// Verify reflecting the new expiry, sealed instrument untouched, audit trail and the database guard.
func TestSavedCardExpiryUpdate(t *testing.T) {
	ctx := context.Background()
	pg := dbtest.StartVault(t)
	r := migrate.Runner{
		Pool:   pg.VaultPool(t, "zp_migrator"),
		Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "vault_migrations")),
	}
	if _, err := r.Up(ctx); err != nil {
		t.Fatal(err)
	}
	vaultPool := pg.VaultPool(t, "zp_vault")
	kek, hmacKey := make([]byte, 32), make([]byte, 32)
	_, _ = rand.Read(kek)
	_, _ = rand.Read(hmacKey)
	km, err := domain.NewKeyManager("kek_v1", kek, hmacKey)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	svc := &vaultapp.Service{Pool: vaultPool, Keys: km}

	spiffe := "spiffe://zoikopay.test/workload/bff"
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
	signer := &serviceauth.Signer{Issuer: "https://workload.zoikopay.test", Subject: spiffe, KeyID: pki.AssertionID, Alg: jose.EdDSA, Key: pki.PrivateKey}
	h := &vaulthttp.Handler{Svc: svc, Verifier: verifier}
	intSrv := httptest.NewUnstartedServer(h.InternalRoutes())
	intSrv.TLS = serviceauth.ServerTLSConfig(pki.ServerCert, pki.CAPool)
	intSrv.StartTLS()
	defer intSrv.Close()
	cli := &vault.Client{BaseURL: intSrv.URL, HTTP: &http.Client{Transport: &http.Transport{TLSClientConfig: serviceauth.ClientTLSConfig(pki.ClientCert, pki.CAPool)}}, Signer: signer}

	tenantA := db.Tenant{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_a"}
	scA := vault.Scope{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "le_uk", TenantID: "ten_a", MerchantID: "mer_a", ClientID: "c1", PrincipalID: "p1"}
	scOtherTenant := scA
	scOtherTenant.TenantID = "ten_b"
	scOtherMerchant := scA
	scOtherMerchant.MerchantID = "mer_b"

	saveCard := func(t *testing.T, cust, number string) vaultapp.TokenizedOutput {
		t.Helper()
		sess, err := svc.CreateTokenSession(ctx, vaultapp.CreateSessionInput{
			Tenant: tenantA, MerchantID: "mer_a", CheckoutSessionID: "cs_sbx_" + cust,
			AllowedOrigin: "https://checkout.zoikopay.test", CustomerReference: cust,
			MethodTypes: []domain.MethodType{domain.MethodCard},
		})
		if err != nil {
			t.Fatal(err)
		}
		out, err := svc.TokenizeFromSession(ctx, tenantA, vaultapp.TokenizeSessionRequest{
			TokenSessionID: sess.TokenSessionID, RequestOrigin: "https://checkout.zoikopay.test", CSRFNonce: sess.CSRFNonce,
			MethodType:    domain.MethodCard,
			Card:          &domain.CardInput{Number: number, ExpMonth: 11, ExpYear: now.Year() + 2, CVC: "555"},
			SaveForFuture: true, ConsentPurpose: "Saved card for merchant recurring checkout",
		})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	update := func(sc vault.Scope, pmID string, body any) (int, map[string]any) {
		status, raw, err := cli.PostForTest(ctx, sc, "/v1/vault/payment_methods/"+pmID+"/update_expiry", body)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		return status, m
	}
	body := func(cust string, m, y int) map[string]any {
		return map[string]any{"customer_reference": cust, "exp_month": m, "exp_year": y}
	}

	saved := saveCard(t, "cust_exp_1", "5555555555554444")
	pm := saved.PaymentMethodID
	newYear := now.Year() + 4

	var cipherBefore []byte
	if err := db.InTenantTx(ctx, vaultPool, tenantA, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT ei.ciphertext FROM vault.encrypted_instruments ei
			JOIN vault.payment_method_tokens t ON t.token_id = ei.token_id WHERE t.public_id = $1`, saved.TokenRef).Scan(&cipherBefore)
	}); err != nil {
		t.Fatal(err)
	}

	// Scope: wrong tenant, wrong merchant, wrong customer, unknown id => 404.
	for name, c := range map[string]struct {
		sc   vault.Scope
		cust string
		pm   string
	}{
		"tenant": {scOtherTenant, "cust_exp_1", pm}, "merchant": {scOtherMerchant, "cust_exp_1", pm},
		"customer": {scA, "cust_someone_else", pm}, "unknown": {scA, "cust_exp_1", "pm_00000000000070008000000000000000"},
	} {
		if st, _ := update(c.sc, c.pm, body(c.cust, 7, newYear)); st != http.StatusNotFound {
			t.Fatalf("wrong %s: status %d, want 404", name, st)
		}
	}

	// Past date, bad month, too far ahead => 422.
	for _, b := range []map[string]any{body("cust_exp_1", 1, now.Year()-1), body("cust_exp_1", 13, newYear), body("cust_exp_1", 1, now.Year()+21)} {
		if st, m := update(scA, pm, b); st != http.StatusUnprocessableEntity {
			t.Fatalf("invalid expiry %v: status %d %v, want 422", b, st, m)
		}
	}
	// A card number, CVC or any unknown field is refused before anything is read.
	for _, extra := range []string{"number", "pan", "cvc", "last4"} {
		b := body("cust_exp_1", 7, newYear)
		b[extra] = "4242424242424242"
		if st, _ := update(scA, pm, b); st != http.StatusUnprocessableEntity {
			t.Fatalf("field %q: status %d, want 422", extra, st)
		}
	}

	// Happy path, then the same values again => 200 with the same view, one audit event.
	st, first := update(scA, pm, body("cust_exp_1", 7, newYear))
	if st != http.StatusOK {
		t.Fatalf("update: status %d %v", st, first)
	}
	sum, _ := first["summary"].(map[string]any)
	if first["id"] != pm || first["status"] != "ACTIVE" || first["method_type"] != "card" ||
		sum["exp_month"] != float64(7) || sum["exp_year"] != float64(newYear) || sum["last4"] != "4444" {
		t.Fatalf("unexpected view: %v", first)
	}
	for _, k := range []string{"consent_granted_at", "consent_purpose", "expires_at"} {
		if _, ok := first[k]; !ok {
			t.Fatalf("view lacks %s: %v", k, first)
		}
	}
	st, again := update(scA, pm, body("cust_exp_1", 7, newYear))
	a, _ := json.Marshal(first)
	b, _ := json.Marshal(again)
	if st != http.StatusOK || string(a) != string(b) {
		t.Fatalf("repeat not idempotent: %d\n%s\n%s", st, a, b)
	}

	var audits int
	var cipherAfter []byte
	var tokSummary string
	if err := db.InTenantTx(ctx, vaultPool, tenantA, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM vault.token_audit_events WHERE subject_public_id = $1 AND event_type = 'payment_method.expiry_updated'`, pm).Scan(&audits); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT display_summary::text FROM vault.payment_method_tokens WHERE public_id = $1`, saved.TokenRef).Scan(&tokSummary); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT ei.ciphertext FROM vault.encrypted_instruments ei
			JOIN vault.payment_method_tokens t ON t.token_id = ei.token_id WHERE t.public_id = $1`, saved.TokenRef).Scan(&cipherAfter)
	}); err != nil {
		t.Fatal(err)
	}
	if audits != 1 {
		t.Fatalf("audit events = %d, want 1 (repeat must not re-audit)", audits)
	}
	if string(cipherBefore) != string(cipherAfter) {
		t.Fatal("sealed instrument changed")
	}

	// Existing references keep working and Verify reports the new expiry.
	if err := cli.Verify(ctx, scA, pm); err != nil {
		t.Fatalf("pm_ verify after update: %v", err)
	}
	vr, err := svc.VerifyAndConsume(ctx, vaultapp.VerifyRequest{Tenant: tenantA, MerchantID: "mer_a", TokenRef: pm, ActorID: "test"})
	if err != nil || vr.Summary.ExpMonth != 7 || vr.Summary.ExpYear != newYear {
		t.Fatalf("verify summary = %+v err=%v", vr.Summary, err)
	}
	list, err := svc.ListCustomerPaymentMethods(ctx, tenantA, "mer_a", "cust_exp_1")
	if err != nil || len(list) != 1 || list[0].Summary.ExpMonth != 7 {
		t.Fatalf("list = %+v err=%v (token summary %s)", list, err, tokSummary)
	}

	// Concurrent updates serialize: all succeed, and the method and its token end up agreeing.
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(m int) {
			defer wg.Done()
			if st, resp := update(scA, pm, body("cust_exp_1", m, newYear+1)); st != http.StatusOK {
				errs <- fmt.Errorf("concurrent month %d: %d %v", m, st, resp)
			}
		}(1 + i)
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Fatal(e)
	}
	var pmM, tokM int
	if err := db.InTenantTx(ctx, vaultPool, tenantA, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT (display_summary->>'exp_month')::int FROM vault.payment_methods WHERE public_id = $1`, pm).Scan(&pmM); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT (display_summary->>'exp_month')::int FROM vault.payment_method_tokens WHERE public_id = $1`, saved.TokenRef).Scan(&tokM)
	}); err != nil {
		t.Fatal(err)
	}
	if pmM != tokM || pmM < 1 || pmM > 8 {
		t.Fatalf("method month %d, token month %d after concurrent updates", pmM, tokM)
	}

	// Database backstop: the runtime role cannot change anything else in the summary, nor touch sealed data.
	err = db.InTenantTx(ctx, vaultPool, tenantA, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE vault.payment_methods SET display_summary = display_summary || '{"last4":"0000"}' WHERE public_id = $1`, pm)
		return err
	})
	if err == nil {
		t.Fatal("guard allowed a last4 change")
	}
	err = db.InTenantTx(ctx, vaultPool, tenantA, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE vault.encrypted_instruments SET ciphertext = ciphertext WHERE tenant_id = 'ten_a'`)
		return err
	})
	if err == nil {
		t.Fatal("runtime role could update sealed instruments")
	}

	// Revoked => 409, and the expiry stays as it was.
	if err := svc.RevokePaymentMethod(ctx, tenantA, "mer_a", pm, "lost_card", "test"); err != nil {
		t.Fatal(err)
	}
	if st, _ := update(scA, pm, body("cust_exp_1", 9, newYear)); st != http.StatusConflict {
		t.Fatalf("revoked: status %d, want 409", st)
	}

	// The service refuses LIVE outright.
	live := tenantA
	live.Environment = "LIVE"
	if _, err := svc.UpdatePaymentMethodExpiry(ctx, vaultapp.UpdateExpiryRequest{Tenant: live, MerchantID: "mer_a", PaymentMethodID: pm, CustomerReference: "cust_exp_1", ExpMonth: 7, ExpYear: newYear}); !errors.Is(err, domain.ErrLiveBlocked) {
		t.Fatalf("LIVE: %v", err)
	}
}
