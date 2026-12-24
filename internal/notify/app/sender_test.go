package app

import (
	"context"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/notify/domain"
)

// publicIP stands in for a merchant's public address. It is never dialed: the
// fake dialer sends it to the local test server.
var publicIP = netip.MustParseAddr("93.184.215.14")

type fakeResolver struct {
	mu      sync.Mutex
	answers [][]netip.Addr // one per lookup; the last repeats
	calls   int
}

func (f *fakeResolver) LookupNetIP(_ context.Context, _, _ string) ([]netip.Addr, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	a := f.answers[min(f.calls, len(f.answers)-1)]
	f.calls++
	if len(a) == 0 {
		return nil, errors.New("no such host")
	}
	return a, nil
}

// set replaces the answers and starts counting lookups again.
func (f *fakeResolver) set(answers ...[]netip.Addr) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.answers, f.calls = answers, 0
}

func (f *fakeResolver) lookups() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

type fakeDialer struct {
	mu     sync.Mutex
	to     string // the real address behind publicIP
	dialed []string
}

func (f *fakeDialer) dial(ctx context.Context, network, address string) (net.Conn, error) {
	f.mu.Lock()
	f.dialed = append(f.dialed, address)
	f.mu.Unlock()
	host, _, _ := net.SplitHostPort(address)
	if host != publicIP.String() {
		return nil, errors.New("test dialer: unexpected address " + address)
	}
	f.mu.Lock()
	to := f.to
	f.mu.Unlock()
	return (&net.Dialer{}).DialContext(ctx, network, to)
}

// addrs returns a copy of the addresses dialed so far.
func (f *fakeDialer) addrs() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.dialed...)
}

// harness is a TLS server reachable as https://example.com:<port>/hook (the
// test certificate's name) through the fake resolver and dialer.
type harness struct {
	srv      *httptest.Server
	resolver *fakeResolver
	dialer   *fakeDialer
	sender   *Sender
	policy   domain.EgressPolicy
	url      string
}

func newHarness(t *testing.T, h http.HandlerFunc) *harness {
	t.Helper()
	srv := httptest.NewTLSServer(h)
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	port, _ := strconv.ParseUint(u.Port(), 10, 16)
	roots := x509.NewCertPool()
	roots.AddCert(srv.Certificate())
	hs := &harness{
		srv:      srv,
		resolver: &fakeResolver{answers: [][]netip.Addr{{publicIP}}},
		dialer:   &fakeDialer{to: srv.Listener.Addr().String()},
		policy:   domain.EgressPolicy{Ports: []uint16{uint16(port)}},
		url:      "https://example.com:" + u.Port() + "/hook",
	}
	hs.sender = &Sender{Resolver: hs.resolver, Dial: hs.dialer.dial, RootCAs: roots, ConnectTimeout: 2 * time.Second, TotalTimeout: 3 * time.Second}
	return hs
}

func (h *harness) send(t *testing.T, body string) Result {
	t.Helper()
	hdr := http.Header{}
	hdr.Set(domain.HeaderEventID, "evt_1")
	return h.sender.Send(context.Background(), h.policy, Request{URL: h.url, Header: hdr, Body: []byte(body)})
}

func TestSendAcknowledgedThroughThePinnedAddress(t *testing.T) {
	var mu sync.Mutex
	var gotBody, gotEvent, gotHost string
	h := newHarness(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		gotBody, gotEvent, gotHost = string(b), r.Header.Get(domain.HeaderEventID), r.Host
		mu.Unlock()
		_, _ = w.Write([]byte("ok"))
	})
	res := h.send(t, `{"a":1}`)
	mu.Lock()
	defer mu.Unlock()
	if res.Status != 200 || res.Class() != domain.OutcomeAcknowledged || res.Transport != 0 {
		t.Fatalf("result %+v", res)
	}
	if gotBody != `{"a":1}` || gotEvent != "evt_1" || !strings.HasPrefix(gotHost, "example.com:") {
		t.Errorf("server saw body %q, event %q, host %q", gotBody, gotEvent, gotHost)
	}
	if dialed := h.dialer.addrs(); res.ConnectedIP != publicIP || len(dialed) != 1 || !strings.HasPrefix(dialed[0], publicIP.String()+":") {
		t.Errorf("connected %v, dialed %v; want only the checked address", res.ConnectedIP, dialed)
	}
	sum := sha256.Sum256([]byte("ok"))
	if res.ResponseSHA256 != hex.EncodeToString(sum[:]) {
		t.Errorf("response digest %s", res.ResponseSHA256)
	}
}

