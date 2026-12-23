// Package eligibility exposes BC-02's root contract for routing, terminal
// configuration, and edge/execution policy evaluation (ADR 0002).
package eligibility

import (
	"context"

	"github.com/zoiko/zoikopay/internal/eligibility/app"
	"github.com/zoiko/zoikopay/internal/eligibility/domain"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

type (
	TerminalConfig = domain.TerminalConfig
	EvalInput      = domain.EvalInput
	RouteChoice    = domain.RouteChoice
	Decision       = domain.Decision
)

var (
	ErrInvalidTerminal = domain.ErrInvalidTerminal
	ErrLiveDisabled    = domain.ErrLiveDisabled
)

// Service wraps BC-02 terminal and policy evaluation for other bounded contexts.
type Service struct {
	inner *app.Service
}

// New constructs a BC-02 Service on pool (zp_execution).
func New(pool db.Beginner) *Service {
	return &Service{inner: app.NewService(pool)}
}

// GetTerminal returns the active merchant terminal config (provisioning TEST sandbox default if absent).
func (s *Service) GetTerminal(ctx context.Context, tenant db.Tenant, merchantID string) (TerminalConfig, error) {
	return s.inner.GetOrProvisionTerminal(ctx, tenant, merchantID)
}

// UpsertTerminal saves merchant terminal configuration (liveEnabled strictly locked false).
func (s *Service) UpsertTerminal(ctx context.Context, tenant db.Tenant, cfg TerminalConfig) (TerminalConfig, error) {
	return s.inner.UpsertTerminal(ctx, tenant, cfg)
}

// Evaluate computes ordered candidate acquiring routes and retry budgets.
func (s *Service) Evaluate(ctx context.Context, tenant db.Tenant, merchantID string, in EvalInput) (Decision, error) {
	return s.inner.Evaluate(ctx, tenant, merchantID, in)
}
