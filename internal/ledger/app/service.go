// Package app implements transactional use cases for BC-05 Financial Subledger,
// Settlements, Verified-Beneficiary Maker-Checker Payouts and Disputes.
package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/ledger/domain"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

var (
	ErrNotFound            = errors.New("ledger resource not found")
	ErrIdempotencyConflict = errors.New("economic_effect_id already committed with different payload")
	ErrAlreadyReversed     = errors.New("journal has already been reversed")
	ErrInsufficientBalance = errors.New("insufficient merchant payable balance")
	ErrInvalidTransition   = errors.New("invalid financial state transition")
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

type Service struct {
	Pool   *pgxpool.Pool
	Outbox outbox.Writer
	Now    func() time.Time
}

func NewService(pool *pgxpool.Pool) *Service {
	return &Service{
		Pool:   pool,
		Outbox: outbox.Writer{Schema: "ledger"},
		Now:    time.Now,
	}
}

func (s *Service) nowUTC() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

type PostJournalInput struct {
	EconomicEffectID    string
	SourceEventType     string
	PaymentIntentID     string
	RefundID            string
	PayoutID            string
	DisputeID           string
	ReversesJournalID   string
	RoundingPolicyID    domain.RoundingPolicyID
	CurrencySpecVersion string
	Lines               []domain.Line
	RoundingAudit       *RoundingAuditInput
}

type RoundingAuditInput struct {
	Currency             domain.Currency
	NumeratorMinorScaled int64
	Denominator          int64
	RoundedMinor         int64
	RemainderScaled      int64
}

type Journal struct {
	JournalID           string                  `json:"journal_id"`
	Environment         string                  `json:"environment"`
	TenantID            string                  `json:"tenant_id"`
	MerchantID          string                  `json:"merchant_id"`
	EconomicEffectID    string                  `json:"economic_effect_id"`
	SourceEventType     string                  `json:"source_event_type"`
	PaymentIntentID     string                  `json:"payment_intent_id,omitempty"`
	RefundID            string                  `json:"refund_id,omitempty"`
	PayoutID            string                  `json:"payout_id,omitempty"`
	DisputeID           string                  `json:"dispute_id,omitempty"`
	ReversesJournalID   string                  `json:"reverses_journal_id,omitempty"`
	RoundingPolicyID    domain.RoundingPolicyID `json:"rounding_policy_id"`
	CurrencySpecVersion string                  `json:"currency_spec_version"`
	Lines               []domain.Line           `json:"lines"`
	PostedAt            time.Time               `json:"posted_at"`
	IdempotentReplay    bool                    `json:"idempotent_replay,omitempty"`
}

type RoundingPolicy struct {
	ID     string `json:"id"`
	Mode   string `json:"mode"`
	Status string `json:"status"`
}

type AccountBalance struct {
	MerchantID       string                 `json:"merchant_id"`
	AccountCode      string                 `json:"account_code"`
	AccountCategory  domain.AccountCategory `json:"account_category"`
	Currency         domain.Currency        `json:"currency"`
	NormalBalance    domain.Direction       `json:"normal_balance"`
	DebitTotalMinor  int64                  `json:"debit_total_minor"`
	CreditTotalMinor int64                  `json:"credit_total_minor"`
	NetBalanceMinor  int64                  `json:"net_balance_minor"`
}

type MerchantBalanceSummary struct {
	MerchantID              string           `json:"merchant_id"`
	Currency                domain.Currency  `json:"currency"`
	PayableAvailableMinor   int64            `json:"payable_available_minor"`
	ClearingMinor           int64            `json:"clearing_minor"`
	ReserveHeldMinor        int64            `json:"reserve_held_minor"`
	SettlementClearingMinor int64            `json:"settlement_clearing_minor"`
	FeeRevenueMinor         int64            `json:"fee_revenue_minor"`
	TaxPayableMinor         int64            `json:"tax_payable_minor"`
	Accounts                []AccountBalance `json:"accounts"`
}

type Beneficiary struct {
	BeneficiaryID      string     `json:"beneficiary_id"`
	PublicID           string     `json:"public_id"`
	MerchantID         string     `json:"merchant_id"`
	Rail               string     `json:"rail"`
	Currency           string     `json:"currency"`
	BankName           string     `json:"bank_name"`
	AccountHolder      string     `json:"account_holder"`
	AccountLast4       string     `json:"account_last4"`
	RoutingMask        string     `json:"routing_mask"`
	VerificationStatus string     `json:"verification_status"`
	VerificationNote   string     `json:"verification_note,omitempty"`
	CreatedBy          string     `json:"created_by"`
	VerifiedBy         string     `json:"verified_by,omitempty"`
	CreatedAt          time.Time  `json:"created_at"`
	VerifiedAt         *time.Time `json:"verified_at,omitempty"`
}

type SettlementBatch struct {
	BatchID          string          `json:"batch_id"`
	PublicID         string          `json:"public_id"`
	MerchantID       string          `json:"merchant_id"`
	Currency         domain.Currency `json:"currency"`
	PeriodStart      time.Time       `json:"period_start"`
	PeriodEnd        time.Time       `json:"period_end"`
	GrossMinor       int64           `json:"gross_minor"`
	FeesMinor        int64           `json:"fees_minor"`
	TaxMinor         int64           `json:"tax_minor"`
	ReserveMinor     int64           `json:"reserve_minor"`
	RefundsMinor     int64           `json:"refunds_minor"`
	DisputesMinor    int64           `json:"disputes_minor"`
	NetPayableMinor  int64           `json:"net_payable_minor"`
	Status           string          `json:"status"`
	EconomicEffectID string          `json:"economic_effect_id"`
	CreatedAt        time.Time       `json:"created_at"`
}

type Payout struct {
	PayoutID            string          `json:"payout_id"`
	PublicID            string          `json:"public_id"`
	MerchantID          string          `json:"merchant_id"`
	BeneficiaryID       string          `json:"beneficiary_id"`
	BeneficiaryPublicID string          `json:"beneficiary_public_id,omitempty"`
	Currency            domain.Currency `json:"currency"`
	AmountMinor         int64           `json:"amount_minor"`
	Status              string          `json:"status"`
	LiveEnabled         bool            `json:"live_enabled"`
	EconomicEffectID    string          `json:"economic_effect_id"`
	ReserveJournalID    string          `json:"reserve_journal_id,omitempty"`
	SettlementJournalID string          `json:"settlement_journal_id,omitempty"`
	CreatedBy           string          `json:"created_by"`
	ApprovedBy          string          `json:"approved_by,omitempty"`
	RejectedBy          string          `json:"rejected_by,omitempty"`
	RejectionReason     string          `json:"rejection_reason,omitempty"`
	ScheduledFor        time.Time       `json:"scheduled_for"`
	ApprovedAt          *time.Time      `json:"approved_at,omitempty"`
	ExecutedAt          *time.Time      `json:"executed_at,omitempty"`
	CreatedAt           time.Time       `json:"created_at"`
}

type Dispute struct {
	DisputeID           string          `json:"dispute_id"`
	PublicID            string          `json:"public_id"`
	MerchantID          string          `json:"merchant_id"`
	PaymentIntentID     string          `json:"payment_intent_id"`
	Currency            domain.Currency `json:"currency"`
	AmountMinor         int64           `json:"amount_minor"`
	FeeMinor            int64           `json:"fee_minor"`
	ReasonCode          string          `json:"reason_code"`
	Status              string          `json:"status"`
	HoldJournalID       string          `json:"hold_journal_id"`
	ResolutionJournalID string          `json:"resolution_journal_id,omitempty"`
	EvidenceSummary     string          `json:"evidence_summary,omitempty"`
	OpenedBy            string          `json:"opened_by"`
	ResolvedBy          string          `json:"resolved_by,omitempty"`
	DueBy               time.Time       `json:"due_by"`
	CreatedAt           time.Time       `json:"created_at"`
}

func journalHash(in PostJournalInput) string {
	canon, _ := json.Marshal(struct {
		EffectID  string                  `json:"e"`
		EventType string                  `json:"t"`
		Policy    domain.RoundingPolicyID `json:"p"`
		Spec      string                  `json:"s"`
		Lines     []domain.Line           `json:"l"`
	}{in.EconomicEffectID, in.SourceEventType, in.RoundingPolicyID, in.CurrencySpecVersion, in.Lines})
	sum := sha256.Sum256(canon)
	return hex.EncodeToString(sum[:])
}

// PostJournal atomically validates, idempotently persists an immutable double-entry
// journal with its lines, optional rounding audit, and outbox event in one tenant transaction.
func (s *Service) PostJournal(ctx context.Context, scope Scope, in PostJournalInput) (Journal, error) {
	if _, err := uuid.Parse(in.EconomicEffectID); err != nil {
		return Journal{}, fmt.Errorf("%w: invalid economic_effect_id", domain.ErrInvalidJournal)
	}
	if !in.RoundingPolicyID.Valid() {
		return Journal{}, domain.ErrUnsupportedRounding
	}
	if in.CurrencySpecVersion == "" {
		in.CurrencySpecVersion = "iso4217-2026-01"
	}
	totals, err := domain.ValidateJournalLines(in.Lines)
	if err != nil {
		return Journal{}, err
	}

	normalized := make([]domain.Line, len(in.Lines))
	copy(normalized, in.Lines)
	for i := range normalized {
		if normalized[i].MerchantID == "" {
			normalized[i].MerchantID = scope.MerchantID
		}
		if normalized[i].AccountCategory == "" {
			cat, _ := domain.CategoryFromAccountCode(normalized[i].AccountCode)
			normalized[i].AccountCategory = cat
		}
	}
	in.Lines = normalized
	hash := journalHash(in)

	var result Journal
	err = db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		var existingID, existingHash string
		var postedAt time.Time
		var existingPolicy string
		qErr := tx.QueryRow(ctx, `
			SELECT journal_id::text, payload_sha256, posted_at_utc, rounding_policy_id
			  FROM ledger.journals
			 WHERE environment = $1 AND tenant_id = $2 AND economic_effect_id = $3::uuid`,
			scope.Environment, scope.TenantID, in.EconomicEffectID,
		).Scan(&existingID, &existingHash, &postedAt, &existingPolicy)
		if qErr == nil {
			if existingHash != hash {
				return ErrIdempotencyConflict
			}
			j, loadErr := loadJournalTx(ctx, tx, existingID)
			if loadErr != nil {
				return loadErr
			}
			j.IdempotentReplay = true
			result = j
			return nil
		}
		if !errors.Is(qErr, pgx.ErrNoRows) {
			return fmt.Errorf("lookup journal idempotency: %w", qErr)
		}

		journalID := ids.NewInternal()
		now := s.nowUTC()
		_, insErr := tx.Exec(ctx, `
			INSERT INTO ledger.journals (
				journal_id, environment, tenant_id, merchant_id, cell_id, legal_entity_id,
				economic_effect_id, source_event_type, payment_intent_id, refund_id, payout_id, dispute_id,
				reverses_journal_id, rounding_policy_id, currency_spec_version, payload_sha256, posted_at_utc
			) VALUES (
				$1::uuid, $2, $3, $4, $5, $6,
				$7::uuid, $8, NULLIF($9,''), NULLIF($10,''), NULLIF($11,''), NULLIF($12,''),
				NULLIF($13,'')::uuid, $14, $15, $16, $17
			)`,
			journalID, scope.Environment, scope.TenantID, scope.MerchantID, scope.CellID, scope.LegalEntityID,
			in.EconomicEffectID, in.SourceEventType, in.PaymentIntentID, in.RefundID, in.PayoutID, in.DisputeID,
			in.ReversesJournalID, string(in.RoundingPolicyID), in.CurrencySpecVersion, hash, now,
		)
		if insErr != nil {
			return fmt.Errorf("insert ledger journal: %w", insErr)
		}

		for idx, l := range normalized {
			acctID, acctErr := ensureAccountTx(ctx, tx, scope, l)
			if acctErr != nil {
				return acctErr
			}
			entryID := ids.NewInternal()
			_, eErr := tx.Exec(ctx, `
				INSERT INTO ledger.entries (
					entry_id, journal_id, line_no, environment, tenant_id, merchant_id,
					account_id, account_code, account_category, direction, amount_minor, currency, created_at_utc
				) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::uuid, $8, $9, $10, $11, $12, $13)`,
				entryID, journalID, idx+1, scope.Environment, scope.TenantID, l.MerchantID,
				acctID, l.AccountCode, string(l.AccountCategory), string(l.Direction), l.AmountMinor, string(l.Currency), now,
			)
			if eErr != nil {
				return fmt.Errorf("insert ledger entry line %d: %w", idx+1, eErr)
			}
		}

		if in.RoundingAudit != nil {
			_, rErr := tx.Exec(ctx, `
				INSERT INTO ledger.rounding_audit (
					audit_id, environment, tenant_id, merchant_id, economic_effect_id, journal_id,
					rounding_policy_id, currency, currency_spec_version,
					numerator_minor_scaled, denominator, rounded_minor, remainder_scaled, created_at_utc
				) VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6::uuid, $7, $8, $9, $10, $11, $12, $13, $14)`,
				ids.NewInternal(), scope.Environment, scope.TenantID, scope.MerchantID, in.EconomicEffectID, journalID,
				string(in.RoundingPolicyID), string(in.RoundingAudit.Currency), in.CurrencySpecVersion,
				in.RoundingAudit.NumeratorMinorScaled, in.RoundingAudit.Denominator, in.RoundingAudit.RoundedMinor, in.RoundingAudit.RemainderScaled, now,
			)
			if rErr != nil {
				return fmt.Errorf("insert rounding audit: %w", rErr)
			}
		}

		if err := s.appendOutboxEventsTx(ctx, tx, scope, journalID, in, totals, now); err != nil {
			return err
		}

		result = Journal{
			JournalID:           journalID,
			Environment:         scope.Environment,
			TenantID:            scope.TenantID,
			MerchantID:          scope.MerchantID,
			EconomicEffectID:    in.EconomicEffectID,
			SourceEventType:     in.SourceEventType,
			PaymentIntentID:     in.PaymentIntentID,
			RefundID:            in.RefundID,
			PayoutID:            in.PayoutID,
			DisputeID:           in.DisputeID,
			ReversesJournalID:   in.ReversesJournalID,
			RoundingPolicyID:    in.RoundingPolicyID,
			CurrencySpecVersion: in.CurrencySpecVersion,
			Lines:               normalized,
			PostedAt:            now,
		}
		return nil
	})
	if err != nil {
		return Journal{}, err
	}
	return result, nil
}

