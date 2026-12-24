package app

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/notify/store"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// Resend limits (docs/plans/webhooks.md §3).
const (
	// MaxResendsPerEvent caps the resends of one event to one endpoint.
	MaxResendsPerEvent = 5
	// MaxBulkResend caps one bulk resend; a larger range is refused.
	MaxBulkResend = 100
	// MaxBulkRange is the longest time range one bulk resend covers.
	MaxBulkRange = 7 * 24 * time.Hour
)

// Resend errors.
var (
	// ErrDeliveryNotFound: no such delivery of this merchant.
	ErrDeliveryNotFound = errors.New("delivery not found")
	// ErrDeliveryState: only a finished event delivery with nothing else on
	// its way can be resent.
	ErrDeliveryState = errors.New("delivery cannot be resent in its current state")
	// ErrResendCap: the event was resent to this endpoint too often, or the
	// bulk range holds too many deliveries.
	ErrResendCap = errors.New("resend limit reached")
)

// Resent identifies a queued resend.
type Resent struct {
	DeliveryID string // dlv_ of the new delivery
	ResendOf   string // dlv_ it repeats
}

// BulkResent is what a bulk resend queued.
type BulkResent struct {
	Queued []Resent
	// Skipped counts deliveries in the range that reached the per-event cap.
	Skipped int
}

// ResendDelivery sends a finished event delivery's event again, unchanged,
// as a new delivery with its own 24-hour limit. The endpoint must be ACTIVE.
func (s *Service) ResendDelivery(ctx context.Context, scope db.Tenant, merchantID, deliveryID string) (Resent, error) {
	if _, err := ids.Parse(ids.Merchant, merchantID); err != nil {
		return Resent{}, fmt.Errorf("%w: merchant: %w", ErrInvalidInput, err)
	}
	if _, err := ids.Parse(ids.Delivery, deliveryID); err != nil {
		return Resent{}, fmt.Errorf("%w: delivery: %w", ErrInvalidInput, err)
	}
	now := s.now().UTC()
	var out Resent
	err := s.tenantTx(ctx, scope, func(tx pgx.Tx) error {
		q := store.New(tx)
		dl, err := q.GetDeliveryByPublicID(ctx, deliveryID)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrDeliveryNotFound
		}
		if err != nil {
			return err
		}
		ep, err := q.GetEndpoint(ctx, dl.EndpointID)
		if err != nil {
			return err
		}
		if ep.MerchantID != merchantID || ep.Environment != scope.Environment {
			return ErrDeliveryNotFound
		}
		r, err := s.resend(ctx, q, scope, ep, dl, now)
		out = r
		produced(ctx, r.DeliveryID)
		return err
	})
	if err != nil {
		return Resent{}, resendError(err)
	}
	return out, nil
}

// ResendRange resends, in one go, the failed event deliveries of an endpoint
// created in [from, to): for each event never acknowledged there, its latest
// delivery. At most MaxBulkResend deliveries and MaxBulkRange; a larger
// match is refused. Events at their per-event cap are skipped. Needs step-up.
func (s *Service) ResendRange(ctx context.Context, ref EndpointRef, from, to time.Time) (BulkResent, error) {
	if err := domain.CheckStepUp(ref.Scope.Environment); err != nil {
		return BulkResent{}, err
	}
	if !from.Before(to) || to.Sub(from) > MaxBulkRange {
		return BulkResent{}, fmt.Errorf("%w: the range must be non-empty and at most %s", ErrInvalidInput, MaxBulkRange)
	}
	now := s.now().UTC()
	var out BulkResent
	err := s.inEndpoint(ctx, ref, func(q *store.Queries, ep store.NotifyWebhookEndpoint) error {
		rows, err := q.ListResendCandidates(ctx, store.ListResendCandidatesParams{
			EndpointID: ep.EndpointID, FromUtc: from.UTC(), ToUtc: to.UTC(), MaxRows: MaxBulkResend + 1,
		})
		if err != nil {
			return err
		}
		if len(rows) > MaxBulkResend {
			return fmt.Errorf("%w: more than %d deliveries in the range; narrow it", ErrResendCap, MaxBulkResend)
		}
		for _, dl := range rows {
			r, err := s.resend(ctx, q, ref.Scope, ep, dl, now)
			switch {
			case errors.Is(err, ErrResendCap):
				out.Skipped++
			case err != nil:
				return err
			default:
				out.Queued = append(out.Queued, r)
			}
		}
		produced(ctx, out.resource())
		return nil
	})
	if err != nil {
		return BulkResent{}, resendError(err)
	}
	return out, nil
}

