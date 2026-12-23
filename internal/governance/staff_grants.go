package governance

import (
	"context"

	"github.com/zoiko/zoikopay/internal/governance/store"
	"github.com/zoiko/zoikopay/internal/platform/authz"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

// StaffGrants exposes BC-08 internal platform operator grants stored in
// governance.staff_grants (Q39), keeping merchant.memberships strictly for
// merchant users.
type StaffGrants struct {
	store *store.StaffGrantStore
}

// StaffGrantInput is the maker-checker grant creation input.
type StaffGrantInput = store.GrantStaffInput

var _ authz.StaffGrantSource = (*StaffGrants)(nil)

// NewStaffGrants constructs a StaffGrants facade on pool (zp_gateway for reads; zp_governance for admin writes).
func NewStaffGrants(pool db.Beginner) *StaffGrants {
	return &StaffGrants{store: store.NewStaffGrantStore(pool)}
}

// StaffGrantsForSubject resolves active staff grants for a verified subject.
func (g *StaffGrants) StaffGrantsForSubject(ctx context.Context, s db.Subject) ([]authz.StaffGrant, error) {
	return g.store.StaffGrantsForSubject(ctx, s)
}

// Grant records a two-reviewer approved staff grant.
func (g *StaffGrants) Grant(ctx context.Context, in StaffGrantInput) (string, error) {
	return g.store.Grant(ctx, in)
}

// Revoke performs an irreversible revocation of a staff grant.
func (g *StaffGrants) Revoke(ctx context.Context, environment, grantID string, actor db.Subject) (bool, error) {
	return g.store.Revoke(ctx, environment, grantID, actor)
}
