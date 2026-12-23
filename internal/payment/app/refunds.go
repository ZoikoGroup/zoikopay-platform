package app

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/payment/domain"
	"github.com/zoiko/zoikopay/internal/payment/events"
	"github.com/zoiko/zoikopay/internal/payment/store"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/idempotency"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/money"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

const (
	routeCreateRefund = "/v1/payment_intents/{payment_intent_id}/refunds"
)

// CreateRefundRequest is the validated body of POST /v1/payment_intents/{id}/refunds.
type CreateRefundRequest struct {
	Amount            money.Minor
	Reason            string
	MerchantReference *string
	ExpectedRevision  int64
}

// CreateRefund creates a bounded independent refund aggregate (re_...) linked
// to a captured payment intent, reserving an economic_effect_id and operation
// receipt in a single ACID transaction (06-01 §8.3; ADR 0009 §2.5).
func (s *Service) CreateRefund(ctx context.Context, sc Scope, key idempotency.Key, intentID string, req CreateRefundRequest) (Result, error) {
	if _, err := ids.Parse(ids.PaymentIntent, intentID); err != nil {
		return Result{}, apierror.New(apierror.ResourceNotFound, "No such payment resource.")
	}
	var fields []apierror.FieldError
	if err := (money.Money{Amount: req.Amount, Currency: money.Currency("GBP")}).ValidateTransaction(); err != nil {
		fields = append(fields, apierror.FieldError{Field: "amount_minor", Reason: err.Error()})
	}
	if !domain.ValidRefundReason(req.Reason) {
		fields = append(fields, apierror.FieldError{Field: "reason", Reason: "must be duplicate, fraudulent, requested_by_customer, expired_uncaptured_reversal or other"})
	}
	if req.MerchantReference != nil {
		if reason := checkReference(*req.MerchantReference); reason != "" {
			fields = append(fields, apierror.FieldError{Field: "merchant_reference", Reason: reason})
		}
	}
	if len(fields) > 0 {
		p := apierror.Validation("The refund request is not valid.", fields...)
		s.logRefusal(ctx, sc, string(ActionRefund), intentID, p)
		return Result{}, p
	}

	snap, err := s.snapshot(ctx, sc, intentID)
	if err != nil {
		p := problem(err)
		s.logRefusal(ctx, sc, string(ActionRefund), intentID, p)
		return Result{}, p
	}
	pol, err := s.decide(ctx, sc, ActionRefund, PolicyRequest{
		Amount:        int64(req.Amount),
		Currency:      snap.Currency,
		CaptureMethod: domain.CaptureMethod(snap.CaptureMethod),
		IntentID:      intentID,
	})
	if err != nil {
		s.logRefusal(ctx, sc, string(ActionRefund), intentID, problem(err))
		return Result{}, err
	}

	body := map[string]any{
		"amount_minor":       req.Amount.String(),
		"reason":             req.Reason,
		"merchant_reference": nil,
		"expected_revision":  req.ExpectedRevision,
	}
	if req.MerchantReference != nil {
		body["merchant_reference"] = *req.MerchantReference
	}

	return s.execute(ctx, sc, key, command{
		name:     string(ActionRefund),
		route:    routeCreateRefund,
		intentID: intentID,
		body:     body,
		run: func(ctx context.Context, tx pgx.Tx, q *store.Queries) (Result, string, error) {
			l, err := s.lockScoped(ctx, q, sc, intentID)
			if err != nil {
				return Result{}, "", err
			}
			if req.ExpectedRevision != 0 && req.ExpectedRevision != l.row.AggregateVersion {
				return Result{}, "", fmt.Errorf("%w: expected %d, current %d", domain.ErrRevision, req.ExpectedRevision, l.row.AggregateVersion)
			}
			committed, err := q.CommittedRefundedMinor(ctx, l.row.IntentID)
			if err != nil {
				return Result{}, "", fmt.Errorf("committed refunds: %w", err)
			}
			domRefund, err := domain.RequestRefund(l.domain(), committed, int64(req.Amount), req.Reason)
			if err != nil {
				return Result{}, "", err
			}

			now := s.now()
			op := store.PaymentPaymentOperation{
				OperationID:      s.IDs.NewInternal(),
				PublicID:         s.IDs.NewPublic(ids.Operation),
				IntentID:         l.row.IntentID,
				TenantID:         l.row.TenantID,
				Kind:             string(domain.OpRefund),
				EconomicEffectID: s.IDs.NewInternal(),
				RequestedMinor:   int64(req.Amount),
				Currency:         l.row.Currency,
				Resolution:       string(domain.ResPending),
				PolicyVersion:    pol.PolicyVersion,
				CreatedAtUtc:     now,
			}
			if err := q.InsertOperation(ctx, store.InsertOperationParams{
				OperationID:      op.OperationID,
				PublicID:         op.PublicID,
				IntentID:         op.IntentID,
				TenantID:         op.TenantID,
				Kind:             op.Kind,
				EconomicEffectID: op.EconomicEffectID,
				RequestedMinor:   op.RequestedMinor,
				Currency:         op.Currency,
				PolicyVersion:    op.PolicyVersion,
				CreatedAtUtc:     now,
			}); err != nil {
				return Result{}, "", fmt.Errorf("insert refund operation: %w", err)
			}
			attempt := store.PaymentPaymentAttempt{
				AttemptID:              s.IDs.NewInternal(),
				OperationID:            op.OperationID,
				TenantID:               l.row.TenantID,
				ProviderInstructionKey: s.IDs.NewInternal(),
				AttemptStatus:          string(domain.AttemptReserved),
			}
			if err := q.InsertAttempt(ctx, store.InsertAttemptParams{
				AttemptID:              attempt.AttemptID,
				OperationID:            attempt.OperationID,
				TenantID:               attempt.TenantID,
				ProviderInstructionKey: attempt.ProviderInstructionKey,
				CreatedAtUtc:           now,
			}); err != nil {
				return Result{}, "", fmt.Errorf("insert refund attempt: %w", err)
			}
			if err := q.ScheduleWork(ctx, store.ScheduleWorkParams{
				Kind:          "OPERATION_RESOLUTION",
				RefID:         op.OperationID,
				Environment:   l.row.Environment,
				TenantID:      l.row.TenantID,
				CellID:        l.row.CellID,
				LegalEntityID: l.row.LegalEntityID,
				DueAtUtc:      now,
			}); err != nil {
				return Result{}, "", fmt.Errorf("schedule refund resolution: %w", err)
			}

			reasonCode := "REFUND_REQUESTED"
			refundRow := store.PaymentRefund{
				RefundID:          s.IDs.NewInternal(),
				PublicID:          s.IDs.NewPublic(ids.Refund),
				IntentID:          l.row.IntentID,
				Environment:       l.row.Environment,
				TenantID:          l.row.TenantID,
				MerchantID:        l.row.MerchantID,
				CellID:            l.row.CellID,
				LegalEntityID:     l.row.LegalEntityID,
				OperationID:       op.OperationID,
				EconomicEffectID:  op.EconomicEffectID,
				AmountMinor:       domRefund.Amount,
				Currency:          domRefund.Currency,
				Reason:            domRefund.Reason,
				MerchantReference: req.MerchantReference,
				Status:            string(domRefund.Status),
				AggregateVersion:  domRefund.Version,
				StatusReasonCode:  &reasonCode,
				CreatedAtUtc:      now,
				UpdatedAtUtc:      now,
			}
			if err := q.InsertRefund(ctx, store.InsertRefundParams{
				RefundID:          refundRow.RefundID,
				PublicID:          refundRow.PublicID,
				IntentID:          refundRow.IntentID,
				Environment:       refundRow.Environment,
				TenantID:          refundRow.TenantID,
				MerchantID:        refundRow.MerchantID,
				CellID:            refundRow.CellID,
				LegalEntityID:     refundRow.LegalEntityID,
				OperationID:       refundRow.OperationID,
				EconomicEffectID:  refundRow.EconomicEffectID,
				AmountMinor:       refundRow.AmountMinor,
				Currency:          refundRow.Currency,
				Reason:            refundRow.Reason,
				MerchantReference: refundRow.MerchantReference,
				Status:            refundRow.Status,
				AggregateVersion:  refundRow.AggregateVersion,
				StatusReasonCode:  refundRow.StatusReasonCode,
				CreatedAtUtc:      refundRow.CreatedAtUtc,
				UpdatedAtUtc:      refundRow.UpdatedAtUtc,
				ResolvedAtUtc:     nil,
			}); err != nil {
				return Result{}, "", fmt.Errorf("insert refund: %w", err)
			}
			if err := q.InsertRefundTransition(ctx, store.InsertRefundTransitionParams{
				TransitionID:     s.IDs.NewInternal(),
				RefundID:         refundRow.RefundID,
				TenantID:         refundRow.TenantID,
				AggregateVersion: refundRow.AggregateVersion,
				Input:            "REFUND_REQUEST",
				FromStatus:       nil,
				ToStatus:         refundRow.Status,
				OperationID:      op.OperationID,
				ObservationID:    nil,
				Actor:            sc.PrincipalID,
				ReasonCode:       &reasonCode,
				CorrelationID:    sc.CorrelationID,
				RecordedAtUtc:    now,
			}); err != nil {
				return Result{}, "", fmt.Errorf("insert refund transition: %w", err)
			}

			evScope := events.Scope{
				Source:        source(l.row.CellID),
				TenantID:      l.row.TenantID,
				MerchantID:    l.row.MerchantID,
				CellID:        l.row.CellID,
				LegalEntityID: l.row.LegalEntityID,
				CorrelationID: sc.CorrelationID,
				PolicyVersion: pol.PolicyVersion,
			}
			ev, err := events.Envelope(s.IDs.NewEventID(), events.TypeRefundRequested, refundRow.PublicID, refundRow.AggregateVersion, now, evScope, events.RefundRequested{
				RefundID:               refundRow.PublicID,
				PaymentIntentID:        l.row.PublicID,
				OperationID:            op.PublicID,
				ProviderInstructionKey: attempt.ProviderInstructionKey,
				EconomicEffectID:       op.EconomicEffectID,
				Amount:                 money.Minor(refundRow.AmountMinor),
				Currency:               refundRow.Currency,
				Reason:                 refundRow.Reason,
				Environment:            refundRow.Environment,
			})
			if err != nil {
				return Result{}, "", err
			}
			if _, err := s.writer().Append(ctx, tx, ev); err != nil {
				return Result{}, "", fmt.Errorf("append refund requested: %w", err)
			}

			v := refundView(refundRow, l.row.PublicID)
			evCopy := ev
			return Result{Status: http.StatusAccepted, Refund: &v, dispatchEvent: &evCopy}, refundRow.PublicID, nil
		},
	})
}

