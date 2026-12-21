package app

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/notify/store"
	"github.com/zoiko/zoikopay/internal/platform/ids"
)

// Secret roll errors (45.3).
var (
	ErrRollPending  = domain.ErrRollPending
	ErrNoRoll       = domain.ErrNoRoll
	ErrNotConfirmed = domain.ErrNotConfirmed
	// ErrKeyNotFound: no such key on this endpoint.
	ErrKeyNotFound = errors.New("signing key not found")
	// ErrKeyState: the key cannot do that in its state.
	ErrKeyState = errors.New("signing key cannot change in its current state")
)

// KeyView is what a merchant may see of a signing key: never the secret.
type KeyView struct {
	KeyID       string // kid_
	State       string
	CreatedAt   time.Time
	ActivatedAt *time.Time
	RetiredAt   *time.Time
	RevokedAt   *time.Time
	// ExpiresAt is when a NEXT key is revoked if not confirmed.
	ExpiresAt *time.Time
}

// NewSecret is returned once when a key is created by a roll (45.12). Secret
// must never be logged.
type NewSecret struct {
	EndpointID string // we_
	KeyID      string // kid_
	State      string // NEXT (planned roll) or ACTIVE (emergency roll)
	Secret     string
}

func (n NewSecret) String() string { return "key " + n.KeyID + " (secret redacted)" }

// ListKeys returns the endpoint's signing keys, oldest first.
func (s *Service) ListKeys(ctx context.Context, ref EndpointRef) ([]KeyView, error) {
	now := s.now().UTC()
	var out []KeyView
	err := s.inEndpoint(ctx, ref, func(q *store.Queries, ep store.NotifyWebhookEndpoint) error {
		if err := s.expireNext(ctx, q, ep, now); err != nil {
			return err
		}
		rows, err := q.ListSigningKeys(ctx, ep.EndpointID)
		for _, r := range rows {
			out = append(out, s.keyView(r))
		}
		return err
	})
	return out, err
}

func (s *Service) keyView(k store.NotifyWebhookSigningKey) KeyView {
	v := KeyView{
		KeyID: k.PublicID, State: k.State, CreatedAt: k.CreatedAtUtc,
		ActivatedAt: k.ActivatedAtUtc, RetiredAt: k.RetiredAtUtc, RevokedAt: k.RevokedAtUtc,
	}
	if k.State == string(domain.KeyNext) {
		exp := k.CreatedAtUtc.Add(s.cfg.Overlap())
		v.ExpiresAt = &exp
	}
	return v
}

// StartRoll begins a planned two-phase roll (45.3): a NEXT key is created and
// its secret returned once. The ACTIVE key keeps signing events until a test
// event signed with NEXT is acknowledged (SendRollTest). Needs step-up.
func (s *Service) StartRoll(ctx context.Context, ref EndpointRef) (NewSecret, error) {
	if err := domain.CheckStepUp(ref.Scope.Environment); err != nil {
		return NewSecret{}, err
	}
	return s.addKey(ctx, ref, func(keys []domain.Key, id string, now time.Time) ([]domain.Key, error) {
		return domain.StartRoll(keys, id, now)
	})
}

// EmergencyRoll replaces the secret at once (45.3): a new ACTIVE key, the old
// ACTIVE and any NEXT key revoked. Deliveries may fail until the merchant's
// server has the new secret. Needs step-up and a reason, which the caller
// records in the audit log.
func (s *Service) EmergencyRoll(ctx context.Context, ref EndpointRef, reason string) (NewSecret, error) {
	if err := domain.CheckStepUp(ref.Scope.Environment); err != nil {
		return NewSecret{}, err
	}
	r, err := checkDescription(reason)
	if err != nil || r == nil {
		return NewSecret{}, fmt.Errorf("%w: an emergency roll needs a reason of at most %d characters", ErrInvalidInput, MaxDescription)
	}
	return s.addKey(ctx, ref, func(keys []domain.Key, id string, now time.Time) ([]domain.Key, error) {
		return domain.EmergencyRoll(keys, id, now)
	})
}

