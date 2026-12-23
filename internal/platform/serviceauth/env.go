package serviceauth

import (
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	jose "github.com/go-jose/go-jose/v4"
)

// DevPKIFiles lists file paths for a local development mTLS + Ed25519 PKI bundle.
type DevPKIFiles struct {
	CAFile          string
	ServerCertFile  string
	ServerKeyFile   string
	ClientCertFile  string
	ClientKeyFile   string
	SignPrivKeyFile string
	SignPubKeyFile  string
}

// EnsureDevPKIFiles loads or initializes a local TEST-mode mTLS + Ed25519 bundle inside dir.
func EnsureDevPKIFiles(dir, clientSPIFFE, serverDNS string) (DevPKIFiles, error) {
	dir = filepath.Clean(dir)
	if err := os.MkdirAll(dir, 0o700); err != nil { //nolint:gosec // G703: dir comes from operator-configured ZP_DEV_PKI_DIR.
		return DevPKIFiles{}, fmt.Errorf("mkdir dev pki: %w", err)
	}
	f := DevPKIFiles{
		CAFile:          filepath.Join(dir, "ca.crt"),
		ServerCertFile:  filepath.Join(dir, "server.crt"),
		ServerKeyFile:   filepath.Join(dir, "server.key"),
		ClientCertFile:  filepath.Join(dir, "client.crt"),
		ClientKeyFile:   filepath.Join(dir, "client.key"),
		SignPrivKeyFile: filepath.Join(dir, "assertion.key"),
		SignPubKeyFile:  filepath.Join(dir, "assertion.pub"),
	}
	// Reuse existing bundle if all 7 files are present and readable.
	allPresent := true
	for _, p := range []string{f.CAFile, f.ServerCertFile, f.ServerKeyFile, f.ClientCertFile, f.ClientKeyFile, f.SignPrivKeyFile, f.SignPubKeyFile} {
		if _, err := os.Stat(p); err != nil {
			allPresent = false
			break
		}
	}
	if allPresent {
		return f, nil
	}

	caPub, caPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return DevPKIFiles{}, err
	}
	now := time.Now().UTC()
	caTmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "ZoikoPay Local Dev CA"},
		NotBefore:             now.Add(-time.Minute),
		NotAfter:              now.Add(7 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, caPub, caPriv)
	if err != nil {
		return DevPKIFiles{}, err
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		return DevPKIFiles{}, err
	}
	if err := writePEM(f.CAFile, "CERTIFICATE", caDER, 0o644); err != nil {
		return DevPKIFiles{}, err
	}

	writeLeaf := func(serial int64, cn, spiffeURI string, ips []net.IP, dns []string, usage x509.ExtKeyUsage, certPath, keyPath string) error {
		pub, priv, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return err
		}
		var uris []*url.URL
		if spiffeURI != "" {
			u, err := url.Parse(spiffeURI)
			if err != nil {
				return err
			}
			uris = append(uris, u)
		}
		tmpl := &x509.Certificate{
			SerialNumber: big.NewInt(serial),
			Subject:      pkix.Name{CommonName: cn},
			NotBefore:    now.Add(-time.Minute),
			NotAfter:     now.Add(7 * 24 * time.Hour),
			KeyUsage:     x509.KeyUsageDigitalSignature,
			ExtKeyUsage:  []x509.ExtKeyUsage{usage},
			IPAddresses:  ips,
			DNSNames:     dns,
			URIs:         uris,
		}
		der, err := x509.CreateCertificate(rand.Reader, tmpl, caCert, pub, caPriv)
		if err != nil {
			return err
		}
		privDER, err := x509.MarshalPKCS8PrivateKey(priv)
		if err != nil {
			return err
		}
		if err := writePEM(certPath, "CERTIFICATE", der, 0o644); err != nil {
			return err
		}
		return writePEM(keyPath, "PRIVATE KEY", privDER, 0o600)
	}

	if serverDNS == "" {
		serverDNS = "localhost"
	}
	ips := []net.IP{net.ParseIP("127.0.0.1"), net.IPv6loopback}
	if err := writeLeaf(2, "d2-execution", "", ips, []string{serverDNS}, x509.ExtKeyUsageServerAuth, f.ServerCertFile, f.ServerKeyFile); err != nil {
		return DevPKIFiles{}, err
	}
	if err := writeLeaf(3, "d1-gateway", clientSPIFFE, nil, nil, x509.ExtKeyUsageClientAuth, f.ClientCertFile, f.ClientKeyFile); err != nil {
		return DevPKIFiles{}, err
	}

	aPub, aPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return DevPKIFiles{}, err
	}
	aPrivDER, err := x509.MarshalPKCS8PrivateKey(aPriv)
	if err != nil {
		return DevPKIFiles{}, err
	}
	aPubDER, err := x509.MarshalPKIXPublicKey(aPub)
	if err != nil {
		return DevPKIFiles{}, err
	}
	if err := writePEM(f.SignPrivKeyFile, "PRIVATE KEY", aPrivDER, 0o600); err != nil {
		return DevPKIFiles{}, err
	}
	if err := writePEM(f.SignPubKeyFile, "PUBLIC KEY", aPubDER, 0o644); err != nil {
		return DevPKIFiles{}, err
	}
	return f, nil
}

