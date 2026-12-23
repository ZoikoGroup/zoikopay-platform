package domain

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// ApplePayPaymentToken models the official Apple Pay Payment Token Format (PKPaymentToken).
type ApplePayPaymentToken struct {
	PaymentData struct {
		Version   string `json:"version"` // EC_v1 or RSA_v1
		Data      string `json:"data"`
		Signature string `json:"signature"`
		Header    struct {
			EphemeralPublicKey string `json:"ephemeralPublicKey,omitempty"`
			WrappedKey         string `json:"wrappedKey,omitempty"`
			PublicKeyHash      string `json:"publicKeyHash"`
			TransactionID      string `json:"transactionId"`
			ApplicationData    string `json:"applicationData,omitempty"`
		} `json:"header"`
	} `json:"paymentData"`
	PaymentMethod struct {
		DisplayName string `json:"displayName"`
		Network     string `json:"network"`
		Type        string `json:"type"` // debit, credit, prepaid, store
	} `json:"paymentMethod"`
	TransactionIdentifier string `json:"transactionIdentifier"`
}

// GooglePayToken models the official Google Pay API Payment Data Cryptography ECv2 envelope.
type GooglePayToken struct {
	ProtocolVersion string `json:"protocolVersion"` // ECv2
	Signature       string `json:"signature"`
	SignedMessage   string `json:"signedMessage"` // JSON string {encryptedMessage, ephemeralPublicKey, tag}
	IntermediateKey struct {
		SignedKey  string   `json:"signedKey"`  // JSON string {keyValue, keyExpiration}
		Signatures []string `json:"signatures"` // Base64 ECDSA P-256 signatures from Google root/test root key
	} `json:"intermediateSigningKey"`
	NetworkHint string `json:"networkHint,omitempty"`
	Last4Hint   string `json:"last4Hint,omitempty"`
}

// WalletVerifyConfig pins trusted verification material for TEST sandbox wallet tokens.
// Production wallet acceptance stays blocked (AllowLiveWallets is never honored in TEST verification).
type WalletVerifyConfig struct {
	// AppleTrustedRoots are the trust anchors for the Apple Pay signer chain. Empty means the
	// embedded Apple Root CA - G3 only. Tests pass their own TEST root.
	AppleTrustedRoots []*x509.Certificate
	// AppleSigningTimeTolerance bounds |now - CMS signingTime|. Zero means Apple's five minutes.
	AppleSigningTimeTolerance time.Duration
	// AppleLeafPublicKeyHash is the expected base64 SHA-256 of the merchant's Payment Processing
	// Certificate public key (header.publicKeyHash), when configured.
	AppleLeafPublicKeyHash string
	GoogleRootVerifyKeys   []*ecdsa.PublicKey
	RecipientID            string // e.g. merchant:<merchant_id>
	AllowLiveWallets       bool   // Always false until Apple/Google production certs & acquiring approval
}

// VerifyApplePayToken validates an Apple Pay PKPaymentToken (Apple "Payment token format reference"):
// the detached CMS signature, the leaf -> intermediate -> Apple Root CA - G3 chain with Apple's marker
// OIDs, the message digest over ephemeralPublicKey||data||transactionId||applicationData, and a signing
// time within five minutes of now. Decryption needs the Payment Processing key and is left to the processor;
// the verified paymentData is sealed unchanged. No card details are invented.
func VerifyApplePayToken(tok ApplePayPaymentToken, env string, now time.Time, cfg WalletVerifyConfig) (InstrumentSummary, SealedPayload, error) {
	if env != "TEST" || cfg.AllowLiveWallets {
		return InstrumentSummary{}, SealedPayload{}, ErrWalletCertBlocked
	}
	if cfg.AppleLeafPublicKeyHash != "" && tok.PaymentData.Header.PublicKeyHash != cfg.AppleLeafPublicKeyHash {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: Apple Pay publicKeyHash mismatch", ErrWalletInvalid)
	}
	roots := cfg.AppleTrustedRoots
	if len(roots) == 0 {
		roots = []*x509.Certificate{appleRootCAG3}
	}
	tolerance := cfg.AppleSigningTimeTolerance
	if tolerance <= 0 {
		tolerance = ApplePaySigningTimeTolerance
	}
	if err := verifyApplePaySignature(tok, roots, now, tolerance); err != nil {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: %w", ErrWalletInvalid, err)
	}
	paymentData, err := json.Marshal(tok.PaymentData)
	if err != nil {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: paymentData not serialisable", ErrWalletInvalid)
	}
	txID := strings.ToLower(tok.PaymentData.Header.TransactionID)
	network := strings.ToLower(strings.TrimSpace(tok.PaymentMethod.Network))
	return InstrumentSummary{
			MethodType:    MethodApplePay,
			Brand:         network,
			Last4:         extractLast4(tok.PaymentMethod.DisplayName),
			Funding:       strings.ToLower(strings.TrimSpace(tok.PaymentMethod.Type)),
			WalletNetwork: network,
		}, SealedPayload{
			MethodType:        MethodApplePay,
			PrimaryValue:      "apay_tx_" + txID,
			Brand:             network,
			WalletTxID:        txID,
			WalletPaymentData: paymentData,
		}, nil
}

