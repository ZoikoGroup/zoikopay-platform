package app

import (
	"bytes"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testKEK(b byte) []byte { return bytes.Repeat([]byte{b}, 32) }

func TestSealerRoundTripAndBinding(t *testing.T) {
	s, err := NewSealer("local-1", testKEK(1))
	if err != nil {
		t.Fatal(err)
	}
	b := Binding{Purpose: purposeSecret, TenantID: "ten_a", EndpointID: "we_a", KeyID: "kid_a"}
	plain := []byte("whsec_synthetic")
	sealed, err := s.Seal(plain, b)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(sealed, plain) {
		t.Fatal("the sealed value contains the plaintext")
	}
	if got, err := s.Open(sealed, "local-1", b); err != nil || !bytes.Equal(got, plain) {
		t.Fatalf("Open = %q, %v", got, err)
	}
	again, _ := s.Seal(plain, b)
	if bytes.Equal(again, sealed) {
		t.Error("two seals of the same value are identical; want a fresh nonce")
	}

	other, _ := NewSealer("local-1", testKEK(2))
	tampered := append([]byte(nil), sealed...)
	tampered[len(tampered)-1] ^= 1
	for name, open := range map[string]func() ([]byte, error){
		"other tenant":   func() ([]byte, error) { c := b; c.TenantID = "ten_b"; return s.Open(sealed, "local-1", c) },
		"other endpoint": func() ([]byte, error) { c := b; c.EndpointID = "we_b"; return s.Open(sealed, "local-1", c) },
		"other key":      func() ([]byte, error) { c := b; c.KeyID = "kid_b"; return s.Open(sealed, "local-1", c) },
		"other purpose":  func() ([]byte, error) { c := b; c.Purpose = purposeURL; return s.Open(sealed, "local-1", c) },
		"other KEK ID":   func() ([]byte, error) { return s.Open(sealed, "local-2", b) },
		"other KEK":      func() ([]byte, error) { return other.Open(sealed, "local-1", b) },
		"tampered":       func() ([]byte, error) { return s.Open(tampered, "local-1", b) },
		"truncated":      func() ([]byte, error) { return s.Open(sealed[:10], "local-1", b) },
	} {
		if got, err := open(); !errors.Is(err, ErrSealed) || got != nil {
			t.Errorf("%s: Open = %q, %v; want ErrSealed", name, got, err)
		}
	}
}

func TestSealerRefusesBadKEKs(t *testing.T) {
	if _, err := NewSealer("local-1", testKEK(1)[:16]); !errors.Is(err, ErrKEK) {
		t.Errorf("16-byte KEK: %v; want ErrKEK", err)
	}
	if _, err := NewSealer("Local 1", testKEK(1)); !errors.Is(err, ErrKEK) {
		t.Errorf("bad KEK ID: %v; want ErrKEK", err)
	}
}

func TestLoadSealerFromKeyFile(t *testing.T) {
	dir := t.TempDir()
	good := filepath.Join(dir, "kek")
	if err := os.WriteFile(good, []byte(base64.StdEncoding.EncodeToString(testKEK(7))+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := LoadSealer("local-1", good)
	if err != nil {
		t.Fatal(err)
	}
	sealed, _ := s.Seal([]byte("x"), Binding{Purpose: purposeURL})
	direct, _ := NewSealer("local-1", testKEK(7))
	if _, err := direct.Open(sealed, "local-1", Binding{Purpose: purposeURL}); err != nil {
		t.Errorf("a sealer loaded from the file does not match its key: %v", err)
	}

	short := filepath.Join(dir, "short")
	_ = os.WriteFile(short, []byte(base64.StdEncoding.EncodeToString(testKEK(7)[:31])), 0o600)
	for _, p := range []string{short, filepath.Join(dir, "missing")} {
		_, err := LoadSealer("local-1", p)
		if !errors.Is(err, ErrKEK) {
			t.Errorf("%s: %v; want ErrKEK", p, err)
		}
		if err != nil && strings.Contains(err.Error(), base64.StdEncoding.EncodeToString(testKEK(7)[:31])) {
			t.Errorf("the error shows key material: %v", err)
		}
	}
}
