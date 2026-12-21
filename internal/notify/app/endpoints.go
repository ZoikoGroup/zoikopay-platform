package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/notify/store"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// Endpoint management errors.
var (
	// ErrConflict: the endpoint changed since the caller read it (row version).
	ErrConflict = errors.New("endpoint changed since it was read")
	// ErrConfirmation: deleting needs the endpoint's host typed back.
	ErrConfirmation = errors.New("confirmation does not match the endpoint's host")
	// ErrStepUpRequired: the action needs step-up, which exists only in TEST for now (Q40).
	ErrStepUpRequired = domain.ErrStepUpRequired
)

// MaxDescription is the longest endpoint description, in characters.
const MaxDescription = 200

// MaxListEndpoints caps one endpoint listing.
const MaxListEndpoints = 100

// EndpointRef names one endpoint of a merchant, inside the caller's tenant.
type EndpointRef struct {
	Scope      db.Tenant
	MerchantID string
	EndpointID string // we_
}

// EndpointView is what a merchant may see of an endpoint: never the full URL
// (only its host) and never a secret.
type EndpointView struct {
	EndpointID  string // we_
	MerchantID  string
	Environment string
	Status      string
	Verified    bool
	Host        string
	LocalTest   bool
	Description string
	APIVersion  string
	RowVersion  int64
	CreatedAt   time.Time
	UpdatedAt   time.Time
	VerifiedAt  *time.Time
	RevokedAt   *time.Time
	// ConsecutiveFailures and FailingSince describe the current failure run.
	ConsecutiveFailures int
	FailingSince        *time.Time
	// Events are the public event types the endpoint listens to.
	Events []string
}

func viewOf(ep store.NotifyWebhookEndpoint) EndpointView {
	v := EndpointView{
		EndpointID: ep.PublicID, MerchantID: ep.MerchantID, Environment: ep.Environment, Status: ep.Status,
		Verified: ep.VerifiedAtUtc != nil, Host: ep.UrlHost, LocalTest: ep.LocalTest, APIVersion: ep.ApiVersion,
		RowVersion: ep.RowVersion, CreatedAt: ep.CreatedAtUtc, UpdatedAt: ep.UpdatedAtUtc, VerifiedAt: ep.VerifiedAtUtc,
		RevokedAt: ep.RevokedAtUtc, ConsecutiveFailures: int(ep.ConsecutiveFailures), FailingSince: ep.FailingSinceUtc,
	}
	if ep.Description != nil {
		v.Description = *ep.Description
	}
	return v
}

// GetEndpoint returns one endpoint of the merchant. Another tenant's or
// merchant's endpoint is ErrNotFound, never a different error.
func (s *Service) GetEndpoint(ctx context.Context, ref EndpointRef) (EndpointView, error) {
	var out EndpointView
	err := s.inEndpoint(ctx, ref, func(q *store.Queries, ep store.NotifyWebhookEndpoint) error {
		var err error
		out, err = s.view(ctx, q, ep)
		return err
	})
	return out, err
}

