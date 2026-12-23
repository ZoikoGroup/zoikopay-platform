// Package app implements transactional bank/acquirer statement import,
// deterministic reconciliation matching, and exception resolution for BC-06.
package app

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/recon/domain"
)

var (
	ErrNotFound          = errors.New("recon resource not found")
	ErrInvalidResolution = errors.New("invalid exception resolution")
)

type Scope struct {
	Environment   string
	CellID        string
	LegalEntityID string
	TenantID      string
	MerchantID    string
	PrincipalID   string
	RequestID     string
	CorrelationID string
}

func (s Scope) tenant() db.Tenant {
	return db.Tenant{
		Environment:   s.Environment,
		CellID:        s.CellID,
		LegalEntityID: s.LegalEntityID,
		TenantID:      s.TenantID,
	}
}

// LedgerPort isolates BC-06 recon from BC-05 internals cleanly across bounded context boundaries.
type LedgerPort interface {
	ListExpectedForReconciliation(ctx context.Context, scope Scope, merchantID, currency string) ([]domain.ExpectedLedgerRecord, error)
	PostReconAdjustment(ctx context.Context, scope Scope, economicEffectID, merchantID, currency string, deltaMinor int64, reason string) (string, error)
}

type Service struct {
	Pool   *pgxpool.Pool
	Ledger LedgerPort
	Now    func() time.Time
}

func NewService(pool *pgxpool.Pool, ledgerPort LedgerPort) *Service {
	return &Service{Pool: pool, Ledger: ledgerPort, Now: time.Now}
}

func (s *Service) nowUTC() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

type ImportStatementInput struct {
	MerchantID          string
	SourceFormat        domain.SourceFormat
	AcquirerName        string
	StatementRef        string
	Currency            string
	OpeningBalanceMinor int64
	ClosingBalanceMinor int64
	RawContent          string
	ExpectedOverride    []domain.ExpectedLedgerRecord // optional deterministic override in tests
}

type BankStatementSummary struct {
	StatementID         string    `json:"statement_id"`
	PublicID            string    `json:"public_id"`
	MerchantID          string    `json:"merchant_id"`
	SourceFormat        string    `json:"source_format"`
	AcquirerName        string    `json:"acquirer_name"`
	StatementRef        string    `json:"statement_ref"`
	Currency            string    `json:"currency"`
	OpeningBalanceMinor int64     `json:"opening_balance_minor"`
	ClosingBalanceMinor int64     `json:"closing_balance_minor"`
	LineCount           int       `json:"line_count"`
	MatchedCount        int       `json:"matched_count"`
	ExceptionCount      int       `json:"exception_count"`
	ImportedAt          time.Time `json:"imported_at"`
}

type ReconException struct {
	ExceptionID         string     `json:"exception_id"`
	PublicID            string     `json:"public_id"`
	MerchantID          string     `json:"merchant_id"`
	StatementLineID     string     `json:"statement_line_id"`
	ExceptionKind       string     `json:"exception_kind"`
	ExpectedMinor       int64      `json:"expected_minor"`
	ActualMinor         int64      `json:"actual_minor"`
	Currency            string     `json:"currency"`
	Status              string     `json:"status"`
	ResolutionJournalID string     `json:"resolution_journal_id,omitempty"`
	ResolutionNote      string     `json:"resolution_note,omitempty"`
	ResolvedBy          string     `json:"resolved_by,omitempty"`
	CreatedAt           time.Time  `json:"created_at"`
	ResolvedAt          *time.Time `json:"resolved_at,omitempty"`
}