func TestSendNeverFollowsRedirects(t *testing.T) {
	var followed atomic.Bool
	h := newHarness(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/elsewhere" {
			followed.Store(true)
			return
		}
		http.Redirect(w, r, "/elsewhere", http.StatusFound)
	})
	res := h.send(t, `{}`)
	if res.Status != http.StatusFound || res.Class() != domain.OutcomeRedirect || followed.Load() {
		t.Errorf("result %+v, followed %v; want 302 REDIRECT_REFUSED, not followed", res, followed.Load())
	}
}

func TestSendRefusesAnyBlockedAddressInTheAnswer(t *testing.T) {
	for name, answer := range map[string][]netip.Addr{
		"private":             {netip.MustParseAddr("10.0.0.5")},
		"public then private": {publicIP, netip.MustParseAddr("192.168.1.10")},
		"cloud metadata":      {netip.MustParseAddr("169.254.169.254")},
		"mapped loopback":     {netip.MustParseAddr("::ffff:127.0.0.1")},
		"NAT64 private":       {netip.MustParseAddr("64:ff9b::a00:1")},
	} {
		t.Run(name, func(t *testing.T) {
			var hits atomic.Int32
			h := newHarness(t, func(http.ResponseWriter, *http.Request) { hits.Add(1) })
			h.resolver.set(answer)
			res := h.send(t, `{}`)
			if res.Transport != domain.TransportUnsafe || res.Class() != domain.OutcomeBlocked {
				t.Errorf("result %+v; want UNSAFE / EGRESS_BLOCKED", res)
			}
			if dialed := h.dialer.addrs(); len(dialed) != 0 || hits.Load() != 0 {
				t.Errorf("dialed %v, server hits %d; want no connection", dialed, hits.Load())
			}
		})
	}
}

func TestSendResolvesOnceSoRebindingCannotSwitchTheAddress(t *testing.T) {
	h := newHarness(t, func(http.ResponseWriter, *http.Request) {})
	// A rebinding DNS server answers public first, then loopback.
	h.resolver.set([]netip.Addr{publicIP}, []netip.Addr{netip.MustParseAddr("127.0.0.1")})
	res := h.send(t, `{}`)
	if res.Status != 200 {
		t.Fatalf("result %+v", res)
	}
	if n, dialed := h.resolver.lookups(), h.dialer.addrs(); n != 1 || len(dialed) != 1 || !strings.HasPrefix(dialed[0], publicIP.String()+":") {
		t.Errorf("lookups %d, dialed %v; want one lookup and a connection to the checked address only", n, dialed)
	}
	// The next attempt checks again and refuses the rebound answer.
	if res := h.send(t, `{}`); res.Transport != domain.TransportUnsafe {
		t.Errorf("second attempt %+v; want UNSAFE", res)
	}
}

func TestSendTimesOutAsNoAnswer(t *testing.T) {
	h := newHarness(t, func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
		}
	})
	h.sender.TotalTimeout = 300 * time.Millisecond
	start := time.Now()
	res := h.send(t, `{}`)
	if res.Transport != domain.TransportTimeout || res.Class() != domain.OutcomeNoAnswer {
		t.Errorf("result %+v; want TIMEOUT / NO_ANSWER", res)
	}
	if took := time.Since(start); took > 2*time.Second {
		t.Errorf("took %s; want about the 300 ms limit", took)
	}
}

func TestSendRefusesAnUntrustedCertificate(t *testing.T) {
	h := newHarness(t, func(http.ResponseWriter, *http.Request) {})
	h.sender.RootCAs = x509.NewCertPool() // trusts nothing
	if res := h.send(t, `{}`); res.Transport != domain.TransportTLS || res.Class() != domain.OutcomeBlocked {
		t.Errorf("result %+v; want TLS / EGRESS_BLOCKED", res)
	}
}

func TestSendClassifiesStatusesAndRetryAfter(t *testing.T) {
	for _, tc := range []struct {
		status     int
		retryAfter string
		class      domain.OutcomeClass
		wait       time.Duration
	}{
		{410, "", domain.OutcomeRejected, 0},
		{400, "", domain.OutcomeRejected, 0},
		{503, "120", domain.OutcomeRetryable, 120 * time.Second},
		{429, "7", domain.OutcomeRetryable, 7 * time.Second},
		{500, "soon", domain.OutcomeRetryable, 0},
	} {
		h := newHarness(t, func(w http.ResponseWriter, _ *http.Request) {
			if tc.retryAfter != "" {
				w.Header().Set("Retry-After", tc.retryAfter)
			}
			w.WriteHeader(tc.status)
		})
		res := h.send(t, `{}`)
		if res.Status != tc.status || res.Class() != tc.class || res.RetryAfter != tc.wait {
			t.Errorf("%d: result %+v; want %s, Retry-After %s", tc.status, res, tc.class, tc.wait)
		}
	}
}

