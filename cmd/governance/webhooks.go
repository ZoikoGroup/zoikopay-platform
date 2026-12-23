package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/zoiko/zoikopay/internal/notify/app"
	"github.com/zoiko/zoikopay/internal/platform/bootstrap"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

// Webhook dispatcher settings (OPEN_QUESTIONS Q45; docs/plans/webhooks.md
// phase 2A). Webhooks are TEST only until the lead decides otherwise: the
// dispatcher is off unless ZP_WEBHOOKS=on, and refuses to start outside TEST.
const (
	envEnvironment = "ZP_ENVIRONMENT"
	envWebhooks    = "ZP_WEBHOOKS"
	// envKEKFile names a key file holding the base64 encoding of 32 random
	// bytes (git-ignored locally; `make webhook-kek` creates one). Its
	// contents are never logged.
	envKEKFile = "ZP_WEBHOOK_KEK_FILE"
	// envKEKID names the key in sealed values, so a later key can be added.
	envKEKID = "ZP_WEBHOOK_KEK_ID"
	// envTick is how often the dispatcher looks for due deliveries.
	envTick = "ZP_WEBHOOK_TICK"
)

const defaultTick = time.Second

// errWebhookConfig is returned for a dispatcher configuration that cannot run.
var errWebhookConfig = errors.New("webhook dispatcher configuration")

// webhookWorkers returns the dispatcher and intake workers, or none when
// webhooks are off. pool is the zp_governance database pool.
func webhookWorkers(log *slog.Logger, pool db.Beginner, getenv func(string) string) ([]bootstrap.Worker, error) {
	switch getenv(envWebhooks) {
	case "", "off":
		log.Info("webhook dispatcher off", "setting", envWebhooks)
		return nil, nil
	case "on":
	default:
		return nil, fmt.Errorf("%w: %s must be on or off", errWebhookConfig, envWebhooks)
	}
	if env := getenv(envEnvironment); env != "TEST" {
		return nil, fmt.Errorf("%w: webhooks run in TEST only (%s is %q; OPEN_QUESTIONS Q45)", errWebhookConfig, envEnvironment, env)
	}
	if pool == nil {
		return nil, fmt.Errorf("%w: no database pool", errWebhookConfig)
	}
	kekFile, kekID := getenv(envKEKFile), getenv(envKEKID)
	if kekFile == "" || kekID == "" {
		return nil, fmt.Errorf("%w: %s and %s are required (no default; `make webhook-kek` creates a local key file)", errWebhookConfig, envKEKFile, envKEKID)
	}
	sealer, err := app.LoadSealer(kekID, kekFile)
	if err != nil {
		return nil, err
	}
	cfg, err := app.ConfigFromEnv(getenv)
	if err != nil {
		return nil, err
	}
	tick := defaultTick
	if v := getenv(envTick); v != "" {
		if tick, err = time.ParseDuration(v); err != nil || tick <= 0 {
			return nil, fmt.Errorf("%w: %s must be a positive duration such as 1s", errWebhookConfig, envTick)
		}
	}
	svc, err := app.New(pool, sealer, &app.Sender{}, cfg)
	if err != nil {
		return nil, err
	}
	worker, err := workerName()
	if err != nil {
		return nil, err
	}
	log.Info("webhook dispatcher on", "worker", worker, "kek_id", sealer.KEKID(), "api_version", cfg.APIVersion,
		"tick", tick.String(), "batch", cfg.Batch, "lease", cfg.LeaseFor.String(),
		"test_schedule", cfg.TestSchedule != nil, "allow_local_http", cfg.AllowLocalHTTP)
	return []bootstrap.Worker{{
		Name:     "webhook-dispatcher",
		Interval: tick,
		Tick: func(ctx context.Context) error {
			st, err := svc.RunOnce(ctx, worker)
			if st != (app.Stats{}) {
				log.Info("webhook deliveries", "sent", st.Sent, "stale", st.Stale, "settled", st.Settled, "unsent", st.Unsent, "abandoned", st.Abandoned, "deferred", st.Deferred)
			}
			return err
		},
	}, {
		// Relayed internal events become public events and deliveries (45.14).
		Name:     "webhook-intake",
		Interval: tick,
		Tick: func(ctx context.Context) error {
			st, err := svc.ProcessIntake(ctx)
			if st != (app.IntakeStats{}) {
				log.Info("webhook intake", "published", st.Published, "deliveries", st.Deliveries,
					"internal", st.Internal, "duplicates", st.Duplicates, "parked", st.Parked)
			}
			return err
		},
	}}, nil
}

// workerName names this process in delivery leases, so two dispatchers never
// share a name.
func workerName() (string, error) {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("worker name: %w", err)
	}
	return "governance:" + hex.EncodeToString(b[:]), nil
}