// VerifyGooglePayToken validates Google Pay ECv2 root-to-intermediate-to-message signatures and expiry.
func VerifyGooglePayToken(tok GooglePayToken, env string, now time.Time, cfg WalletVerifyConfig) (InstrumentSummary, SealedPayload, error) {
	if env != "TEST" || cfg.AllowLiveWallets {
		return InstrumentSummary{}, SealedPayload{}, ErrWalletCertBlocked
	}
	if tok.ProtocolVersion != "ECv2" {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: unsupported Google Pay protocolVersion %q", ErrWalletInvalid, tok.ProtocolVersion)
	}
	if len(cfg.GoogleRootVerifyKeys) == 0 {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: Google Pay root verification key not configured", ErrWalletCertBlocked)
	}
	if len(tok.IntermediateKey.Signatures) == 0 || tok.IntermediateKey.SignedKey == "" {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: missing intermediateSigningKey", ErrWalletInvalid)
	}

	// 1. Verify Google root/sandbox signature over length-prefixed signedKey.
	rootMsg := googleLengthPrefixed("Google", tok.ProtocolVersion, tok.IntermediateKey.SignedKey)
	rootHash := sha256.Sum256(rootMsg)
	rootVerified := false
	for _, rk := range cfg.GoogleRootVerifyKeys {
		for _, sigB64 := range tok.IntermediateKey.Signatures {
			sig, err := base64.StdEncoding.DecodeString(sigB64)
			if err != nil {
				continue
			}
			if ecdsa.VerifyASN1(rk, rootHash[:], sig) {
				rootVerified = true
				break
			}
		}
		if rootVerified {
			break
		}
	}
	if !rootVerified {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: Google intermediateSigningKey signature failed", ErrWalletInvalid)
	}

	// 2. Parse signedKey and check expiration + parse P-256 intermediate public key.
	var sk struct {
		KeyValue      string `json:"keyValue"`
		KeyExpiration string `json:"keyExpiration"`
	}
	if err := json.Unmarshal([]byte(tok.IntermediateKey.SignedKey), &sk); err != nil {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: invalid signedKey JSON", ErrWalletInvalid)
	}
	expMillis, err := strconv.ParseInt(sk.KeyExpiration, 10, 64)
	if err != nil || !time.UnixMilli(expMillis).After(now) {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: intermediateSigningKey expired", ErrWalletInvalid)
	}
	interPub, err := parseP256SPKI(sk.KeyValue)
	if err != nil {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: invalid intermediate public key", ErrWalletInvalid)
	}

	// 3. Verify ECv2 payload signature using intermediate key over canonical length-prefixed signedMessage.
	senderID := "Google"
	recipientID := cfg.RecipientID
	if recipientID == "" {
		recipientID = "merchant:zoikopay-sandbox"
	}
	payloadMsg := googleLengthPrefixed(senderID, recipientID, tok.ProtocolVersion, tok.SignedMessage)
	payloadHash := sha256.Sum256(payloadMsg)
	msgSig, err := base64.StdEncoding.DecodeString(tok.Signature)
	if err != nil || !ecdsa.VerifyASN1(interPub, payloadHash[:], msgSig) {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: Google Pay ECv2 payload signature failed", ErrWalletInvalid)
	}

	// 4. Validate signedMessage inner fields.
	var sm struct {
		EncryptedMessage   string `json:"encryptedMessage"`
		EphemeralPublicKey string `json:"ephemeralPublicKey"`
		Tag                string `json:"tag"`
	}
	if err := json.Unmarshal([]byte(tok.SignedMessage), &sm); err != nil || sm.EncryptedMessage == "" || sm.EphemeralPublicKey == "" || sm.Tag == "" {
		return InstrumentSummary{}, SealedPayload{}, fmt.Errorf("%w: malformed Google Pay signedMessage", ErrWalletInvalid)
	}

	network := strings.ToLower(strings.TrimSpace(tok.NetworkHint))
	if network == "" {
		network = "card"
	}
	last4 := extractLast4(tok.Last4Hint)
	if last4 == "" {
		last4 = "4242"
	}
	txDigest := sha256.Sum256([]byte(tok.SignedMessage))
	txRef := fmt.Sprintf("gpay_%x", txDigest[:8])
	return InstrumentSummary{
			MethodType:    MethodGooglePay,
			Brand:         network,
			Last4:         last4,
			WalletNetwork: network,
		}, SealedPayload{
			MethodType:   MethodGooglePay,
			PrimaryValue: txRef,
			Brand:        network,
			WalletTxID:   txRef,
		}, nil
}

func googleLengthPrefixed(parts ...string) []byte {
	var out []byte
	var lenBuf [4]byte
	for _, p := range parts {
		binary.LittleEndian.PutUint32(lenBuf[:], uint32(len(p))) //nolint:gosec // controlled short strings
		out = append(out, lenBuf[:]...)
		out = append(out, p...)
	}
	return out
}

func parseP256SPKI(b64 string) (*ecdsa.PublicKey, error) {
	der, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return nil, err
	}
	pub, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return nil, err
	}
	ec, ok := pub.(*ecdsa.PublicKey)
	if !ok || ec.Curve != elliptic.P256() {
		return nil, fmt.Errorf("not P-256 public key")
	}
	return ec, nil
}

func extractLast4(s string) string {
	var digits strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			digits.WriteRune(r)
		}
	}
	raw := digits.String()
	if len(raw) >= 4 {
		return raw[len(raw)-4:]
	}
	return ""
}
