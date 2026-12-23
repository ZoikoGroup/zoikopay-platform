package domain

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"sync"
)

// EnvelopeCiphertext holds an AES-256-GCM envelope-encrypted payload bound via AAD.
type EnvelopeCiphertext struct {
	KEKID        string
	WrappedDEK   []byte
	DEKNonce     []byte
	Ciphertext   []byte
	PayloadNonce []byte
	AADDigest    string
}

// KeyManager provides active + historical AES-256 KEKs and HMAC blind-index keying with rotation.
type KeyManager struct {
	mu       sync.RWMutex
	activeID string
	keks     map[string][]byte
	hmacKey  []byte
}

// NewKeyManager constructs a KeyManager with initial 32-byte KEK and 32-byte blind-index HMAC key.
func NewKeyManager(activeID string, kek32, hmac32 []byte) (*KeyManager, error) {
	if activeID == "" || len(kek32) != 32 || len(hmac32) != 32 {
		return nil, fmt.Errorf("%w: active key ID and 32-byte KEK + HMAC keys required", ErrInvalidInput)
	}
	kCopy := append([]byte(nil), kek32...)
	hCopy := append([]byte(nil), hmac32...)
	return &KeyManager{
		activeID: activeID,
		keks:     map[string][]byte{activeID: kCopy},
		hmacKey:  hCopy,
	}, nil
}

// ActiveKEKID returns the current active Key Encryption Key version ID.
func (km *KeyManager) ActiveKEKID() string {
	km.mu.RLock()
	defer km.mu.RUnlock()
	return km.activeID
}

// RegisterAndRotate installs a new 32-byte KEK as the active key while retaining prior keys for decryption/rewrap.
func (km *KeyManager) RegisterAndRotate(newID string, newKEK32 []byte) error {
	if newID == "" || len(newKEK32) != 32 {
		return fmt.Errorf("%w: 32-byte KEK required for rotation", ErrInvalidInput)
	}
	km.mu.Lock()
	defer km.mu.Unlock()
	if _, exists := km.keks[newID]; exists {
		return fmt.Errorf("%w: duplicate KEK ID %s", ErrInvalidInput, newID)
	}
	km.keks[newID] = append([]byte(nil), newKEK32...)
	km.activeID = newID
	return nil
}

// KnownKEKIDs returns all registered KEK IDs in the keyring.
func (km *KeyManager) KnownKEKIDs() []string {
	km.mu.RLock()
	defer km.mu.RUnlock()
	out := make([]string, 0, len(km.keks))
	for k := range maps.Keys(km.keks) {
		out = append(out, k)
	}
	return out
}

// BlindFingerprint computes a deterministic keyed HMAC-SHA256 index scoped strictly to tenant/merchant/env.
func (km *KeyManager) BlindFingerprint(tenantID, merchantID, env, methodType, primaryValue string) string {
	km.mu.RLock()
	key := km.hmacKey
	km.mu.RUnlock()
	mac := hmac.New(sha256.New, key)
	_, _ = fmt.Fprintf(mac, "%s|%s|%s|%s|%s", tenantID, merchantID, env, methodType, primaryValue)
	return hex.EncodeToString(mac.Sum(nil))
}

func payloadAAD(tenantID, merchantID, env, tokenID string) []byte {
	return []byte(tenantID + "|" + merchantID + "|" + env + "|" + tokenID)
}

func wrapAAD(kekID, tenantID, merchantID, tokenID string) []byte {
	return []byte(kekID + "|" + tenantID + "|" + merchantID + "|" + tokenID)
}

// Seal encrypts payload with a fresh AES-256 DEK and wraps that DEK with the active KEK.
func (km *KeyManager) Seal(payload SealedPayload, tenantID, merchantID, env, tokenID string) (EnvelopeCiphertext, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return EnvelopeCiphertext{}, err
	}
	defer zeroBytes(raw)

	dek := make([]byte, 32)
	if _, err := io.ReadFull(rand.Reader, dek); err != nil {
		return EnvelopeCiphertext{}, err
	}
	defer zeroBytes(dek)

	aad := payloadAAD(tenantID, merchantID, env, tokenID)
	aadSum := sha256.Sum256(aad)
	ct, pNonce, err := aesGCMSeal(dek, raw, aad)
	if err != nil {
		return EnvelopeCiphertext{}, err
	}

	km.mu.RLock()
	kekID := km.activeID
	kek := append([]byte(nil), km.keks[kekID]...)
	km.mu.RUnlock()
	defer zeroBytes(kek)

	wrappedDEK, dNonce, err := aesGCMSeal(kek, dek, wrapAAD(kekID, tenantID, merchantID, tokenID))
	if err != nil {
		return EnvelopeCiphertext{}, err
	}
	return EnvelopeCiphertext{
		KEKID:        kekID,
		WrappedDEK:   wrappedDEK,
		DEKNonce:     dNonce,
		Ciphertext:   ct,
		PayloadNonce: pNonce,
		AADDigest:    hex.EncodeToString(aadSum[:]),
	}, nil
}

