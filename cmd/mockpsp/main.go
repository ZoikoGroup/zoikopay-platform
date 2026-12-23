// Command mockpsp is a scripted fake PSP used in tests and local development. It never moves real money.
package main

import (
	"log/slog"
	"os"

	"github.com/zoiko/zoikopay/internal/mockpsp"
	"github.com/zoiko/zoikopay/internal/platform/bootstrap"
	"github.com/zoiko/zoikopay/internal/platform/httpserver"
)

func main() {
	bootstrap.Main(bootstrap.Service{
		Name:        "mockpsp",
		DefaultAddr: ":8090",
		Register: func(s *httpserver.Server, log *slog.Logger) error {
			h := mockpsp.NewHandler(os.Getenv("ZP_MOCKPSP_WEBHOOK_SECRET"))
			if cb := os.Getenv("ZP_MOCKPSP_WEBHOOK_URL"); cb != "" {
				h.WebhookCallback = cb
			}
			h.Mount(s.Mux())
			log.Info("mockpsp sandbox API mounted", "sandbox_only", true, "live_enabled", false)
			return nil
		},
	})
}
