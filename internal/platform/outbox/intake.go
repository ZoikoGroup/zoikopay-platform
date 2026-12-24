package outbox

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/platform/db"
)

// IntakePublisher delivers relayed events into a consuming module's intake
// tables in the same PostgreSQL database (OPEN_QUESTIONS Q45 45.14): the
// exact envelope into <schema>.event_intake and its identifiers into
// <schema>.intake_queue, in one transaction. PostgreSQL stands in for the
// broker (ADR 0002 §3). The consumer processes each row through its inbox.
//
// Pool connects as the relay role, which may only insert there. A repeated
// publish of the same event changes nothing (at least once, deduplicated by
// event ID), so Publish is safe to retry.
type IntakePublisher struct {
	Pool   db.Beginner
	Schema string // the consuming module's schema, e.g. "notify"
	// Environment is the deployment's environment, TEST or LIVE: an
	// envelope does not carry one, and a relay runs in one environment.
	Environment string
	Now         func() time.Time // defaults to time.Now
}

// ErrIntakeConfig is returned for an unusable IntakePublisher.
var ErrIntakeConfig = errors.New("outbox: invalid intake publisher")

// Check reports whether the publisher is usable.
func (p IntakePublisher) Check() error {
	if p.Pool == nil {
		return fmt.Errorf("%w: no pool", ErrIntakeConfig)
	}
	if p.Schema == "" {
		return fmt.Errorf("%w: no schema", ErrIntakeConfig)
	}
	if p.Environment != "TEST" && p.Environment != "LIVE" {
		return fmt.Errorf("%w: environment must be TEST or LIVE", ErrIntakeConfig)
	}
	return nil
}

// Publish validates the envelope and writes it to the intake. An envelope
// that does not validate, or does not match its outbox row, is refused; the
// relay retries and then parks it for a person.
func (p IntakePublisher) Publish(ctx context.Context, m Message) error {
	if err := p.Check(); err != nil {
		return err
	}
	var e Event
	if err := json.Unmarshal(m.Envelope, &e); err != nil {
		return fmt.Errorf("%w: envelope is not JSON: %w", ErrInvalidEvent, err)
	}
	if err := e.Validate(); err != nil {
		return err
	}
	if e.ID != m.EventID || e.Type != m.Type || e.AggregateID != m.AggregateID {
		return fmt.Errorf("%w: envelope does not match its outbox row", ErrInvalidEvent)
	}
	now := time.Now
	if p.Now != nil {
		now = p.Now
	}
	received := now().UTC()
	sum := sha256.Sum256(m.Envelope)
	return db.InTx(ctx, p.Pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `INSERT INTO `+db.Table(p.Schema, "event_intake")+` (
			event_id, source, event_type, environment, tenant_id, cell_id, legal_entity_id, aggregate_id,
			aggregate_version, envelope, envelope_sha256, received_at_utc)
			VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
			ON CONFLICT DO NOTHING`,
			e.ID, e.Source, e.Type, p.Environment, e.TenantID, e.CellID, e.LegalEntityID, e.AggregateID,
			e.AggregateVersion, m.Envelope, hex.EncodeToString(sum[:]), received)
		if err != nil {
			return fmt.Errorf("intake event: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return nil // published before; its queue row came with it
		}
		if _, err := tx.Exec(ctx, `INSERT INTO `+db.Table(p.Schema, "intake_queue")+` (
			event_id, environment, tenant_id, cell_id, legal_entity_id, received_at_utc)
			VALUES ($1::uuid, $2, $3, $4, $5, $6)`,
			e.ID, p.Environment, e.TenantID, e.CellID, e.LegalEntityID, received); err != nil {
			return fmt.Errorf("queue intake event: %w", err)
		}
		return nil
	})
}
