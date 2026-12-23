/**
 * Go Execution Engine Bridge (D1 BFF -> D2 cmd/execution over D1ToD2ServiceAuth).
 *
 * Uses TLS 1.3 mutual TLS (client certificate + CA trust bundle) and short-lived
 * EdDSA (Ed25519) signed workload assertions (`X-Zoiko-Service-Assertion`) to
 * execute sandbox payments, refunds, cancellations, and terminal policy calls on
 * the Go payment engine (`cmd/execution` -> `BC-02`/`BC-03`/`BC-04` -> `cmd/mockpsp`).
 */
import { createPrivateKey, randomUUID, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { AppError } from '../types/errors.js';
import {
  assertNoRealCardData,
  type PaymentProcessorAdapter,
  type ProcessPaymentRequest,
  type ProcessPaymentResponse,
  type ProcessRefundRequest,
  type ProcessRefundResponse,
} from './processor.js';
import type { MerchantTerminalConfig, MockPaymentScenario, SandboxPaymentMethod } from './types.js';
import {
  deterministicUuid,
  type ApplePayAuthorizeResult,
  type ApplePayExecution,
  type ExecutionIntentSnapshot,
  type ExecutionRefundSnapshot,
  type ExecutionScope,
} from './applepay/execution.js';

export interface GoEngineConfig {
  executionUrl: string;
  environment?: 'TEST' | 'LIVE';
  issuer?: string;
  subject?: string;
  keyId?: string;
  audience?: string;
  cellId?: string;
  legalEntityId?: string;
  privateKeyPem: string;
  tlsCaPem?: string;
  tlsClientCertPem?: string;
  tlsClientKeyPem?: string;
  timeoutMs?: number;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function tokenForScenario(method: SandboxPaymentMethod, scenario: MockPaymentScenario, paymentId: string): string {
  const m = method.toLowerCase();
  switch (scenario) {
    case 'FAILED':
    case 'INSUFFICIENT_FUNDS':
    case 'EXPIRED_CARD':
      return `tok_${m}_declined_final_${paymentId.slice(-8)}`;
    case 'PENDING':
      return `tok_${m}_pending_${paymentId.slice(-8)}`;
    case 'TIMED_OUT':
      return `tok_${m}_timeout_${paymentId.slice(-8)}`;
    case 'CANCELED':
      return `tok_${m}_canceled_${paymentId.slice(-8)}`;
    case 'SUCCEEDED':
    default:
      return `tok_${m}_ok_${paymentId.slice(-8)}`;
  }
}

/**
 * The Go execution engine could not be reached at all (connection refused, no such host): the request never left this
 * process, so nothing can have been authorized or charged and the buyer may safely try again.
 */
export class EngineNotReachedError extends AppError {
  readonly notReached = true as const;
  constructor(detail: string) {
    super(503, 'INTERNAL', 'Go execution engine unavailable', detail);
  }
}

const NOT_REACHED_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

/** Scenarios that the mock PSP decides from the token text; a vault token always succeeds there. */
const TOKEN_DRIVEN_SCENARIOS: ReadonlySet<MockPaymentScenario> = new Set(['FAILED', 'INSUFFICIENT_FUNDS', 'EXPIRED_CARD', 'PENDING', 'TIMED_OUT']);

/** BC-03 recurring mandates (TEST only): the BFF keeps its view; the engine enforces cap, currency, method and revocation. */
export interface MandateEngine {
  createMandate(scope: { tenantId: string; merchantId: string }, req: {
    paymentMethodId: string; customerReference: string; currency: string; maxAmountMinor: number;
    interval: 'month' | 'year'; description: string; consentText: string; consentedAt: string;
  }, idempotencyKey: string): Promise<{ id: string; status: 'active' | 'revoked' }>;
  revokeMandate(scope: { tenantId: string; merchantId: string }, engineMandateId: string, idempotencyKey: string): Promise<{ id: string; status: 'active' | 'revoked' }>;
  /** Intent with mandate_id, then confirm. Keys are derived from idempotencyKey, so a replay never charges twice. */
  chargeUnderMandate(scope: { tenantId: string; merchantId: string }, req: {
    engineMandateId: string; paymentMethodId: string; amountMinor: number; currency: string; orderId: string;
  }, idempotencyKey: string): Promise<{ intentId: string; status: 'SUCCEEDED' | 'FAILED' | 'PENDING' | 'TIMED_OUT' }>;
}

interface MandateWire { id: string; status: 'active' | 'revoked' }

export class GoExecutionClient implements PaymentProcessorAdapter, MandateEngine {
  readonly id = 'ZOIKO_GO_EXECUTION_ENGINE';
  readonly environment = 'sandbox' as const;

  private readonly url: URL;
  private readonly signingKey: KeyObject;
  private readonly issuer: string;
  private readonly subject: string;
  private readonly keyId: string;
  private readonly audience: string;
  private readonly envName: 'TEST' | 'LIVE';
  private readonly defaultCellId: string;
  private readonly defaultLegalEntityId: string;
  private readonly timeoutMs: number;
  private readonly tlsCa?: string;
  private readonly tlsCert?: string;
  private readonly tlsKey?: string;

  constructor(cfg: GoEngineConfig) {
    this.url = new URL(cfg.executionUrl.replace(/\/+$/, ''));
    if (cfg.environment === 'LIVE') {
      throw new AppError(403, 'ENVIRONMENT_NOT_PERMITTED', 'GoExecutionClient is restricted to TEST sandbox environments.');
    }
    this.envName = 'TEST';
    this.signingKey = createPrivateKey(cfg.privateKeyPem);
    this.issuer = cfg.issuer ?? 'https://workload.zoikopay.test';
    this.subject = cfg.subject ?? 'spiffe://zoikopay.test/workload/d1-gateway';
    this.keyId = cfg.keyId ?? 'd1-eddsa-1';
    this.audience = cfg.audience ?? 'zoikopay-d2-execution';
    this.defaultCellId = cfg.cellId ?? 'cell_uk_01';
    this.defaultLegalEntityId = cfg.legalEntityId ?? 'le_uk';
    this.timeoutMs = cfg.timeoutMs ?? 8000;
    this.tlsCa = cfg.tlsCaPem;
    this.tlsCert = cfg.tlsClientCertPem;
    this.tlsKey = cfg.tlsClientKeyPem;
  }

  private signAssertion(scope: {
    tenantId: string;
    merchantId: string;
    cellId?: string;
    legalEntityId?: string;
    principalId?: string;
    requestId: string;
  }): string {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'EdDSA', typ: 'JWT', kid: this.keyId };
    const payload = {
      iss: this.issuer,
      sub: this.subject,
      aud: this.audience,
      env: this.envName,
      tenant_id: scope.tenantId,
      merchant_id: scope.merchantId,
      cell_id: scope.cellId ?? this.defaultCellId,
      legal_entity_id: scope.legalEntityId ?? this.defaultLegalEntityId,
      principal_id: scope.principalId ?? 'bff_sandbox_checkout',
      client_id: 'zoiko-console-bff',
      grant_version: 'sbx_v1',
      request_id: scope.requestId,
      correlation_id: scope.requestId,
      jti: randomUUID(),
      iat: now,
      exp: now + 30,
    };
    const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
    const sig = sign(null, Buffer.from(signingInput, 'utf8'), this.signingKey);
    return `${signingInput}.${base64url(sig)}`;
  }

  /** Signed mTLS call to cmd/execution. Rejects with AppError: 4xx as sent by the engine, 502/503 when it fails or is unreachable. */
  request<T>(
    method: 'GET' | 'POST' | 'PUT',
    reqPath: string,
    scope: { tenantId: string; merchantId: string; cellId?: string; legalEntityId?: string; principalId?: string },
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<{ status: number; data: T }> {
    const requestId = `req_bff_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const assertion = this.signAssertion({ ...scope, requestId });
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Zoiko-Service-Assertion': assertion,
      'X-Request-Id': requestId,
    };
    if (serialized !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(serialized));
    }
    if (idempotencyKey) {
      headers['Idempotency-Key'] = idempotencyKey.startsWith('"') ? idempotencyKey : `"${idempotencyKey}"`;
    }

    const fullPath = `${this.url.pathname.replace(/\/$/, '')}${reqPath}`;
    return new Promise((resolve, reject) => {
      const mod = this.url.protocol === 'https:' ? https : http;
      const req = mod.request(
        {
          hostname: this.url.hostname,
          port: this.url.port || (this.url.protocol === 'https:' ? 443 : 80),
          path: fullPath,
          method,
          headers,
          timeout: this.timeoutMs,
          ...(this.url.protocol === 'https:'
            ? {
                ca: this.tlsCa,
                cert: this.tlsCert,
                key: this.tlsKey,
                minVersion: 'TLSv1.3',
                rejectUnauthorized: Boolean(this.tlsCa),
              }
            : {}),
        },
        res => {
          const chunks: Buffer[] = [];
          res.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let parsed: unknown;
            try {
              parsed = raw ? JSON.parse(raw) : {};
            } catch {
              parsed = { raw };
            }
            const status = res.statusCode ?? 500;
            if (status >= 400) {
              const errBody = parsed as { title?: string; detail?: string; code?: string };
              reject(new AppError(
                status >= 500 ? 502 : status,
                status === 409 ? 'INVALID_STATE' : 'VALIDATION_FAILED',
                errBody.title ?? 'Go payment engine rejected request',
                errBody.detail ?? raw,
              ));
              return;
            }
            resolve({ status, data: parsed as T });
          });
        },
      );
      req.on('error', err => {
        const code = (err as NodeJS.ErrnoException).code ?? '';
        reject(NOT_REACHED_CODES.has(code)
          ? new EngineNotReachedError(err.message)
          : new AppError(503, 'INTERNAL', 'Go execution engine unavailable', err.message));
      });
      req.on('timeout', () => {
        req.destroy(new Error('timeout'));
      });
      if (serialized !== undefined) {
        req.write(serialized);
      }
      req.end();
    });
  }

  async authorizeAndCapture(req: ProcessPaymentRequest): Promise<ProcessPaymentResponse> {
    assertNoRealCardData(req.tokenSummary);
    const tenantId = req.tenantId ?? 'ten_sandbox_default';
    const scope = {
      tenantId,
      merchantId: req.merchantId,
      ...(req.legalEntityId ? { legalEntityId: req.legalEntityId } : {}),
      principalId: `checkout:${req.sessionId}`,
    };

    // A vault token always succeeds at the mock PSP, so a decline, pending or timeout scenario (outcome selector or a
    // documented decline test card) is sent as the mock PSP's scenario token instead; the vault token is not used.
    const isVaultToken = req.tokenSummary.startsWith('pmt_') || req.tokenSummary.startsWith('pm_');
    const tokenRef = isVaultToken && !TOKEN_DRIVEN_SCENARIOS.has(req.scenario)
      ? req.tokenSummary
      : tokenForScenario(req.method, req.scenario, req.paymentId);
    const captureMethod = req.manualCapture ? 'manual' : 'automatic';
    if (req.scenario === 'CANCELED') {
      const created = await this.request<{ id: string }>(
        'POST',
        '/v1/payment_intents',
        scope,
        {
          amount_minor: String(req.amountMinor),
          currency: req.currency,
          capture_method: 'automatic',
          payment_method_token: tokenRef,
          merchant_reference: req.orderId,
        },
        randomUUID(),
      );
      await this.request(
        'POST',
        `/v1/payment_intents/${created.data.id}/cancel`,
        scope,
        {},
        randomUUID(),
      );
      return {
        status: 'CANCELED',
        processorReference: created.data.id,
        failureCode: 'customer_canceled',
        failureReason: 'Payment canceled via Go execution engine.',
        reconciliation: {
          reference: `rec_${created.data.id}`,
          status: 'NOT_APPLICABLE',
          processorAdapter: this.id,
          expectedAmountMinor: req.amountMinor,
          settledAmountMinor: 0,
          currency: req.currency,
          recordedAt: req.nowIso,
        },
        simulated: true,
      };
    }

    // 1. Create intent in Go BC-03.
    const created = await this.request<{ id: string }>(
      'POST',
      '/v1/payment_intents',
      scope,
      {
        amount_minor: String(req.amountMinor),
        currency: req.currency,
        capture_method: captureMethod,
        payment_method_token: tokenRef,
        merchant_reference: req.orderId,
      },
      randomUUID(),
    );

    // 2. Confirm intent -> BC-04 dispatches to MockPSP / local simulator. If the engine cannot be reached here the
    // confirm never left this process (EngineNotReachedError propagates): the intent stays unconfirmed, nothing charged.
    await this.request(
      'POST',
      `/v1/payment_intents/${created.data.id}/confirm`,
      scope,
      {},
      randomUUID(),
    );

    // 3. Read resolved payment intent snapshot from BC-03. The confirm was sent, so from here a lost engine means the
    // outcome is unknown, never "not reached".
    let snap: { data: { id: string; status: string; operation_resolution: string | null } };
    try {
      snap = await this.request('GET', `/v1/payment_intents/${created.data.id}`, scope);
    } catch (err) {
      if (err instanceof EngineNotReachedError) throw new AppError(503, 'INTERNAL', 'Go execution engine unavailable', err.detail);
      throw err;
    }

    const status = snap.data.status.toLowerCase();
    if (status === 'requires_capture' && req.manualCapture) {
      return {
        status: 'AUTHORIZED',
        processorReference: snap.data.id,
        reconciliation: {
          reference: `rec_${snap.data.id}`,
          status: 'PENDING_SETTLEMENT',
          processorAdapter: this.id,
          expectedAmountMinor: req.amountMinor,
          settledAmountMinor: 0,
          currency: req.currency,
          recordedAt: req.nowIso,
        },
        simulated: true,
      };
    }
    if (status === 'succeeded') {
      return {
        status: 'SUCCEEDED',
        processorReference: snap.data.id,
        reconciliation: {
          reference: `rec_${snap.data.id}`,
          status: 'MATCHED',
          processorAdapter: this.id,
          expectedAmountMinor: req.amountMinor,
          settledAmountMinor: req.amountMinor,
          currency: req.currency,
          recordedAt: req.nowIso,
        },
        simulated: true,
      };
    }
    if (status === 'failed' || status === 'requires_payment_method') {
      return {
        status: 'FAILED',
        processorReference: snap.data.id,
        failureCode: 'acquirer_declined',
        failureReason: 'Payment declined by Go connector simulator.',
        reconciliation: {
          reference: `rec_${snap.data.id}`,
          status: 'NOT_APPLICABLE',
          processorAdapter: this.id,
          expectedAmountMinor: req.amountMinor,
          settledAmountMinor: 0,
          currency: req.currency,
          recordedAt: req.nowIso,
        },
        simulated: true,
      };
    }
    if (req.scenario === 'TIMED_OUT' || snap.data.operation_resolution === 'unknown') {
      return {
        status: 'TIMED_OUT',
        processorReference: snap.data.id,
        failureCode: 'outcome_unknown_inquiry_scheduled',
        failureReason: 'Outcome unknown; Temporal inquiry recovery scheduled.',
        reconciliation: {
          reference: `rec_${snap.data.id}`,
          status: 'EXCEPTION',
          processorAdapter: this.id,
          expectedAmountMinor: req.amountMinor,
          settledAmountMinor: 0,
          currency: req.currency,
          recordedAt: req.nowIso,
        },
        simulated: true,
      };
    }
    return {
      status: 'PENDING',
      processorReference: snap.data.id,
      failureCode: 'awaiting_acquirer_confirmation',
      failureReason: 'Payment processing asynchronously in Go execution engine.',
      reconciliation: {
        reference: `rec_${snap.data.id}`,
        status: 'PENDING_SETTLEMENT',
        processorAdapter: this.id,
        expectedAmountMinor: req.amountMinor,
        settledAmountMinor: 0,
        currency: req.currency,
        recordedAt: req.nowIso,
      },
      simulated: true,
    };
  }

  async createMandate(scope: { tenantId: string; merchantId: string }, req: Parameters<MandateEngine['createMandate']>[1], idempotencyKey: string) {
    const res = await this.request<MandateWire>('POST', '/v1/mandates', { ...scope, principalId: 'bff_mandates' }, {
      payment_method: req.paymentMethodId,
      customer_reference: req.customerReference,
      currency: req.currency,
      max_amount_minor: String(req.maxAmountMinor),
      interval: req.interval,
      description: req.description,
      consent_text: req.consentText,
      consented_at: req.consentedAt,
    }, idempotencyKey);
    return { id: res.data.id, status: res.data.status };
  }

  async revokeMandate(scope: { tenantId: string; merchantId: string }, engineMandateId: string, idempotencyKey: string) {
    const res = await this.request<MandateWire>('POST', `/v1/mandates/${encodeURIComponent(engineMandateId)}/revoke`,
      { ...scope, principalId: 'bff_mandates' }, {}, idempotencyKey);
    return { id: res.data.id, status: res.data.status };
  }

  async chargeUnderMandate(scope: { tenantId: string; merchantId: string }, req: Parameters<MandateEngine['chargeUnderMandate']>[1], idempotencyKey: string) {
    const s = { ...scope, principalId: 'bff_mandates' };
    const created = await this.request<{ id: string }>('POST', '/v1/payment_intents', s, {
      amount_minor: String(req.amountMinor),
      currency: req.currency,
      capture_method: 'automatic',
      payment_method_token: req.paymentMethodId,
      merchant_reference: req.orderId,
      mandate_id: req.engineMandateId,
    }, deterministicUuid(`${idempotencyKey}:create`));
    await this.request('POST', `/v1/payment_intents/${created.data.id}/confirm`, s, {}, deterministicUuid(`${idempotencyKey}:confirm`));
    const snap = await this.request<{ id: string; status: string; operation_resolution: string | null }>('GET', `/v1/payment_intents/${created.data.id}`, s);
    const st = snap.data.status.toLowerCase();
    const status = st === 'succeeded' ? 'SUCCEEDED' as const
      : st === 'failed' || st === 'requires_payment_method' ? 'FAILED' as const
        : snap.data.operation_resolution === 'unknown' ? 'TIMED_OUT' as const : 'PENDING' as const;
    return { intentId: snap.data.id, status };
  }

  /**
   * Captures (full amount only: BC-03 refuses partial capture) or voids a manual-capture card authorization held by
   * BC-03. Keys derive from idempotencyKey, so a retry never captures twice. Returns the intent status afterwards.
   */
  async settleAuthorization(
    scope: { tenantId: string; merchantId: string },
    kind: 'capture' | 'cancel',
    intentId: string,
    amountMinor: number,
    idempotencyKey: string,
  ): Promise<{ intentId: string; status: string }> {
    const s = { ...scope, principalId: 'bff_manual_capture' };
    const route = `/v1/payment_intents/${encodeURIComponent(intentId)}/${kind}`;
    await this.request('POST', route, s, kind === 'capture' ? { amount_minor: String(amountMinor) } : {},
      deterministicUuid(`${idempotencyKey}:${kind}:${intentId}`));
    const snap = await this.request<{ id: string; status: string }>('GET', `/v1/payment_intents/${encodeURIComponent(intentId)}`, s);
    return { intentId: snap.data.id, status: snap.data.status.toLowerCase() };
  }

  async cancel(paymentId: string, processorReference: string): Promise<{ canceled: boolean; reason: string }> {
    if (!processorReference.startsWith('pi_')) {
      return { canceled: Boolean(processorReference), reason: `canceled_${paymentId}` };
    }
    return { canceled: true, reason: `go_intent_${processorReference}` };
  }

  async refund(req: ProcessRefundRequest): Promise<ProcessRefundResponse> {
    if (!req.processorReference || !req.processorReference.startsWith('pi_')) {
      return {
        status: 'FAILED',
        processorReference: req.refundId,
        reason: 'missing_go_payment_intent_reference',
        simulated: true,
      };
    }
    const scope = {
      tenantId: req.tenantId ?? 'ten_sandbox_default',
      merchantId: req.merchantId ?? 'mer_sandbox_default',
      principalId: 'bff_refund_operator',
    };
    const reasonEnum = (['duplicate', 'fraudulent', 'requested_by_customer', 'expired_uncaptured_reversal', 'other'].includes(req.reason)
      ? req.reason
      : 'requested_by_customer');
    const created = await this.request<{ id: string; status: string }>(
      'POST',
      `/v1/payment_intents/${req.processorReference}/refunds`,
      scope,
      {
        amount_minor: String(req.amountMinor),
        reason: reasonEnum,
      },
      randomUUID(),
    );
    const snap = await this.request<{ id: string; status: string }>(
      'GET',
      `/v1/refunds/${created.data.id}`,
      scope,
    );
    return {
      status: snap.data.status === 'failed' ? 'FAILED' : 'SUCCEEDED',
      processorReference: snap.data.id,
      ...(snap.data.status === 'failed' ? { reason: 'refund_declined' } : {}),
      simulated: true,
    };
  }

  async getTerminal(tenantId: string, merchantId: string, legalEntityId?: string): Promise<MerchantTerminalConfig> {
    const res = await this.request<{
      id: string;
      display_label: string;
      statement_descriptor: string;
      mcc: string;
      allowed_currencies: string[];
      allowed_methods: string[];
      default_capture_method: 'AUTOMATIC' | 'MANUAL';
      preferred_connector_id: string;
      fallback_connector_ids: string[];
      max_retry_attempts: number;
      resolution_deadline_seconds: number;
      live_enabled: false;
      payments_enabled: boolean;
      status: 'ACTIVE' | 'SUSPENDED' | 'DRAFT';
      policy_version: string;
    }>('GET', '/v1/terminals/current', {
      tenantId,
      merchantId,
      ...(legalEntityId ? { legalEntityId } : {}),
    });
    const d = res.data;
    return {
      terminalId: d.id,
      merchantId,
      tenantId,
      displayLabel: d.display_label,
      statementDescriptor: d.statement_descriptor,
      mcc: d.mcc,
      allowedCurrencies: d.allowed_currencies as MerchantTerminalConfig['allowedCurrencies'],
      allowedMethods: d.allowed_methods,
      defaultCaptureMethod: d.default_capture_method,
      preferredConnectorId: d.preferred_connector_id,
      fallbackConnectorIds: d.fallback_connector_ids,
      maxRetryAttempts: d.max_retry_attempts,
      resolutionDeadlineSeconds: d.resolution_deadline_seconds,
      liveEnabled: false,
      paymentsEnabled: d.payments_enabled,
      status: d.status,
      policyVersion: d.policy_version,
    };
  }

  async upsertTerminal(tenantId: string, merchantId: string, cfg: Omit<MerchantTerminalConfig, 'terminalId' | 'merchantId' | 'tenantId' | 'policyVersion'>): Promise<MerchantTerminalConfig> {
    const res = await this.request<{
      id: string;
      display_label: string;
      statement_descriptor: string;
      mcc: string;
      allowed_currencies: string[];
      allowed_methods: string[];
      default_capture_method: 'AUTOMATIC' | 'MANUAL';
      preferred_connector_id: string;
      fallback_connector_ids: string[];
      max_retry_attempts: number;
      resolution_deadline_seconds: number;
      live_enabled: false;
      payments_enabled: boolean;
      status: 'ACTIVE' | 'SUSPENDED' | 'DRAFT';
      policy_version: string;
    }>('PUT', '/v1/terminals/current', { tenantId, merchantId }, {
      display_label: cfg.displayLabel,
      statement_descriptor: cfg.statementDescriptor,
      mcc: cfg.mcc,
      allowed_currencies: cfg.allowedCurrencies,
      allowed_methods: cfg.allowedMethods,
      default_capture_method: cfg.defaultCaptureMethod,
      preferred_connector_id: cfg.preferredConnectorId,
      fallback_connector_ids: cfg.fallbackConnectorIds,
      max_retry_attempts: cfg.maxRetryAttempts,
      resolution_deadline_seconds: cfg.resolutionDeadlineSeconds,
      live_enabled: false,
      payments_enabled: cfg.paymentsEnabled,
      status: cfg.status,
    });
    const d = res.data;
    return {
      terminalId: d.id,
      merchantId,
      tenantId,
      displayLabel: d.display_label,
      statementDescriptor: d.statement_descriptor,
      mcc: d.mcc,
      allowedCurrencies: d.allowed_currencies as MerchantTerminalConfig['allowedCurrencies'],
      allowedMethods: d.allowed_methods,
      defaultCaptureMethod: d.default_capture_method,
      preferredConnectorId: d.preferred_connector_id,
      fallbackConnectorIds: d.fallback_connector_ids,
      maxRetryAttempts: d.max_retry_attempts,
      resolutionDeadlineSeconds: d.resolution_deadline_seconds,
      liveEnabled: false,
      paymentsEnabled: d.payments_enabled,
      status: d.status,
      policyVersion: d.policy_version,
    };
  }

  async getConnectorsHealth(tenantId: string, merchantId: string): Promise<Array<{ connectorId: string; railType: string; state: string; failures: number; supportedMethods: string[] }>> {
    const res = await this.request<{
      connectors?: Array<{ connector_id: string; rail_type: string; state: string; failures: number; supported_methods?: string[] | null }>;
    }>('GET', '/v1/connectors/health', { tenantId, merchantId });
    return (res.data.connectors ?? []).map(c => ({
      connectorId: c.connector_id,
      railType: c.rail_type,
      state: c.state,
      failures: c.failures,
      supportedMethods: c.supported_methods ?? [],
    }));
  }
}

interface IntentWire {
  id: string;
  status: string;
  operation_resolution: string | null;
  amount_minor: string;
  amount_captured_minor?: string;
  currency: string;
}

interface RefundWire {
  id: string;
  status: string;
  amount_minor: string;
}

const REFUND_REASONS = ['duplicate', 'fraudulent', 'requested_by_customer', 'expired_uncaptured_reversal', 'other'];

function intentSnapshot(w: IntentWire): ExecutionIntentSnapshot {
  return {
    intentId: w.id,
    status: String(w.status).toLowerCase(),
    operationResolution: w.operation_resolution ? String(w.operation_resolution).toLowerCase() : null,
    amountMinor: Number(w.amount_minor),
    amountCapturedMinor: Number(w.amount_captured_minor ?? 0),
    currency: w.currency,
  };
}

function refundSnapshot(w: RefundWire): ExecutionRefundSnapshot {
  return { refundId: w.id, status: String(w.status).toLowerCase(), amountMinor: Number(w.amount_minor) };
}

const engineFailed = (err: unknown) => err instanceof AppError && err.status >= 500;

/**
 * Apple Pay through the Go execution engine. The BFF sends only the vault's opaque `pmt_` reference; BC-03
 * consumes it and BC-04 talks to the processor. Engine idempotency keys are derived from stable seeds.
 */
export class GoApplePayExecution implements ApplePayExecution {
  readonly id = 'ZOIKO_GO_EXECUTION_APPLE_PAY';

  constructor(private readonly engine: GoExecutionClient) {}

  private scope(s: ExecutionScope) {
    return { tenantId: s.tenantId, merchantId: s.merchantId, ...(s.legalEntityId ? { legalEntityId: s.legalEntityId } : {}), principalId: 'bff_apple_pay' };
  }

  async applePayProcessorAvailable(scope: ExecutionScope): Promise<boolean> {
    const health = await this.engine.getConnectorsHealth(scope.tenantId, scope.merchantId);
    return health.some(c => c.supportedMethods.includes('apple_pay') && c.state !== 'open');
  }

  async authorizeApplePay(scope: ExecutionScope, req: {
    tokenRef: string; amountMinor: number; currency: string; manualCapture: boolean; merchantReference: string; seed: string;
  }): Promise<ApplePayAuthorizeResult> {
    if (!req.tokenRef.startsWith('pmt_')) throw new AppError(400, 'VALIDATION_FAILED', 'Apple Pay needs a vault token reference.');
    const sc = this.scope(scope);
    // Creating an intent moves no money: if this fails, nothing was charged and the caller may try again.
    const created = await this.engine.request<IntentWire>('POST', '/v1/payment_intents', sc, {
      amount_minor: String(req.amountMinor),
      currency: req.currency,
      capture_method: req.manualCapture ? 'manual' : 'automatic',
      payment_method_token: req.tokenRef,
      merchant_reference: req.merchantReference,
    }, deterministicUuid(`${req.seed}:create`));
    const intentId = created.data.id;
    try {
      await this.engine.request('POST', `/v1/payment_intents/${encodeURIComponent(intentId)}/confirm`, sc, {}, deterministicUuid(`${req.seed}:confirm:${intentId}`));
    } catch (err) {
      if (engineFailed(err)) return { kind: 'UNKNOWN', intentId, reason: 'The payment engine did not confirm the outcome.' };
      throw err;
    }
    try {
      return { kind: 'SNAPSHOT', snapshot: await this.getIntent(scope, intentId) };
    } catch {
      return { kind: 'UNKNOWN', intentId, reason: 'The payment engine did not report the outcome.' };
    }
  }

  async getIntent(scope: ExecutionScope, intentId: string): Promise<ExecutionIntentSnapshot> {
    const res = await this.engine.request<IntentWire>('GET', `/v1/payment_intents/${encodeURIComponent(intentId)}`, this.scope(scope));
    return intentSnapshot(res.data);
  }

  async captureIntent(scope: ExecutionScope, intentId: string, amountMinor: number, seed: string): Promise<ExecutionIntentSnapshot> {
    await this.engine.request('POST', `/v1/payment_intents/${encodeURIComponent(intentId)}/capture`, this.scope(scope),
      { amount_minor: String(amountMinor) }, deterministicUuid(`${seed}:capture:${intentId}`));
    return this.getIntent(scope, intentId);
  }

  async cancelIntent(scope: ExecutionScope, intentId: string, seed: string): Promise<ExecutionIntentSnapshot> {
    await this.engine.request('POST', `/v1/payment_intents/${encodeURIComponent(intentId)}/cancel`, this.scope(scope), {},
      deterministicUuid(`${seed}:cancel:${intentId}`));
    return this.getIntent(scope, intentId);
  }

  async refundIntent(scope: ExecutionScope, intentId: string, amountMinor: number, reason: string, seed: string): Promise<ExecutionRefundSnapshot> {
    const res = await this.engine.request<RefundWire>('POST', `/v1/payment_intents/${encodeURIComponent(intentId)}/refunds`, this.scope(scope), {
      amount_minor: String(amountMinor),
      reason: REFUND_REASONS.includes(reason) ? reason : 'requested_by_customer',
    }, deterministicUuid(`${seed}:refund:${intentId}`));
    return refundSnapshot(res.data);
  }

  async getRefund(scope: ExecutionScope, refundId: string): Promise<ExecutionRefundSnapshot> {
    const res = await this.engine.request<RefundWire>('GET', `/v1/refunds/${encodeURIComponent(refundId)}`, this.scope(scope));
    return refundSnapshot(res.data);
  }
}

export function createGoExecutionClientFromEnv(env: NodeJS.ProcessEnv = process.env): GoExecutionClient | undefined {
  const executionUrl = env.GO_EXECUTION_URL || env.ZP_EXECUTION_URL;
  if (!executionUrl) return undefined;

  let privFile = env.ZP_SERVICE_AUTH_PRIVATE_KEY_FILE;
  let caFile = env.ZP_SERVICE_TLS_CA_FILE;
  let certFile = env.ZP_SERVICE_TLS_CERT_FILE;
  let keyFile = env.ZP_SERVICE_TLS_KEY_FILE;

  if (!privFile && env.ZP_DEV_PKI_DIR) {
    privFile = path.join(env.ZP_DEV_PKI_DIR, 'assertion.key');
    caFile = path.join(env.ZP_DEV_PKI_DIR, 'ca.crt');
    certFile = path.join(env.ZP_DEV_PKI_DIR, 'client.crt');
    keyFile = path.join(env.ZP_DEV_PKI_DIR, 'client.key');
  }
  if (!privFile) return undefined;

  return new GoExecutionClient({
    executionUrl,
    environment: 'TEST',
    ...(env.ZP_SERVICE_AUTH_ISSUER ? { issuer: env.ZP_SERVICE_AUTH_ISSUER } : {}),
    ...(env.ZP_SERVICE_AUTH_KEY_ID ? { keyId: env.ZP_SERVICE_AUTH_KEY_ID } : {}),
    privateKeyPem: readFileSync(privFile, 'utf8'),
    ...(caFile ? { tlsCaPem: readFileSync(caFile, 'utf8') } : {}),
    ...(certFile ? { tlsClientCertPem: readFileSync(certFile, 'utf8') } : {}),
    ...(keyFile ? { tlsClientKeyPem: readFileSync(keyFile, 'utf8') } : {}),
  });
}
