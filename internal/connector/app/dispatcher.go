package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/connector/domain"
	"github.com/zoiko/zoikopay/internal/eligibility"
	"github.com/zoiko/zoikopay/internal/payment"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/money"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

// EventSink delivers normalized BC-04 CloudEvents (attempt.dispatched.v1 &
// provider.outcome.observed.v1) to BC-03's inbox/reducer.
type EventSink func(ctx context.Context, envelope []byte) error

// ConnectorHealth tracks per-connector availability and circuit state.
type ConnectorHealth struct {
	ConnectorID string `json:"connector_id"`
	RailType    string `json:"rail_type"`
	State       string `json:"state"` // closed | half_open | open
	Failures    int    `json:"failures"`
	// SupportedMethods lets callers see whether a real processor for a method (e.g. apple_pay) is registered.
	SupportedMethods []string `json:"supported_methods"`
}

// InstrumentResolver asks the vault what a token is and, for a wallet token consumed by intentID, for its sealed
// wallet payload (released only to the execution workload). Card numbers are never returned.
type InstrumentResolver interface {
	ResolveInstrument(ctx context.Context, tenant db.Tenant, merchantID, tokenRef, intentID string) (methodType string, walletPaymentData []byte, err error)
}

// SandboxBehaviorResolver is optionally implemented by an InstrumentResolver: in TEST it reports the documented
// test-card behavior of a vault token (decline, insufficient_funds, expired_card, three_ds_challenge), so simulator
// connectors decide the same outcome for saved cards (e.g. merchant-initiated renewals) as for one-off payments.
type SandboxBehaviorResolver interface {
	ResolveSandboxBehavior(ctx context.Context, tenant db.Tenant, merchantID, tokenRef, intentID string) (string, error)
}

// ReferenceBoundFollowUps marks adapters whose CAPTURE, VOID and REFUND must go to the connector that authorized
// the payment, against that connector's reference.
type ReferenceBoundFollowUps interface {
	ReferenceBoundFollowUps()
}

// Dispatcher orchestrates BC-02 route selection, circuit breaking, adapter execution,
// idempotent attempt persistence, inquiry recovery, and signed webhook verification.
type Dispatcher struct {
	Pool        db.Beginner // optional; nil in pure in-memory unit tests
	Eligibility *eligibility.Service
	Sink        EventSink
	Log         *slog.Logger
	Now         func() time.Time
	// Instruments resolves vault tokens (method type, sealed wallet payload). Optional; without it, wallet
	// tokens that need a real processor cannot be routed.
	Instruments InstrumentResolver

	mu       sync.RWMutex
	adapters map[string]domain.AcquirerAdapter
	byAcct   map[string]domain.AcquirerAdapter
	failures map[string]int
	openTill map[string]time.Time
}

// NewDispatcher creates an initialized BC-04 Dispatcher.
func NewDispatcher(pool db.Beginner, elig *eligibility.Service, sink EventSink, log *slog.Logger) *Dispatcher {
	return &Dispatcher{
		Pool:        pool,
		Eligibility: elig,
		Sink:        sink,
		Log:         log,
		Now:         time.Now,
		adapters:    make(map[string]domain.AcquirerAdapter),
		byAcct:      make(map[string]domain.AcquirerAdapter),
		failures:    make(map[string]int),
		openTill:    make(map[string]time.Time),
	}
}

