package serviceauth_test

import (
	"context"
	"crypto"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	jose "github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"

	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
)

func baseClaims(env string) serviceauth.Claims {
	return serviceauth.Claims{
		Audience:      "zoikopay-d2-execution",
		Environment:   env,
		TenantID:      "ten_0196f300000070008000000000000001",
		MerchantID:    "mer_0196f300000070008000000000000001",
		CellID:        "cell_uk_01",
		LegalEntityID: "le_uk",
		PrincipalID:   "sub_merchant_ops",
		ClientID:      "app_console",
		GrantVersion:  "mbr_0196f300000070008000000000000001",
		RequestID:     "req_1",
		CorrelationID: "cor_1",
	}
}

func TestMTLSAndAssertionVerification(t *testing.T) {
	spiffe := "spiffe://zoikopay.test/workload/d1-gateway"
	pki, err := serviceauth.GenerateDevPKI(spiffe, "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	verifier, err := serviceauth.NewVerifier(serviceauth.Config{
		Issuer:           "https://workload.zoikopay.test",
		Audience:         "zoikopay-d2-execution",
		Environment:      "TEST",
		AllowedSPIFFEIDs: []string{spiffe},
		VerifyKeys:       map[string]crypto.PublicKey{pki.AssertionID: pki.PublicKey},
		Now:              func() time.Time { return now },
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
		Now:      func() time.Time { return now },
	}

	var lastErr error
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := verifier.VerifyRequest(r)
		lastErr = err
		if err != nil {
			if errors.Is(err, serviceauth.ErrForbidden) {
				http.Error(w, err.Error(), http.StatusForbidden)
				return
			}
			http.Error(w, err.Error(), http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, c.TenantID)
	}))
	srv.TLS = serviceauth.ServerTLSConfig(pki.ServerCert, pki.CAPool)
	srv.StartTLS()
	defer srv.Close()

	client := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: serviceauth.ClientTLSConfig(pki.ClientCert, pki.CAPool),
		},
	}

	// 1. Valid mTLS + EdDSA assertion succeeds.
	tok, err := signer.Sign(baseClaims("TEST"))
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/v1/payment_intents", nil)
	req.Header.Set(serviceauth.AssertionHeader, tok)
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || lastErr != nil {
		t.Fatalf("valid call status=%d err=%v", resp.StatusCode, lastErr)
	}

	// 2. Single-use jti replay fails closed with 401.
	reqReplay, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/v1/payment_intents", nil)
	reqReplay.Header.Set(serviceauth.AssertionHeader, tok)
	respReplay, err := client.Do(reqReplay)
	if err != nil {
		t.Fatal(err)
	}
	_ = respReplay.Body.Close()
	if respReplay.StatusCode != http.StatusUnauthorized || !errors.Is(lastErr, serviceauth.ErrUnauthenticated) {
		t.Fatalf("replay status=%d err=%v; want 401", respReplay.StatusCode, lastErr)
	}

	// 3. LIVE claim sent to TEST deployment returns 403 permission_denied.
	liveTok, err := signer.Sign(baseClaims("LIVE"))
	if err != nil {
		t.Fatal(err)
	}
	reqLive, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/v1/payment_intents", nil)
	reqLive.Header.Set(serviceauth.AssertionHeader, liveTok)
	respLive, err := client.Do(reqLive)
	if err != nil {
		t.Fatal(err)
	}
	_ = respLive.Body.Close()
	if respLive.StatusCode != http.StatusForbidden || !errors.Is(lastErr, serviceauth.ErrForbidden) {
		t.Fatalf("wrong env status=%d err=%v; want 403", respLive.StatusCode, lastErr)
	}

	// 4. HS256 / symmetric algorithm rejected.
	hsSig, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.HS256, Key: []byte("symmetric-secret-not-allowed-0123456789")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	hsTok, _ := jwt.Signed(hsSig).Claims(baseClaims("TEST")).Serialize()
	reqHS, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/v1/payment_intents", nil)
	reqHS.Header.Set(serviceauth.AssertionHeader, hsTok)
	respHS, err := client.Do(reqHS)
	if err != nil {
		t.Fatal(err)
	}
	_ = respHS.Body.Close()
	if respHS.StatusCode != http.StatusUnauthorized {
		t.Fatalf("hs256 status=%d; want 401", respHS.StatusCode)
	}

	// 5. Missing mTLS client cert rejected by TLS handshake.
	noCertClient := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: serviceauth.ClientTLSConfig(pki.ClientCert, pki.CAPool),
		},
	}
	noCertClient.Transport.(*http.Transport).TLSClientConfig.Certificates = nil
	reqNoCert, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/v1/payment_intents", nil)
	respNoCert, noCertErr := noCertClient.Do(reqNoCert)
	if respNoCert != nil {
		_ = respNoCert.Body.Close()
	}
	if noCertErr == nil {
		t.Fatal("expected TLS handshake failure without client certificate")
	}

	// 6. Plain HTTP request lacking r.TLS fails closed in VerifyRequest.
	reqPlain := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/v1/payment_intents", nil)
	reqPlain.Header.Set(serviceauth.AssertionHeader, liveTok)
	if _, err := verifier.VerifyRequest(reqPlain); !errors.Is(err, serviceauth.ErrUnauthenticated) {
		t.Fatalf("plain HTTP err=%v; want ErrUnauthenticated", err)
	}
}