func (s *Service) appendOutboxEventsTx(
	ctx context.Context,
	tx pgx.Tx,
	scope Scope,
	journalID string,
	in PostJournalInput,
	totals map[domain.Currency]domain.CurrencyTotals,
	now time.Time,
) error {
	currencies := slices.Sorted(maps.Keys(totals))
	for i, cur := range currencies {
		ct := totals[cur]
		payload, err := json.Marshal(struct {
			JournalID        string `json:"journal_id"`
			EconomicEffectID string `json:"economic_effect_id"`
			RoundingPolicyID string `json:"rounding_policy_id"`
			Currency         string `json:"currency"`
			TotalDebitMinor  string `json:"total_debit_minor"`
			TotalCreditMinor string `json:"total_credit_minor"`
			PostedAt         string `json:"posted_at"`
		}{
			JournalID:        journalID,
			EconomicEffectID: in.EconomicEffectID,
			RoundingPolicyID: string(in.RoundingPolicyID),
			Currency:         string(cur),
			TotalDebitMinor:  fmt.Sprintf("%d", ct.DebitMinor),
			TotalCreditMinor: fmt.Sprintf("%d", ct.CreditMinor),
			PostedAt:         now.Format(time.RFC3339Nano),
		})
		if err != nil {
			return err
		}
		corr := scope.CorrelationID
		if corr == "" {
			corr = scope.RequestID
		}
		if corr == "" {
			corr = journalID
		}
		_, err = s.Outbox.Append(ctx, tx, outbox.Event{
			SpecVersion:      "1.0",
			ID:               ids.Generator{}.NewEventID(),
			Source:           "urn:zoikopay:bc05:ledger",
			Type:             "com.zoiko.pay.ledger.entry.posted.v1",
			Subject:          journalID,
			Time:             now,
			DataContentType:  "application/json",
			DataSchema:       "urn:zoikopay:schema:com.zoiko.pay.ledger.entry.posted.v1",
			TenantID:         scope.TenantID,
			MerchantID:       scope.MerchantID,
			CellID:           scope.CellID,
			LegalEntityID:    scope.LegalEntityID,
			AggregateID:      journalID,
			AggregateVersion: int64(i + 1),
			CorrelationID:    corr,
			PolicyVersion:    string(in.RoundingPolicyID),
			Classification:   outbox.RestrictedFinancial,
			Data:             payload,
		})
		if err != nil {
			return fmt.Errorf("enqueue ledger outbox event: %w", err)
		}
	}
	return nil
}

