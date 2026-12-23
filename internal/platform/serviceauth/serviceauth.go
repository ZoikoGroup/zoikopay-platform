// Package serviceauth implements dual cryptographic service-to-service
// authentication (D1ToD2ServiceAuth per ADR 0009 §2.4):
//  1. Transport layer: mTLS 1.3 with verified SPIFFE URI SAN.
//  2. Request-bound signed service assertion (EdDSA / ES256, <=60s TTL, jti replay guard).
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
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	jose "github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

const (
	// AssertionHeader carries the request-bound short-lived signed service assertion.
	AssertionHeader = "X-Zoiko-Service-Assertion"
	// MaxLifetime bounds the validity window of a service assertion (ADR 0009 §2.4).
	MaxLifetime = 60 * time.Second
	// DefaultClockSkew allows minor clock drift between local workloads.
	DefaultClockSkew = 5 * time.Second
	maxAssertionSize = 8 << 10
)

var (
	// ErrUnauthenticated indicates missing/invalid mTLS SAN or invalid/expired/replayed assertion (HTTP 401).
	ErrUnauthenticated = errors.New("serviceauth: unauthenticated workload")
	// ErrForbidden indicates valid caller identity failing environment or claim scope checks (HTTP 403).
	ErrForbidden = errors.New("serviceauth: permission denied for service scope")
)

// Claims defines the verified request-bound scope passed from D1 (gateway) to D2 (execution).
type Claims struct {
	Issuer        string `json:"iss"`
	Subject       string `json:"sub"` // Must equal verified mTLS peer SPIFFE URI SAN
	Audience      string `json:"aud"`
	Environment   string `json:"env"` // TEST | LIVE
	TenantID      string `json:"tenant_id"`
	MerchantID    string `json:"merchant_id"`
	CellID        string `json:"cell_id"`
	LegalEntityID string `json:"legal_entity_id"`
	PrincipalID   string `json:"principal_id"`
	ClientID      string `json:"client_id"`
	GrantVersion  string `json:"grant_version"`
	RequestID     string `json:"request_id"`
	CorrelationID string `json:"correlation_id"`
	TokenID       string `json:"jti"`
	IssuedAt      int64  `json:"iat"`
	ExpiresAt     int64  `json:"exp"`
}

func (c Claims) scopeValid() bool {
	return c.Environment != "" && (c.Environment == "TEST" || c.Environment == "LIVE") &&
		c.TenantID != "" && c.MerchantID != "" && c.CellID != "" && c.LegalEntityID != "" &&
		c.PrincipalID != "" && c.ClientID != "" && c.GrantVersion != "" &&
		c.RequestID != "" && c.CorrelationID != ""
}

// Config configures a fail-closed D2 service assertion & mTLS verifier.
type Config struct {
	// Issuer is the expected assertion iss claim (workload trust root).
	Issuer string
	// Audience is this service's pinned audience (e.g. "zoikopay-d2-execution").
	Audience string
	// Environment is the configured deployment environment ("TEST" or "LIVE").
	Environment string
	// AllowedSPIFFEIDs lists permitted client mTLS SPIFFE URI SANs.
	AllowedSPIFFEIDs []string
	// VerifyKeys maps key ID (kid) to trusted EdDSA or ECDSA P-256 public keys.
	VerifyKeys map[string]crypto.PublicKey
	// Now overrides clock for tests.
	Now func() time.Time
	// RequireMTLS enforces peer TLS 1.3 client certificate chain inspection.
	// Always true in runtime; tests must supply real mTLS connections unless explicitly testing assertion errors.
	RequireMTLS bool
}

// ReplayGuard prevents reuse of assertion jti identifiers within their lifetime window.
type ReplayGuard struct {
	mu   sync.Mutex
	seen map[string]time.Time
}

// NewReplayGuard returns an in-memory bounded replay guard.
func NewReplayGuard() *ReplayGuard {
	return &ReplayGuard{seen: make(map[string]time.Time)}
}

// CheckAndMark records jti until exp, returning false if already seen.
func (g *ReplayGuard) CheckAndMark(jti string, exp, now time.Time) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	for k, until := range g.seen {
		if !until.After(now) {
			delete(g.seen, k)
		}
	}
	if _, exists := g.seen[jti]; exists {
		return false
	}
	g.seen[jti] = exp.Add(DefaultClockSkew)
	return true
}

