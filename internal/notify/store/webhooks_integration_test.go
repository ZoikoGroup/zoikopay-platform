//go:build integration

package store_test

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/notify/store"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
)

// SQLSTATE codes.
const (
	insufficientPrivilege = "42501"
	restrictViolation     = "23001"
	uniqueViolation       = "23505"
	foreignKeyViolation   = "23503"
	checkViolation        = "23514"
)

func state(err error) string {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code
	}
	if err != nil {
		return "error: " + err.Error()
	}
	return "no error"
}

func want(t *testing.T, what string, err error, code string) {
	t.Helper()
	if got := state(err); got != code {
		t.Errorf("%s: got %s, want SQLSTATE %s", what, got, code)
	}
}

func random(t *testing.T, n int) []byte {
	t.Helper()
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return b
}

func digest(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// fixture is one tenant's endpoint with a key, an event and its delivery.
type fixture struct {
	scope                               db.Tenant
	merchant                            string
	endpoint, key, event, delivery      string // internal IDs
	endpointPub, keyPub, eventPub, dPub string
}

// inTenant runs fn in scope's transaction as pool's role.
func inTenant(ctx context.Context, p *pgxpool.Pool, scope db.Tenant, fn func(q *store.Queries, tx pgx.Tx) error) error {
	return db.InTenantTx(ctx, p, scope, func(tx pgx.Tx) error { return fn(store.New(tx), tx) })
}

// exec runs sql as pool's role in scope's transaction, or outside any tenant
// when scope is empty.
func exec(ctx context.Context, p *pgxpool.Pool, scope db.Tenant, sql string, args ...any) error {
	if scope.TenantID == "" {
		_, err := p.Exec(ctx, sql, args...)
		return err
	}
	return inTenant(ctx, p, scope, func(_ *store.Queries, tx pgx.Tx) error { _, err := tx.Exec(ctx, sql, args...); return err })
}

func newFixture(t *testing.T, ctx context.Context, gov *pgxpool.Pool, now time.Time) fixture {
	t.Helper()
	f := fixture{
		scope:    db.Tenant{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "zp:none", TenantID: ids.NewPublic(ids.Tenant)},
		merchant: ids.NewPublic(ids.Merchant),
		endpoint: ids.NewInternal(), key: ids.NewInternal(), event: ids.NewInternal(), delivery: ids.NewInternal(),
		endpointPub: ids.NewPublic(ids.WebhookEndpoint), keyPub: ids.NewPublic(ids.SigningKey),
		eventPub: ids.NewPublic(ids.PublicEvent), dPub: ids.NewPublic(ids.Delivery),
	}
	payload := []byte(`{"id":"` + f.eventPub + `","type":"webhook_endpoint.test"}`)
	err := inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
		if err := q.InsertEndpoint(ctx, store.InsertEndpointParams{
			EndpointID: f.endpoint, PublicID: f.endpointPub, Environment: "TEST", TenantID: f.scope.TenantID,
			MerchantID: f.merchant, CellID: f.scope.CellID, LegalEntityID: f.scope.LegalEntityID,
			UrlCiphertext: random(t, 12+16+40), UrlKekID: "local-1", UrlHost: "hooks.merchant.example.com",
			UrlSha256: digest(random(t, 8)), LocalTest: false, ApiVersion: "2026-12-19", Now: now,
		}); err != nil {
			return err
		}
		if err := q.InsertSigningKey(ctx, store.InsertSigningKeyParams{
			KeyID: f.key, PublicID: f.keyPub, EndpointID: f.endpoint, TenantID: f.scope.TenantID,
			SecretCiphertext: random(t, 12+16+49), KekID: "local-1", State: "ACTIVE", Now: now, ActivatedAtUtc: &now,
		}); err != nil {
			return err
		}
		if err := q.InsertPublicEvent(ctx, store.InsertPublicEventParams{
			EventID: f.event, PublicID: f.eventPub, Environment: "TEST", TenantID: f.scope.TenantID, MerchantID: f.merchant,
			EventType: "webhook_endpoint.test", SchemaVersion: "1.0", ApiVersion: "2026-12-19", Simulated: true,
			Payload: payload, PayloadSha256: digest(payload), OccurredAtUtc: now, Now: now,
		}); err != nil {
			return err
		}
		if err := q.InsertDelivery(ctx, store.InsertDeliveryParams{
			DeliveryID: f.delivery, PublicID: f.dPub, EndpointID: f.endpoint, EventID: f.event, Environment: "TEST",
			TenantID: f.scope.TenantID, CellID: f.scope.CellID, LegalEntityID: f.scope.LegalEntityID, Kind: "TEST",
			ExpiresAtUtc: now.Add(24 * time.Hour), Now: now,
		}); err != nil {
			return err
		}
		if err := q.InsertSubscription(ctx, store.InsertSubscriptionParams{
			SubscriptionID: ids.NewInternal(), EndpointID: f.endpoint, TenantID: f.scope.TenantID,
			CatalogKey: "payment.intent.created", Now: now,
		}); err != nil {
			return err
		}
		return q.InsertSchedule(ctx, store.InsertScheduleParams{
			DeliveryID: f.delivery, Environment: "TEST", TenantID: f.scope.TenantID, CellID: f.scope.CellID,
			LegalEntityID: f.scope.LegalEntityID, DueAtUtc: now,
		})
	})
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	return f
}