// GetRefund returns the scoped RefundView (or masked 404).
func (s *Service) GetRefund(ctx context.Context, sc Scope, refundID string) (RefundView, error) {
	if _, err := ids.Parse(ids.Refund, refundID); err != nil {
		return RefundView{}, problem(errNotFound)
	}
	var out RefundView
	err := s.inTenant(ctx, sc, func(tx pgx.Tx) error {
		q := store.New(tx)
		rf, err := q.GetRefundByPublicID(ctx, store.GetRefundByPublicIDParams{
			PublicID:    refundID,
			MerchantID:  sc.MerchantID,
			Environment: sc.Environment,
		})
		if err != nil {
			return err
		}
		intent, err := q.LockIntentByID(ctx, rf.IntentID)
		if err != nil {
			return err
		}
		out = refundView(rf, intent.PublicID)
		return nil
	})
	if err != nil {
		return RefundView{}, problem(err)
	}
	return out, nil
}

// ListRefundsForIntent returns refunds scoped to intentID and merchant.
func (s *Service) ListRefundsForIntent(ctx context.Context, sc Scope, intentID string) ([]RefundView, error) {
	if _, err := ids.Parse(ids.PaymentIntent, intentID); err != nil {
		return nil, problem(errNotFound)
	}
	var out []RefundView
	err := s.inTenant(ctx, sc, func(tx pgx.Tx) error {
		q := store.New(tx)
		in, err := q.GetIntentByPublicID(ctx, store.GetIntentByPublicIDParams{
			PublicID:    intentID,
			MerchantID:  sc.MerchantID,
			Environment: sc.Environment,
		})
		if err != nil {
			return err
		}
		rows, err := q.ListRefundsByIntent(ctx, store.ListRefundsByIntentParams{
			IntentID:    in.IntentID,
			MerchantID:  sc.MerchantID,
			Environment: sc.Environment,
		})
		if err != nil {
			return err
		}
		out = make([]RefundView, 0, len(rows))
		for _, r := range rows {
			out = append(out, refundView(r, in.PublicID))
		}
		return nil
	})
	if err != nil {
		return nil, problem(err)
	}
	return out, nil
}