func ensureAccountTx(ctx context.Context, tx pgx.Tx, scope Scope, l domain.Line) (string, error) {
	acctID := ids.NewInternal()
	now := time.Now().UTC()
	var resolved string
	_, insErr := tx.Exec(ctx, `
		INSERT INTO ledger.accounts (
			account_id, environment, tenant_id, merchant_id, cell_id, legal_entity_id,
			account_code, account_category, currency, normal_balance, status, created_at_utc
		) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ACTIVE', $11)
		ON CONFLICT (environment, tenant_id, merchant_id, account_code, currency) DO NOTHING`,
		acctID, scope.Environment, scope.TenantID, l.MerchantID, scope.CellID, scope.LegalEntityID,
		l.AccountCode, string(l.AccountCategory), string(l.Currency), string(l.AccountCategory.NormalBalance()), now,
	)
	if insErr != nil {
		return "", fmt.Errorf("ensure ledger account: %w", insErr)
	}
	if err := tx.QueryRow(ctx, `
		SELECT account_id::text FROM ledger.accounts
		 WHERE environment = $1 AND tenant_id = $2 AND merchant_id = $3 AND account_code = $4 AND currency = $5`,
		scope.Environment, scope.TenantID, l.MerchantID, l.AccountCode, string(l.Currency),
	).Scan(&resolved); err != nil {
		return "", fmt.Errorf("lookup ledger account: %w", err)
	}
	return resolved, nil
}

func loadJournalTx(ctx context.Context, tx pgx.Tx, journalID string) (Journal, error) {
	var j Journal
	var policy string
	var pi, re, po, dsp, rev *string
	err := tx.QueryRow(ctx, `
		SELECT journal_id::text, environment, tenant_id, merchant_id, economic_effect_id::text,
		       source_event_type, payment_intent_id, refund_id, payout_id, dispute_id,
		       reverses_journal_id::text, rounding_policy_id, currency_spec_version, posted_at_utc
		  FROM ledger.journals
		 WHERE journal_id = $1::uuid`, journalID,
	).Scan(&j.JournalID, &j.Environment, &j.TenantID, &j.MerchantID, &j.EconomicEffectID,
		&j.SourceEventType, &pi, &re, &po, &dsp, &rev, &policy, &j.CurrencySpecVersion, &j.PostedAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Journal{}, ErrNotFound
		}
		return Journal{}, err
	}
	if pi != nil {
		j.PaymentIntentID = *pi
	}
	if re != nil {
		j.RefundID = *re
	}
	if po != nil {
		j.PayoutID = *po
	}
	if dsp != nil {
		j.DisputeID = *dsp
	}
	if rev != nil {
		j.ReversesJournalID = *rev
	}
	j.RoundingPolicyID = domain.RoundingPolicyID(policy)

	rows, err := tx.Query(ctx, `
		SELECT account_code, account_category, direction, amount_minor, currency, merchant_id
		  FROM ledger.entries
		 WHERE journal_id = $1::uuid
		 ORDER BY line_no ASC`, journalID)
	if err != nil {
		return Journal{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var l domain.Line
		var cat, dir, cur string
		if err := rows.Scan(&l.AccountCode, &cat, &dir, &l.AmountMinor, &cur, &l.MerchantID); err != nil {
			return Journal{}, err
		}
		l.AccountCategory = domain.AccountCategory(cat)
		l.Direction = domain.Direction(dir)
		l.Currency = domain.Currency(cur)
		j.Lines = append(j.Lines, l)
	}
	return j, rows.Err()
}

