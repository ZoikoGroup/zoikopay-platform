// Command outbox-relay is the polling relay that publishes committed outbox rows
// from configured PostgreSQL schemas to their downstream consumers (ADR 0002).
package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/platform/bootstrap"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/health"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
	"github.com/zoiko/zoikopay/internal/platform/telemetry"
)

func parseSchemas(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{"payment", "merchant", "governance"}
	}
	var schemas []string
	for part := range strings.SplitSeq(raw, ",") {
		s := strings.TrimSpace(part)
		if s != "" {
			schemas = append(schemas, s)
		}
	}
	return schemas
}

func main() {
	var pool *pgxpool.Pool
	env := os.Getenv("ZP_ENVIRONMENT")
	if env == "" {
		env = "TEST"
	}

	destRaw := os.Getenv("ZP_OUTBOX_DESTINATIONS")
	destinations, destErr := outbox.ParseDestinations(destRaw, env)
	var publisher outbox.HTTPPublisher
	if destErr == nil {
		publisher, destErr = assertionPublisher(destinations, env)
	}

	pollInterval := time.Second
	var intervalErr error
	if raw := strings.TrimSpace(os.Getenv("ZP_OUTBOX_POLL_INTERVAL")); raw != "" {
		var parsed time.Duration
		parsed, intervalErr = time.ParseDuration(raw)
		if intervalErr != nil || parsed <= 0 {
			intervalErr = fmt.Errorf("%w: ZP_OUTBOX_POLL_INTERVAL=%q must be a positive duration", health.ErrConfig, raw)
		} else {
			pollInterval = parsed
		}
	}

	bootstrap.Main(bootstrap.Service{
		Name:        "outbox-relay",
		DefaultAddr: ":8084",
		Dependencies: func(*slog.Logger) []health.Dependency {
			return []health.Dependency{
				{
					Name: "config",
					Open: func(context.Context) (health.Probe, func(), error) {
						if destErr != nil {
							return nil, nil, fmt.Errorf("%w: %w", health.ErrConfig, destErr)
						}
						if intervalErr != nil {
							return nil, nil, intervalErr
						}
						return func(context.Context) error { return nil }, func() {}, nil
					},
				},
				db.Dependency("ZP_DATABASE_URL", func(p *pgxpool.Pool) { pool = p }), // role zp_relay
			}
		},
		Start: func(ctx context.Context, log *slog.Logger) error {
			schemas := parseSchemas(os.Getenv("ZP_OUTBOX_SCHEMAS"))
			log.Info("outbox relay loop started", "schemas", schemas, "interval", pollInterval, "destinations", len(destinations))
			w := outbox.Worker{
				Pool:      pool,
				Schemas:   schemas,
				Publisher: publisher,
				Interval:  pollInterval,
				Log:       log,
				Telemetry: telemetry.Default(),
			}
			return w.Run(ctx)
		},
	})
}