// addKey applies a roll that adds one key, revoking first so that at most
// one ACTIVE and one NEXT key exist at every moment.
func (s *Service) addKey(ctx context.Context, ref EndpointRef, roll func([]domain.Key, string, time.Time) ([]domain.Key, error)) (NewSecret, error) {
	now := s.now().UTC()
	secret, err := newSecret()
	if err != nil {
		return NewSecret{}, err
	}
	out := NewSecret{EndpointID: ref.EndpointID, KeyID: s.ids.NewPublic(ids.SigningKey), Secret: secret}
	keyID := s.ids.NewInternal()
	err = s.inEndpoint(ctx, ref, func(q *store.Queries, ep store.NotifyWebhookEndpoint) error {
		if domain.EndpointStatus(ep.Status) == domain.EndpointRevoked {
			return fmt.Errorf("%w: endpoint is deleted", ErrEndpointState)
		}
		if err := s.expireNext(ctx, q, ep, now); err != nil {
			return err
		}
		keys, rows, err := loadKeys(ctx, q, ep.EndpointID)
		if err != nil {
			return err
		}
		next, err := roll(keys, keyID, now)
		if err != nil {
			return err
		}
		if err := applyKeys(ctx, q, rows, next[:len(keys)], now); err != nil {
			return err
		}
		added := next[len(keys)]
		sealed, err := s.sealer.Seal([]byte(secret), Binding{
			Purpose: purposeSecret, TenantID: ep.TenantID, EndpointID: ep.PublicID, KeyID: out.KeyID,
		})
		if err != nil {
			return err
		}
		p := store.InsertSigningKeyParams{
			KeyID: keyID, PublicID: out.KeyID, EndpointID: ep.EndpointID, TenantID: ep.TenantID,
			SecretCiphertext: sealed, KekID: s.sealer.KEKID(), State: string(added.State), Now: now,
		}
		if added.State == domain.KeyActive {
			p.ActivatedAtUtc = &now
		}
		out.State = string(added.State)
		produced(ctx, out.KeyID)
		return q.InsertSigningKey(ctx, p)
	})
	if err != nil {
		return NewSecret{}, keyError(err)
	}
	return out, nil
}

// SendRollTest queues a test event signed with the NEXT key. When the
// merchant's server acknowledges it, NEXT becomes ACTIVE and the old key is
// retired (45.3).
func (s *Service) SendRollTest(ctx context.Context, ref EndpointRef) (TestEvent, error) {
	return s.queueTest(ctx, ref.Scope, ref.MerchantID, ref.EndpointID, true, "")
}

// SendRollTestFor is SendRollTest for the NEXT key keyID only: ErrNoRoll if
// keyID is not the endpoint's NEXT key.
func (s *Service) SendRollTestFor(ctx context.Context, ref EndpointRef, keyID string) (TestEvent, error) {
	if _, err := ids.Parse(ids.SigningKey, keyID); err != nil {
		return TestEvent{}, fmt.Errorf("%w: key: %w", ErrInvalidInput, err)
	}
	return s.queueTest(ctx, ref.Scope, ref.MerchantID, ref.EndpointID, true, keyID)
}

// ActivateKey switches to the NEXT key now, if a test signed with it was
// acknowledged. Acknowledgement already switches, so for a key that is
// ACTIVE this returns it unchanged.
func (s *Service) ActivateKey(ctx context.Context, ref EndpointRef, keyID string) (KeyView, error) {
	now := s.now().UTC()
	var out KeyView
	err := s.inKey(ctx, ref, keyID, func(q *store.Queries, ep store.NotifyWebhookEndpoint, k store.NotifyWebhookSigningKey) error {
		switch domain.KeyState(k.State) {
		case domain.KeyActive:
			out = s.keyView(k)
			produced(ctx, k.PublicID)
			return nil
		case domain.KeyNext:
		default:
			return fmt.Errorf("%w: key is %s", ErrKeyState, k.State)
		}
		confirmed, err := q.RollConfirmed(ctx, &k.KeyID)
		if err != nil {
			return err
		}
		if err := s.activateNext(ctx, q, ep.EndpointID, confirmed, now); err != nil {
			return err
		}
		k, err = q.GetSigningKey(ctx, k.KeyID)
		out = s.keyView(k)
		produced(ctx, k.PublicID)
		return err
	})
	return out, keyError(err)
}

// RevokeKey revokes a NEXT key (the roll is canceled) or a RETIRED one. The
// ACTIVE key is replaced only by an emergency roll, so the endpoint always
// has a signing key.
func (s *Service) RevokeKey(ctx context.Context, ref EndpointRef, keyID string) (KeyView, error) {
	now := s.now().UTC()
	var out KeyView
	err := s.inKey(ctx, ref, keyID, func(q *store.Queries, _ store.NotifyWebhookEndpoint, k store.NotifyWebhookSigningKey) error {
		switch domain.KeyState(k.State) {
		case domain.KeyNext, domain.KeyRetired:
		case domain.KeyActive:
			return fmt.Errorf("%w: the active key is replaced by an emergency roll", ErrKeyState)
		default:
			return fmt.Errorf("%w: key is %s", ErrKeyState, k.State)
		}
		n, err := q.SetSigningKeyState(ctx, store.SetSigningKeyStateParams{
			ToState: string(domain.KeyRevoked), Now: now, KeyID: k.KeyID, FromState: k.State,
		})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrConflict
		}
		k, err = q.GetSigningKey(ctx, k.KeyID)
		out = s.keyView(k)
		produced(ctx, k.PublicID)
		return err
	})
	return out, keyError(err)
}

