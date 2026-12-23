// Package connector exposes BC-04's public acquiring/connector contract (ADR 0002).
package connector

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/zoiko/zoikopay/internal/connector/adapters"
	"github.com/zoiko/zoikopay/internal/connector/app"
	"github.com/zoiko/zoikopay/internal/connector/domain"
	"github.com/zoiko/zoikopay/internal/eligibility"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

type (
	AcquirerAdapter    = domain.AcquirerAdapter
	AcquirerProfile    = domain.AcquirerProfile
	NormalizedResult   = domain.NormalizedResult
	WebhookObservation = domain.WebhookObservation
	DispatchInput      = app.DispatchInput
	ConnectorHealth    = app.ConnectorHealth
	Dispatcher         = app.Dispatcher
	InstrumentResolver = app.InstrumentResolver
	AdyenConfig        = adapters.AdyenConfig
	WebhookScope       = domain.WebhookScope
)

// AdyenConnectorID is the connector ID of the Adyen TEST adapter.
const AdyenConnectorID = adapters.AdyenConnectorID

// NewAdyenTestAdapter creates the Adyen TEST connector for Apple Pay (OPEN_QUESTIONS Q43).
func NewAdyenTestAdapter(cfg AdyenConfig) (AcquirerAdapter, error) {
	a, err := adapters.NewAdyenTestAdapter(cfg)
	if err != nil {
		return nil, err
	}
	return a, nil
}

// LoadAdyenTestConfigFromEnv reads ZP_ADYEN_* settings; nil when the connector is not configured.
func LoadAdyenTestConfigFromEnv(getenv func(string) string) (*AdyenConfig, error) {
	return adapters.LoadAdyenTestConfigFromEnv(getenv)
}

// AdyenHMACSignature computes an Adyen notification HMAC (for tests and tooling).
func AdyenHMACSignature(item map[string]any, key []byte) string {
	return adapters.AdyenHMACSignature(item, key)
}

// NewDispatcher creates a BC-04 Dispatcher with registered sandbox/bank simulators.
func NewDispatcher(pool db.Beginner, elig *eligibility.Service, sink app.EventSink, log *slog.Logger) *Dispatcher {
	return app.NewDispatcher(pool, elig, sink, log)
}

// NewMockPSPAdapter creates an HTTP client adapter for cmd/mockpsp.
func NewMockPSPAdapter(baseURL, webhookSecret string, client *http.Client) AcquirerAdapter {
	return adapters.NewMockPSPAdapter(baseURL, webhookSecret, client)
}

// NewDirectBankSimulator creates a deterministic direct-acquirer local bank simulator.
func NewDirectBankSimulator(webhookSecret string) AcquirerAdapter {
	return adapters.NewDirectBankSimulator(webhookSecret)
}

// NewDomesticRailSimulator creates a deterministic UPI/domestic-bank local simulator.
func NewDomesticRailSimulator(webhookSecret string) AcquirerAdapter {
	return adapters.NewDomesticRailSimulator(webhookSecret)
}

// SyncProfiles persists registered connector metadata to connector.acquirer_profiles.
func SyncProfiles(ctx context.Context, d *Dispatcher) error {
	return d.SyncProfiles(ctx)
}
