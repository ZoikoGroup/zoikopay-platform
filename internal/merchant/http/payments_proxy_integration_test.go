//go:build integration

package http_test

import (
	"crypto"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	jose "github.com/go-jose/go-jose/v4"

	merchanthttp "github.com/zoiko/zoikopay/internal/merchant/http"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
)

// fakeD2 stands in for cmd/execution: it verifies the D1->D2 mTLS + workload assertion exactly as D2 does
// and records what the gateway forwarded.
type fakeD2 struct {
	mu    sync.Mutex
	calls []forwarded
}

type forwarded struct {
	Method, Path, IdempotencyKey, Body string
	Claims                             serviceauth.Claims
}

func (f *fakeD2) last(t *testing.T) forwarded {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.calls) == 0 {
		t.Fatal("nothing reached D2")
	}
	return f.calls[len(f.calls)-1]
}

func (f *fakeD2) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.calls)
}

func startFakeD2(t *testing.T, environment string) (*fakeD2, *merchanthttp.ExecutionProxy) {
	t.Helper()
	spiffe := "spiffe://zoikopay.test/workload/d1-gateway"
	pki, err := serviceauth.GenerateDevPKI(spiffe, "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	verifier, err := serviceauth.NewVerifier(serviceauth.Config{
		Issuer: "https://workload.zoikopay.test", Audience: "zoikopay-d2-execution", Environment: "TEST",
		AllowedSPIFFEIDs: []string{spiffe}, VerifyKeys: map[string]crypto.PublicKey{pki.AssertionID: pki.PublicKey}, RequireMTLS: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeD2{}
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := verifier.VerifyRequest(r)
		if err != nil {
			http.Error(w, "unauthenticated", http.StatusUnauthorized)
			return
		}
		b, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.calls = append(f.calls, forwarded{Method: r.Method, Path: r.URL.Path, IdempotencyKey: r.Header.Get("Idempotency-Key"), Body: string(b), Claims: c})
		f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		status := http.StatusOK
		if r.Method == http.MethodPost && r.URL.Path == "/v1/mandates" {
			status = http.StatusCreated
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, `{"id":"mdt_0196f30000007000800000000000000a","object":"mandate","status":"active","livemode":false}`)
	}))
	srv.TLS = serviceauth.ServerTLSConfig(pki.ServerCert, pki.CAPool)
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return f, &merchanthttp.ExecutionProxy{
		BaseURL:     srv.URL,
		Client:      &http.Client{Transport: &http.Transport{TLSClientConfig: serviceauth.ClientTLSConfig(pki.ClientCert, pki.CAPool)}},
		Signer:      &serviceauth.Signer{Issuer: "https://workload.zoikopay.test", Subject: spiffe, KeyID: pki.AssertionID, Alg: jose.EdDSA, Key: pki.PrivateKey},
		Environment: environment, CellID: "cell_uk_01", LegalEntityID: "le_uk", ClientID: "d1-gateway",
	}
}

