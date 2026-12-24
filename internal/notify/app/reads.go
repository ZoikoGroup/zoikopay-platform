package app

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/notify/store"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// Paging for the delivery and event logs.
const (
	DefaultPageSize = 20
	MaxPageSize     = 100
)

// ErrEventNotFound: no such public event of this merchant.
var ErrEventNotFound = errors.New("event not found")

// Page asks for one page of a log, newest first. StartingAfter is the last
// public ID of the previous page.
type Page struct {
	Limit         int
	StartingAfter string
}

func (p Page) check(prefix ids.Prefix) (int32, *string, error) {
	limit := p.Limit
	if limit == 0 {
		limit = DefaultPageSize
	}
	if limit < 1 || limit > MaxPageSize {
		return 0, nil, fmt.Errorf("%w: limit must be 1 to %d", ErrInvalidInput, MaxPageSize)
	}
	if p.StartingAfter == "" {
		return int32(limit + 1), nil, nil
	}
	if _, err := ids.Parse(prefix, p.StartingAfter); err != nil {
		return 0, nil, fmt.Errorf("%w: starting_after: %w", ErrInvalidInput, err)
	}
	after := p.StartingAfter
	return int32(limit + 1), &after, nil
}

// AttemptView is one recorded delivery attempt.
type AttemptView struct {
	AttemptID      string // dlat_
	Number         int
	KeyID          *string // kid_ that signed it
	SignedAt       *time.Time
	StartedAt      time.Time
	FinishedAt     time.Time
	Outcome        string
	HTTPStatus     *int
	TransportError *string
	ConnectedIP    *string
}

// DeliveryView is what a merchant may see of a delivery.
type DeliveryView struct {
	DeliveryID  string // dlv_
	EndpointID  string // we_
	EventID     string // evt_
	EventType   string
	Kind        string
	ResendOf    *string // dlv_ of the original delivery
	Status      string
	Attempts    int
	LastOutcome *string
	NextDue     *time.Time
	ExpiresAt   time.Time
	CreatedAt   time.Time
	CompletedAt *time.Time
	AttemptList []AttemptView // only from GetDelivery
}

// EventView is a public event with the exact body that is signed and sent.
type EventView struct {
	EventID       string // evt_
	Type          string
	SchemaVersion string
	APIVersion    string
	Environment   string
	Simulated     bool
	OccurredAt    time.Time
	CreatedAt     time.Time
	Body          []byte
	Deliveries    int
}

// ListDeliveries returns one page of an endpoint's deliveries, newest first,
// and whether there are more.
func (s *Service) ListDeliveries(ctx context.Context, ref EndpointRef, page Page) ([]DeliveryView, bool, error) {
	limit, after, err := page.check(ids.Delivery)
	if err != nil {
		return nil, false, err
	}
	var out []DeliveryView
	err = s.inEndpoint(ctx, ref, func(q *store.Queries, ep store.NotifyWebhookEndpoint) error {
		rows, err := q.ListDeliveryPage(ctx, store.ListDeliveryPageParams{EndpointID: ep.EndpointID, StartingAfter: after, MaxRows: limit})
		for _, r := range rows {
			out = append(out, DeliveryView{
				DeliveryID: r.PublicID, EndpointID: ep.PublicID, EventID: r.EventPublicID, EventType: r.EventType,
				Kind: r.Kind, ResendOf: r.ResendOfPublicID, Status: publicStatus(r.Status), Attempts: int(r.Attempts),
				LastOutcome: r.LastClass, NextDue: r.NextDueAtUtc, ExpiresAt: r.ExpiresAtUtc, CreatedAt: r.CreatedAtUtc,
				CompletedAt: r.CompletedAtUtc,
			})
		}
		return err
	})
	if err != nil {
		return nil, false, err
	}
	more := len(out) > int(limit)-1
	if more {
		out = out[:limit-1]
	}
	return out, more, nil
}

// publicStatus is a delivery's status as the API shows it: IN_FLIGHT is
// shown as LEASED (45.17).
func publicStatus(status string) string {
	return string(domain.DeliveryStatus(status).Public())
}

// GetDelivery returns one delivery of the merchant with its attempts.
func (s *Service) GetDelivery(ctx context.Context, scope db.Tenant, merchantID, deliveryID string) (DeliveryView, error) {
	if _, err := ids.Parse(ids.Merchant, merchantID); err != nil {
		return DeliveryView{}, fmt.Errorf("%w: merchant: %w", ErrInvalidInput, err)
	}
	if _, err := ids.Parse(ids.Delivery, deliveryID); err != nil {
		return DeliveryView{}, fmt.Errorf("%w: delivery: %w", ErrInvalidInput, err)
	}
	var out DeliveryView
	err := db.InTenantTx(ctx, s.pool, scope, func(tx pgx.Tx) error {
		q := store.New(tx)
		d, err := q.GetDeliveryDetail(ctx, store.GetDeliveryDetailParams{PublicID: deliveryID, MerchantID: merchantID, Environment: scope.Environment})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrDeliveryNotFound
		}
		if err != nil {
			return err
		}
		out = DeliveryView{
			DeliveryID: d.PublicID, EndpointID: d.EndpointPublicID, EventID: d.EventPublicID, EventType: d.EventType,
			Kind: d.Kind, ResendOf: d.ResendOfPublicID, Status: publicStatus(d.Status), Attempts: int(d.Attempts),
			LastOutcome: d.LastClass, NextDue: d.NextDueAtUtc, ExpiresAt: d.ExpiresAtUtc, CreatedAt: d.CreatedAtUtc,
			CompletedAt: d.CompletedAtUtc, AttemptList: []AttemptView{},
		}
		attempts, err := q.ListAttemptViews(ctx, d.DeliveryID)
		for _, a := range attempts {
			v := AttemptView{
				AttemptID: a.PublicID, Number: int(a.AttemptNumber), KeyID: a.SigningKeyPublicID, SignedAt: a.SignedAtUtc,
				StartedAt: a.StartedAtUtc, FinishedAt: a.FinishedAtUtc, Outcome: a.OutcomeClass,
				TransportError: a.TransportError, ConnectedIP: a.ConnectedIp,
			}
			if a.HttpStatus != nil {
				st := int(*a.HttpStatus)
				v.HTTPStatus = &st
			}
			out.AttemptList = append(out.AttemptList, v)
		}
		return err
	})
	if err != nil && !errors.Is(err, ErrDeliveryNotFound) {
		return DeliveryView{}, fmt.Errorf("get delivery: %w", err)
	}
	return out, err
}