// Register registers one AcquirerAdapter into the runtime SPI registry.
func (d *Dispatcher) Register(a domain.AcquirerAdapter) error {
	p := a.Profile()
	if p.LiveEnabled {
		return domain.ErrLiveBlocked
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.adapters[p.ConnectorID] = a
	d.byAcct[p.ProviderAccountID] = a
	return nil
}

// SyncProfiles upserts registered TEST acquirer profiles into connector.acquirer_profiles.
func (d *Dispatcher) SyncProfiles(ctx context.Context) error {
	if d.Pool == nil {
		return nil
	}
	d.mu.RLock()
	list := make([]domain.AcquirerProfile, 0, len(d.adapters))
	for _, a := range d.adapters {
		list = append(list, a.Profile())
	}
	d.mu.RUnlock()

	now := d.now()
	return db.InTx(ctx, d.Pool, func(tx pgx.Tx) error {
		for _, p := range list {
			if _, err := tx.Exec(ctx, `
				INSERT INTO connector.acquirer_profiles
				(connector_id, display_name, rail_type, environment, provider_account_id, supported_currencies, supported_methods, enabled, live_enabled, created_at_utc)
				VALUES ($1,$2,$3,$4,$5,$6,$7,true,false,$8)
				ON CONFLICT (connector_id) DO UPDATE SET
					display_name = EXCLUDED.display_name,
					rail_type = EXCLUDED.rail_type,
					provider_account_id = EXCLUDED.provider_account_id,
					supported_currencies = EXCLUDED.supported_currencies,
					supported_methods = EXCLUDED.supported_methods`,
				p.ConnectorID, p.DisplayName, string(p.RailType), p.Environment, p.ProviderAccountID, p.SupportedCurrencies, p.SupportedMethods, now,
			); err != nil {
				return fmt.Errorf("sync acquirer profile %s: %w", p.ConnectorID, err)
			}
		}
		return nil
	})
}

func (d *Dispatcher) now() time.Time {
	if d.Now != nil {
		return d.Now().UTC()
	}
	return time.Now().UTC()
}

func (d *Dispatcher) isOpen(connectorID string) bool {
	d.mu.RLock()
	until := d.openTill[connectorID]
	d.mu.RUnlock()
	return d.now().Before(until)
}

func (d *Dispatcher) recordSuccess(connectorID string) {
	d.mu.Lock()
	d.failures[connectorID] = 0
	delete(d.openTill, connectorID)
	d.mu.Unlock()
}

func (d *Dispatcher) recordFailure(connectorID string) {
	d.mu.Lock()
	d.failures[connectorID]++
	if d.failures[connectorID] >= 3 {
		d.openTill[connectorID] = d.now().Add(30 * time.Second)
	}
	d.mu.Unlock()
}

// Health returns current circuit-breaker posture for every registered connector.
func (d *Dispatcher) Health() []ConnectorHealth {
	d.mu.RLock()
	defer d.mu.RUnlock()
	now := d.now()
	out := make([]ConnectorHealth, 0, len(d.adapters))
	for id, a := range d.adapters {
		state := "closed"
		if until, ok := d.openTill[id]; ok && now.Before(until) {
			state = "open"
		}
		out = append(out, ConnectorHealth{
			ConnectorID: id,
			RailType:    string(a.Profile().RailType),
			State:       state,
			Failures:    d.failures[id],

			SupportedMethods: a.Profile().SupportedMethods,
		})
	}
	slices.SortFunc(out, func(a, b ConnectorHealth) int {
		if a.ConnectorID < b.ConnectorID {
			return -1
		}
		if a.ConnectorID > b.ConnectorID {
			return 1
		}
		return 0
	})
	return out
}

// DispatchInput describes one payment/refund operation to execute through BC-04.
type DispatchInput struct {
	Tenant                 db.Tenant
	MerchantID             string
	OperationID            string
	OperationKind          string // CONFIRM | CAPTURE | VOID | REFUND
	PaymentIntentID        string
	AttemptID              string
	ProviderInstructionKey string
	TargetProviderRef      string
	AmountMinor            int64
	Currency               string
	CaptureMethod          string
	PaymentMethodTokenRef  string
	PreferredConnectorID   string
	CorrelationID          string
	// MerchantInitiated marks a charge under a mandate (no customer present). Only simulators read it (TEST).
	MerchantInitiated bool
}

// DispatchAttempt routes via BC-02, dispatches through the selected adapter (or healthy fallback
// before committing dispatch on transport failure), persists connector.provider_attempts,
// and emits payment.attempt.dispatched.v1 + provider.outcome.observed.v1 to EventSink.
func (d *Dispatcher) DispatchAttempt(ctx context.Context, in DispatchInput) (domain.NormalizedResult, error) {
	if in.Tenant.Environment != "TEST" {
		return domain.NormalizedResult{}, domain.ErrLiveBlocked
	}
	if err := domain.AssertNoRawPAN(in.PaymentMethodTokenRef); err != nil {
		return domain.NormalizedResult{}, err
	}

	req := domain.AttemptRequest{
		OperationID:            in.OperationID,
		OperationKind:          in.OperationKind,
		ProviderInstructionKey: in.ProviderInstructionKey,
		TargetProviderRef:      in.TargetProviderRef,
		AmountMinor:            in.AmountMinor,
		Currency:               in.Currency,
		CaptureMethod:          in.CaptureMethod,
		PaymentMethodTokenRef:  in.PaymentMethodTokenRef,
		Environment:            in.Tenant.Environment,
		PaymentIntentID:        in.PaymentIntentID,
		TenantID:               in.Tenant.TenantID,
		CellID:                 in.Tenant.CellID,
		LegalEntityID:          in.Tenant.LegalEntityID,
		MerchantID:             in.MerchantID,
		MerchantInitiated:      in.MerchantInitiated,
	}
	if in.OperationKind == "CONFIRM" && d.Instruments != nil && isVaultRef(in.PaymentMethodTokenRef) {
		method, payload, err := d.Instruments.ResolveInstrument(ctx, in.Tenant, in.MerchantID, in.PaymentMethodTokenRef, in.PaymentIntentID)
		if err != nil {
			// Nothing was sent; the recovery sweep retries the dispatch.
			return domain.NormalizedResult{}, fmt.Errorf("%w: %w", domain.ErrPayloadUnavailable, err)
		}
		req.MethodType, req.WalletPaymentData = method, payload
		if sb, ok := d.Instruments.(SandboxBehaviorResolver); ok && in.Tenant.Environment == "TEST" && method == "card" {
			// Best effort: without it the simulator falls back to the token text.
			if behavior, err := sb.ResolveSandboxBehavior(ctx, in.Tenant, in.MerchantID, in.PaymentMethodTokenRef, in.PaymentIntentID); err == nil {
				req.SandboxBehavior = behavior
			}
		}
	}
	if in.OperationKind != "CONFIRM" && in.PreferredConnectorID == "" {
		if err := d.bindFollowUp(ctx, &in, &req); err != nil {
			return domain.NormalizedResult{}, err
		}
	}

	routes, err := d.selectRoutes(ctx, in)
	if err != nil {
		return domain.NormalizedResult{}, err
	}
	if req.MethodType != "" {
		filtered := d.supporting(routes, req.MethodType)
		if len(filtered) == 0 && in.PreferredConnectorID == "" {
			// The merchant's routes name no connector for this method (e.g. only simulators): use the
			// registered connectors that declare it, in a stable order.
			filtered = d.supporting(d.allRoutes(), req.MethodType)
		}
		routes = filtered
		if len(routes) == 0 && req.MethodType == domain.MethodApplePay {
			// No real processor for Apple Pay: refuse with proof that nothing was sent (never simulate it).
			res := domain.NormalizedResult{
				ConnectorID:       "none",
				ProviderAccountID: "none",
				Outcome:           domain.OutcomeNoEffectProven,
				RawStatus:         "no_route_for_method",
				EvidenceDigest:    domain.DigestEvidence(in.OperationID, in.ProviderInstructionKey, "no_route", req.MethodType),
				ObservedAt:        d.now(),
			}
			if err := d.emitDispatchedAndObserved(ctx, in.Tenant, in.CorrelationID, in.OperationID, in.AttemptID, in.ProviderInstructionKey, res, "SYNC_RESPONSE"); err != nil {
				return res, err
			}
			return res, domain.ErrNoRouteForMethod
		}
	}

	var chosen domain.AcquirerAdapter
	var res domain.NormalizedResult
	var lastErr error
	for _, cid := range routes {
		if d.isOpen(cid) {
			continue
		}
		d.mu.RLock()
		ad := d.adapters[cid]
		d.mu.RUnlock()
		if ad == nil {
			continue
		}
		if d.Pool != nil {
			// Record the attempt before the provider call, so a webhook that arrives first (or after a crash)
			// still finds its operation.
			pending := domain.NormalizedResult{ConnectorID: cid, ProviderAccountID: ad.Profile().ProviderAccountID}
			if err := d.persistAttemptStatus(ctx, in, pending, "DISPATCHING"); err != nil {
				return domain.NormalizedResult{}, err
			}
		}
		var callErr error
		switch in.OperationKind {
		case "CONFIRM":
			res, callErr = ad.Authorize(ctx, req)
		case "CAPTURE":
			res, callErr = ad.Capture(ctx, req)
		case "VOID":
			res, callErr = ad.Void(ctx, req)
		case "REFUND":
			res, callErr = ad.Refund(ctx, req)
		default:
			return domain.NormalizedResult{}, fmt.Errorf("unsupported operation kind %q", in.OperationKind)
		}
		if callErr != nil {
			d.recordFailure(cid)
			lastErr = callErr
			continue
		}
		d.recordSuccess(cid)
		chosen = ad
		break
	}
	req.WalletPaymentData = nil
	if chosen == nil {
		if lastErr != nil {
			return domain.NormalizedResult{}, fmt.Errorf("%w: %w", domain.ErrUnknownConnector, lastErr)
		}
		return domain.NormalizedResult{}, domain.ErrUnknownConnector
	}

	if d.Pool != nil {
		if err := d.persistAttempt(ctx, in, res); err != nil {
			return domain.NormalizedResult{}, err
		}
	}
	if err := d.emitDispatchedAndObserved(ctx, in.Tenant, in.CorrelationID, in.OperationID, in.AttemptID, in.ProviderInstructionKey, res, "SYNC_RESPONSE"); err != nil {
		return res, err
	}
	return res, nil
}

// InquireOperation queries the original connector under provider_instruction_key and
// delivers normalized outcome to BC-03 with source_channel=INQUIRY.
func (d *Dispatcher) InquireOperation(ctx context.Context, tenant db.Tenant, operationID, providerInstructionKey, providerAccountID string) error {
	d.mu.RLock()
	ad := d.byAcct[providerAccountID]
	if ad == nil {
		for _, cand := range d.adapters {
			ad = cand
			break
		}
	}
	d.mu.RUnlock()
	if ad == nil {
		return domain.ErrUnknownConnector
	}
	opKind := "CONFIRM"
	res, err := ad.Inquire(ctx, domain.InquiryRequest{
		OperationID:            operationID,
		OperationKind:          opKind,
		ProviderInstructionKey: providerInstructionKey,
		Environment:            tenant.Environment,
	})
	if err != nil {
		return err
	}
	if res.Outcome == domain.OutcomeUnknown || res.Outcome == domain.OutcomePending {
		return nil
	}
	return d.emitObserved(ctx, tenant, "inq:"+operationID, operationID, res, "INQUIRY")
}

// HandleWebhook verifies the signature for connectorID, deduplicates in Postgres,
// and forwards the normalized observation to BC-03.
func (d *Dispatcher) HandleWebhook(ctx context.Context, tenant db.Tenant, connectorID string, headers http.Header, rawBody []byte) (domain.WebhookObservation, error) {
	d.mu.RLock()
	ad := d.adapters[connectorID]
	d.mu.RUnlock()
	if ad == nil {
		return domain.WebhookObservation{}, domain.ErrUnknownConnector
	}
	obs, err := ad.VerifyWebhook(headers, rawBody)
	if err != nil {
		return domain.WebhookObservation{}, err
	}
	if b, ok := ad.(domain.WebhookScopeBinder); ok {
		// The provider sends no Zoiko identifiers: the tenant comes from the connector's binding, never headers.
		sc := b.WebhookScope()
		tenant = db.Tenant{Environment: sc.Environment, CellID: sc.CellID, LegalEntityID: sc.LegalEntityID, TenantID: sc.TenantID}
	}
	if obs.OperationID == "" {
		if d.Pool == nil || obs.ProviderInstructionKey == "" {
			return domain.WebhookObservation{}, fmt.Errorf("%w: webhook names no known operation", domain.ErrUnknownConnector)
		}
		// Find the operation and record the provider's verdict; an unknown instruction is not acknowledged,
		// so the provider retries.
		if err := db.InTenantTx(ctx, d.Pool, tenant, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `
				UPDATE connector.provider_attempts
				SET provider_reference = COALESCE(NULLIF($2, ''), provider_reference),
				    normalized_outcome = $3, raw_status = $4, updated_at_utc = $5
				WHERE provider_instruction_key = $1::uuid AND connector_id = $6
				RETURNING operation_id`,
				obs.ProviderInstructionKey, obs.ProviderReference, obs.Outcome, obs.RawStatus, d.now(), connectorID,
			).Scan(&obs.OperationID)
		}); err != nil {
			return domain.WebhookObservation{}, fmt.Errorf("%w: webhook instruction not found", domain.ErrUnknownConnector)
		}
	}
	if d.Pool != nil {
		inserted := false
		if err := db.InTx(ctx, d.Pool, func(tx pgx.Tx) error {
			tag, err := tx.Exec(ctx, `
				INSERT INTO connector.provider_webhook_events
				(webhook_event_id, connector_id, provider_event_id, provider_instruction_key, signature_verified, payload_sha256, normalized_outcome, received_at_utc)
				VALUES ($1,$2,$3,NULLIF($4,'')::uuid,true,$5,$6,$7)
				ON CONFLICT (connector_id, provider_event_id) DO NOTHING`,
				ids.NewInternal(), connectorID, obs.ProviderEventID, obs.ProviderInstructionKey, obs.PayloadSHA256, obs.Outcome, d.now(),
			)
			if err != nil {
				return err
			}
			inserted = tag.RowsAffected() == 1
			return nil
		}); err != nil {
			return domain.WebhookObservation{}, fmt.Errorf("record connector webhook: %w", err)
		}
		if !inserted {
			return obs, nil
		}
	}
	res := domain.NormalizedResult{
		ConnectorID:       connectorID,
		ProviderAccountID: obs.ProviderAccountID,
		ProviderReference: obs.ProviderReference,
		Outcome:           obs.Outcome,
		RawStatus:         obs.RawStatus,
		AmountMinor:       obs.AmountMinor,
		Currency:          obs.Currency,
		RetryEligible:     obs.RetryEligible,
		EvidenceDigest:    obs.PayloadSHA256,
		ObservedAt:        obs.ObservedAt,
	}
	if err := d.emitObserved(ctx, tenant, "wh:"+obs.ProviderEventID, obs.OperationID, res, "WEBHOOK"); err != nil {
		return obs, err
	}
	return obs, nil
}