// Verifier enforces D1ToD2ServiceAuth (mTLS 1.3 + EdDSA/ES256 signed assertion).
type Verifier struct {
	cfg    Config
	replay *ReplayGuard
	now    func() time.Time
}

// NewVerifier validates cfg and constructs a fail-closed Verifier.
func NewVerifier(cfg Config) (*Verifier, error) {
	if cfg.Issuer == "" || cfg.Audience == "" {
		return nil, errors.New("serviceauth: issuer and audience are required")
	}
	if cfg.Environment != "TEST" && cfg.Environment != "LIVE" {
		return nil, fmt.Errorf("serviceauth: environment %q must be TEST or LIVE", cfg.Environment)
	}
	if len(cfg.AllowedSPIFFEIDs) == 0 {
		return nil, errors.New("serviceauth: at least one allowed SPIFFE ID is required")
	}
	if len(cfg.VerifyKeys) == 0 {
		return nil, errors.New("serviceauth: at least one verification public key is required")
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	return &Verifier{
		cfg:    cfg,
		replay: NewReplayGuard(),
		now:    nowFn,
	}, nil
}

// VerifyRequest authenticates both transport mTLS SAN and request-bound assertion.
func (v *Verifier) VerifyRequest(r *http.Request) (Claims, error) {
	if v == nil {
		return Claims{}, ErrUnauthenticated
	}
	peerSAN, err := v.verifyPeerTLS(r)
	if err != nil {
		return Claims{}, err
	}
	raw := extractAssertion(r)
	if raw == "" || len(raw) > maxAssertionSize {
		return Claims{}, fmt.Errorf("%w: missing or oversized service assertion", ErrUnauthenticated)
	}
	tok, err := jwt.ParseSigned(raw, []jose.SignatureAlgorithm{jose.EdDSA, jose.ES256})
	if err != nil {
		return Claims{}, fmt.Errorf("%w: malformed assertion or disallowed algorithm", ErrUnauthenticated)
	}
	if len(tok.Headers) != 1 {
		return Claims{}, fmt.Errorf("%w: assertion must have one signature", ErrUnauthenticated)
	}
	hdr := tok.Headers[0]
	if hdr.JSONWebKey != nil || hdr.KeyID == "" {
		return Claims{}, fmt.Errorf("%w: embedded key forbidden and kid required", ErrUnauthenticated)
	}
	pub, ok := v.cfg.VerifyKeys[hdr.KeyID]
	if !ok || pub == nil {
		return Claims{}, fmt.Errorf("%w: unknown signing key %q", ErrUnauthenticated, hdr.KeyID)
	}

	var claims Claims
	if err := tok.Claims(pub, &claims); err != nil {
		return Claims{}, fmt.Errorf("%w: invalid signature", ErrUnauthenticated)
	}
	if claims.Issuer != v.cfg.Issuer || claims.Audience != v.cfg.Audience {
		return Claims{}, fmt.Errorf("%w: issuer or audience mismatch", ErrUnauthenticated)
	}
	if peerSAN != "" && claims.Subject != peerSAN {
		return Claims{}, fmt.Errorf("%w: assertion subject does not match mTLS SPIFFE SAN", ErrUnauthenticated)
	}
	if !slices.Contains(v.cfg.AllowedSPIFFEIDs, claims.Subject) {
		return Claims{}, fmt.Errorf("%w: subject SPIFFE ID not allowlisted", ErrUnauthenticated)
	}
	now := v.now().UTC()
	iat := time.Unix(claims.IssuedAt, 0).UTC()
	exp := time.Unix(claims.ExpiresAt, 0).UTC()
	if claims.IssuedAt <= 0 || claims.ExpiresAt <= 0 || !exp.After(iat) {
		return Claims{}, fmt.Errorf("%w: invalid iat/exp timestamps", ErrUnauthenticated)
	}
	if exp.Sub(iat) > MaxLifetime {
		return Claims{}, fmt.Errorf("%w: assertion lifetime exceeds %s", ErrUnauthenticated, MaxLifetime)
	}
	if iat.After(now.Add(DefaultClockSkew)) || !exp.Add(DefaultClockSkew).After(now) {
		return Claims{}, fmt.Errorf("%w: assertion expired or not yet valid", ErrUnauthenticated)
	}
	if claims.TokenID == "" {
		return Claims{}, fmt.Errorf("%w: jti is required", ErrUnauthenticated)
	}
	if !v.replay.CheckAndMark(claims.TokenID, exp, now) {
		return Claims{}, fmt.Errorf("%w: assertion jti replayed", ErrUnauthenticated)
	}
	if claims.Environment != v.cfg.Environment {
		return Claims{}, fmt.Errorf("%w: environment %q != %q", ErrForbidden, claims.Environment, v.cfg.Environment)
	}
	if !claims.scopeValid() {
		return Claims{}, fmt.Errorf("%w: required scope claim missing", ErrForbidden)
	}
	return claims, nil
}

func (v *Verifier) verifyPeerTLS(r *http.Request) (string, error) {
	if !v.cfg.RequireMTLS {
		return "", nil
	}
	if r.TLS == nil || len(r.TLS.VerifiedChains) == 0 || len(r.TLS.PeerCertificates) == 0 {
		return "", fmt.Errorf("%w: verified client mTLS certificate required", ErrUnauthenticated)
	}
	if r.TLS.Version != 0 && r.TLS.Version < tls.VersionTLS13 {
		return "", fmt.Errorf("%w: TLS 1.3 required for mTLS", ErrUnauthenticated)
	}
	leaf := r.TLS.PeerCertificates[0]
	for _, uri := range leaf.URIs {
		san := uri.String()
		if slices.Contains(v.cfg.AllowedSPIFFEIDs, san) {
			return san, nil
		}
	}
	return "", fmt.Errorf("%w: client certificate lacks allowed SPIFFE URI SAN", ErrUnauthenticated)
}

func extractAssertion(r *http.Request) string {
	if raw := strings.TrimSpace(r.Header.Get(AssertionHeader)); raw != "" {
		return raw
	}
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if token, ok := strings.CutPrefix(authz, "Bearer "); ok {
		return strings.TrimSpace(token)
	}
	return ""
}

// Signer issues short-lived EdDSA (or ES256) request-bound service assertions.
type Signer struct {
	Issuer   string
	Subject  string
	KeyID    string
	Alg      jose.SignatureAlgorithm
	Key      crypto.Signer
	Lifetime time.Duration
	Now      func() time.Time
}

// Sign mints a compact signed JWS for one outbound call.
func (s *Signer) Sign(c Claims) (string, error) {
	if s == nil || s.Key == nil || s.KeyID == "" {
		return "", errors.New("serviceauth: incomplete signer")
	}
	nowFn := s.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	life := s.Lifetime
	if life <= 0 || life > MaxLifetime {
		life = 30 * time.Second
	}
	alg := s.Alg
	if alg == "" {
		alg = jose.EdDSA
	}
	if alg != jose.EdDSA && alg != jose.ES256 {
		return "", fmt.Errorf("serviceauth: unsupported signing alg %q", alg)
	}
	now := nowFn().UTC()
	c.Issuer = s.Issuer
	c.Subject = s.Subject
	c.IssuedAt = now.Unix()
	c.ExpiresAt = now.Add(life).Unix()
	if c.TokenID == "" {
		var buf [16]byte
		if _, err := rand.Read(buf[:]); err != nil {
			return "", fmt.Errorf("jti rand: %w", err)
		}
		c.TokenID = fmt.Sprintf("%x-%x-%x-%x-%x", buf[0:4], buf[4:6], buf[6:8], buf[8:10], buf[10:16])
	}
	if !c.scopeValid() || c.Audience == "" {
		return "", errors.New("serviceauth: claims incomplete")
	}
	sig, err := jose.NewSigner(jose.SigningKey{Algorithm: alg, Key: jose.JSONWebKey{Key: s.Key, KeyID: s.KeyID, Algorithm: string(alg)}},
		(&jose.SignerOptions{}).WithType("JWT"))
	if err != nil {
		return "", fmt.Errorf("new signer: %w", err)
	}
	tok, err := jwt.Signed(sig).Claims(c).Serialize()
	if err != nil {
		return "", fmt.Errorf("sign assertion: %w", err)
	}
	return tok, nil
}

// DevPKI holds an ephemeral or local-development mTLS CA, leaf server/client
// certificates with SPIFFE SANs, and an Ed25519 assertion keypair.
type DevPKI struct {
	CAPool      *x509.CertPool
	ServerCert  tls.Certificate
	ClientCert  tls.Certificate
	AssertionID string
	PrivateKey  ed25519.PrivateKey
	PublicKey   ed25519.PublicKey
}

// GenerateDevPKI creates a TLS 1.3 mTLS PKI + Ed25519 signing keypair in memory
// for local sandboxes and integration test harnesses.
func GenerateDevPKI(clientSPIFFE, serverDNS string) (*DevPKI, error) {
	caPub, caPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	caTmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "ZoikoPay Dev Workload CA"},
		NotBefore:             now.Add(-time.Minute),
		NotAfter:              now.Add(24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, caPub, caPriv)
	if err != nil {
		return nil, err
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	pool.AddCert(caCert)

	signLeaf := func(serial int64, cn string, spiffeURI string, ips []net.IP, dns []string, usage x509.ExtKeyUsage) (tls.Certificate, error) {
		pub, priv, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return tls.Certificate{}, err
		}
		var uris []*url.URL
		if spiffeURI != "" {
			u, err := url.Parse(spiffeURI)
			if err != nil {
				return tls.Certificate{}, err
			}
			uris = append(uris, u)
		}
		tmpl := &x509.Certificate{
			SerialNumber: big.NewInt(serial),
			Subject:      pkix.Name{CommonName: cn},
			NotBefore:    now.Add(-time.Minute),
			NotAfter:     now.Add(24 * time.Hour),
			KeyUsage:     x509.KeyUsageDigitalSignature,
			ExtKeyUsage:  []x509.ExtKeyUsage{usage},
			IPAddresses:  ips,
			DNSNames:     dns,
			URIs:         uris,
		}
		der, err := x509.CreateCertificate(rand.Reader, tmpl, caCert, pub, caPriv)
		if err != nil {
			return tls.Certificate{}, err
		}
		privBytes, err := x509.MarshalPKCS8PrivateKey(priv)
		if err != nil {
			return tls.Certificate{}, err
		}
		certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
		keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: privBytes})
		return tls.X509KeyPair(certPEM, keyPEM)
	}

	if serverDNS == "" {
		serverDNS = "localhost"
	}
	srvCert, err := signLeaf(2, "d2-execution", "", []net.IP{net.ParseIP("127.0.0.1"), net.IPv6loopback}, []string{serverDNS}, x509.ExtKeyUsageServerAuth)
	if err != nil {
		return nil, err
	}
	cliCert, err := signLeaf(3, "d1-gateway", clientSPIFFE, nil, nil, x509.ExtKeyUsageClientAuth)
	if err != nil {
		return nil, err
	}
	aPub, aPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	return &DevPKI{
		CAPool:      pool,
		ServerCert:  srvCert,
		ClientCert:  cliCert,
		AssertionID: "d1-eddsa-1",
		PrivateKey:  aPriv,
		PublicKey:   aPub,
	}, nil
}

// ServerTLSConfig returns a TLS 1.3 mTLS server config verifying client certificates against caPool.
func ServerTLSConfig(cert tls.Certificate, caPool *x509.CertPool) *tls.Config {
	return &tls.Config{
		Certificates: []tls.Certificate{cert},
		ClientCAs:    caPool,
		ClientAuth:   tls.RequireAndVerifyClientCert,
		MinVersion:   tls.VersionTLS13,
	}
}

// ClientTLSConfig returns a TLS 1.3 mTLS client config presenting cert and verifying server certs against caPool.
func ClientTLSConfig(cert tls.Certificate, caPool *x509.CertPool) *tls.Config {
	return &tls.Config{
		Certificates: []tls.Certificate{cert},
		RootCAs:      caPool,
		MinVersion:   tls.VersionTLS13,
	}
}