func (s *Service) GetJournal(ctx context.Context, scope Scope, journalID string) (Journal, error) {
	var j Journal
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		var loadErr error
		j, loadErr = loadJournalTx(ctx, tx, journalID)
		return loadErr
	})
	return j, err
}

// ReverseJournal posts a compensating journal entry instead of modifying or deleting posted history.
func (s *Service) ReverseJournal(ctx context.Context, scope Scope, targetJournalID, economicEffectID, reason string) (Journal, error) {
	orig, err := s.GetJournal(ctx, scope, targetJournalID)
	if err != nil {
		return Journal{}, err
	}
	revLines, err := domain.BuildReversalLines(orig.Lines)
	if err != nil {
		return Journal{}, err
	}
	if reason == "" {
		reason = "ledger.journal.reversed"
	}
	scope.MerchantID = orig.MerchantID
	return s.PostJournal(ctx, scope, PostJournalInput{
		EconomicEffectID:    economicEffectID,
		SourceEventType:     reason,
		PaymentIntentID:     orig.PaymentIntentID,
		RefundID:            orig.RefundID,
		PayoutID:            orig.PayoutID,
		DisputeID:           orig.DisputeID,
		ReversesJournalID:   orig.JournalID,
		RoundingPolicyID:    orig.RoundingPolicyID,
		CurrencySpecVersion: orig.CurrencySpecVersion,
		Lines:               revLines,
	})
}

func (s *Service) ListRoundingPolicies(ctx context.Context) ([]RoundingPolicy, error) {
	rows, err := s.Pool.Query(ctx, `SELECT policy_id, mode, status FROM ledger.rounding_policies ORDER BY policy_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []RoundingPolicy
	for rows.Next() {
		var p RoundingPolicy
		if err := rows.Scan(&p.ID, &p.Mode, &p.Status); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Service) GetMerchantBalances(ctx context.Context, scope Scope, merchantID string, currency domain.Currency) (MerchantBalanceSummary, error) {
	summary := MerchantBalanceSummary{MerchantID: merchantID, Currency: currency}
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT a.account_code, a.account_category, a.currency, a.normal_balance,
			       COALESCE(SUM(CASE WHEN e.direction = 'debit' THEN e.amount_minor ELSE 0 END), 0)::bigint,
			       COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount_minor ELSE 0 END), 0)::bigint
			  FROM ledger.accounts a
			  LEFT JOIN ledger.entries e ON e.account_id = a.account_id
			 WHERE a.environment = $1 AND a.tenant_id = $2 AND a.merchant_id = $3 AND a.currency = $4
			 GROUP BY a.account_code, a.account_category, a.currency, a.normal_balance
			 ORDER BY a.account_category, a.account_code`,
			scope.Environment, scope.TenantID, merchantID, string(currency),
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var ab AccountBalance
			var cat, cur, nb string
			if err := rows.Scan(&ab.AccountCode, &cat, &cur, &nb, &ab.DebitTotalMinor, &ab.CreditTotalMinor); err != nil {
				return err
			}
			ab.MerchantID = merchantID
			ab.AccountCategory = domain.AccountCategory(cat)
			ab.Currency = domain.Currency(cur)
			ab.NormalBalance = domain.Direction(nb)
			if ab.NormalBalance == domain.Debit {
				ab.NetBalanceMinor = ab.DebitTotalMinor - ab.CreditTotalMinor
			} else {
				ab.NetBalanceMinor = ab.CreditTotalMinor - ab.DebitTotalMinor
			}
			switch ab.AccountCategory {
			case domain.CatMerchantPayable:
				summary.PayableAvailableMinor += ab.NetBalanceMinor
			case domain.CatMerchantClearing:
				summary.ClearingMinor += ab.NetBalanceMinor
			case domain.CatReserve:
				summary.ReserveHeldMinor += ab.NetBalanceMinor
			case domain.CatSettlementClearing:
				summary.SettlementClearingMinor += ab.NetBalanceMinor
			case domain.CatFeeRevenue:
				summary.FeeRevenueMinor += ab.NetBalanceMinor
			case domain.CatTaxPayable:
				summary.TaxPayableMinor += ab.NetBalanceMinor
			}
			summary.Accounts = append(summary.Accounts, ab)
		}
		return rows.Err()
	})
	return summary, err
}

type CreateBeneficiaryInput struct {
	MerchantID    string
	Rail          string
	Currency      domain.Currency
	BankName      string
	AccountHolder string
	AccountNumber string
	RoutingCode   string
}

