package authz_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/authn"
	"github.com/zoiko/zoikopay/internal/platform/authz"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

type fakeStaffSource struct {
	grants []authz.StaffGrant
}

func (f fakeStaffSource) StaffGrantsForSubject(context.Context, db.Subject) ([]authz.StaffGrant, error) {
	return f.grants, nil
}

func TestStaffResolverIsolationAndExpiry(t *testing.T) {
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	sub := db.Subject{Issuer: "https://id.zoikopay.test", Subject: "staff_1"}
	src := fakeStaffSource{grants: []authz.StaffGrant{
		{ID: "g1", Subject: sub, Environment: "TEST", Persona: authz.StaffPOR, EffectiveFrom: now.Add(-time.Hour), ExpiresAt: now.Add(time.Hour)},
		{ID: "g2", Subject: sub, Environment: "TEST", Persona: authz.StaffPFIN, EffectiveFrom: now.Add(-2 * time.Hour), ExpiresAt: now.Add(-time.Minute)},
	}}
	res, err := authz.NewStaffResolver(src, "TEST", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	p, err := res.Resolve(context.Background(), authn.Identity{Issuer: sub.Issuer, Subject: sub.Subject})
	if err != nil {
		t.Fatal(err)
	}
	if !p.HasAccess() || !p.Holds(authz.StaffPOR) || p.Holds(authz.StaffPFIN) {
		t.Fatalf("unexpected principal grants: %+v", p.Grants())
	}

	// Cross-environment ambiguity must fail closed.
	ambRes, _ := authz.NewStaffResolver(fakeStaffSource{grants: []authz.StaffGrant{
		{ID: "g1", Subject: sub, Environment: "TEST", Persona: authz.StaffPOR, EffectiveFrom: now.Add(-time.Hour), ExpiresAt: now.Add(time.Hour)},
		{ID: "g3", Subject: sub, Environment: "LIVE", Persona: authz.StaffPOR, EffectiveFrom: now.Add(-time.Hour), ExpiresAt: now.Add(time.Hour)},
	}}, "TEST", func() time.Time { return now })
	if _, err := ambRes.Resolve(context.Background(), authn.Identity{Issuer: sub.Issuer, Subject: sub.Subject}); !errors.Is(err, authz.ErrAmbiguousPrincipal) {
		t.Fatalf("expected ErrAmbiguousPrincipal, got %v", err)
	}
}
