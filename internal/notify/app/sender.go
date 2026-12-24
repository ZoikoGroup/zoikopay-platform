package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"time"

	"github.com/zoiko/zoikopay/internal/notify/domain"
)

// Resolver looks up a host's addresses (net.Resolver satisfies it).
type Resolver interface {
	LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error)
}

// DialFunc opens a connection (net.Dialer.DialContext satisfies it).
type DialFunc func(ctx context.Context, network, address string) (net.Conn, error)

// Sender delivers one signed request under the egress rules of 04-07 §8
// (OPEN_QUESTIONS Q45 45.7): the URL is checked, every DNS answer is checked,
// and the socket connects to the checked address itself, so a second DNS
// answer (rebinding) cannot redirect it. No proxy, no redirects, TLS 1.2 or
// later, bounded time, a bounded body and a capped, discarded response.
type Sender struct {
	Resolver       Resolver       // default net.DefaultResolver
	Dial           DialFunc       // default a net.Dialer with ConnectTimeout
	RootCAs        *x509.CertPool // nil: the system roots
	ConnectTimeout time.Duration  // default 5 s (connect and TLS handshake)
	TotalTimeout   time.Duration  // default 15 s (whole attempt)
	MaxResponse    int64          // bytes of response read and hashed; default 64 KiB
}

// MaxBody is the largest payload sent (04-07 §8).
const MaxBody = 64 << 10

// Sender defaults.
const (
	DefaultConnectTimeout = 5 * time.Second
	DefaultTotalTimeout   = 15 * time.Second
)

// ErrUnresolved is returned when a host has no address.
var ErrUnresolved = errors.New("host does not resolve")

func (s *Sender) connectTimeout() time.Duration {
	if s.ConnectTimeout > 0 {
		return s.ConnectTimeout
	}
	return DefaultConnectTimeout
}

func (s *Sender) totalTimeout() time.Duration {
	if s.TotalTimeout > 0 {
		return s.TotalTimeout
	}
	return DefaultTotalTimeout
}

func (s *Sender) maxResponse() int64 {
	if s.MaxResponse > 0 {
		return s.MaxResponse
	}
	return 64 << 10
}

// Resolve returns the target's addresses, all of which passed the policy.
// One blocked address refuses the whole answer (domain.ErrUnsafeAddress).
func (s *Sender) Resolve(ctx context.Context, t domain.Target) ([]netip.Addr, error) {
	var addrs []netip.Addr
	if a, err := netip.ParseAddr(t.Host); err == nil {
		addrs = []netip.Addr{a} // a local TEST target's loopback literal
	} else {
		r := s.Resolver
		if r == nil {
			r = net.DefaultResolver
		}
		addrs, err = r.LookupNetIP(ctx, "ip", t.Host)
		if err != nil {
			return nil, fmt.Errorf("%w: %w", ErrUnresolved, err)
		}
	}
	if len(addrs) == 0 {
		return nil, ErrUnresolved
	}
	for _, a := range addrs {
		if err := domain.CheckAddress(t, a); err != nil {
			return nil, err
		}
	}
	return addrs, nil
}

// Request is one signed delivery attempt.
type Request struct {
	URL    string
	Header http.Header
	Body   []byte
}

// Result is what happened. Exactly one of Status and Transport is set.
type Result struct {
	Status         int
	Transport      domain.Transport
	ConnectedIP    netip.Addr // the checked address dialed, if any
	ResponseSHA256 string     // of the first MaxResponse bytes, when a response came
	RetryAfter     time.Duration
}

// Class is the attempt's outcome class.
func (r Result) Class() domain.OutcomeClass {
	if r.Transport != 0 {
		return domain.ClassifyTransport(r.Transport)
	}
	return domain.ClassifyStatus(r.Status)
}

// Send makes one attempt under policy. It never follows a redirect: a 3xx is
// returned as the result.
func (s *Sender) Send(ctx context.Context, policy domain.EgressPolicy, req Request) Result {
	if len(req.Body) > MaxBody {
		return Result{Transport: domain.TransportUnsafe}
	}
	target, err := policy.CheckURL(req.URL)
	if err != nil {
		return Result{Transport: domain.TransportUnsafe}
	}
	ctx, cancel := context.WithTimeout(ctx, s.totalTimeout())
	defer cancel()

	addrs, err := s.Resolve(ctx, target)
	switch {
	case errors.Is(err, domain.ErrUnsafeAddress):
		return Result{Transport: domain.TransportUnsafe}
	case err != nil:
		return Result{Transport: transportOf(err)}
	}
	addr := addrs[0]
	pinned := net.JoinHostPort(addr.String(), strconv.Itoa(int(target.Port)))
	res := Result{ConnectedIP: addr}

	dial := s.Dial
	if dial == nil {
		dial = (&net.Dialer{Timeout: s.connectTimeout()}).DialContext
	}
	transport := &http.Transport{
		Proxy: nil, // never a proxy, whatever the environment says
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			ctx, cancel := context.WithTimeout(ctx, s.connectTimeout())
			defer cancel()
			return dial(ctx, network, pinned) // the checked address, never a fresh lookup
		},
		TLSClientConfig:        &tls.Config{ServerName: target.Host, MinVersion: tls.VersionTLS12, RootCAs: s.RootCAs},
		TLSHandshakeTimeout:    s.connectTimeout(),
		DisableKeepAlives:      true,
		MaxResponseHeaderBytes: 16 << 10,
		ResponseHeaderTimeout:  s.totalTimeout(),
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Timeout:       s.totalTimeout(),
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, target.URL, bytes.NewReader(req.Body))
	if err != nil {
		return Result{Transport: domain.TransportUnsafe}
	}
	for k, v := range req.Header {
		httpReq.Header[k] = append([]string(nil), v...)
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		res.Transport = transportOf(err)
		return res
	}
	defer func() { _ = resp.Body.Close() }()
	h := sha256.New()
	_, _ = io.Copy(h, io.LimitReader(resp.Body, s.maxResponse())) // the rest is never read
	res.Status = resp.StatusCode
	res.ResponseSHA256 = hex.EncodeToString(h.Sum(nil))
	res.RetryAfter = retryAfter(resp.Header.Get("Retry-After"), time.Now())
	return res
}

// transportOf maps a client error to a transport failure.
func transportOf(err error) domain.Transport {
	var (
		verify   *tls.CertificateVerificationError
		unknown  x509.UnknownAuthorityError
		hostname x509.HostnameError
		invalid  x509.CertificateInvalidError
		record   tls.RecordHeaderError
		alert    tls.AlertError
		netErr   net.Error
	)
	switch {
	case errors.As(err, &verify), errors.As(err, &unknown), errors.As(err, &hostname), errors.As(err, &invalid),
		errors.As(err, &record), errors.As(err, &alert):
		return domain.TransportTLS
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &netErr) && netErr.Timeout():
		return domain.TransportTimeout
	default:
		return domain.TransportConnect
	}
}

// retryAfter reads a Retry-After header: delay seconds or an HTTP date.
func retryAfter(v string, now time.Time) time.Duration {
	if v == "" {
		return 0
	}
	if secs, err := strconv.ParseInt(v, 10, 64); err == nil {
		if secs <= 0 || secs > int64((24*time.Hour)/time.Second) {
			return 0
		}
		return time.Duration(secs) * time.Second
	}
	if at, err := http.ParseTime(v); err == nil && at.After(now) {
		return at.Sub(now)
	}
	return 0
}