func (s *Service) ImportAndReconcile(ctx context.Context, scope Scope, in ImportStatementInput) (BankStatementSummary, []ReconException, error) {
	now := s.nowUTC()
	parsedLines, err := domain.ParseStatementLines(in.SourceFormat, in.Currency, in.RawContent, now)
	if err != nil {
		return BankStatementSummary{}, nil, err
	}

	expected := in.ExpectedOverride
	if expected == nil && s.Ledger != nil {
		expected, err = s.Ledger.ListExpectedForReconciliation(ctx, scope, in.MerchantID, in.Currency)
		if err != nil {
			return BankStatementSummary{}, nil, err
		}
	}
	outcomes := domain.ReconcileLines(parsedLines, expected)

	stmtID := ids.NewInternal()
	stmtPub := ids.NewPublic(ids.BankStatement)
	digest := domain.ContentDigest(in.RawContent)

	matchedCount := 0
	excCount := 0
	var createdExceptions []ReconException

	err = db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO recon.bank_statements (
				statement_id, public_id, environment, tenant_id, merchant_id,
				source_format, acquirer_name, statement_ref, currency,
				opening_balance_minor, closing_balance_minor, line_count,
				matched_count, exception_count, content_sha256, imported_by, imported_at_utc
			) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, 0, $13, $14, $15)`,
			stmtID, stmtPub, scope.Environment, scope.TenantID, in.MerchantID,
			string(in.SourceFormat), in.AcquirerName, in.StatementRef, in.Currency,
			in.OpeningBalanceMinor, in.ClosingBalanceMinor, len(parsedLines),
			digest, scope.PrincipalID, now,
		)
		if err != nil {
			return fmt.Errorf("insert bank statement: %w", err)
		}

		for idx, line := range parsedLines {
			out := outcomes[idx]
			lineID := ids.NewInternal()
			_, err := tx.Exec(ctx, `
				INSERT INTO recon.statement_lines (
					line_id, statement_id, environment, tenant_id, merchant_id,
					line_no, external_ref, payment_intent_id, payout_id,
					entry_type, amount_minor, currency, booked_at_utc, match_status, matched_journal_id
				) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, NULLIF($8,''), NULLIF($9,''), $10, $11, $12, $13, $14, NULLIF($15,'')::uuid)`,
				lineID, stmtID, scope.Environment, scope.TenantID, in.MerchantID,
				line.LineNo, line.ExternalRef, line.PaymentIntentID, line.PayoutID,
				string(line.EntryType), line.AmountMinor, line.Currency, line.BookedAt, out.Status, out.MatchedJournalID,
			)
			if err != nil {
				return fmt.Errorf("insert statement line %d: %w", line.LineNo, err)
			}
			if out.Status == "MATCHED" {
				matchedCount++
				continue
			}
			excCount++
			exc := ReconException{
				ExceptionID:     ids.NewInternal(),
				PublicID:        ids.NewPublic(ids.ReconException),
				MerchantID:      in.MerchantID,
				StatementLineID: lineID,
				ExceptionKind:   out.ExceptionKind,
				ExpectedMinor:   out.ExpectedMinor,
				ActualMinor:     out.ActualMinor,
				Currency:        line.Currency,
				Status:          "OPEN",
				CreatedAt:       now,
			}
			_, err = tx.Exec(ctx, `
				INSERT INTO recon.exceptions (
					exception_id, public_id, environment, tenant_id, merchant_id,
					statement_line_id, exception_kind, expected_minor, actual_minor,
					currency, status, created_at_utc
				) VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid, $7, $8, $9, $10, 'OPEN', $11)`,
				exc.ExceptionID, exc.PublicID, scope.Environment, scope.TenantID, exc.MerchantID,
				exc.StatementLineID, exc.ExceptionKind, exc.ExpectedMinor, exc.ActualMinor,
				exc.Currency, now,
			)
			if err != nil {
				return fmt.Errorf("insert recon exception: %w", err)
			}
			createdExceptions = append(createdExceptions, exc)
		}

		_, err = tx.Exec(ctx, `
			UPDATE recon.bank_statements
			   SET matched_count = $1, exception_count = $2
			 WHERE statement_id = $3::uuid`,
			matchedCount, excCount, stmtID,
		)
		return err
	})
	if err != nil {
		return BankStatementSummary{}, nil, err
	}

	return BankStatementSummary{
		StatementID:         stmtID,
		PublicID:            stmtPub,
		MerchantID:          in.MerchantID,
		SourceFormat:        string(in.SourceFormat),
		AcquirerName:        in.AcquirerName,
		StatementRef:        in.StatementRef,
		Currency:            in.Currency,
		OpeningBalanceMinor: in.OpeningBalanceMinor,
		ClosingBalanceMinor: in.ClosingBalanceMinor,
		LineCount:           len(parsedLines),
		MatchedCount:        matchedCount,
		ExceptionCount:      excCount,
		ImportedAt:          now,
	}, createdExceptions, nil
}

func (s *Service) ListExceptions(ctx context.Context, scope Scope, merchantID string) ([]ReconException, error) {
	var out []ReconException
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT exception_id::text, public_id, merchant_id, statement_line_id::text, exception_kind,
			       expected_minor, actual_minor, currency, status,
			       COALESCE(resolution_journal_id::text,''), COALESCE(resolution_note,''),
			       COALESCE(resolved_by,''), created_at_utc, resolved_at_utc
			  FROM recon.exceptions
			 WHERE environment = $1 AND tenant_id = $2 AND merchant_id = $3
			 ORDER BY created_at_utc DESC`,
			scope.Environment, scope.TenantID, merchantID,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var e ReconException
			if err := rows.Scan(&e.ExceptionID, &e.PublicID, &e.MerchantID, &e.StatementLineID, &e.ExceptionKind,
				&e.ExpectedMinor, &e.ActualMinor, &e.Currency, &e.Status,
				&e.ResolutionJournalID, &e.ResolutionNote, &e.ResolvedBy, &e.CreatedAt, &e.ResolvedAt); err != nil {
				return err
			}
			out = append(out, e)
		}
		return rows.Err()
	})
	return out, err
}

