package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/notify/store"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/inbox"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

// InboxConsumer names the projector in notify.event_inbox.
const InboxConsumer = "notify.webhooks"

var notifyInbox = inbox.Inbox{Schema: "notify"}

// IntakeStats counts what one ProcessIntake did.
type IntakeStats struct {
	Published  int // public events written
	Deliveries int // deliveries queued for them
	Internal   int // known internal-only events, processed without a public event
	Duplicates int // already processed (a replay)
	Parked     int // left for a person
}

// ProcessIntake projects relayed internal events into public events
// (45.14; docs/plans/webhooks.md phase 2A, commit 9). Each event is handled
// inside its own tenant's transaction through the notify inbox, so a replay
// never makes a second public event. A public event with no listening
// endpoint is still recorded: the events log shows "no endpoint listens".
func (s *Service) ProcessIntake(ctx context.Context) (IntakeStats, error) {
	var due []store.DueIntakeRow
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var err error
		due, err = store.New(tx).DueIntake(ctx, int32(s.cfg.Batch)) //nolint:gosec // G115: Validate bounds Batch to 1..1000.
		return err
	})
	if err != nil {
		return IntakeStats{}, fmt.Errorf("due intake: %w", err)
	}
	var st IntakeStats
	var errs []error
	for _, d := range due {
		if err := s.project(ctx, d, &st); err != nil {
			errs = append(errs, fmt.Errorf("intake %s: %w", d.EventID, err))
		}
	}
	return st, errors.Join(errs...)
}

// project handles one relayed event in its tenant's transaction.
func (s *Service) project(ctx context.Context, d store.DueIntakeRow, st *IntakeStats) error {
	scope := db.Tenant{Environment: d.Environment, CellID: d.CellID, LegalEntityID: d.LegalEntityID, TenantID: d.TenantID}
	now := s.now().UTC()
	var local IntakeStats
	err := db.InTenantTx(ctx, s.pool, scope, func(tx pgx.Tx) error {
		q := store.New(tx)
		finish := func() error { return q.FinishIntake(ctx, store.FinishIntakeParams{Now: now, EventID: d.EventID}) }
		row, err := q.GetIntake(ctx, d.EventID)
		if err != nil {
			return err
		}
		if row.ProcessedAtUtc != nil || row.ParkedAtUtc != nil {
			local.Duplicates++
			return finish()
		}
		park := func(reason string) error {
			local.Parked++
			if _, err := q.ParkIntake(ctx, store.ParkIntakeParams{Now: now, Reason: reason, EventID: d.EventID}); err != nil {
				return err
			}
			return finish()
		}
		var e outbox.Event
		if err := json.Unmarshal(row.Envelope, &e); err != nil {
			return park("envelope is not JSON")
		}
		if err := e.Validate(); err != nil {
			return park("envelope does not validate")
		}
		if e.ID != row.EventID || e.TenantID != row.TenantID || e.Type != row.EventType {
			return park("envelope does not match its intake row")
		}
		routing, entry := domain.Route(e.Type)
		if routing == domain.RouteUnknown {
			return park("event type " + e.Type + " is not known to notify")
		}
		var reason string
		ran, err := notifyInbox.Process(ctx, tx, InboxConsumer, e.ID, e.Type, func(ctx context.Context, tx pgx.Tx) error {
			if routing == domain.RouteInternal {
				local.Internal++
				return nil
			}
			r, perr := s.publish(ctx, store.New(tx), scope, e, entry, now, &local)
			reason = r
			return perr
		})
		if err != nil {
			return err
		}
		if reason != "" {
			return errPark{reason}
		}
		if !ran {
			local.Duplicates++
		}
		if _, err := q.MarkIntakeProcessed(ctx, store.MarkIntakeProcessedParams{Now: now, EventID: d.EventID}); err != nil {
			return err
		}
		return finish()
	})
	var p errPark
	if errors.As(err, &p) {
		// The inbox row and anything written went with the rollback; park
		// in a fresh transaction.
		local = IntakeStats{Parked: 1}
		err = db.InTenantTx(ctx, s.pool, scope, func(tx pgx.Tx) error {
			q := store.New(tx)
			if _, err := q.ParkIntake(ctx, store.ParkIntakeParams{Now: now, Reason: p.reason, EventID: d.EventID}); err != nil {
				return err
			}
			return q.FinishIntake(ctx, store.FinishIntakeParams{Now: now, EventID: d.EventID})
		})
	}
	if err != nil {
		return err
	}
	st.Published += local.Published
	st.Deliveries += local.Deliveries
	st.Internal += local.Internal
	st.Duplicates += local.Duplicates
	st.Parked += local.Parked
	return nil
}

