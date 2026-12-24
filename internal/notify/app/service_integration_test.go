//go:build integration

package app

import (
	"context"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
)

// clock is a settable test clock.
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

// receiver is a merchant endpoint that verifies every request as a merchant
// must (04-07 §6.3) and answers with a programmable status.
// Every field the server goroutines touch is an atomic or sits behind mu, so
// the tests are race-free under go test -race.
type receiver struct {
	mu       sync.Mutex
	secrets  map[string][]byte // kid -> secret
	endpoint string
	status   atomic.Int32
	hits     atomic.Int32
	bad      []string // verification failures
	seen     []http.Header
	// hook, when set, sees each request first; returning true means handled.
	hook atomic.Pointer[func(http.ResponseWriter, *http.Request) bool]
}

func (r *receiver) handle(w http.ResponseWriter, req *http.Request) {
	if h := r.hook.Load(); h != nil && (*h)(w, req) {
		return
	}
	r.hits.Add(1)
	body, _ := io.ReadAll(req.Body)
	r.mu.Lock()
	err := domain.Verify(domain.Receipt{
		Header: req.Header.Get(domain.HeaderSignature), EndpointID: r.endpoint,
		EventID: req.Header.Get(domain.HeaderEventID), DeliveryID: req.Header.Get(domain.HeaderDeliveryID), Body: body,
	}, r.secrets, time.Now())
	if err != nil {
		r.bad = append(r.bad, err.Error())
	}
	if req.Header.Get(domain.HeaderEndpointID) != r.endpoint {
		r.bad = append(r.bad, "wrong endpoint header")
	}
	if ct := req.Header.Get("Content-Type"); ct != domain.ContentType {
		r.bad = append(r.bad, "Content-Type "+ct) // 04-07 §5: application/json; charset=utf-8
	}
	r.seen = append(r.seen, req.Header.Clone())
	r.mu.Unlock()
	w.WriteHeader(int(r.status.Load()))
}

// report returns copies of the verification failures and request headers.
func (r *receiver) report() (bad []string, seen []http.Header) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.bad...), append([]http.Header(nil), r.seen...)
}

type world struct {
	t      *testing.T
	ctx    context.Context
	gov    *pgxpool.Pool
	su     *pgxpool.Pool
	relay  *pgxpool.Pool // zp_relay: inserts into the intake only
	sealer *Sealer
}

func newWorld(t *testing.T) *world {
	ctx := context.Background()
	pg := dbtest.Start(t)
	r := migrate.Runner{Pool: pg.Pool(t, "zp_migrator"), Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "migrations"))}
	if _, err := r.Up(ctx); err != nil {
		t.Fatalf("apply real migrations: %v", err)
	}
	s, err := NewSealer("local-test", testKEK(9))
	if err != nil {
		t.Fatal(err)
	}
	return &world{t: t, ctx: ctx, gov: pg.Pool(t, "zp_governance"), su: pg.Pool(t, "postgres"),
		relay: pg.Pool(t, "zp_relay"), sealer: s}
}

// merchant is one tenant's merchant with its own endpoint server.
type merchant struct {
	scope db.Tenant
	id    string
	h     *harness
	rcv   *receiver
	svc   *Service
	clk   *clock
}

func (w *world) merchant(t *testing.T, environment string) *merchant {
	t.Helper()
	rcv := &receiver{secrets: map[string][]byte{}}
	rcv.status.Store(204)
	h := newHarness(t, rcv.handle)
	clk := &clock{t: time.Now().UTC().Truncate(time.Microsecond)}
	fast := domain.Schedule{Delays: []time.Duration{0, time.Second, 2 * time.Second}, TTL: time.Hour}
	cfg := Config{APIVersion: DefaultAPIVersion, Ports: h.policy.Ports, TestSchedule: &fast, LeaseFor: 30 * time.Second, Batch: 50}
	svc, err := New(w.gov, w.sealer, h.sender, cfg, WithClock(clk.Now), WithRand(func() float64 { return 0 }))
	if err != nil {
		t.Fatal(err)
	}
	return &merchant{
		scope: db.Tenant{Environment: environment, CellID: "cell_uk_01", LegalEntityID: "zp:none", TenantID: ids.NewPublic(ids.Tenant)},
		id:    ids.NewPublic(ids.Merchant), h: h, rcv: rcv, svc: svc, clk: clk,
	}
}

