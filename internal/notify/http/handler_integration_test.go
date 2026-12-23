//go:build integration

package http_test

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	stdhttp "net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/notify/app"
	"github.com/zoiko/zoikopay/internal/notify/domain"
	notifyhttp "github.com/zoiko/zoikopay/internal/notify/http"
	"github.com/zoiko/zoikopay/internal/platform/audit"
	"github.com/zoiko/zoikopay/internal/platform/authn"
	"github.com/zoiko/zoikopay/internal/platform/authz"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

const issuer = "https://issuer.test/realms/zoikopay"

// tokens maps a bearer token to its subject (a test verifier: no JOSE).
type tokens struct{}

func (tokens) Verify(_ context.Context, raw string) (authn.Identity, error) {
	if sub, ok := strings.CutPrefix(raw, "test-token-"); ok && sub != "" {
		return authn.Identity{Issuer: issuer, Subject: sub}, nil
	}
	return authn.Identity{}, errors.New("bad token")
}

// grants is the members' grants by subject.
type grants map[string][]authz.Grant

func (g grants) GrantsForSubject(_ context.Context, s db.Subject) ([]authz.Grant, error) {
	return g[s.Subject], nil
}

// owners says which tenant owns each merchant (the ADR 0009 context).
type owners map[string]string

func (o owners) TenantOf(_ context.Context, environment, merchantID string) (string, bool, error) {
	t, ok := o[merchantID]
	return t, ok && environment == "TEST", nil
}

type auditLog struct {
	mu      sync.Mutex
	entries []audit.Entry
}

func (a *auditLog) Record(_ context.Context, e audit.Entry) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.entries = append(a.entries, e)
	return nil
}

func (a *auditLog) last() audit.Entry {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.entries[len(a.entries)-1]
}

type resolver struct{ addr netip.Addr }

func (r resolver) LookupNetIP(context.Context, string, string) ([]netip.Addr, error) {
	return []netip.Addr{r.addr}, nil
}

type env struct {
	srv     *httptest.Server
	svc     *app.Service
	audit   *auditLog
	su      *pgxpool.Pool
	relay   *pgxpool.Pool
	hookURL string
	// tenants and merchants
	tenant, other           string
	merchant, sibling, them string
}

