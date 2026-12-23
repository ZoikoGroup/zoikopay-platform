package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/eligibility/domain"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// ErrTerminalNotFound is returned when a merchant has no persisted terminal yet.
var ErrTerminalNotFound = errors.New("eligibility: terminal not found")

// TerminalStore persists merchant terminal configurations in eligibility.merchant_terminals.
type TerminalStore struct {
	pool db.Beginner
	now  func() time.Time
}

// NewTerminalStore constructs a store backed by pool (zp_execution).
func NewTerminalStore(pool db.Beginner) *TerminalStore {
	return &TerminalStore{pool: pool, now: time.Now}
}

// GetTerminal loads the merchant's terminal configuration under tenant RLS.
func (s *TerminalStore) GetTerminal(ctx context.Context, tenant db.Tenant, merchantID string) (domain.TerminalConfig, error) {
	var out domain.TerminalConfig
	err := db.InTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		row := tx.QueryRow(ctx, `
			SELECT public_id, environment, tenant_id, merchant_id, cell_id, legal_entity_id,
			       display_label, statement_descriptor, mcc, allowed_currencies, allowed_methods,
			       default_capture_method, preferred_connector_id, fallback_connector_ids,
			       max_retry_attempts, resolution_deadline_seconds, live_enabled, payments_enabled,
			       status, policy_version
			FROM eligibility.merchant_terminals
			WHERE merchant_id = $1 AND environment = $2`, merchantID, tenant.Environment)
		err := row.Scan(
			&out.PublicID, &out.Environment, &out.TenantID, &out.MerchantID, &out.CellID, &out.LegalEntityID,
			&out.DisplayLabel, &out.StatementDescriptor, &out.MCC, &out.AllowedCurrencies, &out.AllowedMethods,
			&out.DefaultCaptureMethod, &out.PreferredConnectorID, &out.FallbackConnectorIDs,
			&out.MaxRetryAttempts, &out.ResolutionDeadlineSeconds, &out.LiveEnabled, &out.PaymentsEnabled,
			&out.Status, &out.PolicyVersion,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrTerminalNotFound
		}
		return err
	})
	if err != nil {
		return domain.TerminalConfig{}, err
	}
	return out, nil
}

// UpsertTerminal creates or updates a merchant terminal configuration under tenant RLS.
func (s *TerminalStore) UpsertTerminal(ctx context.Context, tenant db.Tenant, cfg domain.TerminalConfig) (domain.TerminalConfig, error) {
	cfg.Environment = tenant.Environment
	cfg.TenantID = tenant.TenantID
	cfg.CellID = tenant.CellID
	cfg.LegalEntityID = tenant.LegalEntityID
	cfg.LiveEnabled = false // Enforced locked false in DB & domain.
	if err := cfg.Validate(); err != nil {
		return domain.TerminalConfig{}, err
	}
	now := s.now().UTC()
	var saved domain.TerminalConfig
	err := db.InTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		termID := ids.NewInternal()
		pubID := cfg.PublicID
		if pubID == "" {
			pubID = ids.NewPublic("trm_")
		}
		row := tx.QueryRow(ctx, `
			INSERT INTO eligibility.merchant_terminals (
				terminal_id, public_id, environment, tenant_id, merchant_id, cell_id, legal_entity_id,
				display_label, statement_descriptor, mcc, allowed_currencies, allowed_methods,
				default_capture_method, preferred_connector_id, fallback_connector_ids,
				max_retry_attempts, resolution_deadline_seconds, live_enabled, payments_enabled,
				status, policy_version, created_at_utc, updated_at_utc
			) VALUES (
				$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,false,$18,$19,$20,$21,$21
			)
			ON CONFLICT (tenant_id, merchant_id, environment) DO UPDATE SET
				display_label = EXCLUDED.display_label,
				statement_descriptor = EXCLUDED.statement_descriptor,
				mcc = EXCLUDED.mcc,
				allowed_currencies = EXCLUDED.allowed_currencies,
				allowed_methods = EXCLUDED.allowed_methods,
				default_capture_method = EXCLUDED.default_capture_method,
				preferred_connector_id = EXCLUDED.preferred_connector_id,
				fallback_connector_ids = EXCLUDED.fallback_connector_ids,
				max_retry_attempts = EXCLUDED.max_retry_attempts,
				resolution_deadline_seconds = EXCLUDED.resolution_deadline_seconds,
				payments_enabled = EXCLUDED.payments_enabled,
				status = EXCLUDED.status,
				policy_version = EXCLUDED.policy_version,
				updated_at_utc = EXCLUDED.updated_at_utc
			RETURNING public_id, environment, tenant_id, merchant_id, cell_id, legal_entity_id,
			          display_label, statement_descriptor, mcc, allowed_currencies, allowed_methods,
			          default_capture_method, preferred_connector_id, fallback_connector_ids,
			          max_retry_attempts, resolution_deadline_seconds, live_enabled, payments_enabled,
			          status, policy_version`,
			termID, pubID, cfg.Environment, cfg.TenantID, cfg.MerchantID, cfg.CellID, cfg.LegalEntityID,
			cfg.DisplayLabel, cfg.StatementDescriptor, cfg.MCC, cfg.AllowedCurrencies, cfg.AllowedMethods,
			cfg.DefaultCaptureMethod, cfg.PreferredConnectorID, cfg.FallbackConnectorIDs,
			cfg.MaxRetryAttempts, cfg.ResolutionDeadlineSeconds, cfg.PaymentsEnabled,
			cfg.Status, cfg.PolicyVersion, now,
		)
		return row.Scan(
			&saved.PublicID, &saved.Environment, &saved.TenantID, &saved.MerchantID, &saved.CellID, &saved.LegalEntityID,
			&saved.DisplayLabel, &saved.StatementDescriptor, &saved.MCC, &saved.AllowedCurrencies, &saved.AllowedMethods,
			&saved.DefaultCaptureMethod, &saved.PreferredConnectorID, &saved.FallbackConnectorIDs,
			&saved.MaxRetryAttempts, &saved.ResolutionDeadlineSeconds, &saved.LiveEnabled, &saved.PaymentsEnabled,
			&saved.Status, &saved.PolicyVersion,
		)
	})
	if err != nil {
		return domain.TerminalConfig{}, fmt.Errorf("upsert terminal: %w", err)
	}
	return saved, nil
}
