//go:build integration

package main

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/notify/app"
	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/migrate"
)

// TestWebhookDispatcherDelivers runs the governance worker against a migrated
// database as zp_governance and a local merchant server: a TEST event is
// delivered, signed, to http://127.0.0.1 (ZP_WEBHOOK_ALLOW_LOCAL_HTTP).
func TestWebhookDispatcherDelivers(t *testing.T) {
	ctx := context.Background()
	pg := dbtest.Start(t)
	r := migrate.Runner{Pool: pg.Pool(t, "zp_migrator"), Source: os.DirFS(filepath.Join(dbtest.RepoRoot(t), "db", "migrations"))}
	if _, err := r.Up(ctx); err != nil {
		t.Fatalf("apply real migrations: %v", err)
	}
	pool := pg.Pool(t, "zp_governance")

	type got struct {
		header http.Header
		body   []byte
	}
	var mu sync.Mutex
	var received []got
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		body, _ := io.ReadAll(req.Body)
		mu.Lock()
		received = append(received, got{req.Header.Clone(), body})
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(srv.Close)

	keyFile := writeKey(t, syntheticKey())
	m := map[string]string{
		envWebhooks: "on", envEnvironment: "TEST", envKEKFile: keyFile, envKEKID: "local-1",
		app.EnvAllowLocalHTTP: "true", envTick: "50ms",
	}
	var logs bytes.Buffer
	ws, err := webhookWorkers(slog.New(slog.NewTextHandler(&logs, nil)), pool, env(m))
	if err != nil || len(ws) != 2 {
		t.Fatalf("workers: %v, %v", ws, err)
	}

	// The console's role, played here by the service with the same key file.
	sealer, err := app.LoadSealer("local-1", keyFile)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := app.ConfigFromEnv(env(m))
	if err != nil {
		t.Fatal(err)
	}
	svc, err := app.New(pool, sealer, &app.Sender{}, cfg)
	if err != nil {
		t.Fatal(err)
	}
	scope := db.Tenant{Environment: "TEST", CellID: "cell_uk_01", LegalEntityID: "zp:none", TenantID: ids.NewPublic(ids.Tenant)}
	merchantID := ids.NewPublic(ids.Merchant)
	ep, err := svc.CreateEndpoint(ctx, app.NewEndpoint{Scope: scope, MerchantID: merchantID, URL: srv.URL + "/hooks"})
	if err != nil {
		t.Fatal(err)
	}
	ev, err := svc.SendTestEvent(ctx, scope, merchantID, ep.EndpointID)
	if err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(30 * time.Second)
	for {
		if err := ws[0].Tick(ctx); err != nil {
			t.Fatalf("tick: %v", err)
		}
		mu.Lock()
		n := len(received)
		mu.Unlock()
		if n > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("nothing delivered within 30s")
		}
		time.Sleep(50 * time.Millisecond)
	}

	mu.Lock()
	first := received[0]
	mu.Unlock()
	if first.header.Get(domain.HeaderEventID) != ev.EventID || first.header.Get(domain.HeaderDeliveryID) != ev.DeliveryID {
		t.Fatalf("delivered %s/%s; want %s/%s", first.header.Get(domain.HeaderEventID), first.header.Get(domain.HeaderDeliveryID), ev.EventID, ev.DeliveryID)
	}
	if err := domain.Verify(domain.Receipt{
		Header: first.header.Get(domain.HeaderSignature), EndpointID: ep.EndpointID,
		EventID: ev.EventID, DeliveryID: ev.DeliveryID, Body: first.body,
	}, map[string][]byte{ep.KeyID: []byte(ep.Secret)}, time.Now()); err != nil {
		t.Fatalf("signature: %v", err)
	}
	if !bytes.Contains(logs.Bytes(), []byte("webhook deliveries")) || bytes.Contains(logs.Bytes(), []byte(ep.Secret)) {
		t.Fatalf("log = %s", logs.String())
	}
}