// ListEndpoints returns the merchant's endpoints in this environment,
// deleted ones included (their history stays readable).
func (s *Service) ListEndpoints(ctx context.Context, scope db.Tenant, merchantID string) ([]EndpointView, error) {
	if _, err := ids.Parse(ids.Merchant, merchantID); err != nil {
		return nil, fmt.Errorf("%w: merchant: %w", ErrInvalidInput, err)
	}
	var out []EndpointView
	err := db.InTenantTx(ctx, s.pool, scope, func(tx pgx.Tx) error {
		q := store.New(tx)
		rows, err := q.ListEndpoints(ctx, store.ListEndpointsParams{
			TenantID: scope.TenantID, MerchantID: merchantID, Environment: scope.Environment, MaxRows: MaxListEndpoints,
		})
		if err != nil {
			return err
		}
		for _, r := range rows {
			v, err := s.view(ctx, q, r)
			if err != nil {
				return err
			}
			out = append(out, v)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("list endpoints: %w", err)
	}
	return out, nil
}

// EndpointChange is an edit. Nil fields are left as they are.
type EndpointChange struct {
	// URL, when set and different, is checked like a new endpoint's, and the
	// endpoint must be verified again (a paused endpoint stays paused).
	URL *string
	// Description, when set; an empty string removes it.
	Description *string
	// Events, when set, replaces the public event types the endpoint
	// listens to (catalog names; only available entries).
	Events *[]string
	// ExpectedVersion, when not zero, must match the endpoint's row version.
	ExpectedVersion int64
}

// UpdateEndpoint edits an endpoint's URL or description.
func (s *Service) UpdateEndpoint(ctx context.Context, ref EndpointRef, ch EndpointChange) (EndpointView, error) {
	var desc *string
	if ch.Description != nil {
		d, err := checkDescription(*ch.Description)
		if err != nil {
			return EndpointView{}, err
		}
		desc = d
	}
	var events []domain.CatalogEntry
	if ch.Events != nil {
		var err error
		if events, err = checkEvents(*ch.Events); err != nil {
			return EndpointView{}, err
		}
	}
	var target *domain.Target
	if ch.URL != nil {
		t, err := s.cfg.Policy(ref.Scope.Environment).CheckURL(*ch.URL)
		if err != nil {
			return EndpointView{}, fmt.Errorf("%w: %w", ErrUnsafeURL, err)
		}
		if _, err := s.sender.Resolve(ctx, t); err != nil {
			return EndpointView{}, fmt.Errorf("%w: %w", ErrUnsafeURL, err)
		}
		target = &t
	}
	now := s.now().UTC()
	var out EndpointView
	err := s.inEndpoint(ctx, ref, func(q *store.Queries, ep store.NotifyWebhookEndpoint) error {
		if domain.EndpointStatus(ep.Status) == domain.EndpointRevoked {
			return fmt.Errorf("%w: endpoint is deleted", ErrEndpointState)
		}
		if ch.ExpectedVersion != 0 && ch.ExpectedVersion != ep.RowVersion {
			return ErrConflict
		}
		p := store.UpdateEndpointParams{
			UrlCiphertext: ep.UrlCiphertext, UrlKekID: ep.UrlKekID, UrlHost: ep.UrlHost, UrlSha256: ep.UrlSha256,
			LocalTest: ep.LocalTest, Description: ep.Description, Status: ep.Status, VerifiedAtUtc: ep.VerifiedAtUtc,
			Now: now, EndpointID: ep.EndpointID, ExpectedVersion: ep.RowVersion,
		}
		if ch.Description != nil {
			p.Description = desc
		}
		if target != nil {
			digest := sha256.Sum256([]byte(target.URL))
			if hex.EncodeToString(digest[:]) != ep.UrlSha256 {
				if err := s.changeURL(ctx, q, ep, *target, digest, &p); err != nil {
					return err
				}
			}
		}
		n, err := q.UpdateEndpoint(ctx, p)
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrConflict
		}
		if ch.Events != nil {
			if err := setSubscriptions(ctx, q, ep, events, now); err != nil {
				return err
			}
		}
		if ep, err = q.GetEndpoint(ctx, ep.EndpointID); err != nil {
			return err
		}
		out, err = s.view(ctx, q, ep)
		return err
	})
	return out, err
}

// changeURL fills p for a new URL: refused if another live endpoint of the
// merchant has it; sealed under the same binding; verification starts again.
func (s *Service) changeURL(ctx context.Context, q *store.Queries, ep store.NotifyWebhookEndpoint, target domain.Target,
	digest [32]byte, p *store.UpdateEndpointParams) error {
	hash := hex.EncodeToString(digest[:])
	_, err := q.FindEndpointByURL(ctx, store.FindEndpointByURLParams{
		TenantID: ep.TenantID, MerchantID: ep.MerchantID, Environment: ep.Environment, UrlSha256: hash,
	})
	switch {
	case err == nil:
		return ErrDuplicateURL
	case !errors.Is(err, pgx.ErrNoRows):
		return err
	}
	next, err := endpointState(ep).Apply(domain.URLChanged)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrEndpointState, err)
	}
	sealed, err := s.sealer.Seal([]byte(target.URL), Binding{Purpose: purposeURL, TenantID: ep.TenantID, EndpointID: ep.PublicID})
	if err != nil {
		return err
	}
	p.UrlCiphertext, p.UrlKekID, p.UrlSha256, p.LocalTest = sealed, s.sealer.KEKID(), hash, target.Local
	p.UrlHost = target.Host
	if target.Local {
		p.UrlHost = "localhost"
	}
	p.Status, p.VerifiedAtUtc = string(next.Status), nil
	return nil
}

