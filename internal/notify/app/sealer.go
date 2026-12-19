package app

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
)

// Sealer encrypts webhook signing secrets and endpoint URLs at rest
// (OPEN_QUESTIONS Q45 45.12): AES-256-GCM under a key-encryption key (KEK)
// read from a key file. Every ciphertext is bound to what it protects
// (purpose, tenant, endpoint, key), so a sealed value copied to another row
// does not open.
type Sealer struct {
	kekID string
	aead  cipher.AEAD
}

// ErrSealed is returned when a sealed value cannot be opened: wrong KEK,
// wrong binding or tampered bytes. It never says which.
var ErrSealed = errors.New("sealed value cannot be opened")

// ErrKEK is returned for an unusable key-encryption key or key file.
var ErrKEK = errors.New("invalid key-encryption key")

var kekIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

const kekLen = 32 // AES-256

// NewSealer returns a sealer for a 32-byte KEK named kekID. The KEK is
// copied; the caller may clear its own copy.
func NewSealer(kekID string, kek []byte) (*Sealer, error) {
	if !kekIDPattern.MatchString(kekID) {
		return nil, fmt.Errorf("%w: KEK ID must match %s", ErrKEK, kekIDPattern)
	}
	if len(kek) != kekLen {
		return nil, fmt.Errorf("%w: want %d bytes", ErrKEK, kekLen)
	}
	block, err := aes.NewCipher(append([]byte(nil), kek...))
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrKEK, err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrKEK, err)
	}
	return &Sealer{kekID: kekID, aead: aead}, nil
}

// LoadSealer reads a key file holding the base64 encoding of 32 random bytes
// (one line; git-ignored locally). The file's contents are never logged or
// returned in an error.
func LoadSealer(kekID, path string) (*Sealer, error) {
	raw, err := os.ReadFile(path) //nolint:gosec // G304: the path is operator configuration, not request input.
	if err != nil {
		return nil, fmt.Errorf("%w: read key file: %w", ErrKEK, err)
	}
	defer clear(raw)
	kek, err := decodeKEK(strings.TrimSpace(string(raw)))
	if err != nil {
		return nil, err
	}
	defer clear(kek)
	return NewSealer(kekID, kek)
}

func decodeKEK(s string) ([]byte, error) {
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if b, err := enc.DecodeString(s); err == nil && len(b) == kekLen {
			return b, nil
		}
	}
	return nil, fmt.Errorf("%w: key file must hold base64 of %d bytes", ErrKEK, kekLen)
}

// KEKID names the key-encryption key new values are sealed under.
func (s *Sealer) KEKID() string { return s.kekID }

// Binding is what a sealed value belongs to; it is authenticated, not stored.
type Binding struct {
	Purpose    string // "url" or "secret"
	TenantID   string
	EndpointID string // public we_ ID
	KeyID      string // public kid_ ID; empty for a URL
}

// Sealing purposes.
const (
	purposeURL    = "url"
	purposeSecret = "secret"
)

func (b Binding) aad() []byte {
	return []byte("zoikopay.notify.v1\x00" + b.Purpose + "\x00" + b.TenantID + "\x00" + b.EndpointID + "\x00" + b.KeyID)
}

// Seal returns nonce || ciphertext || tag.
func (s *Sealer) Seal(plain []byte, b Binding) ([]byte, error) {
	nonce := make([]byte, s.aead.NonceSize(), s.aead.NonceSize()+len(plain)+s.aead.Overhead())
	if _, err := rand.Read(nonce); err != nil {
		return nil, fmt.Errorf("seal: %w", err)
	}
	return s.aead.Seal(nonce, nonce, plain, b.aad()), nil
}

// Open reverses Seal for a value sealed under kekID with binding b.
func (s *Sealer) Open(sealed []byte, kekID string, b Binding) ([]byte, error) {
	n := s.aead.NonceSize()
	if kekID != s.kekID || len(sealed) < n+s.aead.Overhead() {
		return nil, ErrSealed
	}
	plain, err := s.aead.Open(nil, sealed[:n], sealed[n:], b.aad())
	if err != nil {
		return nil, ErrSealed
	}
	return plain, nil
}
