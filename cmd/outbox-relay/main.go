// Command outbox-relay is the polling relay that publishes committed outbox rows to their consumers.
//
// It serves /healthz, /readyz and /livez, and runs one background worker per
// relayed outbox (ADR 0002 §3: PostgreSQL outbox, no broker). Today it relays
// the payment outbox into the notify intake (OPEN_QUESTIONS Q45 45.14).
package main

import (
	"log/slog"
	"os"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/platform/bootstrap"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/health"
)

func main() {
	var pool *pgxpool.Pool // role zp_relay; set when the database connects
	bootstrap.Main(bootstrap.Service{
		Name:        "outbox-relay",
		DefaultAddr: ":8084",
		Dependencies: func(*slog.Logger) []health.Dependency {
			return []health.Dependency{
				db.Dependency("ZP_DATABASE_URL", func(p *pgxpool.Pool) { pool = p }), // role zp_relay
			}
		},
		Workers: func(log *slog.Logger) ([]bootstrap.Worker, error) {
			var beginner db.Beginner
			if pool != nil {
				beginner = pool
			}
			return relayWorkers(log, beginner, os.Getenv)
		},
	})
}
