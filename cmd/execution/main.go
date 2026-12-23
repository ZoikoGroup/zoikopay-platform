// Command execution is deployable D2 (B: Payment Execution): BC-02 policy/terminal
// configuration, BC-03 payment & refund authority, BC-04 acquiring connectivity,
// and Temporal recovery workflows.
package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	stdhttp "net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"go.temporal.io/sdk/client"

	"github.com/zoiko/zoikopay/internal/connector"
	connectorhttp "github.com/zoiko/zoikopay/internal/connector/http"
	"github.com/zoiko/zoikopay/internal/eligibility"
	eligibilityhttp "github.com/zoiko/zoikopay/internal/eligibility/http"
	paymentapp "github.com/zoiko/zoikopay/internal/payment/app"
	paymentevents "github.com/zoiko/zoikopay/internal/payment/events"
	paymenthttp "github.com/zoiko/zoikopay/internal/payment/http"
	"github.com/zoiko/zoikopay/internal/platform/bootstrap"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/health"
	"github.com/zoiko/zoikopay/internal/platform/httpserver"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/platform/trace"
	"github.com/zoiko/zoikopay/internal/platform/workflow"
	"github.com/zoiko/zoikopay/internal/vault"
)

var rawPANPattern = regexp.MustCompile(`\b(?:\d[ -]*?){12,19}\b`)

// eligibilityBridge adapts BC-02 *eligibility.Service to BC-03 paymentapp.Eligibility.
type eligibilityBridge struct {
	svc *eligibility.Service
}

func (b eligibilityBridge) Decide(ctx context.Context, sc paymentapp.Scope, a paymentapp.Action, r paymentapp.PolicyRequest) (paymentapp.PolicyDecision, error) {
	if b.svc == nil {
		return paymentapp.PolicyDecision{}, errors.New("eligibility service unavailable")
	}
	tenant := db.Tenant{
		Environment:   sc.Environment,
		CellID:        sc.CellID,
		LegalEntityID: sc.LegalEntityID,
		TenantID:      sc.TenantID,
	}
	dec, err := b.svc.Evaluate(ctx, tenant, sc.MerchantID, eligibility.EvalInput{
		Environment: sc.Environment,
		Action:      string(a),
		Currency:    r.Currency,
		AmountMinor: r.Amount,
	})
	if err != nil {
		return paymentapp.PolicyDecision{}, err
	}
	return paymentapp.PolicyDecision{
		Allowed:       dec.Allowed,
		PolicyVersion: dec.PolicyVersion,
		ReasonCode:    dec.ReasonCode,
	}, nil
}

// vaultBridge adapts *vault.Client (D3 mTLS) to paymentapp.TokenVault + TokenConsumer.
// Vault-issued pmt_/pm_ references ALWAYS require remote Vault verification & consumption.
type vaultBridge struct {
	client *vault.Client
}

func (b vaultBridge) Verify(ctx context.Context, sc paymentapp.Scope, tokenRef string) error {
	return b.callVault(ctx, sc, tokenRef, "")
}

func (b vaultBridge) Consume(ctx context.Context, sc paymentapp.Scope, tokenRef, intentID string) error {
	return b.callVault(ctx, sc, tokenRef, intentID)
}

func (b vaultBridge) callVault(ctx context.Context, sc paymentapp.Scope, tokenRef, intentID string) error {
	if sc.Environment != "TEST" {
		return paymentapp.ErrTokenRejected
	}
	trimmed := strings.TrimSpace(tokenRef)
	if trimmed == "" || rawPANPattern.MatchString(trimmed) {
		return paymentapp.ErrTokenRejected
	}
	if strings.HasPrefix(trimmed, "pmt_") || strings.HasPrefix(trimmed, "pm_") {
		if b.client == nil {
			return paymentapp.ErrTokenRejected
		}
		vsc := vault.Scope{
			Environment:   sc.Environment,
			CellID:        sc.CellID,
			LegalEntityID: sc.LegalEntityID,
			TenantID:      sc.TenantID,
			MerchantID:    sc.MerchantID,
			ClientID:      sc.ClientID,
			PrincipalID:   sc.PrincipalID,
			CorrelationID: sc.CorrelationID,
		}
		var err error
		if intentID != "" {
			err = b.client.Consume(ctx, vsc, trimmed, intentID)
		} else {
			err = b.client.Verify(ctx, vsc, trimmed)
		}
		if err != nil {
			if errors.Is(err, vault.ErrTokenRejected) {
				return paymentapp.ErrTokenRejected
			}
			return err
		}
		return nil
	}
	if strings.HasPrefix(trimmed, "tok_") || strings.HasPrefix(trimmed, "MOCK_") {
		if trimmed == "tok_bad" {
			return paymentapp.ErrTokenRejected
		}
		return nil
	}
	return paymentapp.ErrTokenRejected
}