func (s *Service) CreateBeneficiary(ctx context.Context, scope Scope, in CreateBeneficiaryInput) (Beneficiary, error) {
	last4, rMask, fp, err := domain.MaskBankAccount(in.Rail, string(in.Currency), in.AccountNumber, in.RoutingCode)
	if err != nil {
		return Beneficiary{}, err
	}
	now := s.nowUTC()
	b := Beneficiary{
		BeneficiaryID:      ids.NewInternal(),
		PublicID:           ids.NewPublic(ids.Beneficiary),
		MerchantID:         in.MerchantID,
		Rail:               in.Rail,
		Currency:           string(in.Currency),
		BankName:           in.BankName,
		AccountHolder:      in.AccountHolder,
		AccountLast4:       last4,
		RoutingMask:        rMask,
		VerificationStatus: "PENDING",
		CreatedBy:          scope.PrincipalID,
		CreatedAt:          now,
	}
	err = db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO ledger.beneficiaries (
				beneficiary_id, public_id, environment, tenant_id, merchant_id,
				rail, currency, bank_name, account_holder, account_last4, routing_mask,
				account_fingerprint_sha256, verification_status, created_by, created_at_utc, updated_at_utc
			) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'PENDING', $13, $14, $14)`,
			b.BeneficiaryID, b.PublicID, scope.Environment, scope.TenantID, b.MerchantID,
			b.Rail, b.Currency, b.BankName, b.AccountHolder, b.AccountLast4, b.RoutingMask, fp, b.CreatedBy, now,
		)
		return err
	})
	return b, err
}

func (s *Service) VerifyBeneficiary(ctx context.Context, scope Scope, beneficiaryID string, approve bool, note string) (Beneficiary, error) {
	var b Beneficiary
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		var createdBy, current string
		err := tx.QueryRow(ctx, `
			SELECT beneficiary_id::text, public_id, merchant_id, rail, currency, bank_name, account_holder,
			       account_last4, routing_mask, verification_status, created_by, created_at_utc
			  FROM ledger.beneficiaries
			 WHERE beneficiary_id = $1::uuid OR public_id = $2
			 FOR UPDATE`,
			nilIfNotUUID(beneficiaryID), beneficiaryID,
		).Scan(&b.BeneficiaryID, &b.PublicID, &b.MerchantID, &b.Rail, &b.Currency, &b.BankName, &b.AccountHolder,
			&b.AccountLast4, &b.RoutingMask, &current, &createdBy, &b.CreatedAt)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		if createdBy == scope.PrincipalID {
			return domain.ErrMakerCheckerViolation
		}
		if current != "PENDING" {
			return ErrInvalidTransition
		}
		target := "REJECTED"
		if approve {
			target = "VERIFIED"
		}
		now := s.nowUTC()
		_, err = tx.Exec(ctx, `
			UPDATE ledger.beneficiaries
			   SET verification_status = $1, verification_note = NULLIF($2,''), verified_by = $3,
			       verified_at_utc = $4, updated_at_utc = $4
			 WHERE beneficiary_id = $5::uuid`,
			target, note, scope.PrincipalID, now, b.BeneficiaryID,
		)
		if err != nil {
			return err
		}
		b.VerificationStatus = target
		b.VerificationNote = note
		b.CreatedBy = createdBy
		b.VerifiedBy = scope.PrincipalID
		b.VerifiedAt = &now
		return nil
	})
	return b, err
}

func nilIfNotUUID(s string) *string {
	if _, err := uuid.Parse(s); err == nil {
		return &s
	}
	return nil
}

type CreateSettlementInput struct {
	MerchantID       string
	Currency         domain.Currency
	PeriodStart      time.Time
	PeriodEnd        time.Time
	EconomicEffectID string
}

func (s *Service) CalculateSettlementBatch(ctx context.Context, scope Scope, in CreateSettlementInput) (SettlementBatch, error) {
	now := s.nowUTC()
	var batch SettlementBatch
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		var gross, fees, tax, reserve, refunds, disputes int64
		err := tx.QueryRow(ctx, `
			SELECT
				COALESCE(SUM(CASE WHEN e.account_category = 'MERCHANT_CLEARING' AND e.direction = 'debit' THEN e.amount_minor ELSE 0 END), 0)::bigint,
				COALESCE(SUM(CASE WHEN e.account_category = 'FEE_REVENUE' AND e.direction = 'credit' THEN e.amount_minor ELSE 0 END), 0)::bigint,
				COALESCE(SUM(CASE WHEN e.account_category = 'TAX_PAYABLE' AND e.direction = 'credit' THEN e.amount_minor ELSE 0 END), 0)::bigint,
				COALESCE(SUM(CASE WHEN e.account_category = 'RESERVE' AND e.direction = 'credit' THEN e.amount_minor ELSE 0 END), 0)::bigint,
				COALESCE(SUM(CASE WHEN e.account_category = 'MERCHANT_CLEARING' AND e.direction = 'credit' THEN e.amount_minor ELSE 0 END), 0)::bigint,
				COALESCE(SUM(CASE WHEN j.dispute_id IS NOT NULL AND e.account_category = 'RESERVE' AND e.direction = 'credit' THEN e.amount_minor ELSE 0 END), 0)::bigint
			  FROM ledger.entries e
			  JOIN ledger.journals j ON j.journal_id = e.journal_id
			 WHERE j.environment = $1 AND j.tenant_id = $2 AND j.merchant_id = $3 AND e.currency = $4
			   AND j.posted_at_utc >= $5 AND j.posted_at_utc <= $6`,
			scope.Environment, scope.TenantID, in.MerchantID, string(in.Currency), in.PeriodStart, in.PeriodEnd,
		).Scan(&gross, &fees, &tax, &reserve, &refunds, &disputes)
		if err != nil {
			return err
		}
		netPayable := gross - fees - tax - reserve - refunds
		batch = SettlementBatch{
			BatchID:          ids.NewInternal(),
			PublicID:         ids.NewPublic(ids.SettlementBatch),
			MerchantID:       in.MerchantID,
			Currency:         in.Currency,
			PeriodStart:      in.PeriodStart,
			PeriodEnd:        in.PeriodEnd,
			GrossMinor:       gross,
			FeesMinor:        fees,
			TaxMinor:         tax,
			ReserveMinor:     reserve,
			RefundsMinor:     refunds,
			DisputesMinor:    disputes,
			NetPayableMinor:  netPayable,
			Status:           "CALCULATED",
			EconomicEffectID: in.EconomicEffectID,
			CreatedAt:        now,
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO ledger.settlement_batches (
				batch_id, public_id, environment, tenant_id, merchant_id, currency,
				period_start_utc, period_end_utc, gross_minor, fees_minor, tax_minor, reserve_minor,
				refunds_minor, disputes_minor, net_payable_minor, status, economic_effect_id, created_at_utc
			) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'CALCULATED', $16::uuid, $17)`,
			batch.BatchID, batch.PublicID, scope.Environment, scope.TenantID, batch.MerchantID, string(batch.Currency),
			batch.PeriodStart, batch.PeriodEnd, batch.GrossMinor, batch.FeesMinor, batch.TaxMinor, batch.ReserveMinor,
			batch.RefundsMinor, batch.DisputesMinor, batch.NetPayableMinor, batch.EconomicEffectID, now,
		)
		return err
	})
	return batch, err
}

type RequestPayoutInput struct {
	MerchantID        string
	BeneficiaryID     string
	SettlementBatchID string
	Currency          domain.Currency
	AmountMinor       int64
	EconomicEffectID  string
	ScheduledFor      time.Time
}