// DisableEndpoint pauses an endpoint: nothing is sent, and waiting
// deliveries are held until it is enabled again.
func (s *Service) DisableEndpoint(ctx context.Context, ref EndpointRef) (EndpointView, error) {
	return s.transition(ctx, ref, domain.Disable, nil)
}

// EnableEndpoint resumes a paused endpoint: ACTIVE if it was verified,
// otherwise it waits for verification again.
func (s *Service) EnableEndpoint(ctx context.Context, ref EndpointRef) (EndpointView, error) {
	return s.transition(ctx, ref, domain.Enable, nil)
}

// DeleteEndpoint revokes an endpoint for good: its keys are revoked, waiting
// deliveries are held, and its history stays readable. confirmHost must be
// the endpoint's host as shown, and the action needs step-up (45.8).
func (s *Service) DeleteEndpoint(ctx context.Context, ref EndpointRef, confirmHost string) (EndpointView, error) {
	if err := domain.CheckStepUp(ref.Scope.Environment); err != nil {
		return EndpointView{}, err
	}
	return s.transition(ctx, ref, domain.Revoke, func(ep store.NotifyWebhookEndpoint) error {
		if !strings.EqualFold(strings.TrimSpace(confirmHost), ep.UrlHost) {
			return ErrConfirmation
		}
		return nil
	})
}

// transition applies one lifecycle event to an endpoint.
func (s *Service) transition(ctx context.Context, ref EndpointRef, ev domain.EndpointEvent,
	check func(store.NotifyWebhookEndpoint) error) (EndpointView, error) {
	now := s.now().UTC()
	var out EndpointView
	err := s.inEndpoint(ctx, ref, func(q *store.Queries, ep store.NotifyWebhookEndpoint) error {
		if check != nil {
			if err := check(ep); err != nil {
				return err
			}
		}
		next, err := endpointState(ep).Apply(ev)
		if err != nil {
			return fmt.Errorf("%w: %w", ErrEndpointState, err)
		}
		p := store.SetEndpointStatusParams{
			Status: string(next.Status), Now: now, EndpointID: ep.EndpointID, ExpectedVersion: ep.RowVersion,
		}
		if next.Verified {
			p.VerifiedAtUtc = ep.VerifiedAtUtc
		}
		if next.Status == domain.EndpointRevoked {
			p.RevokedAtUtc = &now
			p.VerifiedAtUtc = ep.VerifiedAtUtc
		}
		n, err := q.SetEndpointStatus(ctx, p)
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrConflict
		}
		if next.Status == domain.EndpointRevoked {
			if err := s.revokeKeys(ctx, q, ep.EndpointID, now); err != nil {
				return err
			}
		}
		if !next.ReceivesEvents() && !next.ReceivesTests() {
			if err := q.HoldEndpointDeliveries(ctx, store.HoldEndpointDeliveriesParams{Now: now, EndpointID: ep.EndpointID}); err != nil {
				return err
			}
		}
		if next.ReceivesEvents() {
			if err := s.requeueHeld(ctx, q, ep.EndpointID, now); err != nil {
				return err
			}
		}
		if ep, err = q.GetEndpoint(ctx, ep.EndpointID); err != nil {
			return err
		}
		produced(ctx, ep.PublicID)
		out, err = s.view(ctx, q, ep)
		return err
	})
	return out, err
}

// revokeKeys revokes every key of an endpoint that is not revoked yet.
func (s *Service) revokeKeys(ctx context.Context, q *store.Queries, endpointID string, now time.Time) error {
	rows, err := q.ListSigningKeys(ctx, endpointID)
	if err != nil {
		return err
	}
	keys := make([]domain.Key, 0, len(rows))
	for _, r := range rows {
		keys = append(keys, domain.Key{ID: r.KeyID, State: domain.KeyState(r.State), CreatedAt: r.CreatedAtUtc})
	}
	for i, k := range domain.RevokeAll(keys) {
		if k.State == keys[i].State {
			continue
		}
		n, err := q.SetSigningKeyState(ctx, store.SetSigningKeyStateParams{
			ToState: string(k.State), Now: now, KeyID: k.ID, FromState: string(keys[i].State),
		})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrConflict
		}
	}
	return nil
}

