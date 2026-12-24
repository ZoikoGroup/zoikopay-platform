//go:build integration

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

func sqlState(err error) string {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code
	}
	if err != nil {
		return err.Error()
	}
	return "no error"
}

func paymentEvent(tenantID, intent string, version int64) outbox.Event {
	t := time.Now().UTC()
	return outbox.Event{
		SpecVersion: "1.0", ID: ids.Generator{}.NewEventID(), Source: "/zoikopay/cell_uk_01/bc03",
		Type: "com.zoiko.pay.payment.intent.created.v1", Subject: "payment_intent/" + intent, Time: t,
		DataContentType: "application/json", DataSchema: "urn:zoikopay:schema:payment-intent-created:1.0.0",
		TenantID: tenantID, MerchantID: ids.NewPublic(ids.Merchant), CellID: "cell_uk_01", LegalEntityID: "zp:none",
		AggregateID: intent, AggregateVersion: version, CorrelationID: "cor_test", PolicyVersion: "policy_test",
		Classification: outbox.RestrictedFinancial, RecordedAt: t,
		Data: json.RawMessage(`{"payment_intent_id":"` + intent + `","amount_minor":"1999","currency":"GBP"}`),
	}
}

// TestRelayPaymentToNotifyIntake runs the relay worker against the real
// migrations (45.14; docs/plans/webhooks.md phase 2A, commit 8): payment
// outbox rows arrive in notify's intake once, exact bytes, tenant-isolated,
// and the relay role can only insert there.
func TestRelayPaymentToNotifyIntake(t *testing.T) {
	ctx := context.Background()
	pg := dbtest.Start(t)
	r := migrate.Runner{Pool: pg.Pool(t, "zp_migrator"), Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "migrations"))}
	if _, err := r.Up(ctx); err != nil {
		t.Fatalf("apply real migrations: %v", err)
	}
	exec, relayPool, gov, su := pg.Pool(t, "zp_execution"), pg.Pool(t, "zp_relay"), pg.Pool(t, "zp_governance"), pg.Pool(t, "postgres")
	scope := func(tenantID string) db.Tenant {
		return db.Tenant{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "zp:none", TenantID: tenantID}
	}
	tenantA, tenantB := ids.NewPublic(ids.Tenant), ids.NewPublic(ids.Tenant)
	appendEvent := func(t *testing.T, e outbox.Event) []byte {
		t.Helper()
		var b []byte
		err := db.InTenantTx(ctx, exec, scope(e.TenantID), func(tx pgx.Tx) error {
			var err error
			b, err = outbox.Writer{Schema: "payment"}.Append(ctx, tx, e)
			return err
		})
		if err != nil {
			t.Fatalf("append: %v", err)
		}
		return b
	}
	count := func(t *testing.T, p *pgxpool.Pool, tenantID, table string) int {
		t.Helper()
		var n int
		q := `SELECT count(*) FROM ` + table
		var err error
		if tenantID == "" {
			err = p.QueryRow(ctx, q).Scan(&n)
		} else {
			err = db.InTenantTx(ctx, p, scope(tenantID), func(tx pgx.Tx) error { return tx.QueryRow(ctx, q).Scan(&n) })
		}
		if err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		return n
	}

	// A stand-in for the ledger's payment endpoint (ZP_OUTBOX_DESTINATIONS).
	var ledgerMu sync.Mutex
	var ledger []string
	ledgerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		ledgerMu.Lock()
		ledger = append(ledger, r.Header.Get("Zoiko-Event-Id"))
		ledgerMu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(ledgerSrv.Close)
	ledgerGot := func(eventID string) bool {
		ledgerMu.Lock()
		defer ledgerMu.Unlock()
		return slices.Contains(ledger, eventID)
	}
	withLedger := map[string]string{"payment": ledgerSrv.URL}
	// The relay's own publisher: the notify intake, then the HTTP destination.
	publisherFor := func(t *testing.T, destinations map[string]string) outbox.Publisher {
		t.Helper()
		pub, err := relayPublisher(slog.New(slog.NewTextHandler(io.Discard, nil)), relayPool, "TEST", destinations,
			outbox.HTTPPublisher{Destinations: destinations})
		if err != nil {
			t.Fatalf("publisher: %v", err)
		}
		return pub
	}
	relay := outbox.Relay{Pool: relayPool, Schema: "payment", Publisher: publisherFor(t, withLedger)}

	ea, eb := paymentEvent(tenantA, "pi_a", 1), paymentEvent(tenantB, "pi_b", 1)
	stored := appendEvent(t, ea)
	appendEvent(t, eb)

	t.Run("each payment event arrives once, exact bytes, with the relay's environment", func(t *testing.T) {
		if st, err := relay.RunOnce(ctx); err != nil || st.Published != 2 {
			t.Fatalf("relay: %+v, %v; want 2 published", st, err)
		}
		if n := count(t, su, "", "notify.event_intake"); n != 2 {
			t.Fatalf("intake rows = %d; want 2", n)
		}
		if !ledgerGot(ea.ID) || !ledgerGot(eb.ID) {
			t.Errorf("the ledger destination did not get both events")
		}
		var envelope []byte
		var environment string
		if err := su.QueryRow(ctx, `SELECT envelope, environment FROM notify.event_intake WHERE event_id = $1::uuid`, ea.ID).
			Scan(&envelope, &environment); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(envelope, stored) || environment != "TEST" {
			t.Errorf("intake envelope differs from the outbox bytes, or environment %q", environment)
		}
		var published int
		if err := su.QueryRow(ctx, `SELECT count(*) FROM payment.outbox_events WHERE published_at_utc IS NOT NULL`).Scan(&published); err != nil || published != 2 {
			t.Errorf("published outbox rows = %d, %v", published, err)
		}
		// A second publish of the same event (a relay that crashed before
		// marking it) changes nothing.
		pub := outbox.IntakePublisher{Pool: relayPool, Schema: "notify", Environment: "TEST"}
		if err := pub.Publish(ctx, outbox.Message{EventID: ea.ID, Type: ea.Type, AggregateID: ea.AggregateID, Envelope: stored}); err != nil {
			t.Fatalf("republish: %v", err)
		}
		if n := count(t, su, "", "notify.event_intake"); n != 2 {
			t.Errorf("after a repeated publish: %d intake rows; want 2", n)
		}
		if n := count(t, su, "", "notify.intake_queue"); n != 2 {
			t.Errorf("queue rows = %d; want 2", n)
		}
	})

	t.Run("the intake is tenant-isolated; the queue holds identifiers for one worker", func(t *testing.T) {
		if n := count(t, gov, tenantA, "notify.event_intake"); n != 1 {
			t.Errorf("tenant A sees %d intake rows; want 1", n)
		}
		if n := count(t, gov, "", "notify.event_intake"); n != 0 {
			t.Errorf("governance without a tenant sees %d intake rows; want 0", n)
		}
		if n := count(t, gov, "", "notify.intake_queue"); n != 2 {
			t.Errorf("governance sees %d queue rows across tenants; want 2", n)
		}
		var cols []string
		if err := su.QueryRow(ctx, `SELECT array_agg(column_name::text ORDER BY ordinal_position) FROM information_schema.columns
			WHERE table_schema = 'notify' AND table_name = 'intake_queue'`).Scan(&cols); err != nil {
			t.Fatal(err)
		}
		if len(cols) != 7 {
			t.Errorf("intake_queue columns = %v; want identifiers and times only", cols)
		}
	})

	t.Run("the relay can only insert; governance only marks rows", func(t *testing.T) {
		for _, stmt := range []string{
			`SELECT 1 FROM notify.event_intake`, `SELECT 1 FROM notify.intake_queue`,
			`UPDATE notify.event_intake SET processed_at_utc = now()`, `DELETE FROM notify.event_intake`,
			`UPDATE notify.intake_queue SET done_at_utc = now()`, `TRUNCATE notify.intake_queue`,
			`SELECT 1 FROM notify.webhook_endpoints`,
		} {
			_, err := relayPool.Exec(ctx, stmt)
			if got := sqlState(err); got != "42501" {
				t.Errorf("zp_relay %q: %s; want insufficient privilege", stmt, got)
			}
		}
		for _, stmt := range []string{
			`INSERT INTO notify.intake_queue (event_id, environment, tenant_id, cell_id, legal_entity_id, received_at_utc)
				VALUES (gen_random_uuid(), 'TEST', 't', 'c', 'l', now())`,
			`UPDATE notify.event_intake SET envelope = envelope`,
			`DELETE FROM notify.intake_queue`,
		} {
			_, err := gov.Exec(ctx, stmt)
			if got := sqlState(err); got != "42501" {
				t.Errorf("zp_governance %q: %s; want insufficient privilege", stmt, got)
			}
		}
		// Processed is final; the envelope never changes, even for the superuser.
		err := db.InTenantTx(ctx, gov, scope(tenantA), func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE notify.event_intake SET processed_at_utc = now() WHERE event_id = $1::uuid`, ea.ID)
			return err
		})
		if err != nil {
			t.Fatalf("mark processed: %v", err)
		}
		err = db.InTenantTx(ctx, gov, scope(tenantA), func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE notify.event_intake SET processed_at_utc = NULL WHERE event_id = $1::uuid`, ea.ID)
			return err
		})
		if got := sqlState(err); got != "23001" {
			t.Errorf("unmark a processed event: %s; want restrict_violation", got)
		}
		for _, stmt := range []string{`UPDATE notify.event_intake SET envelope = '{}'::bytea, envelope_sha256 = encode(sha256('{}'::bytea), 'hex')`,
			`DELETE FROM notify.event_intake`, `DELETE FROM notify.intake_queue`} {
			_, err := su.Exec(ctx, stmt)
			if got := sqlState(err); got != "23001" {
				t.Errorf("superuser %q: %s; want restrict_violation", stmt, got)
			}
		}
	})

	t.Run("an envelope that does not match its outbox row is parked by the relay, not delivered", func(t *testing.T) {
		bad := paymentEvent(tenantA, "pi_bad", 1)
		appendEvent(t, bad)
		// Corrupt the stored envelope's type behind the writer's back.
		if _, err := su.Exec(ctx, `ALTER TABLE payment.outbox_events DISABLE TRIGGER outbox_guard`); err != nil {
			t.Fatal(err)
		}
		_, err := su.Exec(ctx, `UPDATE payment.outbox_events SET event_type = 'com.zoiko.pay.payment.capture.confirmed.v1'
			WHERE event_id = $1::uuid`, bad.ID)
		if _, err2 := su.Exec(ctx, `ALTER TABLE payment.outbox_events ENABLE TRIGGER outbox_guard`); err2 != nil {
			t.Fatal(err2)
		}
		if err != nil {
			t.Fatal(err)
		}
		pub := outbox.IntakePublisher{Pool: relayPool, Schema: "notify", Environment: "TEST"}
		st, err := outbox.Relay{Pool: relayPool, Schema: "payment", Publisher: pub, MaxAttempts: 1}.RunOnce(ctx)
		if err != nil || st.Parked != 1 {
			t.Fatalf("relay: %+v, %v; want the event parked", st, err)
		}
		var n int
		if err := su.QueryRow(ctx, `SELECT count(*) FROM notify.event_intake WHERE event_id = $1::uuid`, bad.ID).Scan(&n); err != nil || n != 0 {
			t.Errorf("a mismatched envelope reached the intake: %d, %v", n, err)
		}
	})

	t.Run("without a ledger destination a payment event reaches the intake but stays unpublished until one exists", func(t *testing.T) {
		ec := paymentEvent(tenantA, "pi_c", 1)
		appendEvent(t, ec)
		noLedger := outbox.Relay{Pool: relayPool, Schema: "payment", Publisher: publisherFor(t, nil),
			Backoff: func(int) time.Duration { return 0 }}
		if st, err := noLedger.RunOnce(ctx); err != nil || st.Failed != 1 || st.Published != 0 {
			t.Fatalf("relay without a ledger: %+v, %v; want 1 failed, 0 published", st, err)
		}
		intakeRows := func() int {
			var n int
			if err := su.QueryRow(ctx, `SELECT count(*) FROM notify.event_intake WHERE event_id = $1::uuid`, ec.ID).Scan(&n); err != nil {
				t.Fatal(err)
			}
			return n
		}
		if n := intakeRows(); n != 1 {
			t.Errorf("intake rows for the event = %d; want 1", n)
		}
		var published bool
		var lastErr string
		if err := su.QueryRow(ctx, `SELECT published_at_utc IS NOT NULL, coalesce(last_error, '') FROM payment.outbox_events
			WHERE event_id = $1::uuid`, ec.ID).Scan(&published, &lastErr); err != nil {
			t.Fatal(err)
		}
		if published || !strings.Contains(lastErr, "not configured") {
			t.Errorf("outbox row published=%v, last_error=%q; want unpublished with the missing destination", published, lastErr)
		}
		// Once the destination exists the retry publishes it, and the intake ignores the repeat.
		if st, err := relay.RunOnce(ctx); err != nil || st.Published != 1 {
			t.Fatalf("relay with a ledger: %+v, %v; want 1 published", st, err)
		}
		if n := intakeRows(); n != 1 {
			t.Errorf("intake rows after the retry = %d; want 1", n)
		}
		if !ledgerGot(ec.ID) {
			t.Error("the ledger destination did not get the retried event")
		}
	})
}