func (s *Service) RequestPayout(ctx context.Context, scope Scope, in RequestPayoutInput) (Payout, error) {
	if in.AmountMinor <= 0 {
		return Payout{}, fmt.Errorf("%w: payout amount_minor must be positive", domain.ErrInvalidJournal)
	}
	var benUUID, benPub string
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		var benStatus string
		qErr := tx.QueryRow(ctx, `
			SELECT beneficiary_id::text, public_id, verification_status
			  FROM ledger.beneficiaries
			 WHERE (beneficiary_id = $1::uuid OR public_id = $2)
			   AND merchant_id = $3 AND currency = $4`,
			nilIfNotUUID(in.BeneficiaryID), in.BeneficiaryID, in.MerchantID, string(in.Currency),
		).Scan(&benUUID, &benPub, &benStatus)
		if qErr != nil {
			if errors.Is(qErr, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return qErr
		}
		if benStatus != "VERIFIED" {
			return domain.ErrUnverifiedBeneficiary
		}
		return nil
	})
	if err != nil {
		return Payout{}, err
	}
	balances, err := s.GetMerchantBalances(ctx, scope, in.MerchantID, in.Currency)
	if err != nil {
		return Payout{}, err
	}
	if balances.PayableAvailableMinor < in.AmountMinor {
		return Payout{}, fmt.Errorf("%w: available=%d requested=%d", ErrInsufficientBalance, balances.PayableAvailableMinor, in.AmountMinor)
	}

	reserveLines, err := domain.BuildPayoutReserveJournal(in.MerchantID, in.Currency, in.AmountMinor)
	if err != nil {
		return Payout{}, err
	}
	payoutInternalID := ids.NewInternal()
	payoutPublicID := ids.NewPublic(ids.Payout)
	scope.MerchantID = in.MerchantID
	reserveJournal, err := s.PostJournal(ctx, scope, PostJournalInput{
		EconomicEffectID:    in.EconomicEffectID,
		SourceEventType:     "ledger.payout.requested",
		PayoutID:            payoutPublicID,
		RoundingPolicyID:    domain.RoundingExact,
		CurrencySpecVersion: "iso4217-2026-01",
		Lines:               reserveLines,
	})
	if err != nil {
		return Payout{}, err
	}

	now := s.nowUTC()
	sched := in.ScheduledFor
	if sched.IsZero() {
		sched = now
	}
	var po Payout
	err = db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		_, err = tx.Exec(ctx, `
			INSERT INTO ledger.payouts (
				payout_id, public_id, environment, tenant_id, merchant_id, beneficiary_id,
				settlement_batch_id, currency, amount_minor, status, live_enabled,
				economic_effect_id, reserve_journal_id, created_by, scheduled_for_utc, created_at_utc, updated_at_utc
			) VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid, NULLIF($7,'')::uuid, $8, $9, 'REQUIRES_APPROVAL', false, $10::uuid, $11::uuid, $12, $13, $14, $14)`,
			payoutInternalID, payoutPublicID, scope.Environment, scope.TenantID, in.MerchantID, benUUID,
			in.SettlementBatchID, string(in.Currency), in.AmountMinor, in.EconomicEffectID, reserveJournal.JournalID,
			scope.PrincipalID, sched, now,
		)
		if err != nil {
			return err
		}
		po = Payout{
			PayoutID:            payoutInternalID,
			PublicID:            payoutPublicID,
			MerchantID:          in.MerchantID,
			BeneficiaryID:       benUUID,
			BeneficiaryPublicID: benPub,
			Currency:            in.Currency,
			AmountMinor:         in.AmountMinor,
			Status:              "REQUIRES_APPROVAL",
			LiveEnabled:         false,
			EconomicEffectID:    in.EconomicEffectID,
			ReserveJournalID:    reserveJournal.JournalID,
			CreatedBy:           scope.PrincipalID,
			ScheduledFor:        sched,
			CreatedAt:           now,
		}
		return nil
	})
	return po, err
}

func (s *Service) DecidePayout(ctx context.Context, scope Scope, payoutID string, approve bool, reason string) (Payout, error) {
	var po Payout
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		var cur string
		var resJournalID string
		err := tx.QueryRow(ctx, `
			SELECT payout_id::text, public_id, merchant_id, beneficiary_id::text, currency, amount_minor,
			       status, live_enabled, economic_effect_id::text, reserve_journal_id::text, created_by, scheduled_for_utc, created_at_utc
			  FROM ledger.payouts
			 WHERE payout_id = $1::uuid OR public_id = $2
			 FOR UPDATE`,
			nilIfNotUUID(payoutID), payoutID,
		).Scan(&po.PayoutID, &po.PublicID, &po.MerchantID, &po.BeneficiaryID, &cur, &po.AmountMinor,
			&po.Status, &po.LiveEnabled, &po.EconomicEffectID, &resJournalID, &po.CreatedBy, &po.ScheduledFor, &po.CreatedAt)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		po.Currency = domain.Currency(cur)
		po.ReserveJournalID = resJournalID
		if po.LiveEnabled {
			return domain.ErrLivePayoutBlocked
		}
		if po.Status != "REQUIRES_APPROVAL" {
			return ErrInvalidTransition
		}
		if po.CreatedBy == scope.PrincipalID {
			return domain.ErrMakerCheckerViolation
		}

		now := s.nowUTC()
		if approve {
			// Local sandbox/software simulation settles to SETTLED_SIMULATED (never real money rail).
			_, uErr := tx.Exec(ctx, `
				UPDATE ledger.payouts
				   SET status = 'SETTLED_SIMULATED', approved_by = $1, approved_at_utc = $2, executed_at_utc = $2, updated_at_utc = $2
				 WHERE payout_id = $3::uuid`,
				scope.PrincipalID, now, po.PayoutID,
			)
			if uErr != nil {
				return uErr
			}
			po.Status = "SETTLED_SIMULATED"
			po.ApprovedBy = scope.PrincipalID
			po.ApprovedAt = &now
			po.ExecutedAt = &now
			return nil
		}

		_, uErr := tx.Exec(ctx, `
			UPDATE ledger.payouts
			   SET status = 'REJECTED', rejected_by = $1, rejection_reason = NULLIF($2,''), updated_at_utc = $3
			 WHERE payout_id = $4::uuid`,
			scope.PrincipalID, reason, now, po.PayoutID,
		)
		if uErr != nil {
			return uErr
		}
		po.Status = "REJECTED"
		po.RejectedBy = scope.PrincipalID
		po.RejectionReason = reason
		return nil
	})
	if err != nil {
		return Payout{}, err
	}
	if !approve && po.ReserveJournalID != "" {
		// Release locked payout reserve via compensating reversal journal outside or sequentially.
		revEffect := ids.NewInternal()
		if _, revErr := s.ReverseJournal(ctx, scope, po.ReserveJournalID, revEffect, "ledger.payout.rejected"); revErr != nil {
			return Payout{}, revErr
		}
	}
	return po, nil
}

type OpenDisputeInput struct {
	MerchantID       string
	PaymentIntentID  string
	Currency         domain.Currency
	AmountMinor      int64
	FeeMinor         int64
	ReasonCode       string
	EconomicEffectID string
	DueBy            time.Time
}