func (d *Dispatcher) selectRoutes(ctx context.Context, in DispatchInput) ([]string, error) {
	if in.PreferredConnectorID != "" {
		return []string{in.PreferredConnectorID}, nil
	}
	if d.Eligibility != nil && in.MerchantID != "" {
		dec, err := d.Eligibility.Evaluate(ctx, in.Tenant, in.MerchantID, eligibility.EvalInput{
			Environment: in.Tenant.Environment,
			Action:      "payment_intent." + in.OperationKind,
			Currency:    in.Currency,
			AmountMinor: in.AmountMinor,
		})
		if err == nil && dec.Allowed && len(dec.Routes) > 0 {
			routes := make([]string, 0, len(dec.Routes))
			for _, r := range dec.Routes {
				routes = append(routes, r.ConnectorID)
			}
			return routes, nil
		}
	}
	d.mu.RLock()
	defer d.mu.RUnlock()
	var routes []string
	for id := range d.adapters {
		routes = append(routes, id)
	}
	slices.Sort(routes)
	return routes, nil
}

func (d *Dispatcher) persistAttempt(ctx context.Context, in DispatchInput, res domain.NormalizedResult) error {
	return d.persistAttemptStatus(ctx, in, res, "DISPATCHED")
}

func (d *Dispatcher) persistAttemptStatus(ctx context.Context, in DispatchInput, res domain.NormalizedResult, status string) error {
	now := d.now()
	return db.InTenantTx(ctx, d.Pool, in.Tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO connector.provider_attempts
			(attempt_id, tenant_id, merchant_id, environment, operation_id, operation_kind, provider_instruction_key,
			 connector_id, provider_account_id, provider_reference, amount_minor, currency, normalized_outcome,
			 attempt_status, raw_status, idempotency_digest, created_at_utc, updated_at_utc, payment_intent_id)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULLIF($10,''),$11,$12,NULLIF($13,''),$14,NULLIF($15,''),$16,$17,$17,NULLIF($18,''))
			ON CONFLICT (provider_instruction_key) DO UPDATE SET
				connector_id = EXCLUDED.connector_id,
				provider_account_id = EXCLUDED.provider_account_id,
				provider_reference = COALESCE(EXCLUDED.provider_reference, connector.provider_attempts.provider_reference),
				normalized_outcome = COALESCE(EXCLUDED.normalized_outcome, connector.provider_attempts.normalized_outcome),
				attempt_status = EXCLUDED.attempt_status,
				raw_status = COALESCE(EXCLUDED.raw_status, connector.provider_attempts.raw_status),
				updated_at_utc = EXCLUDED.updated_at_utc`,
			in.AttemptID, in.Tenant.TenantID, in.MerchantID, in.Tenant.Environment, in.OperationID, in.OperationKind,
			in.ProviderInstructionKey, res.ConnectorID, res.ProviderAccountID, res.ProviderReference, in.AmountMinor,
			in.Currency, res.Outcome, status, res.RawStatus,
			domain.DigestEvidence(in.OperationID, in.ProviderInstructionKey, in.Currency), now, in.PaymentIntentID,
		)
		return err
	})
}

func isVaultRef(tokenRef string) bool {
	t := strings.TrimSpace(tokenRef)
	return strings.HasPrefix(t, "pmt_") || strings.HasPrefix(t, "pm_")
}

func (d *Dispatcher) allRoutes() []string {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := make([]string, 0, len(d.adapters))
	for id := range d.adapters {
		out = append(out, id)
	}
	slices.Sort(out)
	return out
}

// supporting keeps the routes whose connector declares the payment method.
func (d *Dispatcher) supporting(routes []string, method string) []string {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := routes[:0:0]
	for _, cid := range routes {
		if a := d.adapters[cid]; a != nil && slices.Contains(a.Profile().SupportedMethods, method) {
			out = append(out, cid)
		}
	}
	return out
}

// bindFollowUp sends a CAPTURE, VOID or REFUND to the connector that authorized the payment, with that
// connector's reference, when the connector requires it. Unbound simulators keep their existing routing.
func (d *Dispatcher) bindFollowUp(ctx context.Context, in *DispatchInput, req *domain.AttemptRequest) error {
	if d.Pool == nil || in.PaymentIntentID == "" {
		return nil
	}
	var connectorID, ref string
	err := db.InTenantTx(ctx, d.Pool, in.Tenant, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT connector_id, COALESCE(provider_reference, '')
			FROM connector.provider_attempts
			WHERE payment_intent_id = $1 AND operation_kind = 'CONFIRM'
			  AND normalized_outcome IN ('PROVIDER_AUTHORIZED', 'PROVIDER_EXECUTION_SUCCESS')
			ORDER BY created_at_utc DESC LIMIT 1`, in.PaymentIntentID).Scan(&connectorID, &ref)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("find authorizing attempt: %w", err)
	}
	d.mu.RLock()
	ad := d.adapters[connectorID]
	d.mu.RUnlock()
	if _, bound := ad.(ReferenceBoundFollowUps); !bound {
		return nil
	}
	if ref == "" {
		return fmt.Errorf("%w: the authorization's provider reference is not known yet", domain.ErrUnknownConnector)
	}
	in.PreferredConnectorID = connectorID
	if in.TargetProviderRef == "" {
		in.TargetProviderRef = ref
		req.TargetProviderRef = ref
	}
	return nil
}