// Open verifies AAD binding, unwraps DEK using stored kekID, and decrypts SealedPayload.
func (km *KeyManager) Open(envCT EnvelopeCiphertext, tenantID, merchantID, env, tokenID string) (SealedPayload, error) {
	aad := payloadAAD(tenantID, merchantID, env, tokenID)
	aadSum := sha256.Sum256(aad)
	if hex.EncodeToString(aadSum[:]) != envCT.AADDigest {
		return SealedPayload{}, ErrCryptoIntegrity
	}

	km.mu.RLock()
	rawKEK, ok := km.keks[envCT.KEKID]
	var kek []byte
	if ok {
		kek = append([]byte(nil), rawKEK...)
	}
	km.mu.RUnlock()
	if !ok {
		return SealedPayload{}, ErrCryptoIntegrity
	}
	defer zeroBytes(kek)

	dek, err := aesGCMOpen(kek, envCT.WrappedDEK, envCT.DEKNonce, wrapAAD(envCT.KEKID, tenantID, merchantID, tokenID))
	if err != nil {
		return SealedPayload{}, ErrCryptoIntegrity
	}
	defer zeroBytes(dek)

	raw, err := aesGCMOpen(dek, envCT.Ciphertext, envCT.PayloadNonce, aad)
	if err != nil {
		return SealedPayload{}, ErrCryptoIntegrity
	}
	defer zeroBytes(raw)

	var out SealedPayload
	if err := json.Unmarshal(raw, &out); err != nil {
		return SealedPayload{}, ErrCryptoIntegrity
	}
	return out, nil
}

// RewrapDEK re-encrypts only the DEK from its old KEK to the currently active KEK without decrypting ciphertext.
func (km *KeyManager) RewrapDEK(envCT EnvelopeCiphertext, tenantID, merchantID, env, tokenID string) (EnvelopeCiphertext, error) {
	aad := payloadAAD(tenantID, merchantID, env, tokenID)
	aadSum := sha256.Sum256(aad)
	if hex.EncodeToString(aadSum[:]) != envCT.AADDigest {
		return EnvelopeCiphertext{}, ErrCryptoIntegrity
	}

	km.mu.RLock()
	oldRaw, ok := km.keks[envCT.KEKID]
	activeID := km.activeID
	newRaw := km.keks[activeID]
	var oldKEK, newKEK []byte
	if ok {
		oldKEK = append([]byte(nil), oldRaw...)
		newKEK = append([]byte(nil), newRaw...)
	}
	km.mu.RUnlock()
	if !ok {
		return EnvelopeCiphertext{}, ErrCryptoIntegrity
	}
	defer zeroBytes(oldKEK)
	defer zeroBytes(newKEK)

	dek, err := aesGCMOpen(oldKEK, envCT.WrappedDEK, envCT.DEKNonce, wrapAAD(envCT.KEKID, tenantID, merchantID, tokenID))
	if err != nil {
		return EnvelopeCiphertext{}, ErrCryptoIntegrity
	}
	defer zeroBytes(dek)

	wrapped, nonce, err := aesGCMSeal(newKEK, dek, wrapAAD(activeID, tenantID, merchantID, tokenID))
	if err != nil {
		return EnvelopeCiphertext{}, err
	}
	next := envCT
	next.KEKID = activeID
	next.WrappedDEK = wrapped
	next.DEKNonce = nonce
	return next, nil
}

func aesGCMSeal(key, plaintext, aad []byte) ([]byte, []byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, nil, err
	}
	return gcm.Seal(nil, nonce, plaintext, aad), nonce, nil
}

func aesGCMOpen(key, ciphertext, nonce, aad []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	if len(nonce) != gcm.NonceSize() {
		return nil, ErrCryptoIntegrity
	}
	return gcm.Open(nil, nonce, ciphertext, aad)
}

func zeroBytes(b []byte) {
	clear(b)
}