// vaultInstruments lets BC-04 ask the isolated vault what a token is and, for Apple Pay, receive the sealed
// paymentData for the processor. The vault decides whether this workload may receive it.
type vaultInstruments struct {
	client *vault.Client
}

func (v vaultInstruments) ResolveInstrument(ctx context.Context, tenant db.Tenant, merchantID, tokenRef, intentID string) (string, []byte, error) {
	ins, err := v.client.DescribeInstrument(ctx, vault.Scope{
		Environment:   tenant.Environment,
		CellID:        tenant.CellID,
		LegalEntityID: tenant.LegalEntityID,
		TenantID:      tenant.TenantID,
		MerchantID:    merchantID,
		ClientID:      "d2-execution",
		PrincipalID:   "bc04-connector",
	}, tokenRef, intentID)
	if err != nil {
		return "", nil, err
	}
	return ins.MethodType, ins.WalletPaymentData, nil
}

// ResolveSandboxBehavior reports a documented TEST card's simulated outcome (connector.SandboxBehaviorResolver).
func (v vaultInstruments) ResolveSandboxBehavior(ctx context.Context, tenant db.Tenant, merchantID, tokenRef, intentID string) (string, error) {
	if tenant.Environment != "TEST" {
		return "", nil
	}
	ins, err := v.client.DescribeInstrument(ctx, vault.Scope{
		Environment:   tenant.Environment,
		CellID:        tenant.CellID,
		LegalEntityID: tenant.LegalEntityID,
		TenantID:      tenant.TenantID,
		MerchantID:    merchantID,
		ClientID:      "d2-execution",
		PrincipalID:   "bc04-connector",
	}, tokenRef, intentID)
	if err != nil {
		return "", err
	}
	return ins.SandboxBehavior, nil
}

