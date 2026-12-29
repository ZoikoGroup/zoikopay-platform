package http

import (
	"context"
	"encoding/json"
	stdhttp "net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/authn"
	"github.com/zoiko/zoikopay/internal/platform/authz"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

// TestMandateRoutesAreTestOnly: the gateway refuses mandate calls unless its execution link is TEST.
func TestMandateRoutesAreTestOnly(t *testing.T) {
	for name, proxy := range map[string]*ExecutionProxy{
		"not configured": nil,
		"LIVE":           {BaseURL: "https://d2.invalid", Environment: "LIVE"},
		"blank":          {BaseURL: "https://d2.invalid"},
	} {
		h := &Handler{execProxy: proxy}
		called := false
		next := func(stdhttp.ResponseWriter, *stdhttp.Request) { called = true }
		rec := httptest.NewRecorder()
		h.testOnly("createMandate", next)(rec, httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPost, "/v1/mandates", nil))
		var p struct{ Code string }
		_ = json.Unmarshal(rec.Body.Bytes(), &p)
		if called || rec.Code != stdhttp.StatusForbidden || p.Code != "capability_not_available" {
			t.Errorf("%s: status %d code %q forwarded=%v; want 403 capability_not_available, not forwarded", name, rec.Code, p.Code, called)
		}
	}
	h := &Handler{execProxy: &ExecutionProxy{BaseURL: "https://d2.invalid", Environment: "TEST"}}
	called := false
	h.testOnly("getMandate", func(stdhttp.ResponseWriter, *stdhttp.Request) { called = true })(httptest.NewRecorder(),
		httptest.NewRequestWithContext(t.Context(), stdhttp.MethodGet, "/v1/mandates/mdt_x", nil))
	if !called {
		t.Error("TEST link: mandate request was not forwarded")
	}
}

type grantList []authz.Grant

func (l grantList) GrantsForSubject(context.Context, db.Subject) ([]authz.Grant, error) {
	return l, nil
}

// principalWith resolves a principal holding the given grants (tenant, merchant, persona) for one person.
func principalWith(t *testing.T, grants ...[3]string) authz.Principal {
	t.Helper()
	me := authn.Identity{Issuer: "http://localhost:8180/realms/zoikopay", Subject: "00000000-0000-4000-8000-0000000000d1"}
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	var list grantList
	for _, g := range grants {
		list = append(list, authz.Grant{
			ID: "grant-" + g[0] + "-" + g[1] + "-" + g[2], Subject: db.Subject{Issuer: me.Issuer, Subject: me.Subject},
			TenantID: g[0], MerchantID: g[1], Environment: "TEST", Persona: authz.Persona(g[2]),
			EffectiveFrom: now.Add(-time.Hour), ExpiresAt: now.Add(time.Hour),
		})
	}
	r, err := authz.NewResolver(list, "TEST", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	p, err := r.Resolve(t.Context(), me)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// TestPaymentGrantStaysInTheMerchantsTenant: a payment action on a merchant is allowed only by a grant in
// that merchant's own tenant. An owner grant elsewhere is never borrowed (02-02 AT-007; Q46).
func TestPaymentGrantStaysInTheMerchantsTenant(t *testing.T) {
	write := []authz.Persona{authz.MOWN, authz.MOPS, authz.MDEV}
	refund := []authz.Persona{authz.MOWN, authz.MOPS, authz.MFIN}
	read := []authz.Persona{authz.MOWN, authz.MOPS, authz.MFIN, authz.MVIEW}
	// Owner of every merchant of ten_a; viewer of mer_m in ten_b; operations on mer_s, a sibling in ten_b.
	p := principalWith(t, [3]string{"ten_a", "", "MOWN"}, [3]string{"ten_b", "mer_m", "MVIEW"}, [3]string{"ten_b", "mer_s", "MOPS"})

	for _, c := range []struct {
		what             string
		tenant, merchant string
		allowed          []authz.Persona
		want             string // grant ID, "" for refused
	}{
		{"pay on M (owner of A, MOPS on the sibling)", "ten_b", "mer_m", write, ""},
		{"refund on M (owner of A, MOPS on the sibling)", "ten_b", "mer_m", refund, ""},
		{"read on M", "ten_b", "mer_m", read, "grant-ten_b-mer_m-MVIEW"},
		{"pay on the sibling", "ten_b", "mer_s", write, "grant-ten_b-mer_s-MOPS"},
		{"pay on a merchant of A", "ten_a", "mer_a", write, "grant-ten_a--MOWN"},
		{"no tenant (merchant not found)", "", "mer_m", read, ""},
		{"no merchant", "ten_a", "", write, ""},
	} {
		g, ok := paymentGrant(p, c.tenant, c.merchant, c.allowed)
		if g.ID != c.want || ok != (c.want != "") {
			t.Errorf("%s: grant %q ok=%v; want %q", c.what, g.ID, ok, c.want)
		}
	}
}

// TestRequestedMerchantNeverPicksATenant: the merchant comes from the header or the one merchant grant; a
// tenant-wide grant alone names no merchant.
func TestRequestedMerchantNeverPicksATenant(t *testing.T) {
	for _, c := range []struct {
		what   string
		p      authz.Principal
		header string
		want   string // "" for none
	}{
		{"header wins", principalWith(t, [3]string{"ten_a", "mer_a", "MOPS"}), "mer_x", "mer_x"},
		{"one merchant grant", principalWith(t, [3]string{"ten_a", "", "MVIEW"}, [3]string{"ten_b", "mer_m", "MVIEW"}), "", "mer_m"},
		{"same merchant twice", principalWith(t, [3]string{"ten_b", "mer_m", "MOPS"}, [3]string{"ten_b", "mer_m", "MVIEW"}), "", "mer_m"},
		{"two merchants", principalWith(t, [3]string{"ten_b", "mer_m", "MVIEW"}, [3]string{"ten_b", "mer_s", "MOPS"}), "", ""},
		{"tenant-wide only", principalWith(t, [3]string{"ten_a", "", "MOWN"}), "", ""},
	} {
		got, ok := requestedMerchant(c.p, c.header)
		if got != c.want || ok != (c.want != "") {
			t.Errorf("%s: merchant %q ok=%v; want %q", c.what, got, ok, c.want)
		}
	}
}