// observeRefund reduces a normalized provider observation targeting a REFUND operation.
func (s *Service) observeRefund(
	ctx context.Context,
	tx pgx.Tx,
	q *store.Queries,
	e outbox.Event,
	o events.OutcomeObserved,
	intentRow store.PaymentPaymentIntent,
	op store.PaymentPaymentOperation,
	attempt store.PaymentPaymentAttempt,
	record func(opID *string, disp domain.Disposition, reason string) (bool, error),
) error {
	rf, err := q.GetRefundByOperation(ctx, op.OperationID)
	if errors.Is(err, pgx.ErrNoRows) {
		_, recErr := record(&op.OperationID, domain.Quarantined, "REFUND_NOT_FOUND_FOR_OPERATION")
		return recErr
	}
	if err != nil {
		return fmt.Errorf("load refund: %w", err)
	}

	var dec domain.RefundDecision
	switch {
	case attempt.ProviderAccountID != nil && o.ProviderAccountID != *attempt.ProviderAccountID:
		dec = domain.RefundDecision{Disposition: domain.Quarantined, Reason: "PROVIDER_ACCOUNT_MISMATCH", Case: domain.CaseQuarantine}
	default:
		if attempt.ProviderAccountID == nil && o.ProviderAccountID != "" {
			attempt.ProviderAccountID = &o.ProviderAccountID
		}
		var amt *int64
		if o.Amount != nil {
			amt = ptr(int64(*o.Amount))
		}
		dec = domain.ObserveRefund(
			domain.Refund{
				Status:   domain.RefundStatus(rf.Status),
				Version:  rf.AggregateVersion,
				Amount:   rf.AmountMinor,
				Currency: rf.Currency,
				Reason:   rf.Reason,
			},
			domain.Operation{
				ID:         op.PublicID,
				Kind:       domain.OpKind(op.Kind),
				Resolution: domain.Resolution(op.Resolution),
				Requested:  op.RequestedMinor,
			},
			domain.Observation{
				Outcome:       domain.Outcome(o.Outcome),
				Amount:        amt,
				Currency:      o.Currency,
				RetryEligible: o.RetryEligible,
				HasAction:     o.ActionRef != "",
			},
		)
	}

	fresh, err := record(&op.OperationID, dec.Disposition, dec.Reason)
	if err != nil {
		return err
	}
	if !fresh {
		return nil
	}

	now := s.now()
	if dec.Disposition != domain.Applied && dec.Disposition != domain.Conflict {
		return s.openCase(ctx, q, intentRow, &op, domain.Decision{Case: dec.Case, Reason: dec.Reason})
	}

	if dec.AttemptStatus != "" {
		if err := q.UpdateAttempt(ctx, store.UpdateAttemptParams{
			ProviderAccountID: attempt.ProviderAccountID,
			AttemptStatus:     string(dec.AttemptStatus),
			UpdatedAtUtc:      now,
			AttemptID:         attempt.AttemptID,
		}); err != nil {
			return fmt.Errorf("update refund attempt: %w", err)
		}
	}
	if dec.OpResolution != "" {
		var resolvedAt *time.Time
		if dec.OpResolution == domain.ResPositive || dec.OpResolution == domain.ResNegative {
			resolvedAt = &now
		}
		if err := q.UpdateOperationResolution(ctx, store.UpdateOperationResolutionParams{
			Resolution:    string(dec.OpResolution),
			ResolvedAtUtc: resolvedAt,
			OperationID:   op.OperationID,
		}); err != nil {
			return fmt.Errorf("update refund operation resolution: %w", err)
		}
		if !dec.OpResolution.Unresolved() {
			if err := q.CompleteWork(ctx, store.CompleteWorkParams{
				DoneAtUtc: &now,
				Kind:      "OPERATION_RESOLUTION",
				RefID:     op.OperationID,
			}); err != nil {
				return fmt.Errorf("complete refund work: %w", err)
			}
		}
	}

	if dec.Changed {
		var resolvedAt *time.Time
		if dec.To.Terminal() {
			resolvedAt = &now
		}
		reasonCode := dec.Reason
		n, err := q.UpdateRefund(ctx, store.UpdateRefundParams{
			Status:           string(dec.To),
			NewVersion:       dec.NextVersion,
			StatusReasonCode: &reasonCode,
			UpdatedAtUtc:     now,
			ResolvedAtUtc:    resolvedAt,
			RefundID:         rf.RefundID,
			ExpectedVersion:  rf.AggregateVersion,
		})
		if err != nil {
			return fmt.Errorf("update refund: %w", err)
		}
		if n != 1 {
			return errConcurrent
		}
		from := string(dec.From)
		if err := q.InsertRefundTransition(ctx, store.InsertRefundTransitionParams{
			TransitionID:     s.IDs.NewInternal(),
			RefundID:         rf.RefundID,
			TenantID:         rf.TenantID,
			AggregateVersion: dec.NextVersion,
			Input:            dec.Input,
			FromStatus:       &from,
			ToStatus:         string(dec.To),
			OperationID:      op.OperationID,
			ObservationID:    &o.ObservationID,
			Actor:            "provider:" + o.SourceChannel,
			ReasonCode:       &reasonCode,
			CorrelationID:    e.CorrelationID,
			RecordedAtUtc:    now,
		}); err != nil {
			return fmt.Errorf("insert refund transition: %w", err)
		}

		evScope := events.Scope{
			Source:        source(rf.CellID),
			TenantID:      rf.TenantID,
			MerchantID:    rf.MerchantID,
			CellID:        rf.CellID,
			LegalEntityID: rf.LegalEntityID,
			CorrelationID: e.CorrelationID,
			CausationID:   e.ID,
			PolicyVersion: op.PolicyVersion,
		}
		for _, emit := range dec.Emits {
			var typ string
			var payload any
			switch emit {
			case domain.EmitRefundConfirmed:
				typ = events.TypeRefundConfirmed
				payload = events.RefundConfirmed{
					RefundID:         rf.PublicID,
					PaymentIntentID:  intentRow.PublicID,
					OperationID:      op.PublicID,
					EconomicEffectID: op.EconomicEffectID,
					Amount:           money.Minor(rf.AmountMinor),
					Currency:         rf.Currency,
					ObservationID:    o.ObservationID,
				}
			case domain.EmitOutcomeUnknown:
				typ = events.TypeOutcomeUnknown
				acct := ""
				if attempt.ProviderAccountID != nil {
					acct = *attempt.ProviderAccountID
				}
				payload = events.OutcomeUnknown{
					PaymentIntentID:        intentRow.PublicID,
					OperationID:            op.PublicID,
					OperationKind:          op.Kind,
					AttemptID:              attempt.AttemptID,
					ProviderInstructionKey: attempt.ProviderInstructionKey,
					ProviderAccountID:      acct,
					Environment:            rf.Environment,
				}
			default:
				return fmt.Errorf("unsupported refund emit %q", emit)
			}
			ev, err := events.Envelope(s.IDs.NewEventID(), typ, rf.PublicID, dec.NextVersion, now, evScope, payload)
			if err != nil {
				return err
			}
			if _, err := s.writer().Append(ctx, tx, ev); err != nil {
				return fmt.Errorf("append %s: %w", typ, err)
			}
		}
	}

	if dec.Case != "" {
		return s.openCase(ctx, q, intentRow, &op, domain.Decision{Case: dec.Case, Reason: dec.Reason})
	}
	return nil
}

// RecoverPendingRefundOrOp exposes db.InTenantTx helper used by recovery sweeps.
func (s *Service) LookupOperationInstruction(ctx context.Context, tenant db.Tenant, opPublicID string) (providerInstructionKey string, providerAccountID string, kind string, err error) {
	err = db.InTenantTx(ctx, s.Pool, tenant, func(tx pgx.Tx) error {
		q := store.New(tx)
		op, err := q.FindOperationByPublicID(ctx, opPublicID)
		if err != nil {
			return err
		}
		at, err := q.GetAttemptByOperation(ctx, op.OperationID)
		if err != nil {
			return err
		}
		providerInstructionKey = at.ProviderInstructionKey
		if at.ProviderAccountID != nil {
			providerAccountID = *at.ProviderAccountID
		}
		kind = op.Kind
		return nil
	})
	return
}