func writePEM(path, typ string, der []byte, mode os.FileMode) error {
	data := pem.EncodeToMemory(&pem.Block{Type: typ, Bytes: der})
	return os.WriteFile(filepath.Clean(path), data, mode)
}

func loadPublicKeyPEM(path string) (crypto.PublicKey, error) {
	raw, err := os.ReadFile(filepath.Clean(path)) //nolint:gosec // G304: path is operator-configured trust bundle.
	if err != nil {
		return nil, err
	}
	blk, _ := pem.Decode(raw)
	if blk == nil {
		return nil, fmt.Errorf("serviceauth: invalid public key PEM in %s", path)
	}
	return x509.ParsePKIXPublicKey(blk.Bytes)
}

func loadPrivateKeyPEM(path string) (crypto.Signer, error) {
	raw, err := os.ReadFile(filepath.Clean(path)) //nolint:gosec // G304: path is operator-configured signing key.
	if err != nil {
		return nil, err
	}
	blk, _ := pem.Decode(raw)
	if blk == nil {
		return nil, fmt.Errorf("serviceauth: invalid private key PEM in %s", path)
	}
	k, err := x509.ParsePKCS8PrivateKey(blk.Bytes)
	if err != nil {
		return nil, err
	}
	signer, ok := k.(crypto.Signer)
	if !ok {
		return nil, errors.New("serviceauth: private key does not implement crypto.Signer")
	}
	return signer, nil
}

func loadCAPool(path string) (*x509.CertPool, error) {
	raw, err := os.ReadFile(filepath.Clean(path)) //nolint:gosec // G304: path is operator-configured CA bundle.
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(raw) {
		return nil, fmt.Errorf("serviceauth: no certificates in CA bundle %s", path)
	}
	return pool, nil
}