func (s *Service) OpenDispute(ctx context.Context, scope Scope, in OpenDisputeInput) (Dispute, error) {
	holdLines, err := domain.BuildDisputeHoldJournal(in.MerchantID, in.Currency, in.AmountMinor, in.FeeMinor)
	if err != nil {
		return Dispute{}, err
	}
	dspInternal := ids.NewInternal()
	dspPublic := ids.NewPublic(ids.Dispute)
	scope.MerchantID = in.MerchantID
	holdJournal, err := s.PostJournal(ctx, scope, PostJournalInput{
		EconomicEffectID:    in.EconomicEffectID,
		SourceEventType:     "ledger.dispute.opened",
		PaymentIntentID:     in.PaymentIntentID,
		DisputeID:           dspPublic,
		RoundingPolicyID:    domain.RoundingExact,
		CurrencySpecVersion: "iso4217-2026-01",
		Lines:               holdLines,
	})
	if err != nil {
		return Dispute{}, err
	}
	now := s.nowUTC()
	due := in.DueBy
	if due.IsZero() {
		due = now.Add(14 * 24 * time.Hour)
	}
	d := Dispute{
		DisputeID:       dspInternal,
		PublicID:        dspPublic,
		MerchantID:      in.MerchantID,
		PaymentIntentID: in.PaymentIntentID,
		Currency:        in.Currency,
		AmountMinor:     in.AmountMinor,
		FeeMinor:        in.FeeMinor,
		ReasonCode:      in.ReasonCode,
		Status:          "OPEN",
		HoldJournalID:   holdJournal.JournalID,
		OpenedBy:        scope.PrincipalID,
		DueBy:           due,
		CreatedAt:       now,
	}
	err = db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO ledger.disputes (
				dispute_id, public_id, environment, tenant_id, merchant_id, payment_intent_id,
				currency, amount_minor, fee_minor, reason_code, status, hold_journal_id,
				opened_by, due_by_utc, created_at_utc, updated_at_utc
			) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'OPEN', $11::uuid, $12, $13, $14, $14)`,
			d.DisputeID, d.PublicID, scope.Environment, scope.TenantID, d.MerchantID, d.PaymentIntentID,
			string(d.Currency), d.AmountMinor, d.FeeMinor, d.ReasonCode, d.HoldJournalID, d.OpenedBy, d.DueBy, now,
		)
		return err
	})
	return d, err
}

func (s *Service) ResolveDispute(ctx context.Context, scope Scope, disputeID, outcome, evidence, economicEffectID string) (Dispute, error) {
	if outcome != "WON" && outcome != "LOST" {
		return Dispute{}, ErrInvalidTransition
	}
	var d Dispute
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		var cur string
		var resJ *string
		err := tx.QueryRow(ctx, `
			SELECT dispute_id::text, public_id, merchant_id, payment_intent_id, currency, amount_minor, fee_minor,
			       reason_code, status, hold_journal_id::text, resolution_journal_id::text, opened_by, due_by_utc, created_at_utc
			  FROM ledger.disputes
			 WHERE dispute_id = $1::uuid OR public_id = $2
			 FOR UPDATE`,
			nilIfNotUUID(disputeID), disputeID,
		).Scan(&d.DisputeID, &d.PublicID, &d.MerchantID, &d.PaymentIntentID, &cur, &d.AmountMinor, &d.FeeMinor,
			&d.ReasonCode, &d.Status, &d.HoldJournalID, &resJ, &d.OpenedBy, &d.DueBy, &d.CreatedAt)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		d.Currency = domain.Currency(cur)
		if d.Status != "OPEN" && d.Status != "UNDER_REVIEW" {
			return ErrInvalidTransition
		}
		return nil
	})
	if err != nil {
		return Dispute{}, err
	}

	var resJournal Journal
	scope.MerchantID = d.MerchantID
	if outcome == "WON" {
		resJournal, err = s.ReverseJournal(ctx, scope, d.HoldJournalID, economicEffectID, "ledger.dispute.won_reversal")
	} else {
		// LOST writes off held reserve to settlement_clearing.chargeback_loss.
		resJournal, err = s.PostJournal(ctx, scope, PostJournalInput{
			EconomicEffectID:    economicEffectID,
			SourceEventType:     "ledger.dispute.lost_writeoff",
			PaymentIntentID:     d.PaymentIntentID,
			DisputeID:           d.PublicID,
			RoundingPolicyID:    domain.RoundingExact,
			CurrencySpecVersion: "iso4217-2026-01",
			Lines: []domain.Line{
				{AccountCode: "reserve.dispute_hold", AccountCategory: domain.CatReserve, Direction: domain.Debit, AmountMinor: d.AmountMinor, Currency: d.Currency, MerchantID: d.MerchantID},
				{AccountCode: "settlement_clearing.chargeback", AccountCategory: domain.CatSettlementClearing, Direction: domain.Credit, AmountMinor: d.AmountMinor, Currency: d.Currency, MerchantID: d.MerchantID},
			},
		})
	}
	if err != nil {
		return Dispute{}, err
	}

	err = db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		now := s.nowUTC()
		_, uErr := tx.Exec(ctx, `
			UPDATE ledger.disputes
			   SET status = $1, resolution_journal_id = $2::uuid, evidence_summary = NULLIF($3,''),
			       resolved_by = $4, updated_at_utc = $5
			 WHERE dispute_id = $6::uuid`,
			outcome, resJournal.JournalID, evidence, scope.PrincipalID, now, d.DisputeID,
		)
		if uErr != nil {
			return uErr
		}
		d.Status = outcome
		d.ResolutionJournalID = resJournal.JournalID
		d.EvidenceSummary = evidence
		d.ResolvedBy = scope.PrincipalID
		return nil
	})
	return d, err
}

// ListPayouts returns payouts for a merchant ordered newest first.
func (s *Service) ListPayouts(ctx context.Context, scope Scope, merchantID string) ([]Payout, error) {
	var out []Payout
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT p.payout_id::text, p.public_id, p.merchant_id, p.beneficiary_id::text, b.public_id,
			       p.currency, p.amount_minor, p.status, p.live_enabled, p.economic_effect_id::text,
			       COALESCE(p.reserve_journal_id::text,''), p.created_by, COALESCE(p.approved_by,''),
			       COALESCE(p.rejected_by,''), COALESCE(p.rejection_reason,''), p.scheduled_for_utc,
			       p.approved_at_utc, p.executed_at_utc, p.created_at_utc
			  FROM ledger.payouts p
			  JOIN ledger.beneficiaries b ON b.beneficiary_id = p.beneficiary_id
			 WHERE p.environment = $1 AND p.tenant_id = $2 AND p.merchant_id = $3
			 ORDER BY p.created_at_utc DESC`,
			scope.Environment, scope.TenantID, merchantID,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var p Payout
			var cur string
			if err := rows.Scan(&p.PayoutID, &p.PublicID, &p.MerchantID, &p.BeneficiaryID, &p.BeneficiaryPublicID,
				&cur, &p.AmountMinor, &p.Status, &p.LiveEnabled, &p.EconomicEffectID,
				&p.ReserveJournalID, &p.CreatedBy, &p.ApprovedBy, &p.RejectedBy, &p.RejectionReason,
				&p.ScheduledFor, &p.ApprovedAt, &p.ExecutedAt, &p.CreatedAt); err != nil {
				return err
			}
			p.Currency = domain.Currency(cur)
			out = append(out, p)
		}
		return rows.Err()
	})
	return out, err
}

