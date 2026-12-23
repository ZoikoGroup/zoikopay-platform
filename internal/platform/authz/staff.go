package authz

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/authn"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

// StaffPersona names an internal Zoiko Pay platform operator persona (Q39).
// Stored exclusively in governance.staff_grants, never in merchant.memberships.
type StaffPersona string

const (
	StaffSuperAdmin StaffPersona = "SUPER_ADMIN"
	StaffPOR        StaffPersona = "POR"
	StaffPSUP       StaffPersona = "PSUP"
	StaffPRISK      StaffPersona = "PRISK"
	StaffPCOMP      StaffPersona = "PCOMP"
	StaffPRECON     StaffPersona = "PRECON"
	StaffPFIN       StaffPersona = "PFIN"
	StaffPPSP       StaffPersona = "PPSP"
	StaffPIAM       StaffPersona = "PIAM"
	StaffPSEC       StaffPersona = "PSEC"
	StaffPSRE       StaffPersona = "PSRE"
	StaffPAUD       StaffPersona = "PAUD"
)

// ValidStaffPersona reports whether p is an approved internal staff persona.
func (p StaffPersona) Valid() bool {
	switch p {
	case StaffSuperAdmin, StaffPOR, StaffPSUP, StaffPRISK, StaffPCOMP, StaffPRECON,
		StaffPFIN, StaffPPSP, StaffPIAM, StaffPSEC, StaffPSRE, StaffPAUD:
		return true
	}
	return false
}

// StaffGrant is one approved internal platform staff grant from governance.staff_grants.
type StaffGrant struct {
	ID            string
	Subject       db.Subject
	Environment   string // TEST or LIVE
	Persona       StaffPersona
	Purpose       string
	EffectiveFrom time.Time
	ExpiresAt     time.Time
}

func (g StaffGrant) liveAt(t time.Time) bool {
	return !t.Before(g.EffectiveFrom) && t.Before(g.ExpiresAt)
}

// StaffGrantSource reads an internal operator's live grants from governance.staff_grants.
type StaffGrantSource interface {
	StaffGrantsForSubject(ctx context.Context, s db.Subject) ([]StaffGrant, error)
}

// StaffPrincipal holds an internal operator's active staff grants in one environment.
type StaffPrincipal struct {
	Identity    authn.Identity
	Environment string
	grants      []StaffGrant
}

// HasAccess reports whether the caller holds at least one live internal staff grant.
func (p StaffPrincipal) HasAccess() bool { return len(p.grants) > 0 }

// Grants returns a copy of the caller's live internal staff grants.
func (p StaffPrincipal) Grants() []StaffGrant { return slices.Clone(p.grants) }

// Holds reports whether the caller holds the named internal staff persona.
func (p StaffPrincipal) Holds(persona StaffPersona) bool {
	for _, g := range p.grants {
		if g.Persona == persona {
			return true
		}
	}
	return false
}

// StaffResolver resolves internal staff grants from governance.staff_grants on every request.
type StaffResolver struct {
	src         StaffGrantSource
	environment string
	now         func() time.Time
}

// NewStaffResolver returns a fail-closed resolver bound to environment (TEST or LIVE).
func NewStaffResolver(src StaffGrantSource, environment string, now func() time.Time) (*StaffResolver, error) {
	if src == nil {
		return nil, errors.New("authz: a staff grant source is required")
	}
	if environment != "TEST" && environment != "LIVE" {
		return nil, fmt.Errorf("authz: environment %q is not TEST or LIVE", environment)
	}
	if now == nil {
		now = time.Now
	}
	return &StaffResolver{src: src, environment: environment, now: now}, nil
}

// Resolve reads active staff grants for id with no caching and fails closed on
// cross-environment ambiguity or spoofed subjects.
func (r *StaffResolver) Resolve(ctx context.Context, id authn.Identity) (StaffPrincipal, error) {
	if id.Issuer == "" || id.Subject == "" {
		return StaffPrincipal{}, ErrInvalidIdentity
	}
	subject := db.Subject{Issuer: id.Issuer, Subject: id.Subject}
	grants, err := r.src.StaffGrantsForSubject(ctx, subject)
	if err != nil {
		return StaffPrincipal{}, fmt.Errorf("%w: %w", ErrGrantsUnavailable, err)
	}
	now := r.now()
	var kept []StaffGrant
	otherEnv := false
	for _, g := range grants {
		if g.Subject != subject {
			return StaffPrincipal{}, fmt.Errorf("%w: a staff grant for another subject was returned", ErrGrantsUnavailable)
		}
		if !g.Persona.Valid() || !g.liveAt(now) {
			continue
		}
		switch g.Environment {
		case r.environment:
			kept = append(kept, g)
		case "TEST", "LIVE":
			otherEnv = true
		}
	}
	if otherEnv && len(kept) > 0 {
		return StaffPrincipal{}, ErrAmbiguousPrincipal
	}
	return StaffPrincipal{Identity: id, Environment: r.environment, grants: kept}, nil
}
