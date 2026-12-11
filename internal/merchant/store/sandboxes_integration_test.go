//go:build integration

package store_test

import (
	"crypto/sha256"

	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/platform/db"
)

// Instant TEST sandboxes (OPEN_QUESTIONS Q42, pending lead review): the only
// way a person gets an owner grant without tenant provisioning. The database
// itself keeps it to one new TEST tenant per person, under a daily cap, with
// an expiring owner grant and a grant event, and zp_gateway can do nothing
// else with the provisioner's rights.

const provisionSandbox = `SELECT sandbox_tenant_id, sandbox_merchant_id, sandbox_membership_id, sandbox_business_name,
	grant_expires_at_utc, replayed
	FROM merchant.zp_provision_test_sandbox($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::interval, $12)`

type sandboxCall struct {
	who                                 db.Subject
	name, country, website, description string
	products                            []string
	setup                               string
	key, body                           string
	ttl                                 string
	limit                               int
}

type sandboxResult struct {
	tenant, merchant, membership, name string
	expires                            time.Time
	replayed                           bool
}

func digest(s string) []byte {
	h := sha256.Sum256([]byte(s))
	return h[:]
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func (f *fixture) provision(c sandboxCall) (sandboxResult, error) {
	if c.name == "" {
		c.name = "Synthetic Studio"
	}
	if c.key == "" {
		c.key = "key-1"
	}
	if c.body == "" {
		c.body = c.name
	}
	if c.ttl == "" {
		c.ttl = "90 days"
	}
	if c.limit == 0 {
		c.limit = 100
	}
	if c.products == nil {
		c.products = []string{"payments"}
	}
	var r sandboxResult
	err := db.InTx(f.ctx, f.gw, func(tx pgx.Tx) error {
		return tx.QueryRow(f.ctx, provisionSandbox, c.who.Issuer, c.who.Subject, c.name, nullable(c.country), nullable(c.website),
			nullable(c.description), c.products, nullable(c.setup), digest(c.key), digest(c.body), c.ttl, c.limit).
			Scan(&r.tenant, &r.merchant, &r.membership, &r.name, &r.expires, &r.replayed)
	})
	return r, err
}

func TestTestSandboxes(t *testing.T) {
	f := setup(t)
	sub := func(s string) db.Subject {
		return db.Subject{Issuer: keycloak, Subject: "00000000-0000-4000-8000-" + s}
	}

	t.Run("creates one TEST tenant, merchant in DRAFT and an expiring owner grant", func(t *testing.T) {
		dana := sub("00000000da1a")
		before := time.Now().UTC()
		r, err := f.provision(sandboxCall{who: dana, name: "  Dana's Bakery  ", country: "GB", website: "https://bakery.example.test",
			description: "Bread and cakes", products: []string{"payments", "billing"}, setup: "guided"})
		if err != nil {
			t.Fatalf("provision: %v", err)
		}
		if r.replayed || r.name != "Dana's Bakery" {
			t.Fatalf("got %+v; want a new sandbox named without surrounding spaces", r)
		}
		if r.expires.Before(before.Add(89*24*time.Hour)) || r.expires.After(before.Add(91*24*time.Hour)) {
			t.Fatalf("grant expires %v; want about 90 days from now", r.expires)
		}
		var env, persona, status, maker, checker string
		var merchantScope *string
		err = f.run(f.gw, asTenant(r.tenant), func(q db.DBTX) error {
			if err := q.QueryRow(f.ctx, `SELECT environment, status FROM merchant.merchants WHERE merchant_id = $1`, r.merchant).
				Scan(&env, &status); err != nil {
				return err
			}
			return q.QueryRow(f.ctx, `SELECT persona, merchant_id, granted_by_subject, approved_by_subject FROM merchant.memberships
				WHERE membership_id = $1 AND issuer = $2 AND subject = $3 AND environment = 'TEST'`, r.membership, dana.Issuer, dana.Subject).
				Scan(&persona, &merchantScope, &maker, &checker)
		})
		if err != nil {
			t.Fatal(err)
		}
		if env != "TEST" || status != "DRAFT" || persona != "MOWN" || merchantScope != nil ||
			maker != "zp-sandbox-provisioner" || checker != "zp-sandbox-policy" {
			t.Fatalf("merchant %s/%s, grant %s scope=%v maker=%s checker=%s", env, status, persona, merchantScope, maker, checker)
		}
		if n := f.count(t, f.gw, r.tenant, `SELECT count(*) FROM merchant.grant_events
			WHERE event_type = 'GRANT_CREATED' AND membership_id = $1 AND maker_issuer = 'https://zoikopay.invalid/sandbox'`, r.membership); n != 1 {
			t.Fatalf("GRANT_CREATED events = %d; want 1", n)
		}
		if n := f.count(t, f.gw, r.tenant, `SELECT count(*) FROM merchant.test_sandboxes
			WHERE country = 'GB' AND products = ARRAY['payments','billing'] AND setup_path = 'guided'`); n != 1 {
			t.Fatalf("stored answers: %d rows; want 1", n)
		}
		// The caller's own grants (what GET /v1/principal reads) now include it.
		if n := f.countAs(t, f.gw, asSubject(dana), `SELECT count(*) FROM merchant.memberships WHERE tenant_id = $1`, r.tenant); n != 1 {
			t.Fatalf("own live grants in the sandbox = %d; want 1", n)
		}
	})

	t.Run("the same key and body replay; anything else is refused", func(t *testing.T) {
		erin := sub("00000000e1e1")
		first, err := f.provision(sandboxCall{who: erin, key: "k-erin"})
		if err != nil {
			t.Fatal(err)
		}
		again, err := f.provision(sandboxCall{who: erin, key: "k-erin"})
		if err != nil || !again.replayed || again.tenant != first.tenant || again.membership != first.membership {
			t.Fatalf("replay: %+v, %v; want the first sandbox, replayed", again, err)
		}
		_, err = f.provision(sandboxCall{who: erin, key: "k-erin", body: "something else"})
		wantState(t, "same key, other body", err, "ZS004")
		_, err = f.provision(sandboxCall{who: erin, key: "k-erin-2"})
		wantState(t, "second sandbox", err, "ZS001")
	})

	t.Run("a person who already holds a grant gets no sandbox", func(t *testing.T) {
		tenant := f.newTenant(t, "Existing Tenant")
		frank := sub("00000000f4a1")
		f.mustGrant(t, grant{member: frank, tenant: tenant, persona: "MVIEW"})
		_, err := f.provision(sandboxCall{who: frank})
		wantState(t, "holder of a grant", err, "ZS003")
	})

	t.Run("the daily cap holds", func(t *testing.T) {
		// Earlier subtests created two sandboxes within the last 24 hours.
		_, err := f.provision(sandboxCall{who: sub("00000000c4a9"), limit: 2})
		wantState(t, "over the cap", err, "ZS002")
	})

	t.Run("bounds and answers are checked", func(t *testing.T) {
		g := sub("00000000b0b1")
		wantState(t, "lifetime too long", func() error { _, err := f.provision(sandboxCall{who: g, ttl: "400 days"}); return err }(), "22023")
		wantState(t, "lifetime too short", func() error { _, err := f.provision(sandboxCall{who: g, ttl: "5 minutes"}); return err }(), "22023")
		wantState(t, "cap out of range", func() error { _, err := f.provision(sandboxCall{who: g, limit: -1}); return err }(), "22023")
		wantState(t, "lower-case country", func() error { _, err := f.provision(sandboxCall{who: g, country: "gb"}); return err }(), checkViolation)
		wantState(t, "http website", func() error {
			_, err := f.provision(sandboxCall{who: g, website: "http://x.example.test"})
			return err
		}(), checkViolation)
		wantState(t, "unknown product", func() error {
			_, err := f.provision(sandboxCall{who: g, products: []string{"crypto"}})
			return err
		}(), checkViolation)
		wantState(t, "blank name", func() error { _, err := f.provision(sandboxCall{who: g, name: "   "}); return err }(), checkViolation)
	})

	t.Run("the gateway's tenant context is unchanged by a call", func(t *testing.T) {
		tenant := f.newTenant(t, "Context Tenant")
		var after string
		err := db.InTx(f.ctx, f.gw, func(tx pgx.Tx) error {
			if err := db.SetTenant(f.ctx, tx, scope(tenant)); err != nil {
				return err
			}
			var ignored string
			var ignoredTime time.Time
			var ignoredBool bool
			if err := tx.QueryRow(f.ctx, provisionSandbox, keycloak, "00000000-0000-4000-8000-0000000c0c0c", "Ctx", nil, nil, nil,
				[]string{}, nil, digest("k"), digest("b"), "1 day", 100).
				Scan(&ignored, &ignored, &ignored, &ignored, &ignoredTime, &ignoredBool); err != nil {
				return err
			}
			return tx.QueryRow(f.ctx, `SELECT current_setting('zp.tenant_id', true)`).Scan(&after)
		})
		if err != nil {
			t.Fatal(err)
		}
		if after != tenant {
			t.Fatalf("tenant context after the call = %q; want %q", after, tenant)
		}
	})

	t.Run("zp_gateway gets none of the provisioner's rights", func(t *testing.T) {
		tenant := f.newTenant(t, "Direct Tenant")
		for _, stmt := range []string{
			`SET ROLE zp_sandbox_provisioner`,
			`INSERT INTO merchant.test_sandboxes (issuer, subject, tenant_id, merchant_id, environment, membership_id, business_name,
				products, idempotency_key_digest, request_fingerprint)
				VALUES ('` + keycloak + `', 'x', '` + tenant + `', 'mer_x', 'TEST', 'mbr_x', 'x', '{}', '\x00', '\x00')`,
		} {
			_, err := f.exec(f.gw, tenant, stmt)
			wantState(t, stmt, err, insufficientPrivilege)
		}
		// An owner grant straight from the runtime role is still refused (Q40 40.2).
		_, err := f.insertGrant(asTenant(tenant), grant{member: sub("00000000d1d1"), tenant: tenant, persona: "MOWN", viaRuntime: true})
		wantState(t, "runtime owner grant", err, insufficientPrivilege)
	})

	t.Run("even acting as the provisioner, nothing but a new TEST sandbox can be written", func(t *testing.T) {
		tenant := f.newTenant(t, "Provisioner Probe")
		f.mustGrant(t, grant{member: sub("00000000aaa1"), tenant: tenant, persona: "MOWN"})
		as := func(stmt string, args ...any) error {
			return db.InTx(f.ctx, f.prov, func(tx pgx.Tx) error {
				if err := db.SetTenant(f.ctx, tx, scope(tenant)); err != nil {
					return err
				}
				if _, err := tx.Exec(f.ctx, `SET LOCAL ROLE zp_sandbox_provisioner`); err != nil {
					return err
				}
				_, err := tx.Exec(f.ctx, stmt, args...)
				return err
			})
		}
		wantState(t, "LIVE merchant", as(`INSERT INTO merchant.merchants (id, merchant_id, tenant_id, environment, display_name, status,
			revision, created_at_utc, updated_at_utc) VALUES (uuidv7(), 'mer_'||replace(uuidv7()::text,'-',''), $1, 'LIVE', 'x', 'DRAFT', 1, now(), now())`,
			tenant), insufficientPrivilege)
		wantState(t, "owner grant in an existing tenant", as(`INSERT INTO merchant.memberships (id, issuer, subject, tenant_id, environment,
			persona, granted_by_issuer, granted_by_subject, approved_by_issuer, approved_by_subject, granted_at_utc, effective_from_utc, expires_at_utc)
			VALUES (uuidv7(), $1, 'intruder', $2, 'TEST', 'MOWN', 'https://zoikopay.invalid/sandbox', 'zp-sandbox-provisioner',
			'https://zoikopay.invalid/sandbox', 'zp-sandbox-policy', now(), now(), now() + interval '1 day')`, keycloak, tenant), insufficientPrivilege)
		wantState(t, "update a merchant", as(`UPDATE merchant.merchants SET display_name = 'x'`), insufficientPrivilege)
		wantState(t, "revoke a grant", as(`UPDATE merchant.memberships SET revoked_at_utc = now()`), insufficientPrivilege)
	})

	t.Run("sandbox rows are append-only for every role", func(t *testing.T) {
		for _, stmt := range []string{`UPDATE merchant.test_sandboxes SET country = 'FR'`, `DELETE FROM merchant.test_sandboxes`} {
			_, err := f.prov.Exec(f.ctx, stmt)
			wantState(t, stmt, err, restrictViolation)
		}
	})
}