// errPark rolls back the projection and parks the event with reason.
type errPark struct{ reason string }

func (e errPark) Error() string { return "park: " + e.reason }

// publish writes the public event and one delivery per listening endpoint.
// A non-empty reason means the event cannot be projected and is parked.
func (s *Service) publish(ctx context.Context, q *store.Queries, scope db.Tenant, e outbox.Event, entry domain.CatalogEntry,
	now time.Time, st *IntakeStats) (string, error) {
	if _, err := ids.Parse(ids.Merchant, e.MerchantID); err != nil {
		return "envelope has no valid merchant", nil
	}
	var data map[string]any
	if err := json.Unmarshal(e.Data, &data); err != nil {
		return "payload is not an object", nil
	}
	objectID, _ := data[entry.IDField].(string)
	if _, err := ids.Parse(ids.PaymentIntent, objectID); err != nil {
		return "payload has no valid " + entry.IDField, nil
	}
	if env, ok := data["environment"].(string); ok && env != scope.Environment {
		return "payload environment differs from the relay's", nil
	}
	eventPub := s.ids.NewPublic(ids.PublicEvent)
	body, err := domain.PublicEventBody(entry, eventPub, objectID, s.cfg.APIVersion, scope.Environment, e.Time)
	if err != nil {
		return "", err
	}
	eventID := s.ids.NewInternal()
	if err := q.InsertPublicEvent(ctx, store.InsertPublicEventParams{
		EventID: eventID, PublicID: eventPub, Environment: scope.Environment, TenantID: scope.TenantID,
		MerchantID: e.MerchantID, EventType: entry.Name, SchemaVersion: domain.SchemaVersion, ApiVersion: s.cfg.APIVersion,
		Simulated: false, Payload: body, PayloadSha256: payloadDigest(body), OccurredAtUtc: e.Time.UTC(), Now: now,
	}); err != nil {
		return "", err
	}
	st.Published++
	endpoints, err := q.ListSubscribedEndpoints(ctx, store.ListSubscribedEndpointsParams{
		TenantID: scope.TenantID, MerchantID: e.MerchantID, Environment: scope.Environment, CatalogKey: entry.Key,
	})
	if err != nil {
		return "", err
	}
	ttl := s.cfg.Schedule(scope.Environment).TTL
	for _, ep := range endpoints {
		deliveryID := s.ids.NewInternal()
		if err := q.InsertDelivery(ctx, store.InsertDeliveryParams{
			DeliveryID: deliveryID, PublicID: s.ids.NewPublic(ids.Delivery), EndpointID: ep.EndpointID, EventID: eventID,
			Environment: scope.Environment, TenantID: scope.TenantID, CellID: scope.CellID, LegalEntityID: scope.LegalEntityID,
			Kind: "EVENT", ExpiresAtUtc: now.Add(ttl), Now: now,
		}); err != nil {
			return "", err
		}
		if err := q.InsertSchedule(ctx, store.InsertScheduleParams{
			DeliveryID: deliveryID, Environment: scope.Environment, TenantID: scope.TenantID, CellID: scope.CellID,
			LegalEntityID: scope.LegalEntityID, DueAtUtc: now,
		}); err != nil {
			return "", err
		}
		st.Deliveries++
	}
	return "", nil
}
