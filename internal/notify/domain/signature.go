package domain

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// SignatureProfile is the outbound merchant webhook signature (04-07 §6; OPEN_QUESTIONS Q45 45.2).
const SignatureProfile = "ZP-WH-HMAC-V1"

// Headers sent with every delivery attempt (04-07 §6.1).
const (
	HeaderSignature  = "ZoikoPay-Signature"
	HeaderEventID    = "ZoikoPay-Event-Id"
	HeaderDeliveryID = "ZoikoPay-Delivery-Id"
	HeaderEndpointID = "ZoikoPay-Endpoint-Id"
)

// ContentType is the media type of every delivery body (04-07 §5: application/json; charset=utf-8).
const ContentType = "application/json; charset=utf-8"

// SignatureTolerance is how far a receiver accepts the signed timestamp from its own clock (45.2, 04-07 DEC-05).
const SignatureTolerance = 300 * time.Second

const signingPrefix = "zoikopay.webhook.v1"

// maxHeaderLen bounds the signature header a receiver parses.
const maxHeaderLen = 256

// Signature errors. A receiver treats every one as "reject".
var (
	ErrSignatureMalformed = errors.New("malformed signature header")
	ErrSignatureStale     = errors.New("signature timestamp outside the allowed window")
	ErrSignatureKey       = errors.New("signature key is not accepted for this endpoint")
	ErrSignatureMismatch  = errors.New("signature does not match")
	ErrSigningInput       = errors.New("invalid signing input")
)

// signedID: public IDs (we_, evt_, dlv_, kid_) only; no separators can be injected into the signing base.
var (
	signedID = regexp.MustCompile(`^[A-Za-z0-9_]{1,64}$`)
	sigValue = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`) // base64url, no padding, 32 bytes
	unixSecs = regexp.MustCompile(`^[1-9][0-9]{0,11}$`)
)

// Message is what one delivery attempt signs.
type Message struct {
	Timestamp  int64 // Unix seconds of this attempt
	EndpointID string
	EventID    string
	DeliveryID string
	BodySHA256 [32]byte // SHA-256 of the exact body bytes sent
}

// NewMessage builds the signed message for body.
func NewMessage(timestamp int64, endpointID, eventID, deliveryID string, body []byte) Message {
	return Message{Timestamp: timestamp, EndpointID: endpointID, EventID: eventID, DeliveryID: deliveryID, BodySHA256: sha256.Sum256(body)}
}

// SigningBase returns the exact bytes that are signed (04-07 §6.1): every line ends with one LF.
func SigningBase(m Message) ([]byte, error) {
	if m.Timestamp <= 0 {
		return nil, fmt.Errorf("%w: timestamp", ErrSigningInput)
	}
	for _, id := range []string{m.EndpointID, m.EventID, m.DeliveryID} {
		if !signedID.MatchString(id) {
			return nil, fmt.Errorf("%w: identifier %q", ErrSigningInput, id)
		}
	}
	return []byte(signingPrefix + "\n" + strconv.FormatInt(m.Timestamp, 10) + "\n" + m.EndpointID + "\n" + m.EventID + "\n" +
		m.DeliveryID + "\n" + hex.EncodeToString(m.BodySHA256[:]) + "\n"), nil
}

// Sign returns the base64url (no padding) HMAC-SHA256 of the signing base under secret.
func Sign(secret []byte, m Message) (string, error) {
	if len(secret) == 0 {
		return "", fmt.Errorf("%w: empty secret", ErrSigningInput)
	}
	base, err := SigningBase(m)
	if err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write(base)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}

// SignatureHeader formats the ZoikoPay-Signature value: v1,t=<unix>,kid=<key id>,sig=<signature>.
func SignatureHeader(timestamp int64, keyID, sig string) string {
	return "v1,t=" + strconv.FormatInt(timestamp, 10) + ",kid=" + keyID + ",sig=" + sig
}

// ParsedSignature is a ZoikoPay-Signature header that passed the grammar check.
type ParsedSignature struct {
	Timestamp int64
	KeyID     string
	Sig       string
}

// ParseSignatureHeader checks the exact grammar: "v1" first, then t, kid and
// sig exactly once each, nothing else, no empty values, no other version.
func ParseSignatureHeader(h string) (ParsedSignature, error) {
	if len(h) == 0 || len(h) > maxHeaderLen {
		return ParsedSignature{}, ErrSignatureMalformed
	}
	parts := strings.Split(h, ",")
	if len(parts) != 4 || parts[0] != "v1" {
		return ParsedSignature{}, ErrSignatureMalformed
	}
	vals := map[string]string{}
	for _, p := range parts[1:] {
		k, v, ok := strings.Cut(p, "=")
		if !ok || v == "" {
			return ParsedSignature{}, ErrSignatureMalformed
		}
		if _, dup := vals[k]; dup {
			return ParsedSignature{}, ErrSignatureMalformed
		}
		vals[k] = v
	}
	t, kid, sig := vals["t"], vals["kid"], vals["sig"]
	if !unixSecs.MatchString(t) || !signedID.MatchString(kid) || !sigValue.MatchString(sig) {
		return ParsedSignature{}, ErrSignatureMalformed
	}
	ts, err := strconv.ParseInt(t, 10, 64)
	if err != nil {
		return ParsedSignature{}, ErrSignatureMalformed
	}
	return ParsedSignature{Timestamp: ts, KeyID: kid, Sig: sig}, nil
}

// Receipt is what a receiver knows about one incoming request: the trusted
// endpoint it configured, the identities from the headers, and the raw body.
type Receipt struct {
	Header     string
	EndpointID string
	EventID    string
	DeliveryID string
	Body       []byte
}

// Verify checks a received request as a merchant's server must (04-07 §6.3):
// grammar, freshness (±SignatureTolerance), a key the receiver accepts for
// this endpoint, then a constant-time comparison over the exact raw body.
// secrets maps the key IDs the receiver currently accepts to their secrets.
func Verify(r Receipt, secrets map[string][]byte, now time.Time) error {
	p, err := ParseSignatureHeader(r.Header)
	if err != nil {
		return err
	}
	skew := now.Unix() - p.Timestamp
	if skew > int64(SignatureTolerance/time.Second) || -skew > int64(SignatureTolerance/time.Second) {
		return ErrSignatureStale
	}
	secret, ok := secrets[p.KeyID]
	if !ok || len(secret) == 0 {
		return ErrSignatureKey
	}
	want, err := Sign(secret, NewMessage(p.Timestamp, r.EndpointID, r.EventID, r.DeliveryID, r.Body))
	if err != nil {
		return ErrSignatureMismatch
	}
	if !hmac.Equal([]byte(want), []byte(p.Sig)) {
		return ErrSignatureMismatch
	}
	return nil
}