func (m *merchant) create(t *testing.T, ctx context.Context) CreatedEndpoint {
	t.Helper()
	c, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: m.h.url})
	if err != nil {
		t.Fatalf("create endpoint: %v", err)
	}
	m.rcv.mu.Lock()
	m.rcv.endpoint, m.rcv.secrets[c.KeyID] = c.EndpointID, []byte(c.Secret)
	m.rcv.mu.Unlock()
	return c
}

func (m *merchant) test(t *testing.T, ctx context.Context, endpoint string) TestEvent {
	t.Helper()
	te, err := m.svc.SendTestEvent(ctx, m.scope, m.id, endpoint)
	if err != nil {
		t.Fatalf("send test event: %v", err)
	}
	return te
}

type deliveryRow struct {
	Status   string
	Attempts int
	NextDue  *time.Time
	Fence    int64
	Finished bool // off the schedule
}

func (w *world) delivery(t *testing.T, publicID string) deliveryRow {
	t.Helper()
	var d deliveryRow
	err := w.su.QueryRow(w.ctx, `SELECT d.status, d.attempts, d.next_due_at_utc, d.fence_epoch, s.done_at_utc IS NOT NULL
		FROM notify.webhook_deliveries d JOIN notify.delivery_schedule s USING (delivery_id) WHERE d.public_id = $1`, publicID).
		Scan(&d.Status, &d.Attempts, &d.NextDue, &d.Fence, &d.Finished)
	if err != nil {
		t.Fatalf("read delivery: %v", err)
	}
	return d
}

type attemptRow struct {
	Number    int
	Fence     int64
	Class     string
	Status    *int
	Transport *string
	IP        *string
}

