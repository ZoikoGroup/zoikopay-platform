package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/platform/authz"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// StaffGrantStore manages internal Zoiko Pay operator grants in governance.staff_grants (Q39).
type StaffGrantStore struct {
	pool db.Beginner
	now  func() time.Time
}

var _ authz.StaffGrantSource = (*StaffGrantStore)(nil)

// NewStaffGrantStore constructs a StaffGrantStore backed by pool (zp_gateway for reads; zp_governance for writes).
func NewStaffGrantStore(pool db.Beginner) *StaffGrantStore {
	return &StaffGrantStore{pool: pool, now: time.Now}
}

// StaffGrantsForSubject implements authz.StaffGrantSource inside db.InSubjectTx.
func (s *StaffGrantStore) StaffGrantsForSubject(ctx context.Context, sub db.Subject) ([]authz.StaffGrant, error) {
	var out []authz.StaffGrant
	err := db.InSubjectTx(ctx, s.pool, sub, func(tx pgx.Tx) error {
		rows, err := New(tx).LiveStaffGrantsForSubject(ctx, LiveStaffGrantsForSubjectParams{
			Issuer:  sub.Issuer,
			Subject: sub.Subject,
			Now:     s.now().UTC(),
		})
		if err != nil {
			return err
		}
		for _, r := range rows {
			out = append(out, authz.StaffGrant{
				ID:            r.GrantID,
				Subject:       db.Subject{Issuer: r.Issuer, Subject: r.Subject},
				Environment:   r.Environment,
				Persona:       authz.StaffPersona(r.StaffPersona),
				Purpose:       r.Purpose,
				EffectiveFrom: r.EffectiveFromUtc.UTC(),
				ExpiresAt:     r.ExpiresAtUtc.UTC(),
			})
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("read staff grants: %w", err)
	}
	return out, nil
}

// GrantStaffInput carries two-reviewer evidence for granting an internal staff persona.
type GrantStaffInput struct {
	Subject       db.Subject
	Environment   string
	Persona       authz.StaffPersona
	Purpose       string
	Maker         db.Subject
	Checker       db.Subject
	EffectiveFrom time.Time
	ExpiresAt     time.Time
}

// Grant records a new approved staff grant as zp_governance under admin RLS.
func (s *StaffGrantStore) Grant(ctx context.Context, in GrantStaffInput) (string, error) {
	if !in.Persona.Valid() {
		return "", fmt.Errorf("governance: invalid staff persona %q", in.Persona)
	}
	if in.Environment != "TEST" && in.Environment != "LIVE" {
		return "", fmt.Errorf("governance: environment %q must be TEST or LIVE", in.Environment)
	}
	var effPtr *time.Time
	if !in.EffectiveFrom.IsZero() {
		u := in.EffectiveFrom.UTC()
		effPtr = &u
	}
	grantID := ids.NewInternal()
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT set_config('zp.environment', $1, true), set_config('zp.staff_admin', 'true', true)`, in.Environment); err != nil {
			return err
		}
		return New(tx).InsertStaffGrant(ctx, InsertStaffGrantParams{
			GrantID:           grantID,
			Issuer:            in.Subject.Issuer,
			Subject:           in.Subject.Subject,
			Environment:       in.Environment,
			StaffPersona:      string(in.Persona),
			Purpose:           in.Purpose,
			GrantedByIssuer:   in.Maker.Issuer,
			GrantedBySubject:  in.Maker.Subject,
			ApprovedByIssuer:  in.Checker.Issuer,
			ApprovedBySubject: in.Checker.Subject,
			EffectiveFromUtc:  effPtr,
			ExpiresAtUtc:      in.ExpiresAt.UTC(),
		})
	})
	if err != nil {
		return "", fmt.Errorf("grant staff persona: %w", err)
	}
	return grantID, nil
}

// Revoke finalizes revocation on an active staff grant as zp_governance.
func (s *StaffGrantStore) Revoke(ctx context.Context, environment, grantID string, actor db.Subject) (bool, error) {
	now := s.now().UTC()
	var n int64
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT set_config('zp.environment', $1, true), set_config('zp.staff_admin', 'true', true)`, environment); err != nil {
			return err
		}
		var err error
		n, err = New(tx).RevokeStaffGrant(ctx, RevokeStaffGrantParams{
			RevokedByIssuer:  &actor.Issuer,
			RevokedBySubject: &actor.Subject,
			RevokedAtUtc:     &now,
			GrantID:          grantID,
		})
		return err
	})
	if err != nil {
		return false, fmt.Errorf("revoke staff grant: %w", err)
	}
	return n == 1, nil
}