// VerifierFromEnv builds D1ToD2ServiceAuth Verifier + optional TLS 1.3 mTLS config from environment.
// If service auth env vars are unset (and ZP_DEV_PKI_DIR is unset), returns (nil, nil, nil) so callers fail closed on /v1/*.
func VerifierFromEnv(envName, audience string) (*Verifier, *tls.Config, error) {
	spiffeDefault := "spiffe://zoikopay." + strings.ToLower(envName) + "/workload/d1-gateway"
	caFile := os.Getenv("ZP_SERVICE_TLS_CA_FILE")
	srvCertFile := os.Getenv("ZP_SERVICE_TLS_CERT_FILE")
	srvKeyFile := os.Getenv("ZP_SERVICE_TLS_KEY_FILE")
	pubFile := os.Getenv("ZP_SERVICE_AUTH_PUBLIC_KEY_FILE")

	if devDir := os.Getenv("ZP_DEV_PKI_DIR"); devDir != "" && envName == "TEST" && caFile == "" && pubFile == "" {
		files, err := EnsureDevPKIFiles(devDir, spiffeDefault, "localhost")
		if err != nil {
			return nil, nil, err
		}
		caFile, srvCertFile, srvKeyFile, pubFile = files.CAFile, files.ServerCertFile, files.ServerKeyFile, files.SignPubKeyFile
	}
	if pubFile == "" {
		return nil, nil, nil
	}

	pub, err := loadPublicKeyPEM(pubFile)
	if err != nil {
		return nil, nil, err
	}
	kid := os.Getenv("ZP_SERVICE_AUTH_KEY_ID")
	if kid == "" {
		kid = "d1-eddsa-1"
	}
	iss := os.Getenv("ZP_SERVICE_AUTH_ISSUER")
	if iss == "" {
		iss = "https://workload.zoikopay." + strings.ToLower(envName)
	}
	allowed := []string{spiffeDefault}
	if raw := strings.TrimSpace(os.Getenv("ZP_SERVICE_ALLOWED_SPIFFE_IDS")); raw != "" {
		allowed = nil
		for _, s := range strings.Split(raw, ",") {
			if t := strings.TrimSpace(s); t != "" {
				allowed = append(allowed, t)
			}
		}
	}

	var tlsCfg *tls.Config
	requireMTLS := caFile != "" && srvCertFile != "" && srvKeyFile != ""
	if requireMTLS {
		pool, err := loadCAPool(caFile)
		if err != nil {
			return nil, nil, err
		}
		cert, err := tls.LoadX509KeyPair(srvCertFile, srvKeyFile)
		if err != nil {
			return nil, nil, err
		}
		tlsCfg = ServerTLSConfig(cert, pool)
	} else {
		// Fail-closed: always require mTLS when verifier runs in HTTP runtime.
		requireMTLS = true
	}

	v, err := NewVerifier(Config{
		Issuer:           iss,
		Audience:         audience,
		Environment:      envName,
		AllowedSPIFFEIDs: allowed,
		VerifyKeys:       map[string]crypto.PublicKey{kid: pub},
		RequireMTLS:      requireMTLS,
	})
	if err != nil {
		return nil, nil, err
	}
	return v, tlsCfg, nil
}

// SignerAndTLSFromEnv builds a D1 assertion Signer and TLS 1.3 mTLS client config from environment.
func SignerAndTLSFromEnv(envName string) (*Signer, *tls.Config, error) {
	spiffe := "spiffe://zoikopay." + strings.ToLower(envName) + "/workload/d1-gateway"
	caFile := os.Getenv("ZP_SERVICE_TLS_CA_FILE")
	cliCertFile := os.Getenv("ZP_SERVICE_TLS_CERT_FILE")
	cliKeyFile := os.Getenv("ZP_SERVICE_TLS_KEY_FILE")
	privFile := os.Getenv("ZP_SERVICE_AUTH_PRIVATE_KEY_FILE")

	if devDir := os.Getenv("ZP_DEV_PKI_DIR"); devDir != "" && envName == "TEST" && privFile == "" {
		files, err := EnsureDevPKIFiles(devDir, spiffe, "localhost")
		if err != nil {
			return nil, nil, err
		}
		caFile, cliCertFile, cliKeyFile, privFile = files.CAFile, files.ClientCertFile, files.ClientKeyFile, files.SignPrivKeyFile
	}
	if privFile == "" {
		return nil, nil, nil
	}
	priv, err := loadPrivateKeyPEM(privFile)
	if err != nil {
		return nil, nil, err
	}
	kid := os.Getenv("ZP_SERVICE_AUTH_KEY_ID")
	if kid == "" {
		kid = "d1-eddsa-1"
	}
	iss := os.Getenv("ZP_SERVICE_AUTH_ISSUER")
	if iss == "" {
		iss = "https://workload.zoikopay." + strings.ToLower(envName)
	}
	signer := &Signer{
		Issuer:   iss,
		Subject:  spiffe,
		KeyID:    kid,
		Alg:      jose.EdDSA,
		Key:      priv,
		Lifetime: 30 * time.Second,
	}
	var tlsCfg *tls.Config
	if caFile != "" && cliCertFile != "" && cliKeyFile != "" {
		pool, err := loadCAPool(caFile)
		if err != nil {
			return nil, nil, err
		}
		cert, err := tls.LoadX509KeyPair(cliCertFile, cliKeyFile)
		if err != nil {
			return nil, nil, err
		}
		tlsCfg = ClientTLSConfig(cert, pool)
	}
	return signer, tlsCfg, nil
}