func (w *world) attempts(t *testing.T, deliveryPublicID string) []attemptRow {
	t.Helper()
	rows, err := w.su.Query(w.ctx, `SELECT a.attempt_number, a.fence_epoch, a.outcome_class, a.http_status, a.transport_error, a.connected_ip
		FROM notify.webhook_attempts a JOIN notify.webhook_deliveries d USING (delivery_id)
		WHERE d.public_id = $1 ORDER BY a.attempt_number`, deliveryPublicID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []attemptRow
	for rows.Next() {
		var a attemptRow
		if err := rows.Scan(&a.Number, &a.Fence, &a.Class, &a.Status, &a.Transport, &a.IP); err != nil {
			t.Fatal(err)
		}
		out = append(out, a)
	}
	return out
}

func (w *world) endpointStatus(t *testing.T, publicID string) (string, bool) {
	t.Helper()
	var status string
	var verified bool
	if err := w.su.QueryRow(w.ctx, `SELECT status, verified_at_utc IS NOT NULL FROM notify.webhook_endpoints WHERE public_id = $1`, publicID).
		Scan(&status, &verified); err != nil {
		t.Fatal(err)
	}
	return status, verified
}

type startRow struct {
	Number   int
	Fence    int64
	Finished bool // its outcome is recorded under the same attempt ID
}

// starts lists a delivery's attempt starts (45.G3) and whether each has its
// outcome.
func (w *world) starts(t *testing.T, deliveryPublicID string) []startRow {
	t.Helper()
	rows, err := w.su.Query(w.ctx, `SELECT s.attempt_number, s.fence_epoch, a.attempt_id IS NOT NULL
		FROM notify.webhook_attempt_starts s JOIN notify.webhook_deliveries d USING (delivery_id)
		LEFT JOIN notify.webhook_attempts a ON a.attempt_id = s.attempt_id AND a.public_id = s.public_id
		WHERE d.public_id = $1 ORDER BY s.attempt_number`, deliveryPublicID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []startRow
	for rows.Next() {
		var r startRow
		if err := rows.Scan(&r.Number, &r.Fence, &r.Finished); err != nil {
			t.Fatal(err)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func run(t *testing.T, ctx context.Context, s *Service, worker string) Stats {
	t.Helper()
	st, err := s.RunOnce(ctx, worker)
	if err != nil {
		t.Fatalf("RunOnce(%s): %v", worker, err)
	}
	return st
}

// TestWebhookDispatcher runs registration, test events and the dispatcher
// against the real migrations and a local TLS endpoint (OPEN_QUESTIONS Q45
// phase 1). Subtests run in order and each leaves no due work behind.
func TestWebhookDispatcher(t *testing.T) {
	w := newWorld(t)
	ctx := w.ctx

	t.Run("an acknowledged, correctly signed test event verifies the endpoint", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := m.create(t, ctx)
		if !strings.HasPrefix(c.Secret, "whsec_") || len(c.Secret) != len("whsec_")+43 || c.Status != "PENDING_VERIFICATION" {
			t.Fatalf("created %v (status %s)", c, c.Status)
		}
		if strings.Contains(c.String(), c.Secret) {
			t.Error("CreatedEndpoint.String shows the secret")
		}
		if _, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: m.h.url}); !errors.Is(err, ErrDuplicateURL) {
			t.Errorf("same URL again: %v; want ErrDuplicateURL", err)
		}

		// Nothing secret is stored in the clear: not the secret, not the URL.
		var dump string
		if err := w.su.QueryRow(ctx, `SELECT concat_ws(E'\n',
				(SELECT string_agg(row_to_json(e)::text, E'\n') FROM notify.webhook_endpoints e),
				(SELECT string_agg(row_to_json(k)::text, E'\n') FROM notify.webhook_signing_keys k))`).Scan(&dump); err != nil {
			t.Fatal(err)
		}
		for name, needle := range map[string]string{
			"secret": c.Secret, "secret (hex)": hex.EncodeToString([]byte(c.Secret)),
			"URL path": "/hook", "URL (hex)": hex.EncodeToString([]byte(m.h.url)),
		} {
			if strings.Contains(dump, needle) {
				t.Errorf("the %s is stored in the clear", name)
			}
		}

		te := m.test(t, ctx, c.EndpointID)
		if st := run(t, ctx, m.svc, "w1"); st.Sent != 1 || st.Stale != 0 {
			t.Fatalf("stats %+v; want one attempt", st)
		}
		bad, seen := m.rcv.report()
		if m.rcv.hits.Load() != 1 || len(bad) != 0 || len(seen) != 1 {
			t.Fatalf("receiver: %d hits, verification failures %v", m.rcv.hits.Load(), bad)
		}
		hdr := seen[0]
		if hdr.Get(domain.HeaderEventID) != te.EventID || hdr.Get(domain.HeaderDeliveryID) != te.DeliveryID ||
			!strings.Contains(hdr.Get(domain.HeaderSignature), "kid="+c.KeyID) {
			t.Errorf("headers %v", hdr)
		}
		if d := w.delivery(t, te.DeliveryID); d.Status != "ACKNOWLEDGED" || d.Attempts != 1 || !d.Finished {
			t.Errorf("delivery %+v", d)
		}
		a := w.attempts(t, te.DeliveryID)
		if len(a) != 1 || a[0].Class != "ACKNOWLEDGED" || a[0].Status == nil || *a[0].Status != 204 ||
			a[0].IP == nil || *a[0].IP != publicIP.String() {
			t.Errorf("attempts %+v", a)
		}
		if status, verified := w.endpointStatus(t, c.EndpointID); status != "ACTIVE" || !verified {
			t.Errorf("endpoint %s verified=%v; want ACTIVE and verified (D7)", status, verified)
		}
		if st := run(t, ctx, m.svc, "w1"); st != (Stats{}) {
			t.Errorf("second pass %+v; want nothing to do", st)
		}
	})

	t.Run("410 quarantines at once and does not verify", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := m.create(t, ctx)
		m.rcv.status.Store(410)
		te := m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		if d := w.delivery(t, te.DeliveryID); d.Status != "QUARANTINED" || d.Attempts != 1 || !d.Finished {
			t.Errorf("delivery %+v; want QUARANTINED after one attempt", d)
		}
		if status, _ := w.endpointStatus(t, c.EndpointID); status != "PENDING_VERIFICATION" {
			t.Errorf("endpoint %s; want still PENDING_VERIFICATION", status)
		}
	})

	t.Run("5xx retries on the fast TEST schedule, then exhausts", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := m.create(t, ctx)
		m.rcv.status.Store(503)
		te := m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		d := w.delivery(t, te.DeliveryID)
		if d.Status != "RETRY_SCHEDULED" || d.NextDue == nil || !d.NextDue.Equal(m.clk.Now().Add(time.Second)) {
			t.Fatalf("after attempt 1: %+v; want a retry in 1 s", d)
		}
		if st := run(t, ctx, m.svc, "w1"); st.Sent != 0 {
			t.Errorf("not due yet, but sent: %+v", st)
		}
		m.clk.Advance(time.Second)
		run(t, ctx, m.svc, "w1")
		if d := w.delivery(t, te.DeliveryID); d.Status != "RETRY_SCHEDULED" || !d.NextDue.Equal(m.clk.Now().Add(2*time.Second)) {
			t.Fatalf("after attempt 2: %+v; want a retry in 2 s", d)
		}
		m.clk.Advance(2 * time.Second)
		run(t, ctx, m.svc, "w1")
		if d := w.delivery(t, te.DeliveryID); d.Status != "EXHAUSTED" || d.Attempts != 3 || !d.Finished {
			t.Errorf("after attempt 3: %+v; want EXHAUSTED", d)
		}
		if n := len(w.attempts(t, te.DeliveryID)); n != 3 || m.rcv.hits.Load() != 3 {
			t.Errorf("%d attempts recorded, %d received; want 3 and 3", n, m.rcv.hits.Load())
		}
	})

	t.Run("two dispatchers send each delivery exactly once", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := m.create(t, ctx)
		var deliveries []string
		for range 8 {
			deliveries = append(deliveries, m.test(t, ctx, c.EndpointID).DeliveryID)
		}
		var wg sync.WaitGroup
		stats := make([]Stats, 2)
		for i, name := range []string{"w1", "w2"} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				st, err := m.svc.RunOnce(ctx, name)
				if err != nil {
					t.Errorf("%s: %v", name, err)
				}
				stats[i] = st
			}()
		}
		wg.Wait()
		if got := m.rcv.hits.Load(); got != 8 || stats[0].Sent+stats[1].Sent != 8 {
			t.Errorf("received %d, recorded %d+%d; want each of 8 deliveries once", got, stats[0].Sent, stats[1].Sent)
		}
		for _, id := range deliveries {
			if a := w.attempts(t, id); len(a) != 1 || a[0].Fence != 1 {
				t.Errorf("delivery %s attempts %+v; want exactly one under fence 1", id, a)
			}
		}
	})

	t.Run("a stale dispatcher's result is ignored", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := m.create(t, ctx)
		te := m.test(t, ctx, c.EndpointID)

		// The first request hangs until released, then fails; later ones get
		// the receiver's normal answer. The hook is an atomic pointer set before
		// any request, so swapping behavior is race-free.
		arrived, release := make(chan struct{}), make(chan struct{})
		var first atomic.Bool
		hang := func(rw http.ResponseWriter, _ *http.Request) bool {
			if !first.CompareAndSwap(false, true) {
				return false
			}
			close(arrived)
			<-release
			rw.WriteHeader(500)
			return true
		}
		m.rcv.hook.Store(&hang)

		slow := make(chan Stats, 1)
		go func() {
			st, err := m.svc.RunOnce(ctx, "slow")
			if err != nil {
				t.Errorf("slow: %v", err)
			}
			slow <- st
		}()
		<-arrived

		// Another dispatcher, after the slow one's lease ran out: the slow
		// attempt was started (IN_FLIGHT), so it is recorded as no answer
		// (45.G3) and the delivery is sent again under a new fence.
		later := &clock{t: m.clk.Now().Add(31 * time.Second)}
		fast, err := New(w.gov, w.sealer, m.h.sender, m.svc.cfg, WithClock(later.Now), WithRand(func() float64 { return 0 }))
		if err != nil {
			t.Fatal(err)
		}
		st1 := run(t, ctx, fast, "fast")
		d := w.delivery(t, te.DeliveryID)
		if d.NextDue != nil && d.NextDue.After(later.Now()) {
			later.Advance(d.NextDue.Sub(later.Now()))
		}
		st2 := run(t, ctx, fast, "fast")
		close(release)
		if st1 != (Stats{Abandoned: 1}) || st2 != (Stats{Sent: 1}) {
			t.Fatalf("takeover stats %+v then %+v; want the slow attempt abandoned, then one attempt", st1, st2)
		}
		if st := <-slow; st.Stale != 1 || st.Sent != 0 {
			t.Errorf("slow dispatcher stats %+v; want its result refused as stale", st)
		}
		if d := w.delivery(t, te.DeliveryID); d.Status != "ACKNOWLEDGED" || d.Fence != 2 || d.Attempts != 2 {
			t.Errorf("delivery %+v; want ACKNOWLEDGED under fence 2 after two attempts", d)
		}
		a := w.attempts(t, te.DeliveryID)
		if len(a) != 2 || a[0].Fence != 1 || a[0].Class != "NO_ANSWER" || a[0].Transport == nil || *a[0].Transport != "ABANDONED" ||
			a[1].Fence != 2 || a[1].Class != "ACKNOWLEDGED" {
			t.Errorf("attempts %+v; want the slow one as abandoned, then the current worker's", a)
		}
		if s := w.starts(t, te.DeliveryID); len(s) != 2 || !s[0].Finished || !s[1].Finished {
			t.Errorf("attempt starts %+v; want two, each with its outcome", s)
		}
	})

	t.Run("an attempt is on record before it is sent; in flight shows as leased", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := m.create(t, ctx)
		te := m.test(t, ctx, c.EndpointID)

		arrived, release := make(chan struct{}), make(chan struct{})
		var first atomic.Bool
		hold := func(http.ResponseWriter, *http.Request) bool {
			if first.CompareAndSwap(false, true) {
				close(arrived)
				<-release
			}
			return false // then answered as usual
		}
		m.rcv.hook.Store(&hold)
		var once sync.Once
		free := func() { once.Do(func() { close(release) }) }
		defer free()

		done := make(chan Stats, 1)
		go func() {
			st, err := m.svc.RunOnce(ctx, "w1")
			if err != nil {
				t.Errorf("w1: %v", err)
			}
			done <- st
		}()
		<-arrived
		// While the endpoint holds the request.
		d, s, a := w.delivery(t, te.DeliveryID), w.starts(t, te.DeliveryID), w.attempts(t, te.DeliveryID)
		v, err := m.svc.GetDelivery(ctx, m.scope, m.id, te.DeliveryID)
		free()
		if st := <-done; st != (Stats{Sent: 1}) {
			t.Errorf("stats %+v; want one attempt", st)
		}
		if d.Status != "IN_FLIGHT" || d.Attempts != 0 || d.Fence != 1 {
			t.Errorf("delivery during the send %+v; want IN_FLIGHT, no outcome yet", d)
		}
		if len(s) != 1 || s[0].Number != 1 || s[0].Fence != 1 || s[0].Finished || len(a) != 0 {
			t.Errorf("during the send: starts %+v, outcomes %+v; want one open start", s, a)
		}
		if err != nil || v.Status != "LEASED" {
			t.Errorf("public status during the send %q, %v; want LEASED (45.17)", v.Status, err)
		}
		if s := w.starts(t, te.DeliveryID); len(s) != 1 || !s[0].Finished {
			t.Errorf("starts after the send %+v; want its outcome recorded under the same attempt", s)
		}
		if d := w.delivery(t, te.DeliveryID); d.Status != "ACKNOWLEDGED" || d.Attempts != 1 {
			t.Errorf("delivery after the send %+v; want ACKNOWLEDGED", d)
		}
	})

	t.Run("a worker that stops mid-send: the attempt counts as no answer and the delivery retries", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := m.create(t, ctx)
		te := m.test(t, ctx, c.EndpointID)

		arrived := make(chan struct{})
		var first atomic.Bool
		hang := func(_ http.ResponseWriter, r *http.Request) bool {
			if !first.CompareAndSwap(false, true) {
				return false
			}
			close(arrived)
			// The server sees the client go only once the body is read.
			_, _ = io.Copy(io.Discard, r.Body)
			select {
			case <-r.Context().Done(): // the worker is gone
			case <-time.After(20 * time.Second): // never hang the suite
			}
			return true
		}
		m.rcv.hook.Store(&hang)
		wctx, stop := context.WithCancel(ctx)
		done := make(chan error, 1)
		go func() {
			_, err := m.svc.RunOnce(wctx, "stops")
			done <- err
		}()
		<-arrived
		stop() // the worker stops mid-send; it writes no outcome
		if err := <-done; err == nil {
			t.Fatal("the stopped worker reported no error")
		}
		if d := w.delivery(t, te.DeliveryID); d.Status != "IN_FLIGHT" || d.Attempts != 0 {
			t.Fatalf("after the stop %+v; want IN_FLIGHT with no outcome", d)
		}
		if st := run(t, ctx, m.svc, "w2"); st != (Stats{}) {
			t.Errorf("before the lease runs out %+v; want nothing done", st)
		}

		m.clk.Advance(31 * time.Second)
		if st := run(t, ctx, m.svc, "w2"); st != (Stats{Abandoned: 1}) {
			t.Fatalf("after the lease ran out %+v; want one abandoned attempt", st)
		}
		d := w.delivery(t, te.DeliveryID)
		if d.Status != "RETRY_SCHEDULED" || d.Attempts != 1 || d.Fence != 1 || d.NextDue == nil {
			t.Fatalf("delivery %+v; want RETRY_SCHEDULED after one attempt", d)
		}
		if a := w.attempts(t, te.DeliveryID); len(a) != 1 || a[0].Class != "NO_ANSWER" || a[0].Status != nil ||
			a[0].Transport == nil || *a[0].Transport != "ABANDONED" {
			t.Errorf("attempts %+v; want one NO_ANSWER, transport ABANDONED", a)
		}
		if v, err := m.svc.GetDelivery(ctx, m.scope, m.id, te.DeliveryID); err != nil || v.Status != "RETRY_SCHEDULED" ||
			len(v.AttemptList) != 1 || v.AttemptList[0].Outcome != "NO_ANSWER" {
			t.Errorf("delivery view %+v, %v; want the abandoned attempt as no answer", v, err)
		}

		if d.NextDue.After(m.clk.Now()) {
			m.clk.Advance(d.NextDue.Sub(m.clk.Now()))
		}
		if st := run(t, ctx, m.svc, "w3"); st != (Stats{Sent: 1}) {
			t.Fatalf("retry %+v; want one attempt", st)
		}
		if d := w.delivery(t, te.DeliveryID); d.Status != "ACKNOWLEDGED" || d.Attempts != 2 || d.Fence != 2 {
			t.Errorf("delivery %+v; want ACKNOWLEDGED on the second attempt", d)
		}
		if s := w.starts(t, te.DeliveryID); len(s) != 2 || !s[0].Finished || !s[1].Finished {
			t.Errorf("attempt starts %+v; want two, each with its outcome", s)
		}
	})

	t.Run("one endpoint has at most two attempts in flight at once (45.17)", func(t *testing.T) {
		m := w.merchant(t, "TEST") // MaxInFlight unset: the default cap of 2
		c, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: m.h.url, Events: []string{"payment_intent.created"}})
		if err != nil {
			t.Fatalf("create endpoint: %v", err)
		}
		m.rcv.mu.Lock()
		m.rcv.endpoint, m.rcv.secrets[c.KeyID] = c.EndpointID, []byte(c.Secret)
		m.rcv.mu.Unlock()
		m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w0") // verified
		for range 5 {
			w.relayEvent(t, m, "com.zoiko.pay.payment.intent.created.v1", nil)
		}
		if st, err := m.svc.ProcessIntake(ctx); err != nil || st.Deliveries != 5 {
			t.Fatalf("intake %+v, %v; want five deliveries", st, err)
		}
		// The held requests must outlast the third dispatcher's pass, so the
		// dispatchers here wait up to 20 s for an answer (the harness: 3 s).
		patient := *m.h.sender
		patient.TotalTimeout = 20 * time.Second
		svc, err := New(w.gov, w.sealer, &patient, m.svc.cfg, WithClock(m.clk.Now), WithRand(func() float64 { return 0 }))
		if err != nil {
			t.Fatal(err)
		}

		// The endpoint holds each request until released and records the
		// most it had at once.
		release, arrived := make(chan struct{}), make(chan struct{}, 10)
		var once sync.Once
		free := func() { once.Do(func() { close(release) }) }
		defer free()
		var now, most atomic.Int32
		hold := func(http.ResponseWriter, *http.Request) bool {
			n := now.Add(1)
			for {
				top := most.Load()
				if n <= top || most.CompareAndSwap(top, n) {
					break
				}
			}
			arrived <- struct{}{}
			select {
			case <-release:
			case <-time.After(15 * time.Second): // never hang the suite
			}
			now.Add(-1)
			return false // then answered as usual
		}
		m.rcv.hook.Store(&hold)

		// Two dispatchers each take a delivery and wait on the endpoint.
		done := make(chan Stats, 2)
		for _, worker := range []string{"w1", "w2"} {
			go func() {
				st, err := svc.RunOnce(ctx, worker)
				if err != nil {
					t.Errorf("%s: %v", worker, err)
				}
				done <- st
			}()
			<-arrived
		}
		// A third finds the endpoint at its cap: the other three wait,
		// with no lease, fence or attempt.
		third := run(t, ctx, svc, "w3")
		inFlight, waiting := 0, 0
		for _, id := range w.eventDeliveries(t, c.EndpointID) {
			switch d := w.delivery(t, id); {
			case d.Status == "IN_FLIGHT":
				inFlight++
			case d.Status == "QUEUED" && d.Fence == 0 && d.Attempts == 0:
				waiting++
			}
		}
		sending := now.Load()
		free()
		st1, st2 := <-done, <-done
		if third != (Stats{Deferred: 3}) || sending != 2 || inFlight != 2 || waiting != 3 {
			t.Fatalf("third dispatcher %+v with %d requests open, %d in flight, %d waiting; want 3 deferred, 2 in flight, 3 waiting",
				third, sending, inFlight, waiting)
		}

		// Once the endpoint answers, everything is delivered, never more
		// than two at a time.
		m.clk.Advance(capWait)
		last := run(t, ctx, svc, "w4")
		if sent := st1.Sent + st2.Sent + last.Sent; sent != 5 {
			t.Errorf("sent %d (%+v, %+v, %+v); want 5", sent, st1, st2, last)
		}
		for _, id := range w.eventDeliveries(t, c.EndpointID) {
			if d := w.delivery(t, id); d.Status != "ACKNOWLEDGED" || d.Attempts != 1 {
				t.Errorf("delivery %s %+v; want ACKNOWLEDGED on its one attempt", id, d)
			}
		}
		if got := most.Load(); got != 2 {
			t.Errorf("the endpoint had %d requests at once; want at most 2, and 2 reached", got)
		}
	})

	t.Run("unsafe DNS answers are refused at registration and at send", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		m.h.resolver.set([]netip.Addr{netip.MustParseAddr("10.1.2.3")})
		if _, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: m.h.url}); !errors.Is(err, ErrUnsafeURL) {
			t.Fatalf("private answer at registration: %v; want ErrUnsafeURL", err)
		}
		for _, bad := range []string{"https://10.0.0.1/hook", "http://hooks.merchant-sandbox.com/hook", "https://metadata.google.internal/x"} {
			if _, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: bad}); !errors.Is(err, ErrUnsafeURL) {
				t.Errorf("%s: %v; want ErrUnsafeURL", bad, err)
			}
		}
		m.h.resolver.set([]netip.Addr{publicIP}, []netip.Addr{netip.MustParseAddr("169.254.169.254")})
		c := m.create(t, ctx)
		te := m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		if m.rcv.hits.Load() != 0 {
			t.Errorf("the endpoint was reached through a rebound address")
		}
		if d := w.delivery(t, te.DeliveryID); d.Status != "QUARANTINED" {
			t.Errorf("delivery %+v; want QUARANTINED", d)
		}
		if a := w.attempts(t, te.DeliveryID); len(a) != 1 || a[0].Class != "EGRESS_BLOCKED" || a[0].Transport == nil || *a[0].Transport != "UNSAFE" {
			t.Errorf("attempts %+v; want one EGRESS_BLOCKED / UNSAFE", a)
		}
	})

	t.Run("a test to an endpoint disabled after queueing is held", func(t *testing.T) {
		m := w.merchant(t, "TEST")
		c := m.create(t, ctx)
		te := m.test(t, ctx, c.EndpointID)
		if _, err := w.su.Exec(ctx, `UPDATE notify.webhook_endpoints SET status = 'DISABLED', row_version = row_version + 1 WHERE public_id = $1`, c.EndpointID); err != nil {
			t.Fatal(err)
		}
		if st := run(t, ctx, m.svc, "w1"); st.Settled != 1 || st.Sent != 0 {
			t.Errorf("stats %+v; want one held without an attempt", st)
		}
		if d := w.delivery(t, te.DeliveryID); d.Status != "HELD" || !d.Finished || m.rcv.hits.Load() != 0 {
			t.Errorf("delivery %+v, hits %d; want HELD, off the schedule, not sent", d, m.rcv.hits.Load())
		}
		if _, err := m.svc.SendTestEvent(ctx, m.scope, m.id, c.EndpointID); !errors.Is(err, ErrEndpointState) {
			t.Errorf("test to a disabled endpoint: %v; want ErrEndpointState", err)
		}
		other := w.merchant(t, "TEST")
		if _, err := other.svc.SendTestEvent(ctx, other.scope, other.id, c.EndpointID); !errors.Is(err, ErrNotFound) {
			t.Errorf("another tenant's endpoint: %v; want ErrNotFound", err)
		}
	})

	// Last: it leaves a LIVE retry due in a minute.
	t.Run("LIVE deliveries keep the 04-07 schedule and refuse local URLs", func(t *testing.T) {
		m := w.merchant(t, "LIVE")
		m.svc.cfg.AllowLocalHTTP = true
		if _, err := m.svc.CreateEndpoint(ctx, NewEndpoint{Scope: m.scope, MerchantID: m.id, URL: "http://localhost:8080/hook"}); !errors.Is(err, ErrUnsafeURL) {
			t.Errorf("local URL in LIVE: %v; want ErrUnsafeURL", err)
		}
		c := m.create(t, ctx)
		m.rcv.status.Store(500)
		te := m.test(t, ctx, c.EndpointID)
		run(t, ctx, m.svc, "w1")
		d := w.delivery(t, te.DeliveryID)
		if d.Status != "RETRY_SCHEDULED" || d.NextDue == nil || !d.NextDue.Equal(m.clk.Now().Add(time.Minute)) {
			t.Errorf("LIVE delivery %+v; want the 04-07 wait of 1 minute, not the fast TEST one", d)
		}
	})

	t.Run("endpoint management", func(t *testing.T) { endpointManagementChecks(t, w) })
	t.Run("signing keys", func(t *testing.T) { keyChecks(t, w) })
	t.Run("resend, re-queue and auto-suspend", func(t *testing.T) { resendChecks(t, w) })
	t.Run("event intake and subscriptions", func(t *testing.T) { intakeChecks(t, w) })
}
