package domain

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestCardValidationRejectsRealPANAndNeverStoresCVC(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)

	// Synthetic Stripe/Visa test card passes and omits CVC from SealedPayload and Summary.
	sum, sealed, err := ValidateCardInput(CardInput{
		Number: "4242 4242 4242 4242", ExpMonth: 12, ExpYear: 2028, CVC: "424", CardholderName: "Ada Lovelace",
	}, "TEST", now)
	if err != nil || sum.Last4 != "4242" || sum.Brand != "visa" {
		t.Fatalf("valid synthetic card = %+v, err=%v", sum, err)
	}
	rawSealed, _ := json.Marshal(sealed)
	if strings.Contains(string(rawSealed), "424\"") {
		t.Fatalf("CVC must never serialize into SealedPayload")
	}

	// Non-approved / real-looking Luhn PAN (4532015112830366) must be blocked in TEST mode.
	if _, _, err := ValidateCardInput(CardInput{
		Number: "4532015112830366", ExpMonth: 12, ExpYear: 2028, CVC: "123",
	}, "TEST", now); !errors.Is(err, ErrRealPANInSandbox) {
		t.Fatalf("expected ErrRealPANInSandbox, got %v", err)
	}

	// LIVE environment stays locked.
	if _, _, err := ValidateCardInput(CardInput{
		Number: "4242424242424242", ExpMonth: 12, ExpYear: 2028,
	}, "LIVE", now); !errors.Is(err, ErrLiveBlocked) {
		t.Fatalf("expected ErrLiveBlocked, got %v", err)
	}
}

func TestEnvelopeEncryptionRotationAndCrossTenantAADGuard(t *testing.T) {
	kek1 := make([]byte, 32)
	kek2 := make([]byte, 32)
	hmacKey := make([]byte, 32)
	_, _ = rand.Read(kek1)
	_, _ = rand.Read(kek2)
	_, _ = rand.Read(hmacKey)

	km, err := NewKeyManager("kek_v1", kek1, hmacKey)
	if err != nil {
		t.Fatal(err)
	}
	sealed := SealedPayload{MethodType: MethodCard, PrimaryValue: "4242424242424242", Brand: "visa"}
	envCT, err := km.Seal(sealed, "ten_a", "mer_a", "TEST", "tok_1")
	if err != nil || envCT.KEKID != "kek_v1" {
		t.Fatalf("seal = %+v, err=%v", envCT, err)
	}

	// Cross-tenant decryption fails closed due to AAD check.
	if _, err := km.Open(envCT, "ten_b", "mer_a", "TEST", "tok_1"); !errors.Is(err, ErrCryptoIntegrity) {
		t.Fatalf("expected ErrCryptoIntegrity for tenant_b, got %v", err)
	}

	// Rotate KEK and rewrap DEK -> opens cleanly under kek_v2.
	if err := km.RegisterAndRotate("kek_v2", kek2); err != nil {
		t.Fatal(err)
	}
	rewrapped, err := km.RewrapDEK(envCT, "ten_a", "mer_a", "TEST", "tok_1")
	if err != nil || rewrapped.KEKID != "kek_v2" {
		t.Fatalf("rewrap = %+v, err=%v", rewrapped, err)
	}
	opened, err := km.Open(rewrapped, "ten_a", "mer_a", "TEST", "tok_1")
	if err != nil || opened.PrimaryValue != "4242424242424242" {
		t.Fatalf("open after rewrap = %+v, err=%v", opened, err)
	}
}

