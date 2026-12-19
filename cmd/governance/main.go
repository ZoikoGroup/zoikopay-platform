// Command governance is deployable D4 (D: Governance and Intelligence): BC-02 policy authority, BC-08 risk and governance, BC-09 notifications.
//
// It connects to its dependencies and serves /healthz, /readyz and /livez.
// With ZP_WEBHOOKS=on (TEST only) it also runs the BC-09 webhook dispatcher
// as a background worker (OPEN_QUESTIONS Q45). Business routes are added in
// later milestones.
package main

import (
	"log/slog"
	"os"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/platform/bootstrap"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/health"
	"github.com/zoiko/zoikopay/internal/platform/probe"
)

func main() {
	var pool *pgxpool.Pool // role zp_governance; set when the database connects
	bootstrap.Main(bootstrap.Service{
		Name:        "governance",
		DefaultAddr: ":8083",
		Dependencies: func(*slog.Logger) []health.Dependency {
			return []health.Dependency{
				db.Dependency("ZP_DATABASE_URL", func(p *pgxpool.Pool) { pool = p }),
				probe.HTTP("oidc", "ZP_OIDC_ISSUER", "/.well-known/openid-configuration"),
				probe.HTTP("evidence_store", "ZP_S3_ENDPOINT", "/minio/health/ready"),
			}
		},
		Workers: func(log *slog.Logger) ([]bootstrap.Worker, error) {
			var beginner db.Beginner
			if pool != nil {
				beginner = pool
			}
			return webhookWorkers(log, beginner, os.Getenv)
		},
	})
}
