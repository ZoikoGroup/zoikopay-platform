package domain

import (
	"errors"
	"fmt"
	"time"
)

// KeyState is the state of one endpoint signing key (04-07 §6.1, §8; OPEN_QUESTIONS Q45 45.3).
type KeyState string

// Key states.
const (
	// KeyNext: created by a planned roll and shown once; not used to sign
	// events until the merchant's server confirms it (a test event signed
	// with it is acknowledged). This is 04-07's ROTATING_KEY.
	KeyNext KeyState = "NEXT"
	// KeyActive: signs every delivery. At most one per endpoint.
	KeyActive KeyState = "ACTIVE"
	// KeyRetired: replaced by a planned roll. Never signs again.
	KeyRetired KeyState = "RETIRED"
	// KeyRevoked: unusable (emergency roll, expired NEXT, deleted endpoint).
	KeyRevoked KeyState = "REVOKED"
)

// Key is one signing key of an endpoint. The secret itself never enters the domain.
type Key struct {
	ID        string
	State     KeyState
	CreatedAt time.Time
}

// Key errors.
var (
	ErrKeyring      = errors.New("invalid signing keys")
	ErrRollPending  = errors.New("a secret roll is already in progress")
	ErrNoRoll       = errors.New("no secret roll is in progress")
	ErrNotConfirmed = errors.New("the new secret has not been confirmed by a test delivery")
)

// NewKeyring is the key set of a new endpoint: one ACTIVE key.
func NewKeyring(id string, now time.Time) []Key {
	return []Key{{ID: id, State: KeyActive, CreatedAt: now}}
}

// CheckKeyring enforces at most one ACTIVE and at most one NEXT key, and that
// a NEXT key exists only beside an ACTIVE one.
func CheckKeyring(keys []Key) error {
	active, next := 0, 0
	seen := map[string]bool{}
	for _, k := range keys {
		if k.ID == "" || seen[k.ID] {
			return fmt.Errorf("%w: missing or duplicate key id", ErrKeyring)
		}
		seen[k.ID] = true
		switch k.State {
		case KeyActive:
			active++
		case KeyNext:
			next++
		case KeyRetired, KeyRevoked:
		default:
			return fmt.Errorf("%w: unknown state %q", ErrKeyring, k.State)
		}
	}
	if active > 1 || next > 1 || (next == 1 && active == 0) {
		return fmt.Errorf("%w: %d active, %d next", ErrKeyring, active, next)
	}
	return nil
}

// SigningKey returns the key that signs deliveries: the ACTIVE one.
func SigningKey(keys []Key) (Key, bool) { return find(keys, KeyActive) }

// CanSign reports whether k may sign a new delivery at now (04-07 WH-INV-13).
// The ACTIVE key signs every delivery. A roll test (45.3) is signed with its
// own key while that key is NEXT and younger than the overlap limit, or once
// it is ACTIVE. A retired, revoked or expired key never signs.
func CanSign(k Key, rollTest bool, now time.Time, overlap time.Duration) bool {
	switch k.State {
	case KeyActive:
		return true
	case KeyNext:
		return rollTest && now.Sub(k.CreatedAt) < overlap
	default:
		return false
	}
}

// NextKey returns the key of a roll in progress.
func NextKey(keys []Key) (Key, bool) { return find(keys, KeyNext) }

func find(keys []Key, s KeyState) (Key, bool) {
	for _, k := range keys {
		if k.State == s {
			return k, true
		}
	}
	return Key{}, false
}

// StartRoll begins a planned, two-phase roll: a NEXT key is added and the
// ACTIVE key keeps signing until ActivateNext.
func StartRoll(keys []Key, id string, now time.Time) ([]Key, error) {
	if err := CheckKeyring(keys); err != nil {
		return nil, err
	}
	if _, ok := SigningKey(keys); !ok {
		return nil, fmt.Errorf("%w: no active key", ErrKeyring)
	}
	if _, ok := NextKey(keys); ok {
		return nil, ErrRollPending
	}
	return append(clone(keys), Key{ID: id, State: KeyNext, CreatedAt: now}), nil
}

// ActivateNext finishes a planned roll once a test event signed with the NEXT
// key was acknowledged (confirmed): NEXT becomes ACTIVE, the old key RETIRED.
func ActivateNext(keys []Key, confirmed bool) ([]Key, error) {
	if err := CheckKeyring(keys); err != nil {
		return nil, err
	}
	if _, ok := NextKey(keys); !ok {
		return nil, ErrNoRoll
	}
	if !confirmed {
		return nil, ErrNotConfirmed
	}
	out := clone(keys)
	for i := range out {
		switch out[i].State {
		case KeyActive:
			out[i].State = KeyRetired
		case KeyNext:
			out[i].State = KeyActive
		}
	}
	return out, nil
}

// EmergencyRoll replaces the secret at once: the new key is ACTIVE and the
// old ACTIVE key and any NEXT key are REVOKED. Deliveries may fail until the
// merchant's server has the new secret.
func EmergencyRoll(keys []Key, id string, now time.Time) ([]Key, error) {
	if err := CheckKeyring(keys); err != nil {
		return nil, err
	}
	out := revoke(keys, KeyActive, KeyNext)
	return append(out, Key{ID: id, State: KeyActive, CreatedAt: now}), nil
}

// ExpireNext revokes a NEXT key older than the overlap limit (04-07 DEC-06; configuration).
func ExpireNext(keys []Key, now time.Time, overlap time.Duration) ([]Key, bool, error) {
	if overlap <= 0 {
		return nil, false, fmt.Errorf("%w: the overlap limit must be positive", ErrKeyring)
	}
	n, ok := NextKey(keys)
	if !ok || now.Sub(n.CreatedAt) < overlap {
		return clone(keys), false, nil
	}
	return revoke(keys, KeyNext), true, nil
}

// RevokeAll makes every key unusable (the endpoint was deleted).
func RevokeAll(keys []Key) []Key { return revoke(keys, KeyActive, KeyNext, KeyRetired) }

func revoke(keys []Key, states ...KeyState) []Key {
	out := clone(keys)
	for i := range out {
		for _, s := range states {
			if out[i].State == s {
				out[i].State = KeyRevoked
			}
		}
	}
	return out
}

func clone(keys []Key) []Key { return append([]Key(nil), keys...) }