func main() {
	var pool *pgxpool.Pool
	var tc client.Client
	var dispatcher *connector.Dispatcher
	var paySvc *paymentapp.Service
	var mtlsSrv *stdhttp.Server

	bootstrap.Main(bootstrap.Service{
		Name:        "execution",
		DefaultAddr: ":8081",
		Dependencies: func(log *slog.Logger) []health.Dependency {
			return []health.Dependency{
				db.Dependency("ZP_DATABASE_URL", func(p *pgxpool.Pool) { pool = p }),
				workflow.Dependency("ZP_TEMPORAL_ADDR", "ZP_TEMPORAL_NAMESPACE", log, func(c client.Client) { tc = c }),
			}
		},
		Register: func(s *httpserver.Server, log *slog.Logger) error {
			envName := os.Getenv("ZP_ENVIRONMENT")
			if envName == "" {
				envName = "TEST"
			}
			verifier, tlsCfg, err := serviceauth.VerifierFromEnv(envName, "zoikopay-d2-execution")
			if err != nil {
				return fmt.Errorf("configure serviceauth: %w", err)
			}

			eligSvc := eligibility.New(pool)
			// Circular wiring via HandleEvent pointer after paySvc construction.
			dispatcher = connector.NewDispatcher(pool, eligSvc, func(ctx context.Context, envelope []byte) error {
				return paySvc.HandleEvent(ctx, envelope)
			}, log)

			webhookSecret := os.Getenv("ZP_MOCKPSP_WEBHOOK_SECRET")
			mockPSPURL := os.Getenv("ZP_MOCKPSP_URL")
			if mockPSPURL == "" {
				mockPSPURL = "http://127.0.0.1:8090"
			}
			if err := dispatcher.Register(connector.NewMockPSPAdapter(mockPSPURL, webhookSecret, nil)); err != nil {
				return err
			}
			if err := dispatcher.Register(connector.NewDirectBankSimulator(webhookSecret)); err != nil {
				return err
			}
			if err := dispatcher.Register(connector.NewDomesticRailSimulator(webhookSecret)); err != nil {
				return err
			}

			adyenCfg, err := connector.LoadAdyenTestConfigFromEnv(os.Getenv)
			if err != nil {
				return fmt.Errorf("configure adyen TEST connector: %w", err)
			}
			if adyenCfg != nil {
				if envName != "TEST" {
					return errors.New("the adyen connector is TEST-only")
				}
				adyen, err := connector.NewAdyenTestAdapter(*adyenCfg)
				if err != nil {
					return err
				}
				if err := dispatcher.Register(adyen); err != nil {
					return err
				}
				log.Info("adyen TEST connector registered for Apple Pay", "merchant_account", adyenCfg.MerchantAccount)
			}

			var vaultCli *vault.Client
			if vaultURL := strings.TrimSpace(os.Getenv("ZP_VAULT_URL")); vaultURL != "" {
				vSigner, vTLS, err := serviceauth.SignerAndTLSFromEnv(envName)
				if err != nil {
					return fmt.Errorf("configure vault client auth: %w", err)
				}
				if vSigner != nil {
					vHTTP := &stdhttp.Client{Timeout: 5 * time.Second}
					if vTLS != nil {
						vHTTP.Transport = &stdhttp.Transport{TLSClientConfig: vTLS}
					}
					vaultCli = &vault.Client{BaseURL: vaultURL, HTTP: vHTTP, Signer: vSigner}
				}
			}

			if vaultCli != nil {
				dispatcher.Instruments = vaultInstruments{client: vaultCli}
			}

			paySvc = &paymentapp.Service{
				Pool:        pool,
				Eligibility: eligibilityBridge{svc: eligSvc},
				Vault:       vaultBridge{client: vaultCli},
				Log:         log,
				Dispatch: func(ctx context.Context, tenant db.Tenant, merchantID, corrID string, ev outbox.Event) {
					dispatchOutboxEvent(ctx, dispatcher, tenant, merchantID, corrID, ev, log, merchantInitiated(paySvc))
				},
			}

			var auth paymenthttp.Authenticator
			if verifier != nil {
				auth = &paymenthttp.ServiceAuth{Verifier: verifier}
			}

			payHandler := &paymenthttp.Handler{Svc: paySvc, Auth: auth}
			eligHandler := &eligibilityhttp.Handler{Svc: eligSvc, Verifier: verifier}
			connHandler := &connectorhttp.Handler{Dispatcher: dispatcher, Verifier: verifier, DefaultEnv: envName}

			s.Mux().Handle("/v1/payment_intents", payHandler.Routes())
			s.Mux().Handle("/v1/payment_intents/", payHandler.Routes())
			s.Mux().Handle("/v1/refunds/", payHandler.Routes())
			s.Mux().Handle("/v1/operations/", payHandler.Routes())
			s.Mux().Handle("/v1/mandates", payHandler.Routes())
			s.Mux().Handle("/v1/mandates/", payHandler.Routes())
			eligHandler.Mount(s.Mux())
			connHandler.Mount(s.Mux())

			if tlsCfg != nil {
				mtlsAddr := os.Getenv("ZP_EXECUTION_MTLS_ADDR")
				if mtlsAddr == "" {
					mtlsAddr = ":8481"
				}
				mtlsSrv = &stdhttp.Server{
					Addr:              mtlsAddr,
					Handler:           trace.Middleware(log, s.Mux()),
					TLSConfig:         tlsCfg,
					ReadHeaderTimeout: 10 * time.Second,
				}
			}
			log.Info("execution API mounted", "environment", envName, "mtls_enabled", tlsCfg != nil, "mockpsp_url", mockPSPURL)
			return nil
		},
		Start: func(ctx context.Context, log *slog.Logger) error {
			if err := connector.SyncProfiles(ctx, dispatcher); err != nil {
				log.Warn("failed to sync acquirer profiles", "error", err)
			}
			errCh := make(chan error, 1)
			if mtlsSrv != nil {
				go func() {
					log.Info("execution mTLS 1.3 listener starting", "addr", mtlsSrv.Addr)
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

			recoveryErr := make(chan error, 1)
			go func() {
				recoveryErr <- paymentapp.RunRecoveryLoop(ctx, tc, paySvc, dispatcher, 15*time.Second, log)
			}()

			select {
			case <-ctx.Done():
				return nil
			case err := <-errCh:
				return err
			case err := <-recoveryErr:
				return err
			}
		},
	})
}

// merchantInitiated reports, from BC-03's read model, whether an intent is charged under a mandate (TEST only; used
// by simulator connectors). A failed read counts as customer-initiated.
func merchantInitiated(svc *paymentapp.Service) func(ctx context.Context, tenant db.Tenant, merchantID, intentID string) bool {
	return func(ctx context.Context, tenant db.Tenant, merchantID, intentID string) bool {
		if svc == nil || tenant.Environment != "TEST" {
			return false
		}
		v, err := svc.GetIntent(ctx, paymentapp.Scope{
			Environment: tenant.Environment, CellID: tenant.CellID, LegalEntityID: tenant.LegalEntityID,
			TenantID: tenant.TenantID, MerchantID: merchantID, ClientID: "d2-execution", PrincipalID: "bc04-dispatch",
		}, intentID)
		return err == nil && v.Initiator == "merchant"
	}
}

func dispatchOutboxEvent(ctx context.Context, dispatcher *connector.Dispatcher, tenant db.Tenant, merchantID, corrID string, ev outbox.Event, log *slog.Logger,
	isMerchantInitiated func(ctx context.Context, tenant db.Tenant, merchantID, intentID string) bool) {
	switch ev.Type {
	case paymentevents.TypeAttemptRequested:
		var req paymentevents.AttemptRequested
		if err := json.Unmarshal(ev.Data, &req); err != nil {
			log.Error("unmarshal attempt requested", "error", err)
			return
		}
		if _, err := dispatcher.DispatchAttempt(ctx, connector.DispatchInput{
			Tenant:                 tenant,
			MerchantID:             merchantID,
			PaymentIntentID:        req.PaymentIntentID,
			OperationID:            req.OperationID,
			OperationKind:          req.OperationKind,
			AttemptID:              req.AttemptID,
			ProviderInstructionKey: req.ProviderInstructionKey,
			AmountMinor:            int64(req.Amount),
			Currency:               req.Currency,
			CaptureMethod:          strings.ToUpper(req.CaptureMethod),
			PaymentMethodTokenRef:  req.PaymentMethodTokenRef,
			CorrelationID:          corrID,
			MerchantInitiated:      req.OperationKind == "CONFIRM" && isMerchantInitiated(ctx, tenant, merchantID, req.PaymentIntentID),
		}); err != nil {
			log.Warn("post-commit dispatch failed; recovery sweep will inquire", "operation_id", req.OperationID, "error", err)
		}
	case paymentevents.TypeRefundRequested:
		var req paymentevents.RefundRequested
		if err := json.Unmarshal(ev.Data, &req); err != nil {
			log.Error("unmarshal refund requested", "error", err)
			return
		}
		if _, err := dispatcher.DispatchAttempt(ctx, connector.DispatchInput{
			Tenant:                 tenant,
			MerchantID:             merchantID,
			PaymentIntentID:        req.PaymentIntentID,
			OperationID:            req.OperationID,
			OperationKind:          "REFUND",
			AttemptID:              req.ProviderInstructionKey,
			ProviderInstructionKey: req.ProviderInstructionKey,
			AmountMinor:            int64(req.Amount),
			Currency:               req.Currency,
			CaptureMethod:          "AUTOMATIC",
			CorrelationID:          corrID,
		}); err != nil {
			log.Warn("post-commit refund dispatch failed; recovery sweep will inquire", "refund_id", req.RefundID, "error", err)
		}
	}
}

// Keep tls import referenced cleanly if needed.
var _ *tls.Config
