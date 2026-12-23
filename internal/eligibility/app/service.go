package app

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/zoiko/zoikopay/internal/eligibility/domain"
	"github.com/zoiko/zoikopay/internal/eligibility/store"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// Service implements BC-02 policy evaluation and merchant terminal configuration.
type Service struct {
	store *store.TerminalStore
	now   func() time.Time
}

// NewService creates a BC-02 Service backed by pool (zp_execution). When pool is nil,
// default sandbox terminal policies are evaluated in memory for isolated unit tests.
func NewService(pool db.Beginner) *Service {
	var st *store.TerminalStore
	if pool != nil {
		st = store.NewTerminalStore(pool)
	}
	return &Service{store: st, now: time.Now}
}

// DefaultSandboxTerminal builds the standard fail-safe TEST terminal configuration.
func DefaultSandboxTerminal(tenant db.Tenant, merchantID string) domain.TerminalConfig {
	return domain.TerminalConfig{
		Environment:               tenant.Environment,
		TenantID:                  tenant.TenantID,
		MerchantID:                merchantID,
		CellID:                    tenant.CellID,
		LegalEntityID:             tenant.LegalEntityID,
		DisplayLabel:              "Sandbox Default Terminal",
		StatementDescriptor:       "ZOIKOPAY*SANDBOX",
		MCC:                       "5999",
		AllowedCurrencies:         []string{"GBP", "USD", "EUR", "INR"},
		AllowedMethods:            []string{"card", "upi", "bank_transfer", "wallet", "subscription"},
		DefaultCaptureMethod:      "AUTOMATIC",
		PreferredConnectorID:      "mockpsp-sandbox",
		FallbackConnectorIDs:      []string{"direct-bank-sim", "domestic-rail-sim"},
		MaxRetryAttempts:          2,
		ResolutionDeadlineSeconds: 300,
		LiveEnabled:               false,
		PaymentsEnabled:           false,
		Status:                    "ACTIVE",
		PolicyVersion:             "pol_sbx_v1",
	}
}

// GetOrProvisionTerminal returns the persisted terminal config, or provisions a
// default TEST sandbox terminal when none exists yet (refusing LIVE).
func (s *Service) GetOrProvisionTerminal(ctx context.Context, tenant db.Tenant, merchantID string) (domain.TerminalConfig, error) {
	if tenant.Environment != "TEST" {
		return domain.TerminalConfig{}, domain.ErrLiveDisabled
	}
	if s.store == nil {
		d := DefaultSandboxTerminal(tenant, merchantID)
		d.PublicID = ids.NewPublic("trm_")
		return d, nil
	}
	cfg, err := s.store.GetTerminal(ctx, tenant, merchantID)
	if err == nil {
		return cfg, nil
	}
	if !errors.Is(err, store.ErrTerminalNotFound) {
		return domain.TerminalConfig{}, fmt.Errorf("load terminal: %w", err)
	}
	def := DefaultSandboxTerminal(tenant, merchantID)
	return s.store.UpsertTerminal(ctx, tenant, def)
}

// UpsertTerminal validates and saves updated merchant terminal settings.
func (s *Service) UpsertTerminal(ctx context.Context, tenant db.Tenant, cfg domain.TerminalConfig) (domain.TerminalConfig, error) {
	if cfg.PolicyVersion == "" {
		cfg.PolicyVersion = fmt.Sprintf("pol_trm_%d", s.now().UTC().Unix())
	}
	if s.store == nil {
		cfg.Environment = tenant.Environment
		cfg.TenantID = tenant.TenantID
		cfg.CellID = tenant.CellID
		cfg.LegalEntityID = tenant.LegalEntityID
		cfg.LiveEnabled = false
		if err := cfg.Validate(); err != nil {
			return domain.TerminalConfig{}, err
		}
		if cfg.PublicID == "" {
			cfg.PublicID = ids.NewPublic("trm_")
		}
		return cfg, nil
	}
	return s.store.UpsertTerminal(ctx, tenant, cfg)
}

// Evaluate computes the BC-02 routing & eligibility decision for one payment command.
func (s *Service) Evaluate(ctx context.Context, tenant db.Tenant, merchantID string, in domain.EvalInput) (domain.Decision, error) {
	if tenant.Environment != "TEST" {
		return domain.Decision{Allowed: false, PolicyVersion: "pol_locked", ReasonCode: "LIVE_PAYMENTS_DISABLED"}, nil
	}
	term, err := s.GetOrProvisionTerminal(ctx, tenant, merchantID)
	if err != nil {
		return domain.Decision{}, err
	}
	return domain.Evaluate(term, in), nil
}