// resend queues one RESEND of dl inside the caller's tenant transaction.
func (s *Service) resend(ctx context.Context, q *store.Queries, scope db.Tenant, ep store.NotifyWebhookEndpoint,
	dl store.NotifyWebhookDelivery, now time.Time) (Resent, error) {
	if dl.Kind == "TEST" || !domain.DeliveryStatus(dl.Status).Final() {
		return Resent{}, fmt.Errorf("%w: a %s %s delivery", ErrDeliveryState, dl.Status, dl.Kind)
	}
	if !endpointState(ep).ReceivesEvents() {
		return Resent{}, fmt.Errorf("%w: the endpoint is %s", ErrEndpointState, ep.Status)
	}
	pending, err := q.DeliveryPending(ctx, store.DeliveryPendingParams{EndpointID: ep.EndpointID, EventID: dl.EventID})
	if err != nil {
		return Resent{}, err
	}
	if pending {
		return Resent{}, fmt.Errorf("%w: this event is already on its way", ErrDeliveryState)
	}
	n, err := q.CountResends(ctx, store.CountResendsParams{EndpointID: ep.EndpointID, EventID: dl.EventID})
	if err != nil {
		return Resent{}, err
	}
	if n >= MaxResendsPerEvent {
		return Resent{}, fmt.Errorf("%w: at most %d resends of one event", ErrResendCap, MaxResendsPerEvent)
	}
	original := dl.DeliveryID
	if dl.ResendOf != nil {
		original = *dl.ResendOf
	}
	out := Resent{DeliveryID: s.ids.NewPublic(ids.Delivery), ResendOf: dl.PublicID}
	deliveryID := s.ids.NewInternal()
	if err := q.InsertDelivery(ctx, store.InsertDeliveryParams{
		DeliveryID: deliveryID, PublicID: out.DeliveryID, EndpointID: ep.EndpointID, EventID: dl.EventID,
		Environment: scope.Environment, TenantID: scope.TenantID, CellID: scope.CellID, LegalEntityID: scope.LegalEntityID,
		Kind: "RESEND", ExpiresAtUtc: now.Add(s.cfg.Schedule(scope.Environment).TTL), Now: now, ResendOf: &original,
	}); err != nil {
		return Resent{}, err
	}
	return out, q.InsertSchedule(ctx, store.InsertScheduleParams{
		DeliveryID: deliveryID, Environment: scope.Environment, TenantID: scope.TenantID, CellID: scope.CellID,
		LegalEntityID: scope.LegalEntityID, DueAtUtc: now,
	})
}

func resendError(err error) error {
	for _, known := range []error{ErrDeliveryNotFound, ErrDeliveryState, ErrResendCap, ErrEndpointState, ErrNotFound, ErrInvalidInput} {
		if errors.Is(err, known) {
			return err
		}
	}
	return fmt.Errorf("resend: %w", err)
}

// requeueHeldBatch is how many held deliveries one pass looks at.
const requeueHeldBatch = 500

// requeueHeld runs when an endpoint can receive events again (45.16): its
// held deliveries still inside their 24-hour limit are queued again, older
// ones end as Gave up and can be resent by hand.
func (s *Service) requeueHeld(ctx context.Context, q *store.Queries, endpointID string, now time.Time) error {
	for {
		held, err := q.ListHeldDeliveries(ctx, store.ListHeldDeliveriesParams{EndpointID: endpointID, MaxRows: requeueHeldBatch})
		if err != nil {
			return err
		}
		for _, d := range held {
			if !now.Before(d.ExpiresAtUtc) {
				if _, err := q.GiveUpDelivery(ctx, store.GiveUpDeliveryParams{Now: now, DeliveryID: d.DeliveryID}); err != nil {
					return err
				}
				continue
			}
			if _, err := q.RequeueDelivery(ctx, store.RequeueDeliveryParams{Now: now, DeliveryID: d.DeliveryID}); err != nil {
				return err
			}
			n, err := q.ReopenSchedule(ctx, store.ReopenScheduleParams{DueAtUtc: now, DeliveryID: d.DeliveryID})
			if err != nil {
				return err
			}
			if n == 0 { // still on the schedule
				if err := q.RescheduleDelivery(ctx, store.RescheduleDeliveryParams{DueAtUtc: now, DeliveryID: d.DeliveryID}); err != nil {
					return err
				}
			}
		}
		if len(held) < requeueHeldBatch {
			return nil
		}
	}
}

// noteOutcome keeps the endpoint's failure run for event deliveries and
// suspends a failing endpoint when both thresholds are set (45.L3, D6:
// placeholders, off until set). Test deliveries do not count.
func (s *Service) noteOutcome(ctx context.Context, q *store.Queries, dl store.NotifyWebhookDelivery, class domain.OutcomeClass, at time.Time) error {
	if dl.Kind == "TEST" {
		return nil
	}
	if class == domain.OutcomeAcknowledged {
		return q.ResetEndpointFailures(ctx, dl.EndpointID)
	}
	run, err := q.RecordEndpointFailure(ctx, store.RecordEndpointFailureParams{Now: at, EndpointID: dl.EndpointID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // deleted meanwhile
	}
	if err != nil {
		return err
	}
	n, d := s.cfg.SuspendAfterFailures, s.cfg.SuspendAfter
	if n <= 0 || d <= 0 || int(run.ConsecutiveFailures) < n || run.FailingSinceUtc == nil || at.Sub(*run.FailingSinceUtc) < d {
		return nil
	}
	next, err := domain.Endpoint{Status: domain.EndpointStatus(run.Status), Verified: true}.Apply(domain.Suspend)
	if err != nil {
		return nil //nolint:nilerr // only an ACTIVE endpoint is suspended; a paused or unverified one stays as it is.
	}
	changed, err := q.SetEndpointStatus(ctx, store.SetEndpointStatusParams{
		Status: string(next.Status), Now: at, EndpointID: dl.EndpointID, ExpectedVersion: run.RowVersion,
	})
	if err != nil || changed == 0 {
		return err // a concurrent edit wins; the next failure suspends
	}
	return q.HoldEndpointDeliveries(ctx, store.HoldEndpointDeliveriesParams{Now: at, EndpointID: dl.EndpointID})
}