func TestGooglePayOfficialSpecVerification(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)

	// Apple Pay is covered with signed CMS fixtures in applepay_cms_test.go.

	// Google Pay ECv2 valid + expired checks.
	gRootPriv, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	gInterPriv, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	interSPKI, _ := x509.MarshalPKIXPublicKey(&gInterPriv.PublicKey)

	buildGoogle := func(exp time.Time) GooglePayToken {
		skRaw, _ := json.Marshal(map[string]string{
			"keyValue":      base64.StdEncoding.EncodeToString(interSPKI),
			"keyExpiration": strconv.FormatInt(exp.UnixMilli(), 10),
		})
		rootMsg := googleLengthPrefixed("Google", "ECv2", string(skRaw))
		rootHash := sha256.Sum256(rootMsg)
		rootSig, _ := ecdsa.SignASN1(rand.Reader, gRootPriv, rootHash[:])

		smRaw := `{"encryptedMessage":"ZW5j","ephemeralPublicKey":"ZXBo","tag":"dGFn"}`
		payMsg := googleLengthPrefixed("Google", "merchant:mer_1", "ECv2", smRaw)
		payHash := sha256.Sum256(payMsg)
		paySig, _ := ecdsa.SignASN1(rand.Reader, gInterPriv, payHash[:])

		var gp GooglePayToken
		gp.ProtocolVersion = "ECv2"
		gp.SignedMessage = smRaw
		gp.Signature = base64.StdEncoding.EncodeToString(paySig)
		gp.IntermediateKey.SignedKey = string(skRaw)
		gp.IntermediateKey.Signatures = []string{base64.StdEncoding.EncodeToString(rootSig)}
		gp.NetworkHint = "mastercard"
		gp.Last4Hint = "4444"
		return gp
	}

	gCfg := WalletVerifyConfig{GoogleRootVerifyKeys: []*ecdsa.PublicKey{&gRootPriv.PublicKey}, RecipientID: "merchant:mer_1"}
	sumGP, _, err := VerifyGooglePayToken(buildGoogle(now.Add(time.Hour)), "TEST", now, gCfg)
	if err != nil || sumGP.MethodType != MethodGooglePay || sumGP.Last4 != "4444" {
		t.Fatalf("verify Google Pay = %+v, err=%v", sumGP, err)
	}
	if _, _, err := VerifyGooglePayToken(buildGoogle(now.Add(-time.Minute)), "TEST", now, gCfg); !errors.Is(err, ErrWalletInvalid) {
		t.Fatalf("expected expired Google key failure, got %v", err)
	}
}

func TestValidateExpiryUpdate(t *testing.T) {
	now := time.Date(2026, 12, 22, 9, 0, 0, 0, time.UTC)
	cases := []struct {
		m, y int
		ok   bool
	}{
		{12, 2026, true}, {1, 2027, true}, {12, 2046, true},
		{11, 2026, false}, {6, 2025, false}, {0, 2028, false}, {13, 2028, false}, {1, 2047, false},
	}
	for _, c := range cases {
		err := ValidateExpiryUpdate(c.m, c.y, now)
		if (err == nil) != c.ok {
			t.Errorf("ValidateExpiryUpdate(%d,%d) err=%v want ok=%v", c.m, c.y, err, c.ok)
		}
		if err != nil && !errors.Is(err, ErrInvalidInput) {
			t.Errorf("want ErrInvalidInput, got %v", err)
		}
	}
}

func TestDocumentedTestCardsCarryTheirSandboxBehavior(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	cases := map[string]string{
		"4000000000000002": "decline",
		"4000000000009995": "insufficient_funds",
		"4000000000000069": "expired_card",
		"4000000000003220": "three_ds_challenge",
		"4000000000000341": "decline_recurring",
		"4242424242424242": "",
		"5555555555554444": "",
	}
	for number, want := range cases {
		sum, _, err := ValidateCardInput(CardInput{Number: number, ExpMonth: 12, ExpYear: 2031}, "TEST", now)
		if err != nil {
			t.Fatalf("%s: unexpected error %v", number[len(number)-4:], err)
		}
		if sum.SandboxBehavior != want {
			t.Fatalf("%s: sandbox_behavior = %q, want %q", number[len(number)-4:], sum.SandboxBehavior, want)
		}
		raw, _ := json.Marshal(sum)
		if strings.Contains(string(raw), number) {
			t.Fatalf("summary must never carry the card number")
		}
		if want == "" && strings.Contains(string(raw), "sandbox_behavior") {
			t.Fatalf("ordinary test cards must not carry sandbox_behavior: %s", raw)
		}
	}
}