func newEnv(t *testing.T) *env {
	t.Helper()
	ctx := context.Background()
	pg := dbtest.Start(t)
	r := migrate.Runner{Pool: pg.Pool(t, "zp_migrator"), Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "migrations"))}
	if _, err := r.Up(ctx); err != nil {
		t.Fatalf("apply real migrations: %v", err)
	}

	// The merchant's endpoint: a local TLS server reached through a public address.
	hook := httptest.NewTLSServer(stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, _ *stdhttp.Request) {
		w.WriteHeader(stdhttp.StatusNoContent)
	}))
	t.Cleanup(hook.Close)
	u, _ := url.Parse(hook.URL)
	port, _ := strconv.ParseUint(u.Port(), 10, 16)
	roots := x509.NewCertPool()
	roots.AddCert(hook.Certificate())
	sender := &app.Sender{
		Resolver: resolver{netip.MustParseAddr("93.184.215.14")}, RootCAs: roots,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, hook.Listener.Addr().String())
		},
	}
	sealer, err := app.NewSealer("local-test", []byte(strings.Repeat("k", 32)))
	if err != nil {
		t.Fatal(err)
	}
	fast := domain.Schedule{Delays: []time.Duration{0, time.Second}, TTL: time.Hour}
	svc, err := app.New(pg.Pool(t, "zp_governance"), sealer, sender, app.Config{
		APIVersion: app.DefaultAPIVersion, Ports: []uint16{uint16(port)}, TestSchedule: &fast, LeaseFor: 30 * time.Second, Batch: 50,
	})
	if err != nil {
		t.Fatal(err)
	}

	e := &env{
		svc: svc, audit: &auditLog{}, su: pg.Pool(t, "postgres"), relay: pg.Pool(t, "zp_relay"),
		hookURL: "https://hooks.example.com:" + u.Port() + "/zoikopay/hook",
		tenant:  ids.NewPublic(ids.Tenant), other: ids.NewPublic(ids.Tenant),
		merchant: ids.NewPublic(ids.Merchant), sibling: ids.NewPublic(ids.Merchant), them: ids.NewPublic(ids.Merchant),
	}
	now := time.Now()
	grant := func(sub, tenant, merchant string, p authz.Persona) authz.Grant {
		return authz.Grant{ID: "g-" + sub, Subject: db.Subject{Issuer: issuer, Subject: sub}, TenantID: tenant, MerchantID: merchant,
			Environment: "TEST", Persona: p, EffectiveFrom: now.Add(-time.Hour), ExpiresAt: now.Add(24 * time.Hour)}
	}
	g := grants{
		"dev":      {grant("dev", e.tenant, e.merchant, authz.MDEV)},
		"owner":    {grant("owner", e.tenant, "", authz.MOWN)},
		"ops":      {grant("ops", e.tenant, e.merchant, authz.MOPS)},
		"fin":      {grant("fin", e.tenant, e.merchant, authz.MFIN)},
		"viewer":   {grant("viewer", e.tenant, e.merchant, authz.MVIEW)},
		"stranger": {grant("stranger", e.other, "", authz.MOWN)},
	}
	res, err := authz.NewResolver(g, "TEST", nil)
	if err != nil {
		t.Fatal(err)
	}
	h, err := notifyhttp.NewHandler(notifyhttp.Deps{
		Service: svc, Verifier: tokens{}, Resolver: res, Audit: e.audit, Environment: "TEST", CellID: "cell_uk_01",
		Tenants: owners{e.merchant: e.tenant, e.sibling: e.tenant, e.them: e.other},
		Log:     slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	e.srv = httptest.NewServer(h)
	t.Cleanup(e.srv.Close)
	return e
}

type resp struct {
	status int
	header stdhttp.Header
	body   map[string]any
	raw    string
}

// whsec matches a signing secret, so failure messages never show one.
var whsec = regexp.MustCompile(`whsec_[A-Za-z0-9_-]+`)

// safe is the body for failure messages, with signing secrets redacted.
func (r resp) safe() string { return whsec.ReplaceAllString(r.raw, "whsec_[redacted]") }

func (r resp) str(path ...string) string {
	var v any = r.body
	for _, p := range path {
		m, _ := v.(map[string]any)
		v = m[p]
	}
	s, _ := v.(string)
	return s
}

func (r resp) list() []map[string]any {
	data, _ := r.body["data"].([]any)
	out := make([]map[string]any, 0, len(data))
	for _, d := range data {
		m, _ := d.(map[string]any)
		out = append(out, m)
	}
	return out
}

func newKey() string { return `"` + ids.NewInternal() + `"` }

// do sends one request as user ("" for none). headers are name, value pairs.
func (e *env) do(t *testing.T, user, method, path, body string, headers ...string) resp {
	t.Helper()
	req, err := stdhttp.NewRequestWithContext(context.Background(), method, e.srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if user != "" {
		req.Header.Set("Authorization", "Bearer test-token-"+user)
	}
	req.Header.Set("Content-Type", "application/json")
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	res, err := stdhttp.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	raw, _ := io.ReadAll(res.Body)
	out := resp{status: res.StatusCode, header: res.Header, raw: string(raw)}
	_ = json.Unmarshal(raw, &out.body)
	return out
}

func (e *env) dispatch(t *testing.T) {
	t.Helper()
	if _, err := e.svc.RunOnce(context.Background(), "w1"); err != nil {
		t.Fatal(err)
	}
}

func want(t *testing.T, r resp, status int, code string) {
	t.Helper()
	if r.status != status || (code != "" && r.str("code") != code) {
		t.Fatalf("got %d %s; want %d %s", r.status, r.safe(), status, code)
	}
}

// TestWebhookAPI drives the D4 webhook API in process against the real
// migrations (docs/plans/webhooks.md phase 2A, commit 11). Subtests share one
// database and run in order.
func TestWebhookAPI(t *testing.T) {
	e := newEnv(t)
	m := "/v1/merchants/" + e.merchant
	create := func(t *testing.T, user, body string) resp {
		t.Helper()
		return e.do(t, user, "POST", m+"/webhook_endpoints", body, "Idempotency-Key", newKey())
	}
	body := func(url string, events ...string) string {
		b, _ := json.Marshal(map[string]any{"url": url, "description": "Orders", "enabled_events": events})
		return string(b)
	}
	var endpoint string // created by dev

	t.Run("every request is authenticated first and audited", func(t *testing.T) {
		for _, path := range []string{m + "/webhook_endpoints", "/v1/no_such_route", "/v1/event_types"} {
			r := e.do(t, "", "GET", path, "")
			want(t, r, 401, "authentication_required")
			if en := e.audit.last(); en.Actor != nil || en.HTTPStatus != 401 {
				t.Errorf("%s: audit %+v", path, en)
			}
		}
		want(t, e.do(t, "dev", "GET", "/v1/no_such_route", ""), 404, "resource_not_found")
	})

	t.Run("the catalog is for anyone with a grant", func(t *testing.T) {
		r := e.do(t, "viewer", "GET", "/v1/event_types", "")
		want(t, r, 200, "")
		available := 0
		for _, et := range r.list() {
			if et["available"] == true {
				available++
			} else if et["unavailable_reason"] == "" || et["unavailable_reason"] == nil {
				t.Errorf("%v: unavailable without a reason", et["name"])
			}
		}
		if available != 4 {
			t.Errorf("available types = %d; want 4", available)
		}
		want(t, e.do(t, "nobody", "GET", "/v1/event_types", ""), 403, "permission_denied")
	})

	t.Run("who may manage and who may view (45.8): deny by default, 404 outside the grants", func(t *testing.T) {
		for user, status := range map[string]int{"ops": 403, "fin": 403, "viewer": 403, "stranger": 404, "nobody": 404} {
			r := create(t, user, body(e.hookURL))
			want(t, r, status, "")
			if en := e.audit.last(); status == 404 && en.TenantID != "" {
				t.Errorf("%s: a 404 names tenant %s in the audit log", user, en.TenantID)
			}
		}
		r := create(t, "dev", body(e.hookURL, "payment_intent.capture_confirmed"))
		want(t, r, 201, "")
		endpoint = r.str("endpoint", "id")
		r2 := create(t, "owner", body(strings.Replace(e.hookURL, "hooks.", "owner.", 1)))
		want(t, r2, 201, "")
		for user, status := range map[string]int{"dev": 200, "owner": 200, "ops": 200, "fin": 200, "viewer": 403, "stranger": 404, "nobody": 404} {
			want(t, e.do(t, user, "GET", m+"/webhook_endpoints", ""), status, "")
			want(t, e.do(t, user, "GET", m+"/webhook_endpoints/"+endpoint, ""), status, "")
		}
		want(t, e.do(t, "ops", "POST", m+"/webhook_endpoints/"+endpoint+"/disable", "", "Idempotency-Key", newKey()), 403, "permission_denied")
		// Another merchant of the same tenant does not reach this endpoint.
		want(t, e.do(t, "owner", "GET", "/v1/merchants/"+e.sibling+"/webhook_endpoints/"+endpoint, ""), 404, "resource_not_found")
		want(t, e.do(t, "stranger", "GET", "/v1/merchants/"+e.them+"/webhook_endpoints/"+endpoint, ""), 404, "resource_not_found")
		want(t, e.do(t, "dev", "GET", "/v1/merchants/mer_bad/webhook_endpoints", ""), 404, "resource_not_found")
	})

	t.Run("the secret is shown once; the URL never", func(t *testing.T) {
		k := newKey()
		b := body(strings.Replace(e.hookURL, "hooks.", "once.", 1), "payment_intent.created")
		first := e.do(t, "dev", "POST", m+"/webhook_endpoints", b, "Idempotency-Key", k)
		want(t, first, 201, "")
		secret := first.str("signing_secret", "secret")
		if !strings.HasPrefix(secret, "whsec_") || first.str("signing_secret", "state") != "active" {
			t.Fatalf("create: %s", first.safe())
		}
		ep := first.str("endpoint", "id")
		replay := e.do(t, "dev", "POST", m+"/webhook_endpoints", b, "Idempotency-Key", k)
		want(t, replay, 201, "")
		if replay.str("endpoint", "id") != ep || strings.Contains(replay.raw, "whsec_") {
			t.Errorf("replay: %s; want the same endpoint without the secret", replay.safe())
		}
		want(t, e.do(t, "dev", "POST", m+"/webhook_endpoints", body(e.hookURL+"x"), "Idempotency-Key", k), 422, "idempotency_fingerprint_mismatch")
		want(t, e.do(t, "dev", "POST", m+"/webhook_endpoints", b), 400, "idempotency_key_required")
		want(t, e.do(t, "dev", "POST", m+"/webhook_endpoints", b, "Idempotency-Key", "not-a-uuid"), 400, "idempotency_key_required")
		for _, path := range []string{"/webhook_endpoints", "/webhook_endpoints/" + ep, "/webhook_endpoints/" + ep + "/signing_secrets"} {
			r := e.do(t, "dev", "GET", m+path, "")
			if strings.Contains(r.raw, secret) || strings.Contains(r.raw, "whsec_") || strings.Contains(r.raw, "/zoikopay/hook") {
				t.Errorf("GET %s shows a secret or the URL", path)
			}
		}
		if strings.Contains(first.raw, "/zoikopay/hook") {
			t.Error("the create response shows the URL")
		}
		e.audit.mu.Lock()
		defer e.audit.mu.Unlock()
		for _, en := range e.audit.entries {
			if strings.Contains(fmt.Sprintf("%+v", en), "whsec_") || strings.Contains(fmt.Sprintf("%+v", en), ep) {
				t.Errorf("audit entry holds a secret or a raw ID: %+v", en)
			}
		}
	})

	t.Run("bad input is refused with a reason", func(t *testing.T) {
		for name, b := range map[string]string{
			"unknown field":     `{"url":"` + e.hookURL + `","secret":"x"}`,
			"unsafe URL":        body("https://169.254.169.254/hook"),
			"unavailable event": body(strings.Replace(e.hookURL, "hooks.", "bad.", 1), "refund.confirmed"),
			"long description":  `{"url":"` + e.hookURL + `y","description":"` + strings.Repeat("d", 201) + `"}`,
		} {
			r := create(t, "dev", b)
			want(t, r, 422, "validation_error")
			if strings.Contains(r.raw, "169.254") {
				t.Errorf("%s: the refusal echoes an address", name)
			}
		}
		want(t, create(t, "dev", body(e.hookURL)), 409, "operation_state_conflict") // the same URL again
		r := e.do(t, "dev", "POST", m+"/webhook_endpoints/validate", `{"url":"https://10.0.0.1/hook"}`, "Idempotency-Key", newKey())
		want(t, r, 200, "")
		if r.body["allowed"] != false || r.str("reason") == "" || strings.Contains(r.raw, "10.0.0.1") {
			t.Errorf("validate: %s", r.safe())
		}
		if !strings.HasSuffix(r.str("reason"), "on a host whose every address is public.") {
			t.Errorf("validate: an address refusal gives the generic reason: %s", r.safe())
		}
		// A reserved name is decided from the URL alone, so the reason names it.
		// The same URL as the test server's, on a reserved name: only the host is wrong.
		reservedURL := func(suffix string) string {
			return strings.Replace(e.hookURL, "hooks.example.com", "hooks.shop."+suffix, 1)
		}
		r = e.do(t, "dev", "POST", m+"/webhook_endpoints/validate", `{"url":"`+reservedURL("test")+`"}`, "Idempotency-Key", newKey())
		if r.status != 200 || r.body["allowed"] != false || !strings.Contains(r.str("reason"), "names ending in .test are reserved") {
			t.Errorf("validate a reserved name: %d %s", r.status, r.safe())
		}
		r = create(t, "dev", body(reservedURL("example")))
		want(t, r, 422, "validation_error")
		if !strings.Contains(r.str("detail"), "names ending in .example are reserved") {
			t.Errorf("create with a reserved name: %s", r.safe())
		}
		r = e.do(t, "dev", "POST", m+"/webhook_endpoints/validate", `{"url":"`+e.hookURL+`"}`, "Idempotency-Key", newKey())
		if r.status != 200 || r.body["allowed"] != true || r.str("host") != "hooks.example.com" {
			t.Errorf("validate: %d %s", r.status, r.safe())
		}
	})

	t.Run("edit needs the current ETag", func(t *testing.T) {
		path := m + "/webhook_endpoints/" + endpoint
		g := e.do(t, "dev", "GET", path, "")
		etag := g.header.Get("ETag")
		want(t, e.do(t, "dev", "PATCH", path, `{"description":"x"}`), 428, "precondition_required")
		want(t, e.do(t, "dev", "PATCH", path, `{"description":"x"}`, "If-Match", `"webhook-endpoint-v99"`), 409, "version_conflict")
		want(t, e.do(t, "dev", "PATCH", path, `{}`, "If-Match", etag), 422, "validation_error")
		r := e.do(t, "dev", "PATCH", path, `{"enabled_events":["payment_intent.created","payment_intent.capture_confirmed"]}`, "If-Match", etag)
		want(t, r, 200, "")
		if r.header.Get("ETag") == etag || len(r.body["enabled_events"].([]any)) != 2 {
			t.Errorf("edit: %s (ETag %s)", r.safe(), r.header.Get("ETag"))
		}
		want(t, e.do(t, "ops", "PATCH", path, `{"description":"x"}`, "If-Match", r.header.Get("ETag")), 403, "permission_denied")
	})

	t.Run("test event verifies; disable and enable replay", func(t *testing.T) {
		path := m + "/webhook_endpoints/" + endpoint
		r := e.do(t, "dev", "POST", path+"/test_events", "", "Idempotency-Key", newKey())
		want(t, r, 202, "")
		e.dispatch(t)
		if g := e.do(t, "dev", "GET", path, ""); g.str("status") != "active" || g.body["verified"] != true {
			t.Fatalf("after the test: %s", g.safe())
		}
		k := newKey()
		d1 := e.do(t, "dev", "POST", path+"/disable", "", "Idempotency-Key", k)
		want(t, d1, 200, "")
		d2 := e.do(t, "dev", "POST", path+"/disable", "", "Idempotency-Key", k)
		if d2.status != 200 || d2.str("status") != "disabled" || d2.body["version"] != d1.body["version"] {
			t.Errorf("replayed disable: %s", d2.safe())
		}
		want(t, e.do(t, "owner", "POST", path+"/enable", "", "Idempotency-Key", newKey()), 200, "")
	})

	t.Run("planned and emergency rolls", func(t *testing.T) {
		path := m + "/webhook_endpoints/" + endpoint + "/signing_secrets"
		k := newKey()
		r := e.do(t, "dev", "POST", path, `{"mode":"planned"}`, "Idempotency-Key", k)
		want(t, r, 201, "")
		next := r.str("id")
		if r.str("state") != "next" || !strings.HasPrefix(r.str("secret"), "whsec_") {
			t.Fatalf("roll: %s", r.safe())
		}
		replay := e.do(t, "dev", "POST", path, `{"mode":"planned"}`, "Idempotency-Key", k)
		if replay.status != 201 || replay.str("id") != next || strings.Contains(replay.raw, "whsec_") {
			t.Errorf("replayed roll: %s", replay.safe())
		}
		want(t, e.do(t, "dev", "POST", path+"/"+next+"/activate", "", "Idempotency-Key", newKey()), 409, "operation_state_conflict")
		list := e.do(t, "fin", "GET", path, "")
		if len(list.list()) != 2 || strings.Contains(list.raw, "whsec_") {
			t.Errorf("secrets list: %s", list.safe())
		}
		want(t, e.do(t, "dev", "POST", path+"/"+list.list()[0]["id"].(string)+"/test_events", "", "Idempotency-Key", newKey()), 409, "operation_state_conflict")
		want(t, e.do(t, "dev", "POST", path+"/"+next+"/test_events", "", "Idempotency-Key", newKey()), 202, "")
		e.dispatch(t)
		a := e.do(t, "dev", "POST", path+"/"+next+"/activate", "", "Idempotency-Key", newKey())
		if a.status != 200 || a.str("state") != "active" {
			t.Errorf("activate after an acknowledged roll test: %s", a.safe())
		}

		want(t, e.do(t, "dev", "POST", path, `{"mode":"emergency"}`, "Idempotency-Key", newKey()), 422, "validation_error")
		want(t, e.do(t, "dev", "POST", path, `{"mode":"later"}`, "Idempotency-Key", newKey()), 422, "validation_error")
		em := e.do(t, "owner", "POST", path, `{"mode":"emergency","reason":"Secret pasted in a ticket"}`, "Idempotency-Key", newKey())
		if em.status != 201 || em.str("state") != "active" || em.str("secret") == "" {
			t.Fatalf("emergency roll: %s", em.safe())
		}
		if en := e.audit.last(); en.Action != "emergencyRollWebhookSigningSecret" || en.TenantID != e.tenant ||
			en.ResourceHash != audit.ResourceHash("webhook_endpoint", endpoint) {
			t.Errorf("audit: %+v", en)
		}
		want(t, e.do(t, "ops", "POST", path, `{"mode":"planned"}`, "Idempotency-Key", newKey()), 403, "permission_denied")
	})

	t.Run("deliveries, attempts and events", func(t *testing.T) {
		path := m + "/webhook_endpoints/" + endpoint + "/deliveries"
		all := e.do(t, "ops", "GET", path, "")
		want(t, all, 200, "")
		if len(all.list()) < 2 || all.body["has_more"] != false {
			t.Fatalf("deliveries: %s", all.safe())
		}
		p1 := e.do(t, "ops", "GET", path+"?limit=1", "")
		if len(p1.list()) != 1 || p1.body["has_more"] != true {
			t.Fatalf("page 1: %s", p1.safe())
		}
		p2 := e.do(t, "ops", "GET", path+"?limit=1&starting_after="+p1.list()[0]["id"].(string), "")
		if len(p2.list()) != 1 || p2.list()[0]["id"] == p1.list()[0]["id"] {
			t.Errorf("page 2: %s", p2.safe())
		}
		want(t, e.do(t, "ops", "GET", path+"?limit=101", ""), 422, "validation_error")
		want(t, e.do(t, "ops", "GET", path+"?limit=x", ""), 422, "validation_error")

		d := e.do(t, "fin", "GET", m+"/webhook_deliveries/"+p1.list()[0]["id"].(string), "")
		attempts, _ := d.body["attempts"].([]any)
		if d.status != 200 || len(attempts) == 0 {
			t.Fatalf("delivery: %s", d.safe())
		}
		first, _ := attempts[0].(map[string]any)
		if first["outcome"] != "acknowledged" || first["http_status"] != float64(204) || first["signing_secret_id"] == nil {
			t.Errorf("attempt: %v", first)
		}
		want(t, e.do(t, "stranger", "GET", "/v1/merchants/"+e.them+"/webhook_deliveries/"+d.str("id"), ""), 404, "")

		ev := e.do(t, "dev", "GET", m+"/events", "")
		if ev.status != 200 || len(ev.list()) == 0 || ev.list()[0]["simulated"] != true {
			t.Fatalf("events: %s", ev.safe())
		}
		one := e.do(t, "dev", "GET", m+"/events/"+d.str("event_id"), "")
		if one.status != 200 || one.str("body", "id") != d.str("event_id") {
			t.Errorf("event: %s", one.safe())
		}
		want(t, e.do(t, "viewer", "GET", m+"/events", ""), 403, "permission_denied")
	})

	t.Run("resend one and resend a range, idempotently", func(t *testing.T) {
		// A real payment event through the relay intake (commit 9).
		pi := ids.NewPublic(ids.PaymentIntent)
		now := time.Now().UTC()
		ev := outbox.Event{
			SpecVersion: "1.0", ID: ids.Generator{}.NewEventID(), Source: "/zoikopay/cell_uk_01/bc03",
			Type: "com.zoiko.pay.payment.capture.confirmed.v1", Subject: "payment_intent/" + pi, Time: now,
			DataContentType: "application/json", DataSchema: "urn:zoikopay:schema:capture", TenantID: e.tenant,
			MerchantID: e.merchant, CellID: "cell_uk_01", LegalEntityID: "zp:none", AggregateID: pi, AggregateVersion: 1,
			CorrelationID: "cor_test", Classification: outbox.RestrictedFinancial, RecordedAt: now,
			Data: json.RawMessage(`{"payment_intent_id":"` + pi + `"}`),
		}
		raw, _ := json.Marshal(ev)
		pub := outbox.IntakePublisher{Pool: e.relay, Schema: "notify", Environment: "TEST"}
		if err := pub.Publish(context.Background(), outbox.Message{EventID: ev.ID, Type: ev.Type, AggregateID: pi, Envelope: raw}); err != nil {
			t.Fatal(err)
		}
		if st, err := e.svc.ProcessIntake(context.Background()); err != nil || st.Deliveries < 1 {
			t.Fatalf("intake: %+v, %v", st, err)
		}
		e.dispatch(t)
		var dlv string
		for _, d := range e.do(t, "dev", "GET", m+"/webhook_endpoints/"+endpoint+"/deliveries", "").list() {
			if d["kind"] == "event" && d["event_type"] == "payment_intent.capture_confirmed" {
				dlv = d["id"].(string)
			}
		}
		if dlv == "" {
			t.Fatal("no event delivery")
		}
		k := newKey()
		r1 := e.do(t, "dev", "POST", m+"/webhook_deliveries/"+dlv+"/resend", "", "Idempotency-Key", k)
		want(t, r1, 202, "")
		r2 := e.do(t, "dev", "POST", m+"/webhook_deliveries/"+dlv+"/resend", "", "Idempotency-Key", k)
		if r2.status != 202 || r2.str("delivery_id") != r1.str("delivery_id") || r2.str("resend_of") != dlv {
			t.Errorf("replayed resend: %s; first %s", r2.safe(), r1.safe())
		}
		want(t, e.do(t, "dev", "POST", m+"/webhook_deliveries/"+dlv+"/resend", "", "Idempotency-Key", newKey()), 409, "operation_state_conflict")
		e.dispatch(t)

		b := fmt.Sprintf(`{"endpoint_id":%q,"from":%q,"to":%q}`, endpoint, now.Add(-time.Hour).Format(time.RFC3339), now.Add(time.Hour).Format(time.RFC3339))
		bk := newKey()
		b1 := e.do(t, "owner", "POST", m+"/webhook_deliveries/resend", b, "Idempotency-Key", bk)
		want(t, b1, 202, "")
		b2 := e.do(t, "owner", "POST", m+"/webhook_deliveries/resend", b, "Idempotency-Key", bk)
		if b2.status != 202 || b2.raw != b1.raw {
			t.Errorf("replayed bulk resend: %s; first %s", b2.safe(), b1.safe())
		}
		e.dispatch(t)
		want(t, e.do(t, "ops", "POST", m+"/webhook_deliveries/resend", b, "Idempotency-Key", newKey()), 403, "permission_denied")
	})

	t.Run("delete needs the host typed back", func(t *testing.T) {
		path := m + "/webhook_endpoints/" + endpoint
		want(t, e.do(t, "dev", "DELETE", path+"?confirm_host=other.example.com", ""), 422, "validation_error")
		want(t, e.do(t, "dev", "DELETE", path, ""), 422, "validation_error")
		r := e.do(t, "dev", "DELETE", path+"?confirm_host=HOOKS.example.com", "")
		if r.status != 200 || r.str("status") != "revoked" || r.str("deleted_at") == "" {
			t.Fatalf("delete: %s", r.safe())
		}
		want(t, e.do(t, "dev", "POST", path+"/enable", "", "Idempotency-Key", newKey()), 409, "operation_state_conflict")
	})

	t.Run("every response was audited with a valid entry", func(t *testing.T) {
		e.audit.mu.Lock()
		defer e.audit.mu.Unlock()
		if len(e.audit.entries) < 50 {
			t.Errorf("only %d audit entries", len(e.audit.entries))
		}
		for _, en := range e.audit.entries {
			if err := en.Validate(); err != nil {
				t.Errorf("invalid entry %+v: %v", en, err)
			}
			if en.TenantID != "" && en.TenantID != e.tenant && en.TenantID != e.other {
				t.Errorf("entry names an unknown tenant: %+v", en)
			}
		}
	})
}