// WebhookAck returns the reply body a connector's provider expects, if any.
func (d *Dispatcher) WebhookAck(connectorID string) []byte {
	d.mu.RLock()
	ad := d.adapters[connectorID]
	d.mu.RUnlock()
	if a, ok := ad.(domain.WebhookAcknowledger); ok {
		return a.WebhookAck()
	}
	return nil
}

func (d *Dispatcher) emitDispatchedAndObserved(ctx context.Context, tenant db.Tenant, corrID, opID, attemptID, instrKey string, res domain.NormalizedResult, channel string) error {
	if d.Sink == nil {
		return nil
	}
	if corrID == "" {
		corrID = "cor_bc04"
	}
	now := d.now()
	dispPayload, err := json.Marshal(payment.AttemptDispatched{
		OperationID:            opID,
		AttemptID:              attemptID,
		ProviderInstructionKey: instrKey,
		ProviderAccountID:      res.ProviderAccountID,
		DispatchedAt:           now,
		Environment:            tenant.Environment,
	})
	if err != nil {
		return err
	}
	dispEnv, err := json.Marshal(outbox.Event{
		SpecVersion:      "1.0",
		ID:               ids.Generator{}.NewEventID(),
		Source:           "/zoikopay/" + tenant.CellID + "/bc04",
		Type:             payment.TypeAttemptDispatched,
		Subject:          "operation/" + opID,
		Time:             now,
		DataContentType:  "application/json",
		DataSchema:       payment.SchemaURI(payment.TypeAttemptDispatched),
		TenantID:         tenant.TenantID,
		CellID:           tenant.CellID,
		LegalEntityID:    tenant.LegalEntityID,
		AggregateID:      opID,
		AggregateVersion: 1,
		CorrelationID:    corrID,
		Classification:   outbox.RestrictedFinancial,
		RecordedAt:       now,
		Data:             dispPayload,
	})
	if err != nil {
		return err
	}
	if err := d.Sink(ctx, dispEnv); err != nil {
		return fmt.Errorf("deliver attempt.dispatched: %w", err)
	}
	return d.emitObserved(ctx, tenant, corrID, opID, res, channel)
}