// activateNext retires the ACTIVE key and activates NEXT, if confirmed.
func (s *Service) activateNext(ctx context.Context, q *store.Queries, endpointID string, confirmed bool, now time.Time) error {
	keys, rows, err := loadKeys(ctx, q, endpointID)
	if err != nil {
		return err
	}
	next, err := domain.ActivateNext(keys, confirmed)
	if err != nil {
		return err
	}
	return applyKeys(ctx, q, rows, next, now)
}

// expireNext revokes a NEXT key older than the overlap limit (45.3). It runs
// whenever an endpoint's keys are used, so an expired NEXT never signs.
func (s *Service) expireNext(ctx context.Context, q *store.Queries, ep store.NotifyWebhookEndpoint, now time.Time) error {
	keys, rows, err := loadKeys(ctx, q, ep.EndpointID)
	if err != nil {
		return err
	}
	next, changed, err := domain.ExpireNext(keys, now, s.cfg.Overlap())
	if err != nil || !changed {
		return err
	}
	return applyKeys(ctx, q, rows, next, now)
}

func loadKeys(ctx context.Context, q *store.Queries, endpointID string) ([]domain.Key, []store.NotifyWebhookSigningKey, error) {
	rows, err := q.ListSigningKeys(ctx, endpointID)
	if err != nil {
		return nil, nil, err
	}
	keys := make([]domain.Key, len(rows))
	for i, r := range rows {
		keys[i] = domain.Key{ID: r.KeyID, State: domain.KeyState(r.State), CreatedAt: r.CreatedAtUtc}
	}
	return keys, rows, nil
}

// applyKeys writes the key states that changed: first every key leaving
// ACTIVE or NEXT, then every key entering them, so the one-ACTIVE and
// one-NEXT indexes hold at each statement.
func applyKeys(ctx context.Context, q *store.Queries, rows []store.NotifyWebhookSigningKey, keys []domain.Key, now time.Time) error {
	entering := func(st domain.KeyState) bool { return st == domain.KeyActive || st == domain.KeyNext }
	for _, pass := range []bool{false, true} {
		for i, k := range keys {
			if string(k.State) == rows[i].State || entering(k.State) != pass {
				continue
			}
			n, err := q.SetSigningKeyState(ctx, store.SetSigningKeyStateParams{
				ToState: string(k.State), Now: now, KeyID: rows[i].KeyID, FromState: rows[i].State,
			})
			if err != nil {
				return err
			}
			if n == 0 {
				return ErrConflict
			}
		}
	}
	return nil
}

// inKey runs fn with one key of the merchant's endpoint.
func (s *Service) inKey(ctx context.Context, ref EndpointRef, keyID string,
	fn func(*store.Queries, store.NotifyWebhookEndpoint, store.NotifyWebhookSigningKey) error) error {
	if _, err := ids.Parse(ids.SigningKey, keyID); err != nil {
		return fmt.Errorf("%w: key: %w", ErrInvalidInput, err)
	}
	now := s.now().UTC()
	return s.inEndpoint(ctx, ref, func(q *store.Queries, ep store.NotifyWebhookEndpoint) error {
		if domain.EndpointStatus(ep.Status) == domain.EndpointRevoked {
			return fmt.Errorf("%w: endpoint is deleted", ErrEndpointState)
		}
		if err := s.expireNext(ctx, q, ep, now); err != nil {
			return err
		}
		k, err := q.GetSigningKeyByPublicID(ctx, store.GetSigningKeyByPublicIDParams{PublicID: keyID, EndpointID: ep.EndpointID})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrKeyNotFound
		}
		if err != nil {
			return err
		}
		return fn(q, ep, k)
	})
}

// keyError keeps the use-case errors recognizable.
func keyError(err error) error {
	for _, known := range []error{ErrRollPending, ErrNoRoll, ErrNotConfirmed, ErrKeyNotFound, ErrKeyState} {
		if errors.Is(err, known) {
			return known
		}
	}
	return err
}

// newSecret returns a 256-bit random signing secret, whsec_ and base64url.
func newSecret() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("create secret: %w", err)
	}
	defer clear(raw)
	return "whsec_" + base64.RawURLEncoding.EncodeToString(raw), nil
}

// payloadDigest is the hex SHA-256 the public_events table checks.
func payloadDigest(body []byte) string {
	d := sha256.Sum256(body)
	return hex.EncodeToString(d[:])
}
