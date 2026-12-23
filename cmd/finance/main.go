// Command finance is deployable D3 (D: Financial Subledger, Settlement & Reconciliation):
// BC-05 immutable double-entry ledger, rounding policies, settlements, verified-beneficiary
// maker-checker payouts & disputes, and BC-06 bank/acquirer reconciliation.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	stdhttp "net/http"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/ledger"
	"github.com/zoiko/zoikopay/internal/platform/bootstrap"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/health"
	"github.com/zoiko/zoikopay/internal/platform/httpserver"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/platform/trace"
	"github.com/zoiko/zoikopay/internal/recon"
)

func main() {
	var (
		pool    *pgxpool.Pool
		mtlsSrv *stdhttp.Server
	)
	bootstrap.Main(bootstrap.Service{
		Name:        "finance",
		DefaultAddr: ":8082",
		Dependencies: func(*slog.Logger) []health.Dependency {
			return []health.Dependency{
				db.Dependency("ZP_DATABASE_URL", func(p *pgxpool.Pool) { pool = p }), // role zp_finance
			}
		},
		Register: func(s *httpserver.Server, log *slog.Logger) error {
			envName := os.Getenv("ZP_ENVIRONMENT")
			if envName == "" {
				envName = "TEST"
			}
			verifier, tlsCfg, err := serviceauth.VerifierFromEnv(envName, "zoikopay-d3-finance")
			if err != nil {
				return fmt.Errorf("configure serviceauth: %w", err)
			}

			ledgerSvc := ledger.NewService(pool)
			reconSvc := recon.NewService(pool, ledgerSvc)

			ledgerHandler := ledger.NewHandler(ledgerSvc, verifier)
			reconHandler := recon.NewHandler(reconSvc, verifier)

			ledgerHandler.Mount(s.Mux())
			reconHandler.Mount(s.Mux())

			if tlsCfg != nil {
				mtlsAddr := os.Getenv("ZP_FINANCE_MTLS_ADDR")
				if mtlsAddr == "" {
					mtlsAddr = ":8483"
				}
				mtlsSrv = &stdhttp.Server{
					Addr:              mtlsAddr,
					Handler:           trace.Middleware(log, s.Mux()),
					TLSConfig:         tlsCfg,
					ReadHeaderTimeout: 10 * time.Second,
				}
			}
			log.Info("finance API mounted", "environment", envName, "mtls_enabled", tlsCfg != nil)
			return nil
		},
		Start: func(ctx context.Context, log *slog.Logger) error {
			errCh := make(chan error, 1)
			if mtlsSrv != nil {
				go func() {
					log.Info("finance mTLS 1.3 listener starting", "addr", mtlsSrv.Addr)
					err := mtlsSrv.ListenAndServeTLS("", "")
					if err != nil && !errors.Is(err, stdhttp.ErrServerClosed) {
						errCh <- err
					}
				}()
				defer func() {
					shCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
					defer cancel()
					_ = mtlsSrv.Shutdown(shCtx)
				}()
			}
			select {
			case <-ctx.Done():
				return nil
			case err := <-errCh:
				return err
			}
		},
	})
}

var _ *tls.Config