func (s *Service) ResolveException(ctx context.Context, scope Scope, exceptionID string, postAdjustment bool, note, economicEffectID string) (ReconException, error) {
	var exc ReconException
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		var lineID string
		err := tx.QueryRow(ctx, `
			SELECT exception_id::text, public_id, merchant_id, statement_line_id::text, exception_kind,
			       expected_minor, actual_minor, currency, status, created_at_utc
			  FROM recon.exceptions
			 WHERE (exception_id = $1::uuid OR public_id = $2)
			 FOR UPDATE`,
			nilIfNotUUID(exceptionID), exceptionID,
		).Scan(&exc.ExceptionID, &exc.PublicID, &exc.MerchantID, &lineID, &exc.ExceptionKind,
			&exc.ExpectedMinor, &exc.ActualMinor, &exc.Currency, &exc.Status, &exc.CreatedAt)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		exc.StatementLineID = lineID
		if exc.Status == "RESOLVED_ADJUSTED" || exc.Status == "RESOLVED_IGNORED" {
			return ErrInvalidResolution
		}
		return nil
	})
	if err != nil {
		return ReconException{}, err
	}

	var resJournalID string
	targetStatus := "RESOLVED_IGNORED"
	if postAdjustment && s.Ledger != nil {
		delta := exc.ActualMinor - exc.ExpectedMinor
		if delta != 0 {
			if economicEffectID == "" {
				economicEffectID = ids.NewInternal()
			}
			scope.MerchantID = exc.MerchantID
			resJournalID, err = s.Ledger.PostReconAdjustment(ctx, scope, economicEffectID, exc.MerchantID, exc.Currency, delta, note)
			if err != nil {
				return ReconException{}, err
			}
			targetStatus = "RESOLVED_ADJUSTED"
		}
	}

	now := s.nowUTC()
	err = db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			UPDATE recon.exceptions
			   SET status = $1, resolution_journal_id = NULLIF($2,'')::uuid, resolution_note = NULLIF($3,''),
			       resolved_by = $4, resolved_at_utc = $5
			 WHERE exception_id = $6::uuid`,
			targetStatus, resJournalID, note, scope.PrincipalID, now, exc.ExceptionID,
		); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			UPDATE recon.statement_lines
			   SET match_status = 'RESOLVED', matched_journal_id = COALESCE(matched_journal_id, NULLIF($1,'')::uuid)
			 WHERE line_id = $2::uuid`,
			resJournalID, exc.StatementLineID,
		)
		return err
	})
	if err != nil {
		return ReconException{}, err
	}
	exc.Status = targetStatus
	exc.ResolutionJournalID = resJournalID
	exc.ResolutionNote = note
	exc.ResolvedBy = scope.PrincipalID
	exc.ResolvedAt = &now
	return exc, nil
}

func nilIfNotUUID(s string) *string {
	if _, err := ids.ParseInternal(s); err == nil {
		return &s
	}
	if len(s) == 36 && s[8] == '-' && s[13] == '-' && s[18] == '-' && s[23] == '-' {
		return &s
	}
	return nil
}