var tenantTables = []string{
	"notify.webhook_endpoints", "notify.webhook_signing_keys", "notify.public_events",
	"notify.webhook_deliveries", "notify.webhook_attempts", "notify.webhook_subscriptions",
	"notify.webhook_attempt_starts",
}

// TestWebhookStore checks the notify webhook tables against the real
// migrations (OPEN_QUESTIONS Q45): tenant isolation, role separation, the
// lifecycle guards, one delivery per (endpoint, event), and lease fencing.
func TestWebhookStore(t *testing.T) {
	ctx := context.Background()
	pg := dbtest.Start(t)
	r := migrate.Runner{Pool: pg.Pool(t, "zp_migrator"), Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "migrations"))}
	if _, err := r.Up(ctx); err != nil {
		t.Fatalf("apply real migrations: %v", err)
	}
	gov, owner, su := pg.Pool(t, "zp_governance"), pg.Pool(t, "zp_migrator"), pg.Pool(t, "postgres")
	now := time.Now().UTC().Truncate(time.Microsecond)
	a, b := newFixture(t, ctx, gov, now), newFixture(t, ctx, gov, now)

	countIn := func(t *testing.T, p *pgxpool.Pool, scope db.Tenant, table string) int {
		t.Helper()
		var n int
		q := `SELECT count(*) FROM ` + table
		var err error
		if scope.TenantID == "" {
			err = p.QueryRow(ctx, q).Scan(&n)
		} else {
			err = inTenant(ctx, p, scope, func(_ *store.Queries, tx pgx.Tx) error { return tx.QueryRow(ctx, q).Scan(&n) })
		}
		if err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		return n
	}

	t.Run("tenant isolation on every tenant table", func(t *testing.T) {
		// One attempt (start and outcome) per tenant so the attempt tables have rows too.
		for _, f := range []fixture{a, b} {
			err := inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				if _, err := q.LeaseDelivery(ctx, store.LeaseDeliveryParams{LeaseOwner: "w1", LeaseUntilUtc: now.Add(time.Minute), Now: now, DeliveryID: f.delivery}); err != nil {
					return err
				}
				id, pub := ids.NewInternal(), ids.NewPublic(ids.DeliveryAttempt)
				if err := q.InsertAttemptStart(ctx, store.InsertAttemptStartParams{
					AttemptID: id, PublicID: pub, DeliveryID: f.delivery, TenantID: f.scope.TenantID,
					AttemptNumber: 1, FenceEpoch: 1, SigningKeyID: f.key, SignedAtUtc: now,
				}); err != nil {
					return err
				}
				status := int32(500)
				return q.InsertAttempt(ctx, store.InsertAttemptParams{
					AttemptID: id, PublicID: pub, DeliveryID: f.delivery,
					TenantID: f.scope.TenantID, AttemptNumber: 1, FenceEpoch: 1, SigningKeyID: &f.key, SignedAtUtc: &now,
					StartedAtUtc: now, FinishedAtUtc: now, OutcomeClass: "RETRYABLE", HttpStatus: &status,
				})
			})
			if err != nil {
				t.Fatalf("attempt fixture: %v", err)
			}
		}
		for _, table := range tenantTables {
			if got := countIn(t, gov, a.scope, table); got != 1 {
				t.Errorf("%s: tenant A sees %d rows; want 1", table, got)
			}
			if got := countIn(t, gov, db.Tenant{}, table); got != 0 {
				t.Errorf("%s: zp_governance sees %d rows without a tenant; want 0", table, got)
			}
			if got := countIn(t, owner, db.Tenant{}, table); got != 0 {
				t.Errorf("%s: the owner sees %d rows without a tenant (FORCE RLS); want 0", table, got)
			}
			if got := countIn(t, su, db.Tenant{}, table); got != 2 {
				t.Fatalf("%s: superuser sees %d rows; want 2 (fixture check)", table, got)
			}
		}
		// Tenant A can neither read nor write tenant B's rows.
		err := inTenant(ctx, gov, a.scope, func(q *store.Queries, _ pgx.Tx) error {
			_, err := q.GetEndpoint(ctx, b.endpoint)
			return err
		})
		if !errors.Is(err, pgx.ErrNoRows) {
			t.Errorf("tenant A read tenant B's endpoint: %v", err)
		}
		err = exec(ctx, gov, a.scope, `UPDATE notify.webhook_endpoints SET row_version = row_version + 1 WHERE endpoint_id = $1`, b.endpoint)
		if err != nil {
			t.Errorf("update of an invisible row should touch nothing: %v", err)
		}
		payload := []byte(`{}`)
		err = inTenant(ctx, gov, a.scope, func(q *store.Queries, _ pgx.Tx) error {
			return q.InsertPublicEvent(ctx, store.InsertPublicEventParams{
				EventID: ids.NewInternal(), PublicID: ids.NewPublic(ids.PublicEvent), Environment: "TEST",
				TenantID: b.scope.TenantID, MerchantID: b.merchant, EventType: "webhook_endpoint.test", SchemaVersion: "1.0",
				ApiVersion: "2026-12-19", Simulated: true, Payload: payload, PayloadSha256: digest(payload), OccurredAtUtc: now, Now: now,
			})
		})
		want(t, "insert tenant B's event in tenant A's transaction", err, insufficientPrivilege)

		// Foreign keys are checked without RLS; the tenant in every reference
		// stops a row of A from pointing at B's endpoint or event.
		err = inTenant(ctx, gov, a.scope, func(q *store.Queries, _ pgx.Tx) error {
			return q.InsertDelivery(ctx, store.InsertDeliveryParams{
				DeliveryID: ids.NewInternal(), PublicID: ids.NewPublic(ids.Delivery), EndpointID: b.endpoint, EventID: a.event,
				Environment: "TEST", TenantID: a.scope.TenantID, CellID: a.scope.CellID, LegalEntityID: a.scope.LegalEntityID,
				Kind: "TEST", ExpiresAtUtc: now.Add(time.Hour), Now: now,
			})
		})
		want(t, "tenant A's delivery to tenant B's endpoint", err, foreignKeyViolation)
		err = inTenant(ctx, gov, a.scope, func(q *store.Queries, _ pgx.Tx) error {
			return q.InsertSigningKey(ctx, store.InsertSigningKeyParams{
				KeyID: ids.NewInternal(), PublicID: ids.NewPublic(ids.SigningKey), EndpointID: b.endpoint, TenantID: a.scope.TenantID,
				SecretCiphertext: random(t, 12+16+49), KekID: "local-1", State: "NEXT", Now: now,
			})
		})
		want(t, "tenant A's key on tenant B's endpoint", err, foreignKeyViolation)
	})

	t.Run("the schedule lists due work across tenants and holds only identifiers", func(t *testing.T) {
		rows, err := store.New(gov).DueSchedule(ctx, store.DueScheduleParams{Now: now.Add(time.Hour), MaxRows: 10})
		if err != nil {
			t.Fatal(err)
		}
		seen := map[string]bool{}
		for _, r := range rows {
			seen[r.DeliveryID] = true
		}
		if !seen[a.delivery] || !seen[b.delivery] {
			t.Errorf("DueSchedule = %v; want both tenants' deliveries", rows)
		}
		var cols []string
		if err := su.QueryRow(ctx, `SELECT array_agg(column_name::text ORDER BY ordinal_position) FROM information_schema.columns
			WHERE table_schema = 'notify' AND table_name = 'delivery_schedule'`).Scan(&cols); err != nil {
			t.Fatal(err)
		}
		wantCols := []string{"delivery_id", "environment", "tenant_id", "cell_id", "legal_entity_id", "due_at_utc", "done_at_utc"}
		if len(cols) != len(wantCols) {
			t.Fatalf("delivery_schedule columns = %v; want only %v", cols, wantCols)
		}
		for i := range cols {
			if cols[i] != wantCols[i] {
				t.Errorf("delivery_schedule columns = %v; want only %v", cols, wantCols)
				break
			}
		}
	})

	t.Run("role separation: only zp_governance, and never DELETE", func(t *testing.T) {
		for _, role := range []string{"zp_gateway", "zp_execution", "zp_finance", "zp_relay", "zp_audit"} {
			p := pg.Pool(t, role)
			for _, table := range append(tenantTables, "notify.delivery_schedule") {
				want(t, role+" SELECT "+table, exec(ctx, p, a.scope, `SELECT 1 FROM `+table+` LIMIT 1`), insufficientPrivilege)
			}
		}
		for _, table := range append(tenantTables, "notify.delivery_schedule") {
			want(t, "zp_governance DELETE "+table, exec(ctx, gov, a.scope, `DELETE FROM `+table), insufficientPrivilege)
			want(t, "zp_governance TRUNCATE "+table, exec(ctx, gov, a.scope, `TRUNCATE `+table), insufficientPrivilege)
			_, err := su.Exec(ctx, `DELETE FROM `+table)
			want(t, "superuser DELETE "+table, err, restrictViolation)
		}
		want(t, "zp_governance UPDATE an event", exec(ctx, gov, a.scope, `UPDATE notify.public_events SET simulated = false`), insufficientPrivilege)
		want(t, "zp_governance UPDATE a key's secret", exec(ctx, gov, a.scope,
			`UPDATE notify.webhook_signing_keys SET secret_ciphertext = secret_ciphertext`), insufficientPrivilege)
		want(t, "zp_governance UPDATE an endpoint's tenant", exec(ctx, gov, a.scope,
			`UPDATE notify.webhook_endpoints SET tenant_id = tenant_id`), insufficientPrivilege)
	})

	t.Run("events and attempts are append-only, even for the superuser", func(t *testing.T) {
		for _, stmt := range []string{
			`UPDATE notify.public_events SET simulated = false`,
			`UPDATE notify.webhook_attempts SET http_status = 200`,
			`UPDATE notify.webhook_attempt_starts SET signed_at_utc = now()`,
			`TRUNCATE notify.public_events CASCADE`,
		} {
			_, err := su.Exec(ctx, stmt)
			want(t, "superuser: "+stmt, err, restrictViolation)
		}
	})

	t.Run("an event's digest must match its bytes", func(t *testing.T) {
		payload := []byte(`{"a":1}`)
		err := inTenant(ctx, gov, a.scope, func(q *store.Queries, _ pgx.Tx) error {
			return q.InsertPublicEvent(ctx, store.InsertPublicEventParams{
				EventID: ids.NewInternal(), PublicID: ids.NewPublic(ids.PublicEvent), Environment: "TEST",
				TenantID: a.scope.TenantID, MerchantID: a.merchant, EventType: "webhook_endpoint.test", SchemaVersion: "1.0",
				ApiVersion: "2026-12-19", Simulated: true, Payload: payload, PayloadSha256: digest([]byte(`{"a":2}`)), OccurredAtUtc: now, Now: now,
			})
		})
		want(t, "mismatched payload digest", err, checkViolation)
	})

	t.Run("no plain secret fits: secret and URL columns take only sealed bytes", func(t *testing.T) {
		plain := []byte("whsec_" + hex.EncodeToString(random(t, 21))) // a 48-byte plaintext-shaped value
		err := inTenant(ctx, gov, a.scope, func(q *store.Queries, _ pgx.Tx) error {
			return q.InsertSigningKey(ctx, store.InsertSigningKeyParams{
				KeyID: ids.NewInternal(), PublicID: ids.NewPublic(ids.SigningKey), EndpointID: a.endpoint, TenantID: a.scope.TenantID,
				SecretCiphertext: plain, KekID: "local-1", State: "NEXT", Now: now,
			})
		})
		want(t, "a plaintext-sized secret", err, checkViolation)
		var textCols int
		if err := su.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_schema = 'notify'
			AND table_name IN ('webhook_endpoints','webhook_signing_keys') AND data_type = 'text'
			AND (column_name LIKE '%secret%' OR column_name = 'url')`).Scan(&textCols); err != nil {
			t.Fatal(err)
		}
		if textCols != 0 {
			t.Errorf("%d text columns could hold a secret or URL in the clear; want 0", textCols)
		}
	})

	t.Run("endpoint guards follow the lifecycle", func(t *testing.T) {
		q := `UPDATE notify.webhook_endpoints SET status = $2, verified_at_utc = $3, row_version = row_version + 1 WHERE endpoint_id = $1`
		want(t, "ACTIVE without verification", exec(ctx, gov, a.scope, q, a.endpoint, "ACTIVE", nil), checkViolation)
		want(t, "PENDING -> SUSPENDED", exec(ctx, gov, a.scope, q, a.endpoint, "SUSPENDED", nil), restrictViolation)
		want(t, "row_version must advance by one", exec(ctx, gov, a.scope,
			`UPDATE notify.webhook_endpoints SET status = 'DISABLED', row_version = row_version + 2 WHERE endpoint_id = $1`, a.endpoint),
			restrictViolation)

		var rows int64
		err := inTenant(ctx, gov, a.scope, func(s *store.Queries, _ pgx.Tx) error {
			var err error
			rows, err = s.SetEndpointStatus(ctx, store.SetEndpointStatusParams{
				Status: "ACTIVE", VerifiedAtUtc: &now, Now: now, EndpointID: a.endpoint, ExpectedVersion: 1,
			})
			return err
		})
		if err != nil || rows != 1 {
			t.Fatalf("verify endpoint: rows %d, %v", rows, err)
		}
		err = inTenant(ctx, gov, a.scope, func(s *store.Queries, _ pgx.Tx) error {
			var err error
			rows, err = s.SetEndpointStatus(ctx, store.SetEndpointStatusParams{
				Status: "DISABLED", VerifiedAtUtc: &now, Now: now, EndpointID: a.endpoint, ExpectedVersion: 1,
			})
			return err
		})
		if err != nil || rows != 0 {
			t.Errorf("stale row_version: rows %d, %v; want 0 rows", rows, err)
		}
		want(t, "new URL kept as verified", exec(ctx, gov, a.scope,
			`UPDATE notify.webhook_endpoints SET url_sha256 = $2, row_version = row_version + 1 WHERE endpoint_id = $1`,
			a.endpoint, digest([]byte("other"))), restrictViolation)
		err = inTenant(ctx, gov, a.scope, func(s *store.Queries, _ pgx.Tx) error {
			return s.InsertEndpoint(ctx, store.InsertEndpointParams{
				EndpointID: ids.NewInternal(), PublicID: ids.NewPublic(ids.WebhookEndpoint), Environment: "LIVE",
				TenantID: a.scope.TenantID, MerchantID: a.merchant, CellID: a.scope.CellID, LegalEntityID: a.scope.LegalEntityID,
				UrlCiphertext: random(t, 12+16+24), UrlKekID: "local-1", UrlHost: "localhost", UrlSha256: digest(random(t, 8)),
				LocalTest: true, ApiVersion: "2026-12-19", Now: now,
			})
		})
		want(t, "a local URL in LIVE", err, checkViolation)

		err = inTenant(ctx, gov, b.scope, func(s *store.Queries, _ pgx.Tx) error {
			var err error
			rows, err = s.SetEndpointStatus(ctx, store.SetEndpointStatusParams{
				Status: "REVOKED", RevokedAtUtc: &now, Now: now, EndpointID: b.endpoint, ExpectedVersion: 1,
			})
			return err
		})
		if err != nil || rows != 1 {
			t.Fatalf("revoke endpoint: rows %d, %v", rows, err)
		}
		want(t, "REVOKED is terminal", exec(ctx, gov, b.scope,
			`UPDATE notify.webhook_endpoints SET status = 'DISABLED', revoked_at_utc = NULL, row_version = row_version + 1 WHERE endpoint_id = $1`,
			b.endpoint), restrictViolation)
	})

	t.Run("one ACTIVE and one NEXT key; keys only move forward", func(t *testing.T) {
		insert := func(st string) error {
			return inTenant(ctx, gov, a.scope, func(q *store.Queries, _ pgx.Tx) error {
				p := store.InsertSigningKeyParams{
					KeyID: ids.NewInternal(), PublicID: ids.NewPublic(ids.SigningKey), EndpointID: a.endpoint, TenantID: a.scope.TenantID,
					SecretCiphertext: random(t, 12+16+49), KekID: "local-1", State: st, Now: now,
				}
				if st == "ACTIVE" {
					p.ActivatedAtUtc = &now
				}
				return q.InsertSigningKey(ctx, p)
			})
		}
		want(t, "second ACTIVE key", insert("ACTIVE"), uniqueViolation)
		want(t, "a key born RETIRED", insert("RETIRED"), restrictViolation)
		if err := insert("NEXT"); err != nil {
			t.Fatalf("NEXT key: %v", err)
		}
		want(t, "second NEXT key", insert("NEXT"), uniqueViolation)

		move := func(key, from, to string) (int64, error) {
			var n int64
			err := inTenant(ctx, gov, a.scope, func(q *store.Queries, _ pgx.Tx) error {
				var err error
				n, err = q.SetSigningKeyState(ctx, store.SetSigningKeyStateParams{ToState: to, Now: now, KeyID: key, FromState: from})
				return err
			})
			return n, err
		}
		if n, err := move(a.key, "ACTIVE", "RETIRED"); err != nil || n != 1 {
			t.Fatalf("ACTIVE -> RETIRED: %d, %v", n, err)
		}
		_, err := move(a.key, "RETIRED", "ACTIVE")
		want(t, "RETIRED -> ACTIVE", err, restrictViolation)
		if n, err := move(a.key, "ACTIVE", "REVOKED"); err != nil || n != 0 {
			t.Errorf("move from a state the key is not in: %d rows, %v; want 0", n, err)
		}
		if n, err := move(a.key, "RETIRED", "REVOKED"); err != nil || n != 1 {
			t.Errorf("RETIRED -> REVOKED: %d, %v", n, err)
		}
	})

	t.Run("one delivery per endpoint and event, within 24 hours", func(t *testing.T) {
		ins := func(expires time.Time) error {
			return inTenant(ctx, gov, a.scope, func(q *store.Queries, _ pgx.Tx) error {
				return q.InsertDelivery(ctx, store.InsertDeliveryParams{
					DeliveryID: ids.NewInternal(), PublicID: ids.NewPublic(ids.Delivery), EndpointID: a.endpoint, EventID: a.event,
					Environment: "TEST", TenantID: a.scope.TenantID, CellID: a.scope.CellID, LegalEntityID: a.scope.LegalEntityID,
					Kind: "TEST", ExpiresAtUtc: expires, Now: now,
				})
			})
		}
		want(t, "second delivery of the same event", ins(now.Add(time.Hour)), uniqueViolation)
		want(t, "a delivery living past 24 hours", ins(now.Add(25*time.Hour)), checkViolation)
	})

	t.Run("leases are fenced and a stale worker changes nothing", func(t *testing.T) {
		f := newFixture(t, ctx, gov, now)
		lease := func(at time.Time, owner string) (store.NotifyWebhookDelivery, error) {
			var d store.NotifyWebhookDelivery
			err := inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				var err error
				d, err = q.LeaseDelivery(ctx, store.LeaseDeliveryParams{LeaseOwner: owner, LeaseUntilUtc: at.Add(time.Minute), Now: at, DeliveryID: f.delivery})
				return err
			})
			return d, err
		}
		d1, err := lease(now, "w1")
		if err != nil || d1.FenceEpoch != 1 || d1.Status != "LEASED" {
			t.Fatalf("first lease: %+v, %v", d1, err)
		}
		if _, err := lease(now.Add(30*time.Second), "w2"); !errors.Is(err, pgx.ErrNoRows) {
			t.Fatalf("lease of a held delivery: %v; want no rows", err)
		}
		d2, err := lease(now.Add(2*time.Minute), "w2") // w1's lease ran out
		if err != nil || d2.FenceEpoch != 2 || *d2.LeaseOwner != "w2" {
			t.Fatalf("takeover: %+v, %v", d2, err)
		}

		// A worker writes its attempt's start, goes IN_FLIGHT, sends, then
		// writes the outcome (45.G3). Each step is fenced.
		type started struct{ id, pub string }
		start := func(fence int64) (started, error) {
			a := started{ids.NewInternal(), ids.NewPublic(ids.DeliveryAttempt)}
			return a, inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				return q.InsertAttemptStart(ctx, store.InsertAttemptStartParams{
					AttemptID: a.id, PublicID: a.pub, DeliveryID: f.delivery, TenantID: f.scope.TenantID,
					AttemptNumber: 1, FenceEpoch: fence, SigningKeyID: f.key, SignedAtUtc: now,
				})
			})
		}
		inFlight := func(fence int64) (int64, error) {
			var n int64
			err := inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				var err error
				n, err = q.MarkDeliveryInFlight(ctx, store.MarkDeliveryInFlightParams{Now: now, DeliveryID: f.delivery, FenceEpoch: fence})
				return err
			})
			return n, err
		}
		attempt := func(a started, fence int64) error {
			return inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				st := int32(204)
				return q.InsertAttempt(ctx, store.InsertAttemptParams{
					AttemptID: a.id, PublicID: a.pub, DeliveryID: f.delivery,
					TenantID: f.scope.TenantID, AttemptNumber: 1, FenceEpoch: fence, SigningKeyID: &f.key, SignedAtUtc: &now,
					StartedAtUtc: now, FinishedAtUtc: now, OutcomeClass: "ACKNOWLEDGED", HttpStatus: &st,
				})
			})
		}
		outcome := func(fence int64) (int64, error) {
			var n int64
			err := inTenant(ctx, gov, f.scope, func(q *store.Queries, _ pgx.Tx) error {
				var err error
				done := now.Add(3 * time.Minute)
				n, err = q.RecordDeliveryOutcome(ctx, store.RecordDeliveryOutcomeParams{
					Status: "ACKNOWLEDGED", LastClass: "ACKNOWLEDGED", Now: done, CompletedAtUtc: &done, DeliveryID: f.delivery, FenceEpoch: fence,
				})
				return err
			})
			return n, err
		}
		_, err = start(1)
		want(t, "stale worker's attempt start", err, restrictViolation)
		if n, err := inFlight(1); err != nil || n != 0 {
			t.Errorf("stale worker goes in flight: %d rows, %v; want 0", n, err)
		}
		want(t, "stale worker's attempt", attempt(started{ids.NewInternal(), ids.NewPublic(ids.DeliveryAttempt)}, 1), restrictViolation)
		if n, err := outcome(1); err != nil || n != 0 {
			t.Errorf("stale worker's outcome: %d rows, %v; want 0", n, err)
		}
		want(t, "in flight before the attempt's start is written", exec(ctx, gov, f.scope,
			`UPDATE notify.webhook_deliveries SET status = 'IN_FLIGHT' WHERE delivery_id = $1`, f.delivery), restrictViolation)
		cur, err := start(2)
		if err != nil {
			t.Fatalf("current worker's attempt start: %v", err)
		}
		if n, err := outcome(2); err != nil || n != 0 {
			t.Errorf("outcome of a LEASED delivery: %d rows, %v; want 0 (not in flight yet)", n, err)
		}
		if n, err := inFlight(2); err != nil || n != 1 {
			t.Fatalf("current worker goes in flight: %d rows, %v", n, err)
		}
		want(t, "leave IN_FLIGHT without an outcome", exec(ctx, gov, f.scope,
			`UPDATE notify.webhook_deliveries SET status = 'QUEUED', lease_owner = NULL, lease_until_utc = NULL, next_due_at_utc = now()
			 WHERE delivery_id = $1`, f.delivery), restrictViolation)
		want(t, "a new lease while in flight", exec(ctx, gov, f.scope,
			`UPDATE notify.webhook_deliveries SET status = 'LEASED', fence_epoch = fence_epoch + 1, lease_owner = 'w3' WHERE delivery_id = $1`,
			f.delivery), restrictViolation)
		if n, err := outcome(2); err != nil || n != 1 {
			t.Fatalf("current worker's outcome: %d rows, %v", n, err)
		}
		want(t, "an attempt without its start", attempt(started{ids.NewInternal(), ids.NewPublic(ids.DeliveryAttempt)}, 2), foreignKeyViolation)
		if err := attempt(cur, 2); err != nil {
			t.Fatalf("current worker's attempt: %v", err)
		}
		want(t, "a final delivery cannot change", exec(ctx, gov, f.scope,
			`UPDATE notify.webhook_deliveries SET status = 'QUEUED', completed_at_utc = NULL, next_due_at_utc = now() WHERE delivery_id = $1`,
			f.delivery), restrictViolation)
		if _, err := lease(now.Add(time.Hour), "w3"); !errors.Is(err, pgx.ErrNoRows) {
			t.Errorf("lease of an acknowledged delivery: %v; want no rows", err)
		}
	})

	t.Run("the fence moves only with a new lease", func(t *testing.T) {
		f := newFixture(t, ctx, gov, now)
		want(t, "raise the fence without a lease", exec(ctx, gov, f.scope,
			`UPDATE notify.webhook_deliveries SET fence_epoch = fence_epoch + 1 WHERE delivery_id = $1`, f.delivery), restrictViolation)
		want(t, "lease without raising the fence", exec(ctx, gov, f.scope,
			`UPDATE notify.webhook_deliveries SET status = 'LEASED', lease_owner = 'w', lease_until_utc = now() WHERE delivery_id = $1`,
			f.delivery), restrictViolation)
	})

	t.Run("SKIP LOCKED: a delivery being leased is skipped, not waited for", func(t *testing.T) {
		f := newFixture(t, ctx, gov, now)
		tx1, err := gov.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx1.Rollback(ctx) }()
		if _, err := tx1.Exec(ctx, `SELECT set_config('zp.tenant_id', $1, true)`, f.scope.TenantID); err != nil {
			t.Fatal(err)
		}
		if _, err := store.New(tx1).LeaseDelivery(ctx, store.LeaseDeliveryParams{
			LeaseOwner: "w1", LeaseUntilUtc: now.Add(time.Minute), Now: now, DeliveryID: f.delivery,
		}); err != nil {
			t.Fatalf("w1 lease: %v", err)
		}
		quick, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		err = db.InTenantTx(quick, gov, f.scope, func(tx pgx.Tx) error {
			_, err := store.New(tx).LeaseDelivery(quick, store.LeaseDeliveryParams{
				LeaseOwner: "w2", LeaseUntilUtc: now.Add(time.Minute), Now: now, DeliveryID: f.delivery,
			})
			return err
		})
		if !errors.Is(err, pgx.ErrNoRows) {
			t.Errorf("w2 while w1 holds the row lock: %v; want no rows at once", err)
		}
	})

	managementChecks(t, ctx, gov, su, now)
}