func (g *gateway) call(method, path, token, merchant, idemKey, body string) *httptest.ResponseRecorder {
	g.t.Helper()
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	req := httptest.NewRequestWithContext(g.t.Context(), method, path, rd)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if merchant != "" {
		req.Header.Set("X-Zoiko-Merchant-Id", merchant)
	}
	if idemKey != "" {
		req.Header.Set("Idempotency-Key", idemKey)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	g.handler.ServeHTTP(rec, req)
	return rec
}

// TestMandatesThroughGateway drives /v1/mandates* through the real gateway stack (token verification,
// memberships, tenant RLS, audit) to a D2 that checks the D1->D2 service assertion.
func TestMandatesThroughGateway(t *testing.T) {
	d2, proxy := startFakeD2(t, "TEST")
	g := setup(t, func(o *options) { o.execution = proxy })
	tenantA, tenantB := g.tenant("Synthetic Tenant A"), g.tenant("Synthetic Tenant B")
	merA1 := g.merchant(tenantA, "TEST", "A One")
	merB1 := g.merchant(tenantB, "TEST", "B One")
	const fin = "00000000-0000-4000-8000-0000000000a5"
	const viewA = "00000000-0000-4000-8000-0000000000a6"
	g.grant(owner, tenantA, "", "MOWN")
	g.grant(ops, tenantA, merA1, "MOPS")
	g.grant(dev, tenantA, "", "MDEV")
	g.grant(fin, tenantA, "", "MFIN")
	g.grant(viewA, tenantA, "", "MVIEW")
	g.grant(viewerB, tenantB, "", "MVIEW")
	mdt := "mdt_0196f30000007000800000000000000a"
	create := `{"payment_method":"pm_synthetic","customer_reference":"cust_1","currency":"GBP","max_amount_minor":"1500","interval":"month","description":"Synthetic plan","consent_text":"I agree","consented_at":"2026-12-22T09:00:00Z"}`

	t.Run("create, read and revoke are forwarded with scope and idempotency key", func(t *testing.T) {
		for _, who := range []string{owner, ops} {
			before := d2.count()
			rec := g.call(http.MethodPost, "/v1/mandates", g.token(who), merA1, "idem-create-"+who, create)
			if rec.Code != http.StatusCreated || d2.count() != before+1 {
				t.Fatalf("%s create: status %d, body %s", who, rec.Code, rec.Body)
			}
			c := d2.last(t)
			if c.Method != http.MethodPost || c.Path != "/v1/mandates" || c.IdempotencyKey != "idem-create-"+who || c.Body != create {
				t.Fatalf("%s: forwarded %+v", who, c)
			}
			if c.Claims.TenantID != tenantA || c.Claims.MerchantID != merA1 || c.Claims.Environment != "TEST" || c.Claims.PrincipalID != who {
				t.Fatalf("%s: claims %+v", who, c.Claims)
			}
		}
		for _, who := range []string{owner, ops, fin, viewA} {
			if rec := g.call(http.MethodGet, "/v1/mandates/"+mdt, g.token(who), merA1, "", ""); rec.Code != http.StatusOK {
				t.Fatalf("%s read: status %d %s", who, rec.Code, rec.Body)
			}
			if c := d2.last(t); c.Method != http.MethodGet || c.Path != "/v1/mandates/"+mdt {
				t.Fatalf("read forwarded %+v", c)
			}
		}
		rec := g.call(http.MethodPost, "/v1/mandates/"+mdt+"/revoke", g.token(owner), merA1, "idem-revoke", "")
		if c := d2.last(t); rec.Code != http.StatusOK || c.Path != "/v1/mandates/"+mdt+"/revoke" || c.IdempotencyKey != "idem-revoke" {
			t.Fatalf("revoke: status %d, forwarded %+v", rec.Code, c)
		}
	})

	t.Run("roles without the payment-write permission are 403 and nothing reaches D2", func(t *testing.T) {
		before := d2.count()
		// MDEV is listed for payment writes but lacks MERCHANT.PROFILE.READ, which the proxy's merchant-scope
		// check needs; it is refused exactly as it is for POST /v1/payment_intents (pre-existing behavior).
		wantProblem(t, "MDEV create", g.call(http.MethodPost, "/v1/mandates", g.token(dev), merA1, "k0", create), http.StatusForbidden, "permission_denied")
		wantProblem(t, "MDEV create intent (same rule)", g.call(http.MethodPost, "/v1/payment_intents", g.token(dev), merA1, "k0i", `{}`), http.StatusForbidden, "permission_denied")
		for _, who := range []string{fin, viewA} {
			wantProblem(t, who+" create", g.call(http.MethodPost, "/v1/mandates", g.token(who), merA1, "k1", create), http.StatusForbidden, "permission_denied")
			wantProblem(t, who+" revoke", g.call(http.MethodPost, "/v1/mandates/"+mdt+"/revoke", g.token(who), merA1, "k2", ""), http.StatusForbidden, "permission_denied")
		}
		if d2.count() != before {
			t.Fatal("a refused request reached D2")
		}
	})

	t.Run("another tenant's merchant is 404; no token is 401", func(t *testing.T) {
		before := d2.count()
		wantProblem(t, "viewer B reads under merchant A1", g.call(http.MethodGet, "/v1/mandates/"+mdt, g.token(viewerB), merA1, "", ""), http.StatusNotFound, "resource_not_found")
		wantProblem(t, "owner A creates under merchant B1", g.call(http.MethodPost, "/v1/mandates", g.token(owner), merB1, "k3", create), http.StatusNotFound, "resource_not_found")
		wantProblem(t, "sibling-scoped MOPS", g.call(http.MethodGet, "/v1/mandates/"+mdt, g.token(ops), merB1, "", ""), http.StatusNotFound, "resource_not_found")
		wantProblem(t, "no token", g.call(http.MethodPost, "/v1/mandates", "", merA1, "k4", create), http.StatusUnauthorized, "authentication_required")
		if d2.count() != before {
			t.Fatal("a refused request reached D2")
		}
	})

	t.Run("the audit log names the mandate actions", func(t *testing.T) {
		var n int
		if err := g.su.QueryRow(t.Context(), `SELECT count(DISTINCT action) FROM governance.audit_events
			WHERE action IN ('createMandate','getMandate','revokeMandate') AND resource_type = 'mandate'`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 3 {
			t.Errorf("audit log holds %d of the 3 mandate actions", n)
		}
	})
}

// TestPaymentsUseTheMerchantsOwnTenant: the tenant a payment call is authorized and signed for is the
// tenant of the merchant's stored record, never the tenant of a grant elsewhere (03-05 §2.2, AUTHZ-005,
// AUTHZ-007; 02-02 AT-007). One person owns every merchant of tenant A and only views merchant M of
// tenant B. Before the fix, the proxy paired M with the owner grant of A: the viewer could pay, confirm
// and refund on M, and D2 received tenant A with merchant M.
func TestPaymentsUseTheMerchantsOwnTenant(t *testing.T) {
	d2, proxy := startFakeD2(t, "TEST")
	g := setup(t, func(o *options) { o.execution = proxy })
	// Grants are read in tenant order. The fault needed the owner grant first, so A is the lower tenant ID.
	t1, t2 := g.tenant("Synthetic Tenant One"), g.tenant("Synthetic Tenant Two")
	tenantA, tenantB := min(t1, t2), max(t1, t2)
	merA := g.merchant(tenantA, "TEST", "A Shop")
	merM := g.merchant(tenantB, "TEST", "M Shop")
	const person = "00000000-0000-4000-8000-0000000000d1" // MOWN in tenant A (every merchant); MVIEW on M in B only
	ownerGrant := g.grant(person, tenantA, "", "MOWN")
	viewerGrant := g.grant(person, tenantB, merM, "MVIEW")
	tok := g.token(person)
	pi := "pi_0196f30000007000800000000000000b"
	pay := `{"amount_minor":"1500","currency":"GBP","payment_method":"pm_synthetic"}`
	refund := `{"amount_minor":"500"}`

	t.Run("the viewer of M cannot pay, confirm or refund on M with the owner grant of tenant A", func(t *testing.T) {
		before := d2.count()
		wantProblem(t, "pay on M", g.call(http.MethodPost, "/v1/payment_intents", tok, merM, "k-pay-m", pay), http.StatusForbidden, "permission_denied")
		wantProblem(t, "confirm on M", g.call(http.MethodPost, "/v1/payment_intents/"+pi+"/confirm", tok, merM, "k-confirm-m", ""), http.StatusForbidden, "permission_denied")
		wantProblem(t, "refund on M", g.call(http.MethodPost, "/v1/payment_intents/"+pi+"/refunds", tok, merM, "k-refund-m", refund), http.StatusForbidden, "permission_denied")
		if n := d2.count() - before; n != 0 {
			t.Fatalf("%d refused payment calls reached D2", n)
		}
	})

	t.Run("a read on M is signed for tenant B with the viewer grant", func(t *testing.T) {
		if rec := g.call(http.MethodGet, "/v1/payment_intents/"+pi, tok, merM, "", ""); rec.Code != http.StatusOK {
			t.Fatalf("read on M: status %d %s", rec.Code, rec.Body)
		}
		if c := d2.last(t).Claims; c.TenantID != tenantB || c.MerchantID != merM || c.GrantVersion != viewerGrant {
			t.Fatalf("read on M signed for tenant %s, merchant %s, grant %s; want %s, %s, %s",
				c.TenantID, c.MerchantID, c.GrantVersion, tenantB, merM, viewerGrant)
		}
	})

	t.Run("the owner still pays and refunds on A's own merchant, signed for tenant A", func(t *testing.T) {
		for _, step := range []struct{ what, path, key, body string }{
			{"pay", "/v1/payment_intents", "k-pay-a", pay},
			{"refund", "/v1/payment_intents/" + pi + "/refunds", "k-refund-a", refund},
		} {
			if rec := g.call(http.MethodPost, step.path, tok, merA, step.key, step.body); rec.Code != http.StatusOK {
				t.Fatalf("%s on A: status %d %s", step.what, rec.Code, rec.Body)
			}
			if c := d2.last(t).Claims; c.TenantID != tenantA || c.MerchantID != merA || c.GrantVersion != ownerGrant {
				t.Fatalf("%s on A signed for tenant %s, merchant %s, grant %s; want %s, %s, %s",
					step.what, c.TenantID, c.MerchantID, c.GrantVersion, tenantA, merA, ownerGrant)
			}
		}
	})

	t.Run("the refused refund is audited under M's own tenant", func(t *testing.T) {
		var tenant *string
		if err := g.su.QueryRow(t.Context(), `SELECT tenant_id FROM governance.audit_events
			WHERE action = 'createRefund' AND http_status = 403 ORDER BY occurred_at_utc DESC LIMIT 1`).Scan(&tenant); err != nil {
			t.Fatal(err)
		}
		if tenant == nil || *tenant != tenantB {
			t.Errorf("refused refund on M audited under tenant %v; want %s", tenant, tenantB)
		}
	})
}