func (d *Dispatcher) emitObserved(ctx context.Context, tenant db.Tenant, corrID, opID string, res domain.NormalizedResult, channel string) error {
	if d.Sink == nil {
		return nil
	}
	now := d.now()
	var amt *money.Minor
	if res.AmountMinor > 0 {
		m := money.Minor(res.AmountMinor)
		amt = &m
	}
	obsPayload, err := json.Marshal(payment.OutcomeObserved{
		ObservationID:     ids.NewInternal(),
		OperationID:       opID,
		Outcome:           res.Outcome,
		SourceChannel:     channel,
		ProviderAccountID: res.ProviderAccountID,
		ProviderReference: res.ProviderReference,
		Amount:            amt,
		Currency:          res.Currency,
		RetryEligible:     res.RetryEligible,
		ActionRef:         res.ActionRef,
		ActionExpiresAt:   res.ActionExpiresAt,
		ObservedAt:        res.ObservedAt,
		EvidenceDigest:    res.EvidenceDigest,
		Environment:       tenant.Environment,
	})
	if err != nil {
		return err
	}
	obsEnv, err := json.Marshal(outbox.Event{
		SpecVersion:      "1.0",
		ID:               ids.Generator{}.NewEventID(),
		Source:           "/zoikopay/" + tenant.CellID + "/bc04",
		Type:             payment.TypeOutcomeObserved,
		Subject:          "operation/" + opID,
		Time:             now,
		DataContentType:  "application/json",
		DataSchema:       payment.SchemaURI(payment.TypeOutcomeObserved),
		TenantID:         tenant.TenantID,
		CellID:           tenant.CellID,
		LegalEntityID:    tenant.LegalEntityID,
		AggregateID:      opID,
		AggregateVersion: 2,
		CorrelationID:    corrID,
		Classification:   outbox.RestrictedFinancial,
		RecordedAt:       now,
		Data:             obsPayload,
	})
	if err != nil {
		return err
	}
	if err := d.Sink(ctx, obsEnv); err != nil {
		return fmt.Errorf("deliver provider.outcome.observed: %w", err)
	}
	return nil
}
