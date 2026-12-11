//go:build integration

package http_test

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

// POST /v1/test_sandboxes (OPEN_QUESTIONS Q42): a signed-in person's one
// instant TEST sandbox, visible at once through GET /v1/principal (Q39).

type sandboxBody struct {
	Object         string   `json:"object"`
	TenantID       string   `json:"tenant_id"`
	MerchantID     string   `json:"merchant_id"`
	MembershipID   string   `json:"membership_id"`
	Environment    string   `json:"environment"`
	BusinessName   string   `json:"business_name"`
	Country        string   `json:"country"`
	Website        string   `json:"website"`
	Description    string   `json:"description"`
	Products       []string `json:"products"`
	SetupPath      string   `json:"setup_path"`
	CreatedAt      string   `json:"created_at"`
	GrantExpiresAt string   `json:"grant_expires_at"`
}

func verified(c map[string]any) { c["email_verified"] = true }

const (
	newcomer = "00000000-0000-4000-8000-00000000c0de"
	second   = "00000000-0000-4000-8000-00000000c0df"
)

func TestCreateTestSandbox(t *testing.T) {
	g := setup(t)
	answers := map[string]any{"business_name": " Dana's Bakery ", "country": "GB", "website": "https://bakery.example.test",
		"description": "Bread and cakes", "products": []string{"payments", "billing"}, "setup_path": "guided"}
	key := map[string]string{"Idempotency-Key": newKey()}

	t.Run("refused without a token", func(t *testing.T) {
		wantProblem(t, "no token", g.post("/v1/test_sandboxes", "", answers), http.StatusUnauthorized, "authentication_required")
	})

	t.Run("answers are checked", func(t *testing.T) {
		tok := g.token(newcomer, verified)
		for name, body := range map[string]map[string]any{
			"blank name":      {"business_name": " ", "products": []string{}},
			"unknown product": {"business_name": "x", "products": []string{"crypto"}},
			"http website":    {"business_name": "x", "products": []string{}, "website": "http://x.example.test"},
			"lower country":   {"business_name": "x", "products": []string{}, "country": "gb"},
			"unknown field":   {"business_name": "x", "products": []string{}, "tenant_id": "ten_forged"},
		} {
			wantProblem(t, name, g.post("/v1/test_sandboxes", tok, body), http.StatusUnprocessableEntity, "validation_error")
		}
		wantProblem(t, "no key", g.do(http.MethodPost, "/v1/test_sandboxes", tok, answers, nil), http.StatusBadRequest, "idempotency_key_required")
	})

	var first sandboxBody
	// The email need not be verified yet: the sandbox is created right after
	// Register, and "Verify your business" waits for the email (Q42, 2026-12-10).
	t.Run("creates the sandbox for an unverified email and the principal sees the owner grant", func(t *testing.T) {
		tok := g.token(newcomer)
		rec := g.post("/v1/test_sandboxes", tok, answers, key)
		if rec.Code != http.StatusCreated {
			t.Fatalf("status %d (body %s)", rec.Code, rec.Body)
		}
		dec := json.NewDecoder(rec.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&first); err != nil {
			t.Fatal(err)
		}
		if first.Object != "test_sandbox" || first.Environment != "test" || first.BusinessName != "Dana's Bakery" ||
			first.Country != "GB" || first.SetupPath != "guided" || len(first.Products) != 2 {
			t.Fatalf("sandbox = %+v", first)
		}
		exp, err := time.Parse(time.RFC3339, first.GrantExpiresAt)
		if err != nil || exp.Before(time.Now().Add(89*24*time.Hour)) {
			t.Fatalf("grant_expires_at = %s (%v); want about 90 days ahead", first.GrantExpiresAt, err)
		}
		var p struct {
			Grants []struct {
				TenantID   string  `json:"tenant_id"`
				MerchantID *string `json:"merchant_id"`
				Persona    string  `json:"persona"`
			} `json:"grants"`
		}
		if err := json.Unmarshal(g.get("/v1/principal", tok).Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		if len(p.Grants) != 1 || p.Grants[0].TenantID != first.TenantID || p.Grants[0].Persona != "mown" || p.Grants[0].MerchantID != nil {
			t.Fatalf("principal grants = %+v; want one tenant-wide mown grant in the sandbox", p.Grants)
		}
		// The owner can read their new merchant (MERCHANT.PROFILE.READ).
		var m merchantBody
		if rec := g.get("/v1/merchants/"+first.MerchantID, tok); rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &m) != nil ||
			m.ID != first.MerchantID || m.DisplayName != "Dana's Bakery" || m.Status != "draft" {
			t.Fatalf("own sandbox merchant: %d %s", rec.Code, rec.Body)
		}
	})

	t.Run("a retry replays; a second sandbox is refused", func(t *testing.T) {
		tok := g.token(newcomer, verified)
		rec := g.post("/v1/test_sandboxes", tok, answers, key)
		var again sandboxBody
		if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &again) != nil || again.TenantID != first.TenantID {
			t.Fatalf("replay: %d %s; want the first sandbox", rec.Code, rec.Body)
		}
		changed := map[string]any{"business_name": "Another name", "products": []string{}}
		wantProblem(t, "same key, other body", g.post("/v1/test_sandboxes", tok, changed, key),
			http.StatusUnprocessableEntity, "idempotency_fingerprint_mismatch")
		wantProblem(t, "second sandbox", g.post("/v1/test_sandboxes", tok, answers), http.StatusConflict, "operation_state_conflict")
	})

	t.Run("someone who already has access gets no sandbox", func(t *testing.T) {
		tenant := g.tenant("Existing")
		g.grant(second, tenant, "", "MVIEW")
		wantProblem(t, "member", g.post("/v1/test_sandboxes", g.token(second, verified), answers), http.StatusConflict, "operation_state_conflict")
	})
}

func TestCreateTestSandboxLimits(t *testing.T) {
	t.Run("a LIVE deployment never creates one", func(t *testing.T) {
		g := setup(t, func(o *options) { o.environment = "LIVE" })
		wantProblem(t, "live", g.post("/v1/test_sandboxes", g.token(newcomer, verified), map[string]any{"business_name": "x", "products": []string{}}),
			http.StatusForbidden, "permission_denied")
	})
	t.Run("the daily cap answers 429", func(t *testing.T) {
		g := setup(t, func(o *options) { o.sandboxLimit = 1 })
		body := map[string]any{"business_name": "x", "products": []string{}}
		if rec := g.post("/v1/test_sandboxes", g.token(newcomer, verified), body); rec.Code != http.StatusCreated {
			t.Fatalf("first: %d %s", rec.Code, rec.Body)
		}
		wantProblem(t, "over the cap", g.post("/v1/test_sandboxes", g.token(second, verified), body), http.StatusTooManyRequests, "rate_limit_exceeded")
	})
}