// ListEvents returns one page of the merchant's public events, newest first,
// and whether there are more.
func (s *Service) ListEvents(ctx context.Context, scope db.Tenant, merchantID string, page Page) ([]EventView, bool, error) {
	if _, err := ids.Parse(ids.Merchant, merchantID); err != nil {
		return nil, false, fmt.Errorf("%w: merchant: %w", ErrInvalidInput, err)
	}
	limit, after, err := page.check(ids.PublicEvent)
	if err != nil {
		return nil, false, err
	}
	var out []EventView
	err = db.InTenantTx(ctx, s.pool, scope, func(tx pgx.Tx) error {
		rows, err := store.New(tx).ListEventPage(ctx, store.ListEventPageParams{
			TenantID: scope.TenantID, MerchantID: merchantID, Environment: scope.Environment, StartingAfter: after, MaxRows: limit,
		})
		for _, r := range rows {
			out = append(out, EventView{
				EventID: r.PublicID, Type: r.EventType, SchemaVersion: r.SchemaVersion, APIVersion: r.ApiVersion,
				Environment: r.Environment, Simulated: r.Simulated, OccurredAt: r.OccurredAtUtc, CreatedAt: r.CreatedAtUtc,
				Body: r.Payload, Deliveries: int(r.DeliveryCount),
			})
		}
		return err
	})
	if err != nil {
		return nil, false, fmt.Errorf("list events: %w", err)
	}
	more := len(out) > int(limit)-1
	if more {
		out = out[:limit-1]
	}
	return out, more, nil
}

// GetEvent returns one public event of the merchant.
func (s *Service) GetEvent(ctx context.Context, scope db.Tenant, merchantID, eventID string) (EventView, error) {
	if _, err := ids.Parse(ids.Merchant, merchantID); err != nil {
		return EventView{}, fmt.Errorf("%w: merchant: %w", ErrInvalidInput, err)
	}
	if _, err := ids.Parse(ids.PublicEvent, eventID); err != nil {
		return EventView{}, fmt.Errorf("%w: event: %w", ErrInvalidInput, err)
	}
	var out EventView
	err := db.InTenantTx(ctx, s.pool, scope, func(tx pgx.Tx) error {
		r, err := store.New(tx).GetEventByPublicID(ctx, store.GetEventByPublicIDParams{PublicID: eventID, MerchantID: merchantID, Environment: scope.Environment})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrEventNotFound
		}
		out = EventView{
			EventID: r.PublicID, Type: r.EventType, SchemaVersion: r.SchemaVersion, APIVersion: r.ApiVersion,
			Environment: r.Environment, Simulated: r.Simulated, OccurredAt: r.OccurredAtUtc, CreatedAt: r.CreatedAtUtc,
			Body: r.Payload, Deliveries: int(r.DeliveryCount),
		}
		return err
	})
	if err != nil && !errors.Is(err, ErrEventNotFound) {
		return EventView{}, fmt.Errorf("get event: %w", err)
	}
	return out, err
}

// CheckURL applies the registration checks to rawURL without storing
// anything: it returns the host an endpoint would show, or ErrUnsafeURL.
func (s *Service) CheckURL(ctx context.Context, environment, rawURL string) (string, error) {
	target, err := s.cfg.Policy(environment).CheckURL(rawURL)
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrUnsafeURL, err)
	}
	if _, err := s.sender.Resolve(ctx, target); err != nil {
		return "", fmt.Errorf("%w: %w", ErrUnsafeURL, err)
	}
	if target.Local {
		return "localhost", nil
	}
	return target.Host, nil
}

// resource encodes a bulk result for the idempotency registry:
// "<skipped>:<new>=<repeated>,...".
func (b BulkResent) resource() string {
	pairs := make([]string, 0, len(b.Queued))
	for _, r := range b.Queued {
		pairs = append(pairs, r.DeliveryID+"="+r.ResendOf)
	}
	return strconv.Itoa(b.Skipped) + ":" + strings.Join(pairs, ",")
}

// ParseBulkResent reads a bulk result recorded by an idempotent resend.
func ParseBulkResent(resource string) (BulkResent, error) {
	skipped, rest, ok := strings.Cut(resource, ":")
	n, err := strconv.Atoi(skipped)
	if !ok || err != nil || n < 0 {
		return BulkResent{}, fmt.Errorf("bulk resend record %q", resource)
	}
	out := BulkResent{Skipped: n, Queued: []Resent{}}
	if rest == "" {
		return out, nil
	}
	for _, pair := range strings.Split(rest, ",") {
		d, of, ok := strings.Cut(pair, "=")
		if !ok {
			return BulkResent{}, fmt.Errorf("bulk resend record %q", resource)
		}
		out.Queued = append(out.Queued, Resent{DeliveryID: d, ResendOf: of})
	}
	return out, nil
}
