package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	mrand "math/rand/v2"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/notify/store"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// Service runs BC-09's merchant webhook use cases (OPEN_QUESTIONS Q45,
// phase 1): endpoint registration, endpoint test events and the delivery
// dispatcher. Its pool connects as zp_governance. It is not mounted on any
// route yet (phase 2 waits for 45.L2).
type Service struct {
	pool   db.Beginner
	sealer *Sealer
	sender *Sender
	cfg    Config
	now    func() time.Time
	rnd    func() float64
	ids    ids.Generator
}

// Option adjusts a Service (tests).
type Option func(*Service)

// WithClock replaces the clock.
func WithClock(now func() time.Time) Option { return func(s *Service) { s.now = now } }

// WithRand replaces the jitter source.
func WithRand(rnd func() float64) Option { return func(s *Service) { s.rnd = rnd } }

// New returns a Service.
func New(pool db.Beginner, sealer *Sealer, sender *Sender, cfg Config, opts ...Option) (*Service, error) {
	if pool == nil || sealer == nil || sender == nil {
		return nil, fmt.Errorf("%w: pool, sealer and sender are required", ErrConfig)
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	if cfg.LeaseFor <= sender.totalTimeout() {
		return nil, fmt.Errorf("%w: the lease must outlast an attempt (%s)", ErrConfig, sender.totalTimeout())
	}
	s := &Service{
		pool: pool, sealer: sealer, sender: sender, cfg: cfg,
		now: time.Now,
		rnd: mrand.Float64, // retry jitter, not a secret
	}
	for _, o := range opts {
		o(s)
	}
	s.ids = ids.Generator{Now: s.now}
	return s, nil
}

// Use-case errors.
var (
	ErrInvalidInput  = errors.New("invalid input")
	ErrUnsafeURL     = errors.New("endpoint URL is not allowed")
	ErrDuplicateURL  = errors.New("an endpoint with this URL already exists")
	ErrNotFound      = errors.New("endpoint not found")
	ErrEndpointState = errors.New("endpoint cannot receive test events in its current state")
)

// NewEndpoint is a registration request.
type NewEndpoint struct {
	Scope      db.Tenant
	MerchantID string
	URL        string
	// Description is optional, at most MaxDescription characters.
	Description string
	// Events are the public event types to listen to (catalog names; only
	// available entries). None: the endpoint receives test events only.
	Events []string
}

// CreatedEndpoint is returned once. Secret is shown only here (45.12) and
// must never be logged.
type CreatedEndpoint struct {
	EndpointID string // we_
	KeyID      string // kid_
	Status     string
	Host       string
	Secret     string
}

func (c CreatedEndpoint) String() string { return "endpoint " + c.EndpointID + " (secret redacted)" }

// CreateEndpoint registers an endpoint (PENDING_VERIFICATION) with an ACTIVE
// signing key. The URL is checked against the egress policy and its DNS answer
// now, and again before every attempt.
func (s *Service) CreateEndpoint(ctx context.Context, in NewEndpoint) (CreatedEndpoint, error) {
	if _, err := ids.Parse(ids.Merchant, in.MerchantID); err != nil {
		return CreatedEndpoint{}, fmt.Errorf("%w: merchant: %w", ErrInvalidInput, err)
	}
	events, err := checkEvents(in.Events)
	if err != nil {
		return CreatedEndpoint{}, err
	}
	description, err := checkDescription(in.Description)
	if err != nil {
		return CreatedEndpoint{}, err
	}
	target, err := s.cfg.Policy(in.Scope.Environment).CheckURL(in.URL)
	if err != nil {
		return CreatedEndpoint{}, fmt.Errorf("%w: %w", ErrUnsafeURL, err)
	}
	if _, err := s.sender.Resolve(ctx, target); err != nil {
		return CreatedEndpoint{}, fmt.Errorf("%w: %w", ErrUnsafeURL, err)
	}

	secret, err := newSecret()
	if err != nil {
		return CreatedEndpoint{}, err
	}

	now := s.now().UTC()
	out := CreatedEndpoint{
		EndpointID: s.ids.NewPublic(ids.WebhookEndpoint), KeyID: s.ids.NewPublic(ids.SigningKey),
		Status: string(domain.EndpointPendingVerification), Host: target.Host, Secret: secret,
	}
	if target.Local {
		out.Host = "localhost"
	}
	sealedURL, err := s.sealer.Seal([]byte(target.URL), Binding{Purpose: purposeURL, TenantID: in.Scope.TenantID, EndpointID: out.EndpointID})
	if err != nil {
		return CreatedEndpoint{}, err
	}
	sealedSecret, err := s.sealer.Seal([]byte(secret), Binding{
		Purpose: purposeSecret, TenantID: in.Scope.TenantID, EndpointID: out.EndpointID, KeyID: out.KeyID,
	})
	if err != nil {
		return CreatedEndpoint{}, err
	}
	urlDigest := sha256.Sum256([]byte(target.URL))

	endpointID, keyID := s.ids.NewInternal(), s.ids.NewInternal()
	err = s.tenantTx(ctx, in.Scope, func(tx pgx.Tx) error {
		q := store.New(tx)
		_, err := q.FindEndpointByURL(ctx, store.FindEndpointByURLParams{
			TenantID: in.Scope.TenantID, MerchantID: in.MerchantID, Environment: in.Scope.Environment,
			UrlSha256: hex.EncodeToString(urlDigest[:]),
		})
		switch {
		case err == nil:
			return ErrDuplicateURL
		case !errors.Is(err, pgx.ErrNoRows):
			return err
		}
		if err := q.InsertEndpoint(ctx, store.InsertEndpointParams{
			EndpointID: endpointID, PublicID: out.EndpointID, Environment: in.Scope.Environment, TenantID: in.Scope.TenantID,
			MerchantID: in.MerchantID, CellID: in.Scope.CellID, LegalEntityID: in.Scope.LegalEntityID,
			UrlCiphertext: sealedURL, UrlKekID: s.sealer.KEKID(), UrlHost: out.Host,
			UrlSha256: hex.EncodeToString(urlDigest[:]), LocalTest: target.Local, ApiVersion: s.cfg.APIVersion, Now: now,
			Description: description,
		}); err != nil {
			return err
		}
		if err := q.InsertSigningKey(ctx, store.InsertSigningKeyParams{
			KeyID: keyID, PublicID: out.KeyID, EndpointID: endpointID, TenantID: in.Scope.TenantID,
			SecretCiphertext: sealedSecret, KekID: s.sealer.KEKID(), State: string(domain.KeyActive), Now: now, ActivatedAtUtc: &now,
		}); err != nil {
			return err
		}
		produced(ctx, out.EndpointID)
		return setSubscriptions(ctx, q, store.NotifyWebhookEndpoint{EndpointID: endpointID, TenantID: in.Scope.TenantID}, events, now)
	})
	if err != nil {
		var rp *Replayed
		if errors.Is(err, ErrDuplicateURL) || errors.As(err, &rp) || errors.Is(err, ErrInProgress) || errors.Is(err, ErrKeyReuse) {
			return CreatedEndpoint{}, err
		}
		return CreatedEndpoint{}, fmt.Errorf("create endpoint: %w", err)
	}
	return out, nil
}

// TestEvent identifies a queued endpoint test event.
type TestEvent struct {
	EventID    string // evt_
	DeliveryID string // dlv_
}

// SendTestEvent queues a simulated webhook_endpoint.test event to one
// endpoint (D10). An acknowledged test verifies the endpoint (D7).
func (s *Service) SendTestEvent(ctx context.Context, scope db.Tenant, merchantID, endpointID string) (TestEvent, error) {
	return s.queueTest(ctx, scope, merchantID, endpointID, false, "")
}

// queueTest queues a test event to one endpoint. A roll test is signed with
// the endpoint's NEXT key (45.3); ErrNoRoll if there is none, or if rollKey
// is set and the NEXT key is another.
func (s *Service) queueTest(ctx context.Context, scope db.Tenant, merchantID, endpointID string, roll bool, rollKey string) (TestEvent, error) {
	if _, err := ids.Parse(ids.WebhookEndpoint, endpointID); err != nil {
		return TestEvent{}, fmt.Errorf("%w: endpoint: %w", ErrInvalidInput, err)
	}
	now := s.now().UTC()
	out := TestEvent{EventID: s.ids.NewPublic(ids.PublicEvent), DeliveryID: s.ids.NewPublic(ids.Delivery)}
	body, err := domain.TestEventBody(out.EventID, endpointID, s.cfg.APIVersion, scope.Environment, now)
	if err != nil {
		return TestEvent{}, fmt.Errorf("%w: %w", ErrInvalidInput, err)
	}
	eventID, deliveryID := s.ids.NewInternal(), s.ids.NewInternal()
	err = s.tenantTx(ctx, scope, func(tx pgx.Tx) error {
		q := store.New(tx)
		ep, err := q.GetEndpointByPublicID(ctx, store.GetEndpointByPublicIDParams{
			PublicID: endpointID, MerchantID: merchantID, Environment: scope.Environment,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if !endpointState(ep).ReceivesTests() {
			return ErrEndpointState
		}
		var signWith *string
		if roll {
			if err := s.expireNext(ctx, q, ep, now); err != nil {
				return err
			}
			_, rows, err := loadKeys(ctx, q, ep.EndpointID)
			if err != nil {
				return err
			}
			for i := range rows {
				if rows[i].State == string(domain.KeyNext) && (rollKey == "" || rows[i].PublicID == rollKey) {
					signWith = &rows[i].KeyID
				}
			}
			if signWith == nil {
				return ErrNoRoll
			}
		}
		if err := q.InsertPublicEvent(ctx, store.InsertPublicEventParams{
			EventID: eventID, PublicID: out.EventID, Environment: scope.Environment, TenantID: scope.TenantID,
			MerchantID: merchantID, EventType: domain.TestEventType, SchemaVersion: domain.SchemaVersion,
			ApiVersion: s.cfg.APIVersion, Simulated: true, Payload: body, PayloadSha256: payloadDigest(body),
			OccurredAtUtc: now, Now: now,
		}); err != nil {
			return err
		}
		if err := q.InsertDelivery(ctx, store.InsertDeliveryParams{
			DeliveryID: deliveryID, PublicID: out.DeliveryID, EndpointID: ep.EndpointID, EventID: eventID,
			Environment: scope.Environment, TenantID: scope.TenantID, CellID: scope.CellID, LegalEntityID: scope.LegalEntityID,
			Kind: "TEST", ExpiresAtUtc: now.Add(s.cfg.Schedule(scope.Environment).TTL), Now: now, SignWithKeyID: signWith,
		}); err != nil {
			return err
		}
		produced(ctx, out.DeliveryID)
		return q.InsertSchedule(ctx, store.InsertScheduleParams{
			DeliveryID: deliveryID, Environment: scope.Environment, TenantID: scope.TenantID, CellID: scope.CellID,
			LegalEntityID: scope.LegalEntityID, DueAtUtc: now,
		})
	})
	if err != nil {
		var rp *Replayed
		if errors.Is(err, ErrNotFound) || errors.Is(err, ErrEndpointState) || errors.Is(err, ErrNoRoll) || errors.As(err, &rp) {
			return TestEvent{}, err
		}
		return TestEvent{}, fmt.Errorf("send test event: %w", err)
	}
	return out, nil
}

func endpointState(ep store.NotifyWebhookEndpoint) domain.Endpoint {
	return domain.Endpoint{Status: domain.EndpointStatus(ep.Status), Verified: ep.VerifiedAtUtc != nil}
}

// Stats counts what one RunOnce did.
type Stats struct {
	Sent    int // attempts made and recorded
	Stale   int // attempts made whose result was refused (the lease had moved on)
	Settled int // deliveries ended without an attempt (expired or held)
	Unsent  int // leased deliveries not sent: their key may no longer sign, or the lease ran out before the send
	// Abandoned counts attempts another worker started and never finished:
	// recorded as no answer once their lease ran out, then retried (45.G3).
	Abandoned int
	// Deferred counts due deliveries put off a moment, without a lease or an
	// attempt, because their endpoint had its cap of attempts in flight (45.17).
	Deferred int
}

// RunOnce sends every due delivery once. Several dispatchers may run at the
// same time: each delivery is leased under a new fence epoch (SKIP LOCKED),
// sent outside any transaction, and its result recorded only if the fence is
// still current. worker names this dispatcher in leases.
func (s *Service) RunOnce(ctx context.Context, worker string) (Stats, error) {
	var due []store.DueScheduleRow
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var err error
		due, err = store.New(tx).DueSchedule(ctx, store.DueScheduleParams{Now: s.now().UTC(), MaxRows: int32(s.cfg.Batch)}) //nolint:gosec // G115: Validate bounds Batch to 1..1000.
		return err
	})
	if err != nil {
		return Stats{}, fmt.Errorf("due deliveries: %w", err)
	}
	var st Stats
	var errs []error
	for _, d := range due {
		if err := s.deliver(ctx, worker, d, &st); err != nil {
			errs = append(errs, fmt.Errorf("delivery %s: %w", d.DeliveryID, err))
		}
	}
	return st, errors.Join(errs...)
}

// job is a leased delivery and what is needed to send it. attemptID and
// attemptPublicID are set when the attempt's start is written (sign).
type job struct {
	scope           db.Tenant
	delivery        store.NotifyWebhookDelivery
	endpoint        store.NotifyWebhookEndpoint
	event           store.NotifyPublicEvent
	key             store.NotifyWebhookSigningKey
	attemptID       string
	attemptPublicID string
}

var errStale = errors.New("stale lease")

// errKeyChanged: the leased key was revoked, retired or expired before it
// signed. Nothing is sent; when the lease runs out the delivery is leased
// again with the endpoint's current key, or settled if it has none.
var errKeyChanged = errors.New("signing key can no longer sign")

func (s *Service) deliver(ctx context.Context, worker string, d store.DueScheduleRow, st *Stats) error {
	j, err := s.lease(ctx, worker, d, st)
	if err != nil || j == nil {
		return err
	}
	res, signedAt, started, finished, err := s.attempt(ctx, j)
	if errors.Is(err, errKeyChanged) || errors.Is(err, errStale) {
		st.Unsent++ // nothing was sent; the next lease decides
		return nil
	}
	if err != nil {
		return err // the lease runs out and another pass retries
	}
	err = s.record(ctx, j, res, signedAt, started, finished)
	switch {
	case errors.Is(err, errStale):
		st.Stale++
		return nil
	case err != nil:
		return err
	}
	st.Sent++
	return nil
}

// lease takes the delivery for this worker and commits, or settles it
// without an attempt. A nil job means there is nothing to send.
func (s *Service) lease(ctx context.Context, worker string, d store.DueScheduleRow, st *Stats) (*job, error) {
	scope := db.Tenant{Environment: d.Environment, CellID: d.CellID, LegalEntityID: d.LegalEntityID, TenantID: d.TenantID}
	now := s.now().UTC()
	var j *job
	err := db.InTenantTx(ctx, s.pool, scope, func(tx pgx.Tx) error {
		q := store.New(tx)
		full, err := s.atCap(ctx, q, d.DeliveryID, now)
		if err != nil || full {
			if full {
				st.Deferred++
			}
			return err
		}
		dl, err := q.LeaseDelivery(ctx, store.LeaseDeliveryParams{
			LeaseOwner: worker, LeaseUntilUtc: now.Add(s.cfg.LeaseFor), Now: now, DeliveryID: d.DeliveryID,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return s.realign(ctx, q, scope, d.DeliveryID, now, st)
		}
		if err != nil {
			return err
		}
		ep, err := q.GetEndpoint(ctx, dl.EndpointID)
		if err != nil {
			return err
		}
		if !now.Before(dl.ExpiresAtUtc) {
			st.Settled++
			return s.settle(ctx, q, dl, now, true)
		}
		state := endpointState(ep)
		receives := state.ReceivesEvents() || (dl.Kind == "TEST" && state.ReceivesTests())
		key, kerr := q.GetActiveSigningKey(ctx, ep.EndpointID)
		if dl.SignWithKeyID != nil {
			// A roll test is signed with its NEXT key, never a retired,
			// revoked or expired one (45.3); if that key is gone it gives up.
			if err := s.expireNext(ctx, q, ep, now); err != nil {
				return err
			}
			if key, kerr = q.GetSigningKey(ctx, *dl.SignWithKeyID); kerr != nil {
				return kerr
			}
			if !domain.CanSign(signingKey(key), true, now, s.cfg.Overlap()) {
				st.Settled++
				return s.settle(ctx, q, dl, now, true)
			}
		}
		if kerr != nil && !errors.Is(kerr, pgx.ErrNoRows) {
			return kerr
		}
		if !receives || kerr != nil {
			st.Settled++
			return s.settle(ctx, q, dl, now, false)
		}
		ev, err := q.GetPublicEvent(ctx, dl.EventID)
		if err != nil {
			return err
		}
		// If this worker dies, the delivery is due again when the lease ends.
		if err := q.RescheduleDelivery(ctx, store.RescheduleDeliveryParams{DueAtUtc: *dl.LeaseUntilUtc, DeliveryID: dl.DeliveryID}); err != nil {
			return err
		}
		j = &job{scope: scope, delivery: dl, endpoint: ep, event: ev, key: key}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("lease: %w", err)
	}
	return j, nil
}

// capWait is how long a delivery waits when its endpoint is at its cap.
const capWait = 2 * time.Second

// atCap reports whether a due delivery's endpoint already has as many
// attempts leased or in flight as it may (45.17; 04-07 §8 bounded per-endpoint
// concurrency, WH-INV-18). If so, the delivery is due again capWait later,
// without a lease, a new fence or an attempt. Otherwise the endpoint stays
// locked for leasing until this transaction ends, so two dispatchers cannot
// both take its last place. A delivery that is not due, or past its 24-hour
// limit (settled without a send), is not held back.
func (s *Service) atCap(ctx context.Context, q *store.Queries, deliveryID string, now time.Time) (bool, error) {
	dl, err := q.GetDelivery(ctx, deliveryID)
	if err != nil {
		return false, err
	}
	if !leasable(dl, now) || !now.Before(dl.ExpiresAtUtc) {
		return false, nil
	}
	if err := q.LockEndpointLeasing(ctx, dl.EndpointID); err != nil {
		return false, err
	}
	live, err := q.CountLiveLeases(ctx, store.CountLiveLeasesParams{EndpointID: dl.EndpointID, Now: &now, DeliveryID: dl.DeliveryID})
	if err != nil || live < int64(s.cfg.InFlightCap()) {
		return false, err
	}
	return true, q.RescheduleDelivery(ctx, store.RescheduleDeliveryParams{DueAtUtc: now.Add(capWait), DeliveryID: deliveryID})
}

// leasable reports whether LeaseDelivery would take dl now: due, or leased
// under a lease that ran out.
func leasable(dl store.NotifyWebhookDelivery, now time.Time) bool {
	switch domain.DeliveryStatus(dl.Status) {
	case domain.DeliveryQueued, domain.DeliveryRetryScheduled:
		return dl.NextDueAtUtc != nil && !dl.NextDueAtUtc.After(now)
	case domain.DeliveryLeased:
		return dl.LeaseUntilUtc != nil && !dl.LeaseUntilUtc.After(now)
	}
	return false
}

// settle ends a leased delivery without an attempt (expired, or held because
// the endpoint cannot receive now) and takes it off the schedule.
func (s *Service) settle(ctx context.Context, q *store.Queries, dl store.NotifyWebhookDelivery, now time.Time, expired bool) error {
	var err error
	if expired {
		_, err = q.ExpireDelivery(ctx, store.ExpireDeliveryParams{Now: now, DeliveryID: dl.DeliveryID, FenceEpoch: dl.FenceEpoch})
	} else {
		_, err = q.HoldDelivery(ctx, store.HoldDeliveryParams{Now: now, DeliveryID: dl.DeliveryID, FenceEpoch: dl.FenceEpoch})
	}
	if err != nil {
		return err
	}
	return q.FinishSchedule(ctx, store.FinishScheduleParams{Now: now, DeliveryID: dl.DeliveryID})
}

// realign fixes a schedule row whose delivery could not be leased: finished,
// held, leased or in flight with a live worker, in flight with a worker that
// stopped, or not due yet. A row locked by another worker right now is left
// alone.
func (s *Service) realign(ctx context.Context, q *store.Queries, scope db.Tenant, deliveryID string, now time.Time, st *Stats) error {
	dl, err := q.GetDelivery(ctx, deliveryID)
	if err != nil {
		return err
	}
	status := domain.DeliveryStatus(dl.Status)
	leased := status == domain.DeliveryLeased || status == domain.DeliveryInFlight
	switch {
	case status.Final() || status == domain.DeliveryHeld:
		return q.FinishSchedule(ctx, store.FinishScheduleParams{Now: now, DeliveryID: deliveryID})
	case leased && dl.LeaseUntilUtc != nil && dl.LeaseUntilUtc.After(now):
		return q.RescheduleDelivery(ctx, store.RescheduleDeliveryParams{DueAtUtc: *dl.LeaseUntilUtc, DeliveryID: deliveryID})
	case status == domain.DeliveryInFlight:
		return s.abandon(ctx, q, scope, dl, now, st)
	case dl.NextDueAtUtc != nil && dl.NextDueAtUtc.After(now):
		return q.RescheduleDelivery(ctx, store.RescheduleDeliveryParams{DueAtUtc: *dl.NextDueAtUtc, DeliveryID: deliveryID})
	}
	return nil
}

// abandon ends an IN_FLIGHT delivery whose lease ran out before its worker
// wrote the outcome (it stopped, or is still waiting past the lease): the
// started attempt is recorded as no answer, transport ABANDONED, because
// whether the endpoint got it is unknown (04-07 §9). It counts like any
// unanswered attempt and the delivery retries on its schedule. If the worker
// still answers later, its result is refused as stale.
func (s *Service) abandon(ctx context.Context, q *store.Queries, scope db.Tenant, dl store.NotifyWebhookDelivery, now time.Time, st *Stats) error {
	start, err := q.GetOpenAttemptStart(ctx, store.GetOpenAttemptStartParams{DeliveryID: dl.DeliveryID, FenceEpoch: dl.FenceEpoch})
	if err != nil {
		return fmt.Errorf("open attempt of in-flight delivery: %w", err)
	}
	if int(start.AttemptNumber) != int(dl.Attempts)+1 {
		return fmt.Errorf("open attempt %d of in-flight delivery with %d attempts", start.AttemptNumber, dl.Attempts)
	}
	finished := *dl.LeaseUntilUtc // the worker had until then to answer
	if finished.Before(start.SignedAtUtc) {
		finished = start.SignedAtUtc
	}
	err = s.writeOutcome(ctx, q, scope, dl, outcome{
		attemptID: start.AttemptID, publicID: start.PublicID, keyID: start.SigningKeyID,
		signedAt: start.SignedAtUtc, started: start.SignedAtUtc, finished: finished,
		res: Result{Transport: domain.TransportAbandoned},
	}, now)
	if errors.Is(err, errStale) {
		return nil // another dispatcher recorded it first
	}
	if err != nil {
		return err
	}
	st.Abandoned++
	return nil
}

// deliveryHeaders are the headers of one delivery attempt (04-07 §5, §6.1): the body's
// media type, the signature over this attempt's timestamp, and the IDs it binds.
func deliveryHeaders(ts int64, keyID, sig, eventID, deliveryID, endpointID string) http.Header {
	h := http.Header{}
	h.Set("Content-Type", domain.ContentType)
	h.Set("User-Agent", "ZoikoPay-Webhooks/1")
	h.Set(domain.HeaderSignature, domain.SignatureHeader(ts, keyID, sig))
	h.Set(domain.HeaderEventID, eventID)
	h.Set(domain.HeaderDeliveryID, deliveryID)
	h.Set(domain.HeaderEndpointID, endpointID)
	return h
}

// attempt signs with a fresh timestamp and sends, outside any transaction.
func (s *Service) attempt(ctx context.Context, j *job) (res Result, signedAt, started, finished time.Time, err error) {
	url, err := s.sealer.Open(j.endpoint.UrlCiphertext, j.endpoint.UrlKekID, Binding{
		Purpose: purposeURL, TenantID: j.scope.TenantID, EndpointID: j.endpoint.PublicID,
	})
	if err != nil {
		return Result{}, signedAt, started, finished, fmt.Errorf("open endpoint URL: %w", err)
	}
	h, signedAt, err := s.sign(ctx, j)
	if err != nil {
		return Result{}, signedAt, started, finished, err
	}

	started = s.now().UTC()
	res = s.sender.Send(ctx, s.cfg.Policy(j.scope.Environment), Request{URL: string(url), Header: h, Body: j.event.Payload})
	finished = s.now().UTC()
	if finished.Before(started) {
		finished = started
	}
	return res, signedAt, started, finished, nil
}

// sign makes this attempt's signature in a short transaction that holds the
// leased key's row FOR SHARE (04-07 WH-INV-13). A revoke, roll or expiry since
// the lease is seen here and nothing is signed (errKeyChanged); a revoke or
// roll that starts now waits until the signature is made. In the same
// transaction the attempt's start is written and the delivery goes IN_FLIGHT
// (04-07 §9, 45.G3), so a worker that stops during the send leaves a record;
// a lease that ran out or moved on sends nothing (errStale). The send itself
// stays outside any transaction.
func (s *Service) sign(ctx context.Context, j *job) (h http.Header, signedAt time.Time, err error) {
	epID := j.endpoint.PublicID
	err = db.InTenantTx(ctx, s.pool, j.scope, func(tx pgx.Tx) error {
		q := store.New(tx)
		key, err := q.LockSigningKey(ctx, j.key.KeyID)
		if err != nil {
			return fmt.Errorf("lock signing key: %w", err)
		}
		signedAt = s.now().UTC()
		if !domain.CanSign(signingKey(key), j.delivery.SignWithKeyID != nil, signedAt, s.cfg.Overlap()) {
			return errKeyChanged
		}
		secret, err := s.sealer.Open(key.SecretCiphertext, key.KekID, Binding{
			Purpose: purposeSecret, TenantID: j.scope.TenantID, EndpointID: epID, KeyID: key.PublicID,
		})
		if err != nil {
			return fmt.Errorf("open signing secret: %w", err)
		}
		defer clear(secret)
		ts := signedAt.Unix()
		sig, err := domain.Sign(secret, domain.NewMessage(ts, epID, j.event.PublicID, j.delivery.PublicID, j.event.Payload))
		if err != nil {
			return fmt.Errorf("sign: %w", err)
		}
		h = deliveryHeaders(ts, key.PublicID, sig, j.event.PublicID, j.delivery.PublicID, epID)
		return s.start(ctx, q, j, signedAt)
	})
	return h, signedAt, err
}

// start writes the attempt's start and moves the delivery to IN_FLIGHT, only
// while this worker's lease is current and has not run out.
func (s *Service) start(ctx context.Context, q *store.Queries, j *job, signedAt time.Time) error {
	dl, err := q.LockLeasedDelivery(ctx, store.LockLeasedDeliveryParams{
		DeliveryID: j.delivery.DeliveryID, FenceEpoch: j.delivery.FenceEpoch, Now: &signedAt,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return errStale
	}
	if err != nil {
		return fmt.Errorf("lock leased delivery: %w", err)
	}
	j.attemptID, j.attemptPublicID = s.ids.NewInternal(), s.ids.NewPublic(ids.DeliveryAttempt)
	if err := q.InsertAttemptStart(ctx, store.InsertAttemptStartParams{
		AttemptID: j.attemptID, PublicID: j.attemptPublicID, DeliveryID: dl.DeliveryID, TenantID: j.scope.TenantID,
		AttemptNumber: dl.Attempts + 1, FenceEpoch: dl.FenceEpoch, SigningKeyID: j.key.KeyID, SignedAtUtc: signedAt,
	}); err != nil {
		return fmt.Errorf("write attempt start: %w", err)
	}
	n, err := q.MarkDeliveryInFlight(ctx, store.MarkDeliveryInFlightParams{Now: signedAt, DeliveryID: dl.DeliveryID, FenceEpoch: dl.FenceEpoch})
	if err != nil {
		return fmt.Errorf("mark in flight: %w", err)
	}
	if n != 1 {
		return errStale
	}
	return nil
}

// signingKey is the domain view of a key row.
func signingKey(k store.NotifyWebhookSigningKey) domain.Key {
	return domain.Key{ID: k.KeyID, State: domain.KeyState(k.State), CreatedAt: k.CreatedAtUtc}
}

var transportNames = map[domain.Transport]string{
	domain.TransportTimeout: "TIMEOUT", domain.TransportConnect: "CONNECT",
	domain.TransportTLS: "TLS", domain.TransportUnsafe: "UNSAFE", domain.TransportAbandoned: "ABANDONED",
}

// record stores the attempt and what follows it, only under the current
// fence: a stale worker gets errStale and changes nothing.
func (s *Service) record(ctx context.Context, j *job, res Result, signedAt, started, finished time.Time) error {
	return db.InTenantTx(ctx, s.pool, j.scope, func(tx pgx.Tx) error {
		return s.writeOutcome(ctx, store.New(tx), j.scope, j.delivery, outcome{
			attemptID: j.attemptID, publicID: j.attemptPublicID, keyID: j.key.KeyID,
			signedAt: signedAt, started: started, finished: finished, res: res,
		}, finished)
	})
}

// outcome is one started attempt's result, ready to record.
type outcome struct {
	attemptID, publicID, keyID  string
	signedAt, started, finished time.Time
	res                         Result
}

// writeOutcome ends the IN_FLIGHT delivery dl with the attempt's outcome at
// time at, under dl's fence (errStale if it moved on), writes the attempt
// with its start's IDs, and schedules what follows.
func (s *Service) writeOutcome(ctx context.Context, q *store.Queries, scope db.Tenant, dl store.NotifyWebhookDelivery, o outcome, at time.Time) error {
	class := o.res.Class()
	attempt := int(dl.Attempts) + 1
	next := s.cfg.Schedule(scope.Environment).After(class, attempt, dl.CreatedAtUtc, at, o.res.RetryAfter, s.rnd)
	p := store.RecordDeliveryOutcomeParams{
		Status: string(next.Status), LastClass: string(class), Now: at, DeliveryID: dl.DeliveryID, FenceEpoch: dl.FenceEpoch,
	}
	if next.Status == domain.DeliveryRetryScheduled {
		p.NextDueAtUtc = &next.DueAt
	}
	if next.Status.Final() {
		p.CompletedAtUtc = &at
	}
	n, err := q.RecordDeliveryOutcome(ctx, p)
	if err != nil {
		return err
	}
	if n == 0 {
		return errStale
	}
	a := store.InsertAttemptParams{
		AttemptID: o.attemptID, PublicID: o.publicID, DeliveryID: dl.DeliveryID,
		TenantID: scope.TenantID, AttemptNumber: int32(attempt), FenceEpoch: dl.FenceEpoch, //nolint:gosec // G115: attempts are at most 20.
		SigningKeyID: &o.keyID, SignedAtUtc: &o.signedAt, StartedAtUtc: o.started, FinishedAtUtc: o.finished,
		OutcomeClass: string(class),
	}
	if o.res.Transport != 0 {
		name := transportNames[o.res.Transport]
		a.TransportError = &name
	} else {
		status := int32(o.res.Status) //nolint:gosec // G115: an HTTP status code.
		a.HttpStatus, a.ResponseSha256 = &status, &o.res.ResponseSHA256
	}
	if o.res.ConnectedIP.IsValid() {
		ip := o.res.ConnectedIP.String()
		a.ConnectedIp = &ip
	}
	if err := q.InsertAttempt(ctx, a); err != nil {
		return err
	}
	if next.Status.Final() {
		if err := q.FinishSchedule(ctx, store.FinishScheduleParams{Now: at, DeliveryID: dl.DeliveryID}); err != nil {
			return err
		}
	} else if err := q.RescheduleDelivery(ctx, store.RescheduleDeliveryParams{DueAtUtc: next.DueAt, DeliveryID: dl.DeliveryID}); err != nil {
		return err
	}
	if err := s.noteOutcome(ctx, q, dl, class, at); err != nil {
		return err
	}
	if class == domain.OutcomeAcknowledged && dl.Kind == "TEST" {
		if err := s.verify(ctx, q, dl.EndpointID, at); err != nil {
			return err
		}
		if dl.SignWithKeyID != nil {
			return s.confirmRoll(ctx, q, dl, at)
		}
	}
	return nil
}

// confirmRoll switches to the NEXT key a roll test was signed with, once
// the merchant's server acknowledged it (45.3). A key that is no longer NEXT
// (switched already, canceled or expired) changes nothing.
func (s *Service) confirmRoll(ctx context.Context, q *store.Queries, dl store.NotifyWebhookDelivery, at time.Time) error {
	k, err := q.GetSigningKey(ctx, *dl.SignWithKeyID)
	if err != nil || domain.KeyState(k.State) != domain.KeyNext {
		return err
	}
	return s.activateNext(ctx, q, dl.EndpointID, true, at)
}

// verify marks the endpoint verified after an acknowledged test (D7). An
// endpoint disabled, revoked or changed in the meantime is left as it is.
func (s *Service) verify(ctx context.Context, q *store.Queries, endpointID string, at time.Time) error {
	ep, err := q.GetEndpoint(ctx, endpointID)
	if err != nil {
		return err
	}
	cur := endpointState(ep)
	if cur.Status == domain.EndpointActive && cur.Verified {
		return nil
	}
	next, err := cur.Apply(domain.Verified)
	if err != nil {
		return nil //nolint:nilerr // the endpoint moved on (disabled or revoked); the test result stands alone.
	}
	n, err := q.SetEndpointStatus(ctx, store.SetEndpointStatusParams{
		Status: string(next.Status), VerifiedAtUtc: &at, Now: at, EndpointID: endpointID, ExpectedVersion: ep.RowVersion,
	})
	if err != nil || n == 0 {
		return err
	}
	// Verified again (after a URL change or a suspension): a fresh start for
	// the failure run, and held deliveries are queued again (45.16).
	if err := q.ResetEndpointFailures(ctx, endpointID); err != nil {
		return err
	}
	return s.requeueHeld(ctx, q, endpointID, at)
}