// inEndpoint runs fn in the tenant's transaction with the merchant's endpoint.
func (s *Service) inEndpoint(ctx context.Context, ref EndpointRef, fn func(*store.Queries, store.NotifyWebhookEndpoint) error) error {
	if _, err := ids.Parse(ids.Merchant, ref.MerchantID); err != nil {
		return fmt.Errorf("%w: merchant: %w", ErrInvalidInput, err)
	}
	if _, err := ids.Parse(ids.WebhookEndpoint, ref.EndpointID); err != nil {
		return fmt.Errorf("%w: endpoint: %w", ErrInvalidInput, err)
	}
	err := s.tenantTx(ctx, ref.Scope, func(tx pgx.Tx) error {
		q := store.New(tx)
		ep, err := q.GetEndpointByPublicID(ctx, store.GetEndpointByPublicIDParams{
			PublicID: ref.EndpointID, MerchantID: ref.MerchantID, Environment: ref.Scope.Environment,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		return fn(q, ep)
	})
	for _, known := range []error{ErrNotFound, ErrConflict, ErrDuplicateURL, ErrEndpointState, ErrConfirmation, ErrInvalidInput} {
		if errors.Is(err, known) {
			return err
		}
	}
	if err != nil {
		return fmt.Errorf("endpoint %s: %w", ref.EndpointID, err)
	}
	return nil
}

// checkDescription returns nil for an empty description (remove it).
func checkDescription(d string) (*string, error) {
	d = strings.TrimSpace(d)
	if d == "" {
		return nil, nil
	}
	if !utf8.ValidString(d) || utf8.RuneCountInString(d) > MaxDescription {
		return nil, fmt.Errorf("%w: description must be at most %d characters", ErrInvalidInput, MaxDescription)
	}
	if strings.IndexFunc(d, unicode.IsControl) >= 0 {
		return nil, fmt.Errorf("%w: description must not contain control characters", ErrInvalidInput)
	}
	return &d, nil
}

// view is viewOf with the endpoint's subscriptions.
func (s *Service) view(ctx context.Context, q *store.Queries, ep store.NotifyWebhookEndpoint) (EndpointView, error) {
	v := viewOf(ep)
	subs, err := q.ListSubscriptions(ctx, ep.EndpointID)
	if err != nil {
		return EndpointView{}, err
	}
	v.Events = []string{}
	for _, sub := range subs {
		if e, ok := domain.EntryByKey(sub.CatalogKey); ok {
			v.Events = append(v.Events, e.Name)
		}
	}
	return v, nil
}

// checkEvents maps public event names to available catalog entries,
// without repeats. An unknown or unavailable name is invalid input.
func checkEvents(names []string) ([]domain.CatalogEntry, error) {
	seen := map[string]bool{}
	var out []domain.CatalogEntry
	for _, n := range names {
		e, ok := domain.EntryByName(n)
		if !ok {
			return nil, fmt.Errorf("%w: unknown event type %q", ErrInvalidInput, n)
		}
		if !e.Available {
			return nil, fmt.Errorf("%w: event type %q is not available: %s", ErrInvalidInput, n, e.Reason)
		}
		if !seen[e.Key] {
			seen[e.Key] = true
			out = append(out, e)
		}
	}
	return out, nil
}

// setSubscriptions makes the endpoint listen to exactly want: removed keys
// are marked removed (history kept), new ones added.
func setSubscriptions(ctx context.Context, q *store.Queries, ep store.NotifyWebhookEndpoint, want []domain.CatalogEntry, now time.Time) error {
	current, err := q.ListSubscriptions(ctx, ep.EndpointID)
	if err != nil {
		return err
	}
	keep := map[string]bool{}
	for _, e := range want {
		keep[e.Key] = true
	}
	have := map[string]bool{}
	for _, sub := range current {
		have[sub.CatalogKey] = true
		if !keep[sub.CatalogKey] {
			if _, err := q.RemoveSubscription(ctx, store.RemoveSubscriptionParams{Now: now, EndpointID: ep.EndpointID, CatalogKey: sub.CatalogKey}); err != nil {
				return err
			}
		}
	}
	for _, e := range want {
		if have[e.Key] {
			continue
		}
		if err := q.InsertSubscription(ctx, store.InsertSubscriptionParams{
			SubscriptionID: ids.NewInternal(), EndpointID: ep.EndpointID, TenantID: ep.TenantID, CatalogKey: e.Key, Now: now,
		}); err != nil {
			return err
		}
	}
	return nil
}