// ListBeneficiaries returns verified/pending/rejected beneficiaries for a merchant.
func (s *Service) ListBeneficiaries(ctx context.Context, scope Scope, merchantID string) ([]Beneficiary, error) {
	var out []Beneficiary
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT beneficiary_id::text, public_id, merchant_id, rail, currency, bank_name, account_holder,
			       account_last4, routing_mask, verification_status, COALESCE(verification_note,''),
			       created_by, COALESCE(verified_by,''), created_at_utc, verified_at_utc
			  FROM ledger.beneficiaries
			 WHERE environment = $1 AND tenant_id = $2 AND merchant_id = $3
			 ORDER BY created_at_utc DESC`,
			scope.Environment, scope.TenantID, merchantID,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var b Beneficiary
			if err := rows.Scan(&b.BeneficiaryID, &b.PublicID, &b.MerchantID, &b.Rail, &b.Currency, &b.BankName,
				&b.AccountHolder, &b.AccountLast4, &b.RoutingMask, &b.VerificationStatus, &b.VerificationNote,
				&b.CreatedBy, &b.VerifiedBy, &b.CreatedAt, &b.VerifiedAt); err != nil {
				return err
			}
			out = append(out, b)
		}
		return rows.Err()
	})
	return out, err
}

// PostCapture posts the exact double-entry journal for a verified capture event.
func (s *Service) PostCapture(ctx context.Context, scope Scope, economicEffectID, paymentIntentID string, in domain.CapturePostingInput) (Journal, error) {
	lines, err := domain.BuildCaptureJournal(in)
	if err != nil {
		return Journal{}, err
	}
	scope.MerchantID = in.MerchantID
	return s.PostJournal(ctx, scope, PostJournalInput{
		EconomicEffectID:    economicEffectID,
		SourceEventType:     "com.zoiko.pay.payment.capture.confirmed.v1",
		PaymentIntentID:     paymentIntentID,
		RoundingPolicyID:    domain.RoundingHalfEven,
		CurrencySpecVersion: "iso4217-2026-01",
		Lines:               lines,
	})
}

type ReconExpectation struct {
	JournalID       string
	PaymentIntentID string
	PayoutID        string
	Currency        string
	AmountMinor     int64
}

// ListReconciliationExpectations returns posted clearing expectations for BC-06 matching.
func (s *Service) ListReconciliationExpectations(ctx context.Context, scope Scope, merchantID string, currency domain.Currency) ([]ReconExpectation, error) {
	var out []ReconExpectation
	err := db.InTenantTx(ctx, s.Pool, scope.tenant(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT j.journal_id::text, COALESCE(j.payment_intent_id,''), COALESCE(j.payout_id,''), e.currency, e.amount_minor
			  FROM ledger.journals j
			  JOIN ledger.entries e ON e.journal_id = j.journal_id
			 WHERE j.environment = $1 AND j.tenant_id = $2 AND j.merchant_id = $3 AND e.currency = $4
			   AND e.account_category IN ('MERCHANT_CLEARING', 'SETTLEMENT_CLEARING')
			   AND (j.payment_intent_id IS NOT NULL OR j.payout_id IS NOT NULL)
			 ORDER BY j.posted_at_utc DESC`,
			scope.Environment, scope.TenantID, merchantID, string(currency),
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var r ReconExpectation
			if err := rows.Scan(&r.JournalID, &r.PaymentIntentID, &r.PayoutID, &r.Currency, &r.AmountMinor); err != nil {
				return err
			}
			out = append(out, r)
		}
		return rows.Err()
	})
	return out, err
}

// PostReconAdjustment posts a compensating reconciliation adjustment journal.
func (s *Service) PostReconAdjustment(ctx context.Context, scope Scope, economicEffectID, merchantID string, currency domain.Currency, deltaMinor int64, reason string) (Journal, error) {
	if deltaMinor == 0 {
		return Journal{}, fmt.Errorf("%w: zero recon adjustment", domain.ErrInvalidJournal)
	}
	absAmt := deltaMinor
	clrDir := domain.Debit
	payDir := domain.Credit
	if deltaMinor < 0 {
		absAmt = -deltaMinor
		clrDir = domain.Credit
		payDir = domain.Debit
	}
	scope.MerchantID = merchantID
	return s.PostJournal(ctx, scope, PostJournalInput{
		EconomicEffectID:    economicEffectID,
		SourceEventType:     "recon.adjustment:" + reason,
		RoundingPolicyID:    domain.RoundingExact,
		CurrencySpecVersion: "iso4217-2026-01",
		Lines: []domain.Line{
			{AccountCode: "merchant_clearing.recon_adjustment", AccountCategory: domain.CatMerchantClearing, Direction: clrDir, AmountMinor: absAmt, Currency: currency, MerchantID: merchantID},
			{AccountCode: "merchant_payable.available", AccountCategory: domain.CatMerchantPayable, Direction: payDir, AmountMinor: absAmt, Currency: currency, MerchantID: merchantID},
		},
	})
}

// PostRefund posts the exact compensating double-entry journal for a confirmed refund event.
func (s *Service) PostRefund(ctx context.Context, scope Scope, economicEffectID, paymentIntentID, refundID, merchantID string, currency domain.Currency, grossRefundMinor, feeReversalMinor int64) (Journal, error) {
	lines, err := domain.BuildRefundJournal(merchantID, currency, grossRefundMinor, feeReversalMinor)
	if err != nil {
		return Journal{}, err
	}
	scope.MerchantID = merchantID
	return s.PostJournal(ctx, scope, PostJournalInput{
		EconomicEffectID:    economicEffectID,
		SourceEventType:     "com.zoiko.pay.payment.refund.confirmed.v1",
		PaymentIntentID:     paymentIntentID,
		RefundID:            refundID,
		RoundingPolicyID:    domain.RoundingHalfEven,
		CurrencySpecVersion: "iso4217-2026-01",
		Lines:               lines,
	})
}
