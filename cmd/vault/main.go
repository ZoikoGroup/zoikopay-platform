// Command vault is deployable D3 (BC-06 Isolated Card & Wallet Tokenization Vault).
// Connects strictly as role zp_vault against isolated database zoikopay_vault.
// Never persists CVV/CVC or exposes raw PANs outside sealed AES-256-GCM envelopes.
package main

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	stdhttp "net/http"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/platform/bootstrap"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/health"
	"github.com/zoiko/zoikopay/internal/platform/httpserver"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/platform/trace"
	"github.com/zoiko/zoikopay/internal/vault/app"
	"github.com/zoiko/zoikopay/internal/vault/domain"
	vaulthttp "github.com/zoiko/zoikopay/internal/vault/http"
)

func main() {
	var pool *pgxpool.Pool
	var svc *app.Service
	var mtlsSrv *stdhttp.Server

	bootstrap.Main(bootstrap.Service{
		Name:        "vault",
		DefaultAddr: ":8085",
		Dependencies: func(_ *slog.Logger) []health.Dependency {
			return []health.Dependency{
				db.Dependency("ZP_VAULT_DATABASE_URL", func(p *pgxpool.Pool) { pool = p }),
			}
		},
		Register: func(s *httpserver.Server, log *slog.Logger) error {
			envName := envOr("ZP_ENVIRONMENT", "TEST")
			verifier, tlsCfg, err := serviceauth.VerifierFromEnv(envName, "zoikopay-d3-vault")
			if err != nil {
				return fmt.Errorf("configure vault serviceauth: %w", err)
			}

			// Local TEST-only deterministic KEK/HMAC fallback if external KMS seed is not yet set.
			kekSum := sha256.Sum256([]byte(envOr("ZP_VAULT_KEK_SEED", "local-dev-only-vault-kek-v1")))
			hmacSum := sha256.Sum256([]byte(envOr("ZP_VAULT_HMAC_SEED", "local-dev-only-vault-hmac-v1")))
			km, err := domain.NewKeyManager(envOr("ZP_VAULT_ACTIVE_KEK_ID", "kek_local_v1"), kekSum[:], hmacSum[:])
			if err != nil {
				return err
			}
			svc = &app.Service{Pool: pool, Keys: km}

			// Apple Pay tokens are verified against the embedded Apple Root CA - G3 (WalletVerifyConfig zero value).
			// Their sealed paymentData goes only to the processor workloads listed here (mTLS-bound SPIFFE IDs).
			h := &vaulthttp.Handler{Svc: svc, Verifier: verifier, ProcessorSubjects: splitList(os.Getenv("ZP_VAULT_PROCESSOR_SPIFFE_IDS"))}
			s.Mux().Handle("/v1/vault/tokens", h.PublicRoutes())

			if tlsCfg != nil {
				mtlsAddr := envOr("ZP_VAULT_MTLS_ADDR", ":8482")
				mtlsSrv = &stdhttp.Server{
					Addr:              mtlsAddr,
					Handler:           trace.Middleware(log, h.InternalRoutes()),
					TLSConfig:         tlsCfg,
					ReadHeaderTimeout: 10 * time.Second,
				}
			}
			log.Info("vault service mounted", "environment", envName, "mtls_enabled", tlsCfg != nil, "wallet_processor_workloads", len(h.ProcessorSubjects))
			return nil
		},
		Start: func(ctx context.Context, log *slog.Logger) error {
			if pool != nil {
				if err := svc.EnsureActiveKEK(ctx); err != nil {
					return fmt.Errorf("ensure active kek: %w", err)
				}
			}
			errCh := make(chan error, 1)
			if mtlsSrv != nil {
				go func() {
					log.Info("vault mTLS 1.3 listener starting", "addr", mtlsSrv.Addr)
					if err := mtlsSrv.ListenAndServeTLS("", ""); err != nil && !errors.Is(err, stdhttp.ErrServerClosed) {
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

func splitList(raw string) []string {
	var out []string
	for _, v := range strings.Split(raw, ",") {
		if v = strings.TrimSpace(v); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func envOr(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

var _ *tls.Config
