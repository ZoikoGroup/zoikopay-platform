//go:build integration

package governance_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/governance"
	"github.com/zoiko/zoikopay/internal/platform/authn"
	"github.com/zoiko/zoikopay/internal/platform/authz"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
)

func TestStaffGrantsTwoReviewerAndRLS(t *testing.T) {
	pg := dbtest.Start(t)
	r := migrate.Runner{Pool: pg.Pool(t, "zp_migrator"), Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "migrations"))}
	if _, err := r.Up(context.Background()); err != nil {
		t.Fatal(err)
	}
	govPool := pg.Pool(t, "zp_governance")
	gwPool := pg.Pool(t, "zp_gateway")

	gov := governance.NewStaffGrants(govPool)
	gw := governance.NewStaffGrants(gwPool)
	ctx := context.Background()
	now := time.Now().UTC()

	staff := db.Subject{Issuer: "https://id.zoikopay.test", Subject: "op_alice"}
	maker := db.Subject{Issuer: "https://id.zoikopay.test", Subject: "admin_bob"}
	checker := db.Subject{Issuer: "https://id.zoikopay.test", Subject: "admin_carol"}

	// Same maker and checker must fail at DB constraint level.
	if _, err := gov.Grant(ctx, governance.StaffGrantInput{
		Subject: staff, Environment: "TEST", Persona: authz.StaffPOR, Purpose: "Ops review",
		Maker: maker, Checker: maker, EffectiveFrom: now, ExpiresAt: now.Add(24 * time.Hour),
	}); err == nil {
		t.Fatal("expected SQL checker_is_independent violation when maker == checker")
	}

	// Self-approval must fail at DB constraint level.
	if _, err := gov.Grant(ctx, governance.StaffGrantInput{
		Subject: staff, Environment: "TEST", Persona: authz.StaffPOR, Purpose: "Ops review",
		Maker: maker, Checker: staff, EffectiveFrom: now, ExpiresAt: now.Add(24 * time.Hour),
	}); err == nil {
		t.Fatal("expected SQL no_self_approval violation")
	}

	// Valid two-reviewer grant succeeds (zero EffectiveFrom defaults to granted_at_utc).
	gid, err := gov.Grant(ctx, governance.StaffGrantInput{
		Subject: staff, Environment: "TEST", Persona: authz.StaffPOR, Purpose: "Phase 1 payment ops",
		Maker: maker, Checker: checker, ExpiresAt: now.Add(24 * time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}

	// Gateway reads via own_active_staff_grants RLS through authz.StaffResolver.
	res, err := authz.NewStaffResolver(gw, "TEST", nil)
	if err != nil {
		t.Fatal(err)
	}
	p, err := res.Resolve(ctx, authn.Identity{Issuer: staff.Issuer, Subject: staff.Subject})
	if err != nil || !p.Holds(authz.StaffPOR) {
		t.Fatalf("resolved principal = %+v, err=%v", p, err)
	}

	// Revocation takes effect immediately on next Resolve call.
	ok, err := gov.Revoke(ctx, "TEST", gid, checker)
	if err != nil || !ok {
		t.Fatalf("revoke = %v, %v", ok, err)
	}
	p2, err := res.Resolve(ctx, authn.Identity{Issuer: staff.Issuer, Subject: staff.Subject})
	if err != nil || p2.HasAccess() {
		t.Fatalf("expected no access after revocation, got %+v, err=%v", p2.Grants(), err)
	}
}