func TestSendIgnoresProxySettings(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:1")
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	h := newHarness(t, func(http.ResponseWriter, *http.Request) {})
	if res := h.send(t, `{}`); res.Status != 200 {
		t.Errorf("result %+v; want a direct connection", res)
	}
}

func TestSendCapsTheResponseRead(t *testing.T) {
	big := strings.Repeat("x", 1<<20)
	h := newHarness(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(big)) })
	h.sender.MaxResponse = 1024
	res := h.send(t, `{}`)
	sum := sha256.Sum256([]byte(big[:1024]))
	if res.Status != 200 || res.ResponseSHA256 != hex.EncodeToString(sum[:]) {
		t.Errorf("result %+v; want the digest of the first 1 KiB only", res)
	}
}

func TestSendRefusesBeforeAnyLookup(t *testing.T) {
	h := newHarness(t, func(http.ResponseWriter, *http.Request) {})
	for name, req := range map[string]Request{
		"plain http":     {URL: strings.Replace(h.url, "https://", "http://", 1), Body: []byte(`{}`)},
		"IP literal":     {URL: "https://93.184.215.14/hook", Body: []byte(`{}`)},
		"oversized body": {URL: h.url, Body: make([]byte, MaxBody+1)},
	} {
		if res := h.sender.Send(context.Background(), h.policy, req); res.Transport != domain.TransportUnsafe {
			t.Errorf("%s: result %+v; want UNSAFE", name, res)
		}
	}
	if n, dialed := h.resolver.lookups(), h.dialer.addrs(); n != 0 || len(dialed) != 0 {
		t.Errorf("lookups %d, dials %v; want none", n, dialed)
	}
}

func TestSendConnectFailureIsNoAnswer(t *testing.T) {
	h := newHarness(t, func(http.ResponseWriter, *http.Request) {})
	h.dialer.mu.Lock()
	h.dialer.to = "127.0.0.1:1" // nothing listens
	h.dialer.mu.Unlock()
	if res := h.send(t, `{}`); res.Transport != domain.TransportConnect || res.Class() != domain.OutcomeNoAnswer {
		t.Errorf("result %+v; want CONNECT / NO_ANSWER", res)
	}
}

func TestSendLocalTestTarget(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	local := domain.EgressPolicy{AllowLocalHTTP: true}
	s := &Sender{TotalTimeout: 3 * time.Second}
	if res := s.Send(context.Background(), local, Request{URL: "http://127.0.0.1:" + u.Port() + "/hook", Body: []byte(`{}`)}); res.Status != 200 {
		t.Errorf("local flag on: result %+v; want 200", res)
	}
	if res := s.Send(context.Background(), domain.EgressPolicy{}, Request{URL: "http://127.0.0.1:" + u.Port() + "/hook", Body: []byte(`{}`)}); res.Transport != domain.TransportUnsafe {
		t.Errorf("local flag off: result %+v; want UNSAFE", res)
	}
	// localhost that resolves to a public address is not a local target.
	r := &fakeResolver{answers: [][]netip.Addr{{publicIP}}}
	s.Resolver = r
	if res := s.Send(context.Background(), local, Request{URL: "http://localhost:" + u.Port() + "/hook", Body: []byte(`{}`)}); res.Transport != domain.TransportUnsafe {
		t.Errorf("localhost resolving to a public address: %+v; want UNSAFE", res)
	}
}

func TestRetryAfterHeader(t *testing.T) {
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	for v, want := range map[string]time.Duration{
		"":                              0,
		"30":                            30 * time.Second,
		"0":                             0,
		"-5":                            0,
		"86401":                         0,
		"Sat, 19 Dec 2026 10:02:00 GMT": 2 * time.Minute,
		"Sat, 19 Dec 2026 09:00:00 GMT": 0,
		"later":                         0,
	} {
		if got := retryAfter(v, now); got != want {
			t.Errorf("retryAfter(%q) = %s; want %s", v, got, want)
		}
	}
}
