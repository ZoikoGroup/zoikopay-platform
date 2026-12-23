/**
 * Merchant Website Payment Integration Service (SANDBOX MODE ONLY).
 *
 * Manages:
 * - Separate sandbox/live API credentials (SHA-256 secret hashing, one-time secret display, rotate/revoke, KYC-gated live lock)
 * - Registered website domains & allowed return URLs (open-redirect defense)
 * - Idempotent, server-priced Checkout Sessions (`POST /api/v1/checkout/sessions`)
 * - Provider-independent Payment Orchestration & MockSandboxProcessor execution
 * - Outgoing HMAC-signed Merchant Webhooks with backoff retries, secret rotation & delivery monitoring
 * - Immutable audit logs & optional PostgreSQL persistence (`PgPaymentStore`)
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError, errors } from '../types/errors.js';
import { assertNoRealCardData, MockSandboxProcessor, type PaymentProcessorAdapter } from './processor.js';
import {
  maskWebhookSecret,
  MerchantWebhookDispatcher,
  newWebhookSecret,
  validateWebhookEndpointUrl,
} from './merchantWebhooks.js';
import type { PgPaymentStore } from './pgStore.js';
import { EngineNotReachedError, type GoExecutionClient, type MandateEngine } from './goEngine.js';
import { createVaultBridgeFromEnv, type TokenizeSessionInput, type VaultBridge } from './vaultClient.js';
import type { ApplePayConfig } from './applepay/config.js';
import { MerchantValidationError, requestMerchantSession, type MerchantSessionTransport } from './applepay/merchantSession.js';
import type { ApplePayExecution, ExecutionIntentSnapshot, ExecutionScope } from './applepay/execution.js';
import { deterministicUuid } from './applepay/execution.js';
import {
  CANONICAL_PAYMENT_METHODS,
  MERCHANT_WEBHOOK_EVENTS,
  MOCK_SCENARIOS,
  SANDBOX_PAYMENT_METHODS,
  SUPPORTED_PAYMENT_CURRENCIES,
  type CanonicalPaymentMethod,
  type CheckoutMethodCapability,
  type CheckoutSessionRecord,
  type BillingAddress,
  type SandboxCardBehavior,
  type MandateTerms,
  type PaymentMandateRecord,
  type CreatedCredentialResponse,
  type CreatedTokenSessionView,
  type MerchantApiCredential,
  type MerchantPaymentProfile,
  type MerchantTerminalConfig,
  type MockPaymentScenario,
  type ReconciliationRecord,
  type MerchantWebhookEndpoint,
  type MerchantWebhookEventType,
  type PaymentAuditEntry,
  type PaymentCurrency,
  type PaymentTransactionRecord,
  type SandboxPaymentMethod,
  type SavedPaymentMethodSummary,
  type WebhookDeliveryLog,
} from './types.js';

function toSandboxMethod(m: string): SandboxPaymentMethod {
  switch (m) {
    case 'card':
    case 'MOCK_CARD':
      return 'MOCK_CARD';
    case 'upi':
    case 'MOCK_UPI':
      return 'MOCK_UPI';
    case 'bank_transfer':
    case 'MOCK_NETBANKING':
      return 'MOCK_NETBANKING';
    case 'apple_pay':
    case 'apple_pay_simulator':
    case 'google_pay':
    case 'wallet':
    case 'MOCK_WALLET':
      return 'MOCK_WALLET';
    case 'subscription':
    case 'MOCK_SUBSCRIPTION':
      return 'MOCK_SUBSCRIPTION';
    default:
      return 'MOCK_CARD';
  }
}

/**
 * Apple Pay wiring: merchant configuration (Apple merchant validation stays in the BFF), the Go execution engine
 * that runs the payment (the BFF never contacts a processor, ADR 0003), and in tests the validation transport.
 */
export interface ApplePayDeps {
  config?: ApplePayConfig;
  execution?: ApplePayExecution;
  domainAssociation?: string;
  missing: string[];
  merchantSessionTransport?: MerchantSessionTransport;
}

interface PaymentAttempt {
  status: PaymentTransactionRecord['status'];
  processorName: string;
  processorReference: string;
  failureCode?: string;
  failureReason?: string;
  reconciliation: ReconciliationRecord;
  simulated: boolean;
  scenario?: MockPaymentScenario;
  tokenSummary: string;
  outcomeUnknown?: boolean;
  captureMethod?: 'AUTOMATIC' | 'MANUAL';
  capturedAmountMinor?: number;
}

const TEST_CARD_SCENARIOS: Partial<Record<SandboxCardBehavior, MockPaymentScenario>> = {
  decline: 'FAILED',
  insufficient_funds: 'INSUFFICIENT_FUNDS',
  expired_card: 'EXPIRED_CARD',
};
/** Merchant-initiated (mandate) charges: the same, plus the card that declines renewals only. */
const MANDATE_TEST_CARD_SCENARIOS: Partial<Record<SandboxCardBehavior, MockPaymentScenario>> = {
  ...TEST_CARD_SCENARIOS,
  decline_recurring: 'FAILED',
};

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;

function checkIdempotencyKey(key: string): string {
  const k = key.trim().replace(/^"(.*)"$/, '$1');
  if (!IDEMPOTENCY_KEY_PATTERN.test(k)) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Idempotency-Key must be 8-128 characters of letters, digits, "_", "-", ".", or ":".');
  }
  return k;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map(k => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function stableDigest(value: unknown): string {
  return createHash('sha256').update(stableJson(value), 'utf8').digest('hex');
}

/** Minor units to the decimal string Apple Pay expects, using the currency's ISO 4217 exponent. */
export function minorToDecimal(amountMinor: number, currency: string): string {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  if (digits === 0) return String(amountMinor);
  const s = String(Math.abs(amountMinor)).padStart(digits + 1, '0');
  return `${amountMinor < 0 ? '-' : ''}${s.slice(0, -digits)}.${s.slice(-digits)}`;
}

/** Server-generated recurring authorization text: the buyer sees and accepts exactly this text. */
export function mandateTermsFor(
  merchantName: string,
  currency: PaymentCurrency,
  r: { description: string; interval: 'month' | 'year'; maxAmountMinor: number },
): MandateTerms {
  const max = `${minorToDecimal(r.maxAmountMinor, currency)} ${currency}`;
  return {
    description: r.description,
    interval: r.interval,
    maxAmountMinor: r.maxAmountMinor,
    consentText: `I authorize ${merchantName} to save this card and charge it for "${r.description}" once per ${r.interval}, `
      + `up to ${max} per charge, until I cancel. I can cancel at any time with ${merchantName} or by removing the saved card.`,
  };
}

function mandateWebhookData(m: PaymentMandateRecord): Record<string, unknown> {
  return {
    mandate_id: m.id,
    status: m.status,
    customer_reference: m.customerReference,
    currency: m.currency,
    max_amount_minor: m.maxAmountMinor,
    interval: m.interval,
    description: m.description,
    consented_at: m.consentedAt,
    ...(m.revokedAt ? { revoked_at: m.revokedAt } : {}),
    source_session_id: m.sourceSessionId,
  };
}

export function mandateView(m: PaymentMandateRecord) {
  return {
    id: m.id,
    object: 'mandate' as const,
    status: m.status.toLowerCase(),
    customerReference: m.customerReference,
    paymentMethodId: m.paymentMethodId,
    instrument: m.instrumentSummary,
    currency: m.currency,
    maxAmountMinor: m.maxAmountMinor,
    interval: m.interval,
    description: m.description,
    consentText: m.consentText,
    consentedAt: m.consentedAt,
    revokedAt: m.revokedAt ?? null,
    sourceSessionId: m.sourceSessionId,
    sourcePaymentId: m.sourcePaymentId,
    livemode: false as const,
  };
}

function digestSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

function generateKey(prefix: string): string {
  return prefix + randomBytes(20).toString('base64url').replace(/[-_]/g, 'x').slice(0, 26);
}

function maskKey(prefix: string, full: string): string {
  return `${prefix}••••${full.slice(-4)}`;
}

export function normalizeDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) throw new AppError(400, 'VALIDATION_FAILED', 'Enter a domain host.');
  if (trimmed.includes('://')) {
    const u = new URL(trimmed);
    return u.host.toLowerCase();
  }
  if (!/^[a-z0-9.-]+(?::\d{1,5})?$/.test(trimmed)) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid domain host format.');
  }
  return trimmed;
}

export function validateReturnUrl(raw: string, profile: MerchantPaymentProfile, allowLoopback = true): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid return URL.');
  }
  if (u.username || u.password || u.hash) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Return URL cannot include credentials or URL fragments.');
  }
  const host = u.hostname.toLowerCase();
  const hostWithPort = u.host.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (u.protocol !== 'https:' && !(allowLoopback && u.protocol === 'http:' && isLoopback)) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Return URLs must use https:// (or http://localhost in sandbox tests).');
  }
  const domainAllowed = profile.allowedDomains.some(d => d === hostWithPort || d === host);
  if (!domainAllowed) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Return URL domain is not in the merchant registered allowed domains.');
  }
  const normalizedTarget = `${u.origin}${u.pathname}`;
  const urlAllowed = profile.allowedReturnUrls.some(allowed => {
    try {
      const a = new URL(allowed);
      return u.origin === a.origin && (u.pathname === a.pathname || u.pathname.startsWith(a.pathname.endsWith('/') ? a.pathname : `${a.pathname}/`));
    } catch {
      return normalizedTarget === allowed;
    }
  });
  if (!urlAllowed) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Return URL does not match any registered allowed return URL.');
  }
  return u;
}

export function buildOpaqueReturnUrl(baseUrl: string, params: { sessionId: string; orderId: string; status: string }): string {
  const u = new URL(baseUrl);
  u.searchParams.set('session_id', params.sessionId);
  u.searchParams.set('order_ref', params.orderId);
  u.searchParams.set('status', params.status.toLowerCase());
  return u.toString();
}

export const registerMerchantSchema = z.object({
  merchantId: z.string().regex(/^[a-z0-9_-]{4,64}$/).optional(),
  displayName: z.string().trim().min(2).max(120),
  brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  supportEmail: z.email().optional(),
  kycStatus: z.enum(['APPROVED', 'PENDING_KYC', 'NOT_APPROVED']).default('PENDING_KYC'),
  allowedDomains: z.array(z.string().min(3).max(160)).min(1).max(20),
  allowedReturnUrls: z.array(z.url().max(500)).min(1).max(30),
  allowedCurrencies: z.array(z.enum(SUPPORTED_PAYMENT_CURRENCIES)).min(1).max(4).optional(),
  allowedPaymentMethods: z.array(z.enum(SANDBOX_PAYMENT_METHODS)).min(1).max(5).optional(),
}).strict();

export const createSessionSchema = z.object({
  merchantId: z.string().regex(/^[a-z0-9_-]{4,64}$/).optional(),
  orderId: z.string().trim().min(1).max(80),
  amountMinor: z.number().int().positive().max(100_000_000_00),
  taxMinor: z.number().int().min(0).max(50_000_000_00).default(0),
  currency: z.enum(SUPPORTED_PAYMENT_CURRENCIES).optional(),
  productDescription: z.string().trim().min(1).max(240),
  customerReference: z.string().trim().min(1).max(120),
  customerEmail: z.email().optional(),
  customerPhone: z.string().trim().min(6).max(24).optional(),
  allowedPaymentMethods: z.array(z.enum(SANDBOX_PAYMENT_METHODS)).min(1).max(5).optional(),
  successUrl: z.url().max(500),
  cancelUrl: z.url().max(500),
  pendingUrl: z.url().max(500).optional(),
  expiresInSeconds: z.number().int().min(60).max(86400).default(1800),
  metadata: z.record(z.string().max(40), z.string().max(200)).optional(),
  /**
   * Ask the buyer for a recurring authorization (mandate) for later merchant-initiated charges, e.g. subscription
   * renewals. TEST only; requires a card saved with the buyer's consent.
   */
  recurring: z.object({
    description: z.string().trim().min(3).max(200),
    interval: z.enum(['month', 'year']),
    maxAmountMinor: z.number().int().positive().max(100_000_000_00),
  }).strict().optional(),
  /** manual: simulated card payments are only authorized; capture or void them with the payment API. */
  captureMethod: z.enum(['automatic', 'manual']).optional(),
  /** required: the buyer must enter a billing address before paying. */
  billingAddressCollection: z.enum(['auto', 'required']).optional(),
}).strict();

const billingAddressSchema = z.object({
  country: z.string().trim().regex(/^[A-Za-z]{2}$/).transform(v => v.toUpperCase()),
  line1: z.string().trim().max(200).optional(),
  city: z.string().trim().max(120).optional(),
  state: z.string().trim().max(120).optional(),
  postalCode: z.string().trim().max(16).optional(),
}).strict();

/** Country-specific postal code formats checked on billing addresses (others: 3-10 characters when given). */
const POSTAL_FORMATS: Record<string, RegExp> = {
  GB: /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i,
  US: /^\d{5}(-\d{4})?$/,
  IN: /^\d{6}$/,
  DE: /^\d{5}$/,
  FR: /^\d{5}$/,
  AU: /^\d{4}$/,
  CA: /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/i,
  IE: /^[A-Z\d]{3} ?[A-Z\d]{4}$/i,
};
const STATE_REQUIRED = new Set(['US', 'IN', 'AU', 'CA']);

export function validateBillingAddress(a: BillingAddress, required: boolean): string[] {
  const problems: string[] = [];
  const postal = a.postalCode?.trim() ?? '';
  const fmt = POSTAL_FORMATS[a.country];
  if (required || postal) {
    if (fmt ? !fmt.test(postal) : postal.length < 3 || postal.length > 10) problems.push('postal code');
  }
  if (required) {
    if (!a.line1 || a.line1.length < 3) problems.push('address');
    if (!a.city || a.city.length < 2) problems.push('city');
    if (STATE_REQUIRED.has(a.country) && !a.state) problems.push('state / region');
  }
  return problems;
}

export const mandateChargeSchema = z.object({
  amountMinor: z.number().int().positive().max(100_000_000_00),
  orderId: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(240).optional(),
  // TEST sandbox only: the simulated processor outcome (the merchant's test harness chooses it; labelled simulated).
  scenario: z.enum(MOCK_SCENARIOS).optional(),
}).strict();

export const hostedPaySchema = z.object({
  method: z.union([z.enum(SANDBOX_PAYMENT_METHODS), z.enum(CANONICAL_PAYMENT_METHODS)]),
  customerEmail: z.email().optional(),
  customerPhone: z.string().trim().min(6).max(24).optional(),
  instrumentToken: z.string().trim().min(2).max(160).optional(),
  // Mock outcome for simulated sandbox methods only (defaults to SUCCEEDED there); refused for Apple Pay.
  scenario: z.enum(MOCK_SCENARIOS).optional(),
  // Ask for a simulated 3-D Secure challenge before authorizing (cards only; test card 4000 0000 0000 3220 always asks).
  authentication: z.enum(['challenge']).optional(),
  billingAddress: billingAddressSchema.optional(),
  // The synthetic card picked in a wallet SIMULATOR sheet (google_pay / apple_pay_simulator only).
  walletSimulation: z.object({ card: z.enum(['visa_4242', 'mastercard_4444', 'amex_0005']) }).strict().optional(),
}).strict();

/** Synthetic cards offered by the wallet simulators. Fixed test data; no card number is ever handled. */
export const SIMULATED_WALLET_CARDS = {
  visa_4242: { brand: 'visa', last4: '4242' },
  mastercard_4444: { brand: 'mastercard', last4: '4444' },
  amex_0005: { brand: 'amex', last4: '0005' },
} as const;
const SIMULATED_WALLETS = new Set(['google_pay', 'apple_pay_simulator']);

export const threeDsCompleteSchema = z.object({
  result: z.enum(['authenticated', 'failed', 'abandoned']),
}).strict();

export const captureSchema = z.object({
  amountMinor: z.number().int().positive().max(100_000_000_00).optional(),
}).strict();

export const refundSchema = z.object({
  amountMinor: z.number().int().positive().max(100_000_000_00).optional(),
  reason: z.string().trim().min(3).max(200).default('requested_by_merchant'),
}).strict();

export const webhookCreateSchema = z.object({
  url: z.url().max(500),
  description: z.string().trim().min(2).max(160),
  events: z.array(z.enum(MERCHANT_WEBHOOK_EVENTS)).min(1).max(MERCHANT_WEBHOOK_EVENTS.length),
}).strict();

export const terminalUpdateSchema = z.object({
  displayLabel: z.string().trim().min(2).max(120),
  statementDescriptor: z.string().trim().min(2).max(32),
  mcc: z.string().regex(/^[0-9]{4}$/, 'MCC must be 4 digits'),
  allowedCurrencies: z.array(z.enum(SUPPORTED_PAYMENT_CURRENCIES)).min(1).max(4),
  allowedMethods: z.array(z.enum(['card', 'upi', 'bank_transfer', 'wallet', 'apple_pay', 'google_pay', 'subscription'])).min(1).max(7),
  defaultCaptureMethod: z.enum(['AUTOMATIC', 'MANUAL']),
  preferredConnectorId: z.string().regex(/^[a-z0-9_-]{3,64}$/),
  fallbackConnectorIds: z.array(z.string().regex(/^[a-z0-9_-]{3,64}$/)).max(4).default([]),
  maxRetryAttempts: z.number().int().min(0).max(5),
  resolutionDeadlineSeconds: z.number().int().min(30).max(86400).default(300),
  liveEnabled: z.boolean().default(false),
  paymentsEnabled: z.boolean().default(false),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'DRAFT']).default('ACTIVE'),
}).strict();

export class PaymentIntegrationService {
  private readonly profiles = new Map<string, MerchantPaymentProfile>();
  private readonly credentials = new Map<string, MerchantApiCredential>();
  private readonly sessions = new Map<string, CheckoutSessionRecord>();
  private readonly idempotencyIndex = new Map<string, { digest: string; sessionId: string }>();
  private readonly payments = new Map<string, PaymentTransactionRecord>();
  private readonly webhooks = new Map<string, MerchantWebhookEndpoint>();
  private readonly deliveries = new Map<string, WebhookDeliveryLog>();
  private readonly terminals = new Map<string, MerchantTerminalConfig>();
  private readonly auditLogs: PaymentAuditEntry[] = [];
  private readonly pendingDeliveries = new Set<Promise<unknown>>();
  private readonly hydratedTenants = new Set<string>();
  /** Checkout sessions with a payment attempt in flight (duplicate-charge guard). */
  private readonly payLocks = new Set<string>();
  /** Payments with a refund, capture or cancel in flight (over-refund guard). */
  private readonly paymentLocks = new Set<string>();
  private readonly requestIdempotency = new Map<string, { digest: string; result?: unknown; inFlight: boolean; at: number }>();
  /** Last answer from the engine on whether an Apple Pay processor is registered, per tenant/merchant. */
  private readonly applePayProcessorUp = new Map<string, boolean>();
  private readonly applePay: ApplePayDeps;

  private readonly processor: PaymentProcessorAdapter;
  private readonly goEngine?: GoExecutionClient;
  /** Set when recurring mandates run in Go BC-03 (needs the Go vault: the engine only accepts its pm_ references). */
  private readonly mandateEngine?: MandateEngine;
  private readonly vault: VaultBridge;
  private readonly dispatcher: MerchantWebhookDispatcher;
  private readonly pgStore?: PgPaymentStore;
  private readonly publicOrigin: string;
  private readonly now: () => number;
  private readonly allowLoopback: boolean;

  constructor(opts: {
    publicOrigin: string;
    processor?: PaymentProcessorAdapter;
    goEngine?: GoExecutionClient;
    mandateEngine?: MandateEngine;
    vault?: VaultBridge;
    dispatcher?: MerchantWebhookDispatcher;
    pgStore?: PgPaymentStore;
    now?: () => number;
    allowLoopback?: boolean;
    applePay?: ApplePayDeps;
  }) {
    this.applePay = opts.applePay ?? { missing: ['Apple Pay is not configured.'] };
    this.publicOrigin = opts.publicOrigin.replace(/\/+$/, '');
    this.goEngine = opts.goEngine;
    this.vault = opts.vault ?? createVaultBridgeFromEnv();
    this.processor = opts.processor ?? opts.goEngine ?? new MockSandboxProcessor();
    this.mandateEngine = opts.mandateEngine ?? (opts.goEngine && this.vault.kind === 'remote-go' ? opts.goEngine : undefined);
    this.dispatcher = opts.dispatcher ?? new MerchantWebhookDispatcher({ now: opts.now, allowLoopback: opts.allowLoopback ?? true });
    this.pgStore = opts.pgStore;
    this.now = opts.now ?? Date.now;
    this.allowLoopback = opts.allowLoopback ?? true;
  }

  getVaultBridge(): VaultBridge {
    return this.vault;
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  private audit(
    tenantId: string,
    merchantId: string,
    actor: string,
    action: string,
    resourceType: PaymentAuditEntry['resourceType'],
    resourceId: string,
    detail: Record<string, unknown>,
  ): void {
    const entry: PaymentAuditEntry = {
      id: `paud_${randomUUID().replaceAll('-', '').slice(0, 20)}`,
      tenantId,
      merchantId,
      actor,
      action,
      resourceType,
      resourceId,
      detail,
      at: this.nowIso(),
    };
    this.auditLogs.unshift(entry);
    if (this.pgStore) {
      void this.pgStore.appendAudit(entry).catch(() => undefined);
    }
  }

  private profileKey(tenantId: string, merchantId: string): string {
    return `${tenantId}:${merchantId}`;
  }

  async hydrateTenants(tenantIds: string[]): Promise<void> {
    if (!this.pgStore) return;
    for (const tenantId of tenantIds) {
      if (!tenantId || this.hydratedTenants.has(tenantId)) continue;
      this.hydratedTenants.add(tenantId);
      const snap = await this.pgStore.loadTenantSnapshot(tenantId);
      for (const p of snap.profiles) {
        const key = this.profileKey(p.tenantId, p.merchantId);
        if (!this.profiles.has(key)) this.profiles.set(key, p);
      }
      for (const k of snap.credentials) {
        if (!this.credentials.has(k.id)) this.credentials.set(k.id, k);
      }
      for (const s of snap.sessions) {
        if (!this.sessions.has(s.id)) this.sessions.set(s.id, s);
        const idemSlot = `${s.tenantId}:${s.merchantId}:${s.idempotencyKey}`;
        if (!this.idempotencyIndex.has(idemSlot)) {
          this.idempotencyIndex.set(idemSlot, { digest: s.requestDigest, sessionId: s.id });
        }
      }
      for (const tx of snap.payments) {
        if (!this.payments.has(tx.id)) this.payments.set(tx.id, tx);
      }
      for (const wh of snap.webhooks) {
        if (!this.webhooks.has(wh.id)) this.webhooks.set(wh.id, wh);
      }
      for (const d of snap.deliveries) {
        if (!this.deliveries.has(d.id)) this.deliveries.set(d.id, d);
      }
      const seenAudit = new Set(this.auditLogs.map(a => a.id));
      for (const a of snap.auditLogs) {
        if (!seenAudit.has(a.id)) this.auditLogs.push(a);
      }
    }
  }

  ensureDefaultProfile(opts: {
    tenantId: string;
    merchantId: string;
    legalEntityId: string;
    displayName: string;
    kycStatus?: MerchantPaymentProfile['kycStatus'];
  }): MerchantPaymentProfile {
    const existing = this.profiles.get(this.profileKey(opts.tenantId, opts.merchantId));
    if (existing) return structuredClone(existing);
    const created: MerchantPaymentProfile = {
      merchantId: opts.merchantId,
      tenantId: opts.tenantId,
      legalEntityId: opts.legalEntityId,
      displayName: opts.displayName,
      brandColor: '#0f766e',
      kycStatus: opts.kycStatus ?? 'APPROVED',
      sandboxActive: true,
      liveEnabled: false,
      paymentsEnabled: false,
      allowedDomains: ['localhost', '127.0.0.1'],
      allowedReturnUrls: ['http://localhost', 'http://127.0.0.1'],
      allowedCurrencies: ['GBP', 'USD', 'EUR', 'INR'],
      allowedPaymentMethods: ['MOCK_CARD', 'MOCK_UPI', 'MOCK_NETBANKING', 'MOCK_WALLET', 'MOCK_SUBSCRIPTION'],
      updatedAt: this.nowIso(),
    };
    this.profiles.set(this.profileKey(opts.tenantId, opts.merchantId), created);
    if (this.pgStore) void this.pgStore.upsertProfile(created).catch(() => undefined);
    return structuredClone(created);
  }

  async registerMerchant(
    tenantId: string,
    legalEntityId: string,
    actor: string,
    rawBody: Record<string, unknown>,
  ): Promise<MerchantPaymentProfile> {
    const parsed = registerMerchantSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid merchant payment registration payload', undefined,
        parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
    }
    const input = parsed.data;
    const merchantId = input.merchantId ?? `mer_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const allowedDomains = [...new Set(input.allowedDomains.map(normalizeDomain))];
    const profile: MerchantPaymentProfile = {
      merchantId,
      tenantId,
      legalEntityId,
      displayName: input.displayName,
      brandColor: input.brandColor ?? '#0f766e',
      ...(input.supportEmail ? { supportEmail: input.supportEmail } : {}),
      kycStatus: input.kycStatus,
      sandboxActive: true,
      liveEnabled: false,
      paymentsEnabled: false,
      allowedDomains,
      allowedReturnUrls: [],
      allowedCurrencies: input.allowedCurrencies ?? ['GBP', 'USD', 'EUR', 'INR'],
      allowedPaymentMethods: input.allowedPaymentMethods ?? [...SANDBOX_PAYMENT_METHODS],
      updatedAt: this.nowIso(),
    };
    // Validate return URLs against the registered allowedDomains!
    for (const url of input.allowedReturnUrls) {
      let u: URL;
      try { u = new URL(url); } catch { throw new AppError(400, 'VALIDATION_FAILED', 'Invalid allowed return URL.'); }
      if (u.protocol !== 'https:' && !(this.allowLoopback && u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname.toLowerCase()))) {
        throw new AppError(400, 'VALIDATION_FAILED', 'Allowed return URLs must use https:// (or localhost in sandbox).');
      }
      if (!allowedDomains.some(d => d === u.host.toLowerCase() || d === u.hostname.toLowerCase())) {
        throw new AppError(400, 'VALIDATION_FAILED', `Allowed return URL ${url} must belong to registered allowedDomains.`);
      }
      profile.allowedReturnUrls.push(url);
    }

    this.profiles.set(this.profileKey(tenantId, merchantId), profile);
    if (this.pgStore) await this.pgStore.upsertProfile(profile);
    this.audit(tenantId, merchantId, actor, 'merchant.payment_profile.registered', 'profile', merchantId, {
      kycStatus: profile.kycStatus,
      allowedDomains: profile.allowedDomains,
      liveEnabled: false,
    });
    return structuredClone(profile);
  }

  async updateDomainsAndReturnUrls(
    tenantId: string,
    merchantId: string,
    actor: string,
    rawBody: { allowedDomains: string[]; allowedReturnUrls: string[]; kycStatus?: MerchantPaymentProfile['kycStatus'] },
  ): Promise<MerchantPaymentProfile> {
    const existing = this.profiles.get(this.profileKey(tenantId, merchantId));
    if (!existing) throw errors.notFound('Merchant payment profile');
    const updated = await this.registerMerchant(tenantId, existing.legalEntityId, actor, {
      merchantId,
      displayName: existing.displayName,
      brandColor: existing.brandColor,
      ...(existing.supportEmail ? { supportEmail: existing.supportEmail } : {}),
      kycStatus: rawBody.kycStatus ?? existing.kycStatus,
      allowedDomains: rawBody.allowedDomains,
      allowedReturnUrls: rawBody.allowedReturnUrls,
      allowedCurrencies: existing.allowedCurrencies,
      allowedPaymentMethods: existing.allowedPaymentMethods,
    });
    return updated;
  }

  getProfile(tenantId: string, merchantId: string): MerchantPaymentProfile {
    const p = this.profiles.get(this.profileKey(tenantId, merchantId));
    if (!p) throw errors.notFound('Merchant payment profile');
    return structuredClone(p);
  }

  async createCredential(
    tenantId: string,
    merchantId: string,
    actor: string,
    label: string,
    environment: 'SANDBOX' | 'LIVE' = 'SANDBOX',
  ): Promise<CreatedCredentialResponse> {
    const profile = this.profiles.get(this.profileKey(tenantId, merchantId));
    if (!profile) throw errors.notFound('Merchant payment profile');

    // Live credentials stay locked/inactive until KYB approved AND separate live authorization (permanently false in sandbox).
    if (environment === 'LIVE') {
      const id = `key_live_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const pk = generateKey('pk_live_');
      const cred: MerchantApiCredential = {
        id,
        merchantId,
        tenantId,
        environment: 'LIVE',
        label: label.trim() || 'Live key (Locked)',
        publishableKey: pk,
        secretMasked: 'sk_live_••••••••••••••••',
        secretHash: '',
        status: 'INACTIVE_UNAPPROVED',
        createdAt: this.nowIso(),
      };
      this.credentials.set(id, cred);
      if (this.pgStore) await this.pgStore.upsertCredential(cred);
      this.audit(tenantId, merchantId, actor, 'api_key.live_requested_locked', 'credential', id, {
        kycStatus: profile.kycStatus,
        liveEnabled: false,
      });
      const { secretHash: _h, ...safe } = cred;
      return { credential: safe };
    }

    const id = `key_sbx_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const pk = generateKey('pk_test_');
    const secret = generateKey('sk_test_');
    const cred: MerchantApiCredential = {
      id,
      merchantId,
      tenantId,
      environment: 'SANDBOX',
      label: label.trim() || 'Sandbox secret key',
      publishableKey: pk,
      secretMasked: maskKey('sk_test_', secret),
      secretHash: digestSecret(secret),
      status: 'ACTIVE',
      createdAt: this.nowIso(),
    };
    this.credentials.set(id, cred);
    if (this.pgStore) await this.pgStore.upsertCredential(cred);
    this.audit(tenantId, merchantId, actor, 'api_key.created', 'credential', id, { environment: 'SANDBOX' });
    const { secretHash: _h, ...safe } = cred;
    return { credential: safe, secretOnce: secret };
  }

  async rotateCredential(tenantId: string, merchantId: string, keyId: string, actor: string): Promise<CreatedCredentialResponse> {
    const cred = this.credentials.get(keyId);
    if (!cred || cred.tenantId !== tenantId || cred.merchantId !== merchantId) {
      throw errors.notFound('API credential');
    }
    if (cred.environment === 'LIVE') {
      throw new AppError(403, 'ENVIRONMENT_NOT_PERMITTED', 'Live API credentials cannot be activated in sandbox mode.');
    }
    if (cred.status !== 'ACTIVE') {
      throw new AppError(409, 'INVALID_STATE', 'Revoked credentials cannot be rotated.');
    }
    const newSecret = generateKey('sk_test_');
    cred.secretHash = digestSecret(newSecret);
    cred.secretMasked = maskKey('sk_test_', newSecret);
    cred.rotatedAt = this.nowIso();
    if (this.pgStore) await this.pgStore.upsertCredential(cred);
    this.audit(tenantId, merchantId, actor, 'api_key.rotated', 'credential', cred.id, { environment: 'SANDBOX' });
    const { secretHash: _h, ...safe } = cred;
    return { credential: safe, secretOnce: newSecret };
  }

  async revokeCredential(tenantId: string, merchantId: string, keyId: string, actor: string): Promise<Omit<MerchantApiCredential, 'secretHash'>> {
    const cred = this.credentials.get(keyId);
    if (!cred || cred.tenantId !== tenantId || cred.merchantId !== merchantId) {
      throw errors.notFound('API credential');
    }
    cred.status = 'REVOKED';
    cred.secretHash = '';
    cred.revokedAt = this.nowIso();
    if (this.pgStore) await this.pgStore.upsertCredential(cred);
    this.audit(tenantId, merchantId, actor, 'api_key.revoked', 'credential', cred.id, {});
    const { secretHash: _h, ...safe } = cred;
    return safe;
  }

  listCredentials(tenantId: string, merchantId: string): Omit<MerchantApiCredential, 'secretHash'>[] {
    return [...this.credentials.values()]
      .filter(k => k.tenantId === tenantId && k.merchantId === merchantId)
      .map(({ secretHash: _h, ...rest }) => structuredClone(rest));
  }

  authenticateSecretKey(bearerSecret: string): { credential: Omit<MerchantApiCredential, 'secretHash'>; profile: MerchantPaymentProfile } {
    if (!bearerSecret) {
      throw new AppError(401, 'API_KEY_INVALID', 'Missing API secret key', 'Send Authorization: Bearer sk_test_...');
    }
    if (bearerSecret.startsWith('pk_')) {
      throw new AppError(401, 'API_KEY_INVALID', 'Publishable key cannot authenticate server calls', 'Use your sandbox secret key (sk_test_...).');
    }
    if (bearerSecret.startsWith('sk_live_')) {
      throw new AppError(403, 'ENVIRONMENT_NOT_PERMITTED', 'Live payments are disabled', 'Only sandbox credentials (sk_test_...) are active.');
    }
    if (!/^sk_test_[A-Za-z0-9]{12,64}$/.test(bearerSecret)) {
      throw new AppError(401, 'API_KEY_INVALID', 'Invalid API key format.');
    }

    const wantBuf = Buffer.from(digestSecret(bearerSecret), 'hex');
    let match: MerchantApiCredential | undefined;
    for (const c of this.credentials.values()) {
      if (c.status !== 'ACTIVE' || c.environment !== 'SANDBOX' || !c.secretHash) continue;
      const gotBuf = Buffer.from(c.secretHash, 'hex');
      if (gotBuf.length === wantBuf.length && timingSafeEqual(gotBuf, wantBuf)) {
        match = c;
      }
    }
    if (!match) {
      throw new AppError(401, 'API_KEY_INVALID', 'Unknown, rotated, or revoked API secret key.');
    }
    const profile = this.profiles.get(this.profileKey(match.tenantId, match.merchantId));
    if (!profile || !profile.sandboxActive) {
      throw new AppError(403, 'FORBIDDEN', 'Merchant sandbox account is inactive.');
    }
    match.lastUsedAt = this.nowIso();
    const { secretHash: _h, ...safe } = match;
    return { credential: structuredClone(safe), profile: structuredClone(profile) };
  }

  async createCheckoutSession(
    auth: { credential: Omit<MerchantApiCredential, 'secretHash'>; profile: MerchantPaymentProfile },
    idempotencyKey: string,
    rawBody: Record<string, unknown>,
  ): Promise<{ session: CheckoutSessionRecord; idempotentReplay: boolean }> {
    if (!idempotencyKey || !/^[A-Za-z0-9_-]{8,80}$/.test(idempotencyKey)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Idempotency-Key header (8–80 characters) is required.');
    }
    const parsed = createSessionSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid checkout session request', undefined,
        parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
    }
    const input = parsed.data;
    const { profile, credential } = auth;
    if (input.merchantId && input.merchantId !== profile.merchantId) {
      throw new AppError(403, 'FORBIDDEN', 'merchantId does not match the authenticated API credential.');
    }

    const currency: PaymentCurrency = input.currency ?? profile.allowedCurrencies[0] ?? 'GBP';
    if (!profile.allowedCurrencies.includes(currency)) {
      throw new AppError(400, 'VALIDATION_FAILED', `Currency ${currency} is not enabled for ${profile.displayName}.`);
    }
    const methods = input.allowedPaymentMethods ?? profile.allowedPaymentMethods;
    if (methods.some(m => !profile.allowedPaymentMethods.includes(m))) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Requested payment method is not permitted for this merchant.');
    }

    validateReturnUrl(input.successUrl, profile, this.allowLoopback);
    validateReturnUrl(input.cancelUrl, profile, this.allowLoopback);
    if (input.pendingUrl) validateReturnUrl(input.pendingUrl, profile, this.allowLoopback);

    const requestDigest = digestSecret(JSON.stringify({
      merchantId: profile.merchantId,
      orderId: input.orderId,
      amountMinor: input.amountMinor,
      taxMinor: input.taxMinor,
      currency,
      productDescription: input.productDescription,
      customerReference: input.customerReference,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      recurring: input.recurring ?? null,
      captureMethod: input.captureMethod ?? null,
    }));
    if (input.recurring && !methods.includes('MOCK_CARD')) {
      throw new AppError(400, 'VALIDATION_FAILED', 'A recurring authorization needs card payments enabled for this checkout.');
    }
    const idemSlot = `${profile.tenantId}:${profile.merchantId}:${idempotencyKey}`;
    const existingIdx = this.idempotencyIndex.get(idemSlot);
    if (existingIdx) {
      if (existingIdx.digest !== requestDigest) {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key reused with different checkout parameters.');
      }
      const existingSession = this.sessions.get(existingIdx.sessionId);
      if (existingSession) {
        return { session: this.refreshExpiry(existingSession), idempotentReplay: true };
      }
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + input.expiresInSeconds * 1000).toISOString();
    const id = `cs_sbx_${randomBytes(16).toString('hex')}`;
    const session: CheckoutSessionRecord = {
      id,
      merchantId: profile.merchantId,
      tenantId: profile.tenantId,
      merchantName: profile.displayName,
      brandColor: profile.brandColor,
      orderId: input.orderId,
      subtotalMinor: input.amountMinor,
      taxMinor: input.taxMinor,
      totalAmountMinor: input.amountMinor + input.taxMinor,
      currency,
      productDescription: input.productDescription,
      customerReference: input.customerReference,
      ...(input.customerEmail ? { customerEmail: input.customerEmail } : {}),
      ...(input.customerPhone ? { customerPhone: input.customerPhone } : {}),
      allowedPaymentMethods: methods,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      ...(input.pendingUrl ? { pendingUrl: input.pendingUrl } : {}),
      checkoutUrl: `${this.publicOrigin}/pay/${id}`,
      status: 'OPEN',
      paymentStatus: 'UNPAID',
      idempotencyKey,
      requestDigest,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.recurring ? { mandateTerms: mandateTermsFor(profile.displayName, currency, input.recurring) } : {}),
      ...(input.captureMethod === 'manual' ? { captureMethod: 'MANUAL' as const } : {}),
      ...(input.billingAddressCollection ? { billingAddressCollection: input.billingAddressCollection } : {}),
      createdAt: nowIso,
      expiresAt,
      updatedAt: nowIso,
      livemode: false,
      simulated: true,
    };

    this.sessions.set(id, session);
    this.idempotencyIndex.set(idemSlot, { digest: requestDigest, sessionId: id });
    if (this.pgStore) await this.pgStore.upsertSession(session);
    this.audit(profile.tenantId, profile.merchantId, `api_key:${credential.id}`, 'checkout.session.created', 'checkout_session', id, {
      orderId: session.orderId,
      totalAmountMinor: session.totalAmountMinor,
      currency: session.currency,
    });
    return { session: structuredClone(session), idempotentReplay: false };
  }

  private refreshExpiry(session: CheckoutSessionRecord): CheckoutSessionRecord {
    if (['OPEN', 'PENDING', 'FAILED'].includes(session.status) && this.now() > Date.parse(session.expiresAt)) {
      session.status = 'EXPIRED';
      session.updatedAt = this.nowIso();
      if (this.pgStore) void this.pgStore.upsertSession(session).catch(() => undefined);
      this.enqueueWebhook(session.tenantId, session.merchantId, 'checkout.session.expired', {
        session_id: session.id,
        order_id: session.orderId,
        status: session.status,
      });
    }
    return structuredClone(session);
  }

  getMerchantSession(tenantId: string, merchantId: string, sessionId: string): CheckoutSessionRecord {
    const s = this.sessions.get(sessionId);
    if (!s || s.tenantId !== tenantId || s.merchantId !== merchantId) {
      throw errors.notFound('Checkout session');
    }
    return this.refreshExpiry(s);
  }

  private computeCapabilities(
    session: CheckoutSessionRecord,
    profile?: MerchantPaymentProfile,
    terminal?: MerchantTerminalConfig,
    connectorHealth?: Array<{ connectorId: string; state: string }>,
    applePayProcessorUp = this.applePayProcessorUp.get(this.profileKey(session.tenantId, session.merchantId)) ?? false,
  ): CheckoutMethodCapability[] {
    const tMethods = terminal?.allowedMethods ?? ['card', 'upi', 'bank_transfer', 'wallet', 'subscription'];
    const tCurrencies = terminal?.allowedCurrencies ?? ['GBP', 'USD', 'EUR', 'INR'];
    const termActive = !terminal || terminal.status === 'ACTIVE';
    const kycOk = !profile || (profile.kycStatus === 'APPROVED' && profile.sandboxActive);
    const currencyOk = tCurrencies.includes(session.currency);

    const anyHealthyConnector = !connectorHealth || connectorHealth.length === 0 || connectorHealth.some(c =>
      (c.connectorId === (terminal?.preferredConnectorId ?? 'mockpsp-sandbox') ||
        (terminal?.fallbackConnectorIds ?? []).includes(c.connectorId)) && c.state !== 'open',
    );

    const specs: Array<{
      id: SandboxPaymentMethod;
      canonicalMethod: CanonicalPaymentMethod;
      label: string;
      requiresHostedFields?: boolean;
      requiresWalletEnvelope?: boolean;
    }> = [
      { id: 'MOCK_CARD', canonicalMethod: 'card', label: 'Card (Hosted Fields)', requiresHostedFields: true },
      { id: 'MOCK_WALLET', canonicalMethod: 'apple_pay', label: 'Apple Pay (TEST processor)', requiresWalletEnvelope: true },
      { id: 'MOCK_WALLET', canonicalMethod: 'apple_pay_simulator', label: 'Apple Pay SIMULATOR (sandbox, not Apple Pay)' },
      { id: 'MOCK_WALLET', canonicalMethod: 'google_pay', label: 'Google Pay SIMULATOR (sandbox, not Google Pay)' },
      { id: 'MOCK_UPI', canonicalMethod: 'upi', label: 'UPI / Instant Pay (India INR)', requiresHostedFields: true },
      { id: 'MOCK_NETBANKING', canonicalMethod: 'bank_transfer', label: 'Bank Transfer (FPS / SEPA / ACH / IMPS)', requiresHostedFields: true },
      { id: 'MOCK_WALLET', canonicalMethod: 'wallet', label: 'Digital Wallet (simulated sandbox wallet)', requiresWalletEnvelope: true },
      { id: 'MOCK_SUBSCRIPTION', canonicalMethod: 'subscription', label: 'Recurring Mandate (Sandbox)' },
    ];

    return specs.map(sp => {
      let enabled = true;
      let reasonIfDisabled: string | undefined;

      if (!kycOk) {
        enabled = false;
        reasonIfDisabled = 'Merchant KYC approval or sandbox activation required.';
      } else if (!termActive) {
        enabled = false;
        reasonIfDisabled = 'Merchant terminal is suspended or draft.';
      } else if (!currencyOk) {
        enabled = false;
        reasonIfDisabled = `Currency ${session.currency} is not permitted on this terminal.`;
      } else if (!anyHealthyConnector) {
        enabled = false;
        reasonIfDisabled = 'No healthy acquiring connector available for this terminal.';
      } else if (!session.allowedPaymentMethods.includes(sp.id)) {
        enabled = false;
        reasonIfDisabled = 'Not requested for this checkout session.';
      } else if (SIMULATED_WALLETS.has(sp.canonicalMethod) ? !tMethods.includes('wallet') && !tMethods.includes(sp.canonicalMethod) : !tMethods.includes(sp.canonicalMethod)) {
        // Wallet simulators are allowed wherever the terminal allows sandbox wallets.
        enabled = false;
        reasonIfDisabled = `Method ${sp.canonicalMethod} is disabled on this terminal.`;
      } else if (sp.canonicalMethod === 'upi' && session.currency !== 'INR') {
        enabled = false;
        reasonIfDisabled = 'UPI is available for INR currency only.';
      } else if (session.mandateTerms && sp.canonicalMethod !== 'card') {
        enabled = false;
        reasonIfDisabled = 'This checkout sets up recurring payments: pay with a card saved with the recurring authorization.';
      } else if (sp.canonicalMethod === 'apple_pay' && !this.applePayReady()) {
        enabled = false;
        reasonIfDisabled = this.applePayUnavailableReason();
      } else if (sp.canonicalMethod === 'apple_pay' && !applePayProcessorUp) {
        enabled = false;
        reasonIfDisabled = 'Apple Pay is unavailable: the Go execution engine has no Apple Pay payment processor registered (the Adyen TEST connector needs its credentials, OPEN_QUESTIONS Q43).';
      }

      return {
        id: sp.id,
        canonicalMethod: sp.canonicalMethod,
        label: sp.label,
        enabled,
        ...(reasonIfDisabled ? { reasonIfDisabled } : {}),
        ...(sp.requiresHostedFields ? { requiresHostedFields: true } : {}),
        ...(sp.requiresWalletEnvelope ? { requiresWalletEnvelope: true } : {}),
        sandboxOnly: true as const,
      };
    });
  }

  getHostedSessionView(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (!s) throw errors.notFound('Checkout session');
    const fresh = this.refreshExpiry(s);
    const payment = fresh.paymentId ? this.payments.get(fresh.paymentId) : undefined;
    const profile = this.profiles.get(this.profileKey(fresh.tenantId, fresh.merchantId));
    const terminal = this.terminals.get(this.profileKey(fresh.tenantId, fresh.merchantId));
    const availableMethods = this.computeCapabilities(fresh, profile, terminal);
    return {
      id: fresh.id,
      tenantId: fresh.tenantId,
      merchantName: fresh.merchantName,
      brandColor: fresh.brandColor,
      orderId: fresh.orderId,
      subtotalMinor: fresh.subtotalMinor,
      taxMinor: fresh.taxMinor,
      totalAmountMinor: fresh.totalAmountMinor,
      currency: fresh.currency,
      productDescription: fresh.productDescription,
      customerReference: fresh.customerReference,
      customerEmail: fresh.customerEmail,
      customerPhone: fresh.customerPhone,
      allowedPaymentMethods: fresh.allowedPaymentMethods,
      availableMethods,
      walletCapabilities: {
        applePay: this.applePayWallet(fresh, availableMethods.some(m => m.canonicalMethod === 'apple_pay' && m.enabled)),
        // No genuine Google Pay integration exists: the Google Pay option is a labelled simulator.
        googlePay: {
          sandboxOnly: true as const,
          simulator: true as const,
          enabled: availableMethods.some(m => m.canonicalMethod === 'google_pay' && m.enabled),
        },
      },
      status: fresh.status,
      paymentStatus: fresh.paymentStatus,
      paymentId: fresh.paymentId,
      failureReason: payment?.failureReason,
      retryCount: payment?.retryCount ?? 0,
      maxRetries: payment?.maxRetries ?? 3,
      expiresAt: fresh.expiresAt,
      cancelReturnUrl: buildOpaqueReturnUrl(fresh.cancelUrl, { sessionId: fresh.id, orderId: fresh.orderId, status: 'canceled' }),
      redirectUrl: fresh.status === 'COMPLETE'
        ? buildOpaqueReturnUrl(fresh.successUrl, { sessionId: fresh.id, orderId: fresh.orderId, status: 'succeeded' })
        : fresh.status === 'PENDING' && fresh.pendingUrl
          ? buildOpaqueReturnUrl(fresh.pendingUrl, { sessionId: fresh.id, orderId: fresh.orderId, status: 'pending' })
          : null,
      ...(fresh.mandateTerms ? { mandateTerms: { ...fresh.mandateTerms } } : {}),
      ...(fresh.mandate ? { mandateId: fresh.mandate.id, mandateStatus: fresh.mandate.status } : {}),
      ...(fresh.threeDsChallenge ? { threeDsChallenge: { id: fresh.threeDsChallenge.id, expiresAt: fresh.threeDsChallenge.expiresAt, instrumentLabel: fresh.threeDsChallenge.instrumentLabel ?? null, simulated: true as const } } : {}),
      billingAddressCollection: fresh.billingAddressCollection ?? 'auto',
      captureMethod: fresh.captureMethod === 'MANUAL' ? 'manual' as const : 'automatic' as const,
      paymentFailureCode: payment?.failureCode ?? null,
      livemode: false as const,
      // False only for a payment executed by a TEST processor through the Go engine (Apple Pay).
      simulated: payment ? payment.simulated : true,
    };
  }

  async resolveHostedSessionView(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (!s) throw errors.notFound('Checkout session');
    const profile = this.profiles.get(this.profileKey(s.tenantId, s.merchantId));
    const terminal = await this.getTerminalConfig(s.tenantId, s.merchantId, profile?.legalEntityId).catch(() => undefined);
    const connHealth = this.goEngine
      ? await this.goEngine.getConnectorsHealth(s.tenantId, s.merchantId).catch(() => undefined)
      : undefined;
    const apUp = await this.checkApplePayProcessor(s, profile?.legalEntityId);
    if (s.paymentId) await this.syncApplePayPayment(s.paymentId).catch(() => undefined);
    const base = this.getHostedSessionView(sessionId);
    const availableMethods = this.computeCapabilities(s, profile, terminal, connHealth, apUp);
    return {
      ...base,
      availableMethods,
      walletCapabilities: {
        applePay: this.applePayWallet(s, availableMethods.some(m => m.canonicalMethod === 'apple_pay' && m.enabled)),
        // No genuine Google Pay integration exists: the Google Pay option is a labelled simulator.
        googlePay: {
          sandboxOnly: true as const,
          simulator: true as const,
          enabled: availableMethods.some(m => m.canonicalMethod === 'google_pay' && m.enabled),
        },
      },
    };
  }

  verifyMerchantDomainOrigin(tenantId: string, merchantId: string, originRaw: string): string {
    let parsed: URL;
    try {
      parsed = new URL(originRaw.trim());
    } catch {
      throw new AppError(403, 'FORBIDDEN', 'Origin header must be a valid URL.');
    }
    if (!['https:', 'http:'].includes(parsed.protocol)) {
      throw new AppError(403, 'FORBIDDEN', 'Unsupported origin scheme.');
    }
    const hostNorm = normalizeDomain(parsed.host);
    const publicHost = (() => {
      try { return normalizeDomain(new URL(this.publicOrigin).host); } catch { return ''; }
    })();
    const isLoopback = ['localhost', '127.0.0.1'].includes(parsed.hostname.toLowerCase());
    if (hostNorm === publicHost || (this.allowLoopback && isLoopback)) {
      return parsed.origin;
    }
    const profile = this.profiles.get(this.profileKey(tenantId, merchantId));
    const allowed = profile?.allowedDomains.some(d => hostNorm === d || hostNorm.endsWith(`.${d}`)) ?? false;
    if (!allowed) {
      throw new AppError(403, 'FORBIDDEN', 'Origin domain is not registered for this merchant.');
    }
    if (parsed.protocol !== 'https:' && !(this.allowLoopback && isLoopback)) {
      throw new AppError(403, 'FORBIDDEN', 'Merchant origin must use HTTPS.');
    }
    return parsed.origin;
  }

  async createHostedTokenSession(sessionId: string, originRaw: string): Promise<CreatedTokenSessionView> {
    const view = await this.resolveHostedSessionView(sessionId);
    const s = this.sessions.get(sessionId);
    if (!s) throw errors.notFound('Checkout session');
    const verifiedOrigin = this.verifyMerchantDomainOrigin(s.tenantId, s.merchantId, originRaw);
    const enabledCanon = view.availableMethods.filter(m => m.enabled).map(m => m.canonicalMethod);
    // The vault tokenizes real instruments only; wallet simulators never reach it.
    const vaultCanon = enabledCanon.filter(m => m !== 'apple_pay_simulator');
    const methodTypes = vaultCanon.length > 0 ? vaultCanon : (['card'] as CanonicalPaymentMethod[]);
    return this.vault.createTokenSession({
      tenantId: s.tenantId,
      merchantId: s.merchantId,
      checkoutSessionId: s.id,
      allowedOrigin: verifiedOrigin,
      customerReference: s.customerReference,
      methodTypes,
      singleUseOnly: false,
    });
  }

  async tokenizeHostedInput(input: TokenizeSessionInput) {
    return this.vault.tokenizeFromSession(input);
  }

  async listHostedSavedMethods(sessionId: string): Promise<SavedPaymentMethodSummary[]> {
    const s = this.sessions.get(sessionId);
    if (!s) throw errors.notFound('Checkout session');
    if (!s.customerReference) return [];
    return this.vault.listSavedMethods(s.tenantId, s.merchantId, s.customerReference);
  }

  async revokeHostedSavedMethod(sessionId: string, paymentMethodId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) throw errors.notFound('Checkout session');
    await this.vault.revokeSavedMethod(s.tenantId, s.merchantId, paymentMethodId, 'buyer_checkout_revoke');
    await this.revokeMandatesForMethod(s.tenantId, s.merchantId, paymentMethodId, 'customer');
  }

  async updateHostedSavedMethod(sessionId: string, paymentMethodId: string, rawBody: Record<string, unknown>): Promise<SavedPaymentMethodSummary> {
    const s = this.sessions.get(sessionId);
    if (!s) throw errors.notFound('Checkout session');
    if (!s.customerReference) throw errors.notFound('Saved payment method');
    const parsed = z.object({ exp_month: z.number().int(), exp_year: z.number().int() }).strict().safeParse(rawBody);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Send exp_month and exp_year.');
    if (!this.vault.updateSavedCardExpiry) {
      throw new AppError(409, 'INVALID_STATE', 'Updating a saved card is not available with the configured vault.');
    }
    const updated = await this.vault.updateSavedCardExpiry(s.tenantId, s.merchantId, s.customerReference, paymentMethodId, parsed.data.exp_month, parsed.data.exp_year);
    this.audit(s.tenantId, s.merchantId, `checkout:${s.id}`, 'payment_method.updated', 'payment', paymentMethodId, { fields: ['exp_month', 'exp_year'] });
    return updated;
  }

  /**
   * Sandbox balance and ledger lines, derived on read from simulated payments and refunds. A read-only TEST
   * projection, not a ledger: no money moved, nothing is posted to BC-05 (the authoritative Go ledger).
   */
  sandboxBalance(tenantId: string, merchantId: string) {
    const lines: Array<{ id: string; occurredAt: string; account: 'sandbox_clearing' | 'merchant_balance' | 'merchant_pending'; direction: 'debit' | 'credit'; amountMinor: number; currency: string; paymentId: string; refundId?: string; description: string }> = [];
    const totals = new Map<string, { currency: string; availableMinor: number; pendingMinor: number; capturedMinor: number; refundedMinor: number }>();
    const t = (c: string) => {
      let v = totals.get(c);
      if (!v) { v = { currency: c, availableMinor: 0, pendingMinor: 0, capturedMinor: 0, refundedMinor: 0 }; totals.set(c, v); }
      return v;
    };
    const pair = (id: string, at: string, debit: 'sandbox_clearing' | 'merchant_balance', credit: 'sandbox_clearing' | 'merchant_balance', amount: number, currency: string, paymentId: string, description: string, refundId?: string) => {
      lines.push({ id: `${id}:dr`, occurredAt: at, account: debit, direction: 'debit', amountMinor: amount, currency, paymentId, ...(refundId ? { refundId } : {}), description });
      lines.push({ id: `${id}:cr`, occurredAt: at, account: credit, direction: 'credit', amountMinor: amount, currency, paymentId, ...(refundId ? { refundId } : {}), description });
    };
    for (const p of this.payments.values()) {
      if (p.tenantId !== tenantId || p.merchantId !== merchantId) continue;
      const tot = t(p.currency);
      if (p.status === 'AUTHORIZED' || p.status === 'PENDING') {
        tot.pendingMinor += p.amountMinor;
        continue;
      }
      if (!['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(p.status)) continue;
      tot.capturedMinor += p.amountMinor;
      pair(`led_${p.id}`, p.createdAt, 'sandbox_clearing', 'merchant_balance', p.amountMinor, p.currency, p.id, `Captured ${p.id}`);
      for (const r of p.refunds) {
        if (r.status !== 'SUCCEEDED') continue;
        tot.refundedMinor += r.amountMinor;
        pair(`led_${r.id}`, r.createdAt, 'merchant_balance', 'sandbox_clearing', r.amountMinor, p.currency, p.id, `Refund ${r.id}`, r.id);
      }
    }
    for (const v of totals.values()) v.availableMinor = v.capturedMinor - v.refundedMinor;
    lines.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
    return { balances: [...totals.values()], ledgerLines: lines, simulated: true as const, authoritative: false as const, source: 'sandbox_projection' as const, livemode: false as const };
  }

  async listMerchantSavedMethods(tenantId: string, merchantId: string, customerReference: string): Promise<SavedPaymentMethodSummary[]> {
    return this.vault.listSavedMethods(tenantId, merchantId, customerReference);
  }

  async revokeMerchantSavedMethod(tenantId: string, merchantId: string, paymentMethodId: string, actor: string): Promise<void> {
    await this.vault.revokeSavedMethod(tenantId, merchantId, paymentMethodId, `operator_revoked:${actor}`);
    this.audit(tenantId, merchantId, actor, 'payment_method.revoked', 'payment', paymentMethodId, { revokedBy: actor });
    await this.revokeMandatesForMethod(tenantId, merchantId, paymentMethodId, actor);
  }

  /**
   * Buyer payment submission. With an Idempotency-Key the same request returns the first result and never charges
   * twice; without one, a per-session in-flight lock still blocks a concurrent second submission.
   */
  async payHostedSession(sessionId: string, rawBody: Record<string, unknown>, idempotencyKey?: string) {
    const slot = idempotencyKey ? `pay:${sessionId}:${checkIdempotencyKey(idempotencyKey)}` : undefined;
    const { value } = await this.withIdempotency(slot, stableDigest(rawBody), () => this.payHostedSessionOnce(sessionId, rawBody));
    return value;
  }

  /**
   * Completes a simulated 3-D Secure challenge (sandbox stand-in for the issuer ACS; no real authentication).
   * authenticated: the stored payment request runs. failed: a declined attempt is recorded (the buyer may retry).
   * abandoned: the challenge is dropped and nothing is charged.
   */
  async completeThreeDsChallenge(sessionId: string, challengeId: string, rawBody: Record<string, unknown>) {
    const session = this.sessions.get(sessionId);
    if (!session) throw errors.notFound('Checkout session');
    const parsed = threeDsCompleteSchema.safeParse(rawBody);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid 3-D Secure result.');
    const challenge = session.threeDsChallenge;
    if (!challenge || challenge.id !== challengeId) {
      throw new AppError(409, 'INVALID_STATE', 'There is no pending 3-D Secure challenge for this checkout. Start the payment again.');
    }
    // Cleared before any await: a second (double-clicked) completion finds no challenge.
    session.threeDsChallenge = undefined;
    session.updatedAt = this.nowIso();
    const expired = Date.parse(challenge.expiresAt) <= this.now();
    this.audit(session.tenantId, session.merchantId, `checkout:${session.id}`, `three_ds.${expired ? 'expired' : parsed.data.result}`, 'checkout_session', session.id, {
      challengeId, simulated: true,
    });
    if (expired || parsed.data.result === 'abandoned') {
      if (this.pgStore) await this.pgStore.upsertSession(session);
      if (expired) throw new AppError(409, 'INVALID_STATE', 'The 3-D Secure challenge expired. Start the payment again.');
      return { session: this.getHostedSessionView(session.id) };
    }
    return this.payHostedSessionOnce(sessionId, challenge.request, { threeDs: { challengeId, result: parsed.data.result } });
  }

  private async payHostedSessionOnce(
    sessionId: string,
    rawBody: Record<string, unknown>,
    internal?: { threeDs?: { challengeId: string; result: 'authenticated' | 'failed' } },
  ) {
    const session = this.sessions.get(sessionId);
    if (!session) throw errors.notFound('Checkout session');
    this.refreshExpiry(session);
    if (session.status === 'EXPIRED') {
      throw new AppError(409, 'SESSION_EXPIRED', 'Checkout session has expired. Return to the merchant to start a new checkout.');
    }
    if (session.status === 'COMPLETE' || session.paymentStatus === 'PAID') {
      throw new AppError(409, 'INVALID_STATE', 'This checkout session has already been paid.');
    }
    if (session.status === 'CANCELED') {
      throw new AppError(409, 'INVALID_STATE', 'This checkout session was canceled.');
    }
    if (session.status === 'PROCESSING' || this.payLocks.has(session.id)) {
      throw new AppError(409, 'INVALID_STATE', 'A payment attempt is already processing.');
    }
    if (session.status === 'PENDING') {
      throw new AppError(409, 'INVALID_STATE', 'A payment for this checkout is awaiting confirmation. It cannot be paid again.');
    }

    assertNoRealCardData(rawBody);
    const parsed = hostedPaySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid payment submission', undefined,
        parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
    }
    const input = parsed.data;
    const isApplePay = input.method === 'apple_pay';
    const simulatedWallet = SIMULATED_WALLETS.has(input.method) ? (input.method === 'google_pay' ? 'google_pay' : 'apple_pay') : undefined;
    if (simulatedWallet) {
      if (!input.walletSimulation) throw new AppError(400, 'VALIDATION_FAILED', 'Choose a card in the simulated wallet sheet.');
      if (input.instrumentToken || input.authentication) {
        throw new AppError(400, 'VALIDATION_FAILED', 'The wallet simulator takes no payment token or 3-D Secure request.');
      }
    } else if (input.walletSimulation) {
      throw new AppError(400, 'VALIDATION_FAILED', 'walletSimulation is only for the Apple Pay and Google Pay simulators.');
    }
    if (isApplePay && input.scenario) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Outcome simulation is not available for Apple Pay; the payment processor decides the outcome.');
    }
    const mappedSandboxMethod = toSandboxMethod(input.method);
    if (!session.allowedPaymentMethods.includes(mappedSandboxMethod)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Selected payment method is not enabled for this checkout session.');
    }

    // Lock synchronously, before the first await, so a concurrent submission cannot pass the checks above.
    this.payLocks.add(session.id);
    const previousStatus = session.status;
    try {
      const capabilities = await this.resolveHostedSessionView(session.id);
      if ((['upi', 'apple_pay', 'apple_pay_simulator', 'google_pay', 'bank_transfer', 'card'] as string[]).includes(input.method)) {
        const mCap = capabilities.availableMethods.find(m => m.canonicalMethod === input.method);
        if (mCap && !mCap.enabled) {
          throw new AppError(403, 'FORBIDDEN', mCap.reasonIfDisabled ?? `${input.method} is not eligible for this session.`);
        }
      }
      if (session.mandateTerms) await this.assertRecurringConsent(session, input);
      if (input.billingAddress || session.billingAddressCollection === 'required') {
        if (!input.billingAddress) throw new AppError(400, 'VALIDATION_FAILED', 'Enter your billing address to pay.');
        const problems = validateBillingAddress(input.billingAddress, session.billingAddressCollection === 'required');
        if (problems.length > 0) {
          throw new AppError(400, 'VALIDATION_FAILED', `Check the billing ${problems.join(', ')} for ${input.billingAddress.country}.`);
        }
      }

      let payment = session.paymentId ? this.payments.get(session.paymentId) : undefined;
      if (payment && payment.retryCount >= payment.maxRetries) {
        throw new AppError(409, 'INVALID_STATE', 'Maximum payment retries exceeded for this checkout session.');
      }

      const isCard = input.method === 'card' || input.method === 'MOCK_CARD';
      if (input.authentication && !isCard) {
        throw new AppError(400, 'VALIDATION_FAILED', '3-D Secure applies to card payments only.');
      }
      if (isCard && !internal?.threeDs) {
        const peek = input.instrumentToken && this.vault.peekSummary
          ? await this.vault.peekSummary(session.tenantId, session.merchantId, input.instrumentToken)
          : undefined;
        if (input.authentication === 'challenge' || peek?.sandboxBehavior === 'three_ds_challenge') {
          const nowMs = this.now();
          const { authentication: _a, ...request } = rawBody;
          session.threeDsChallenge = {
            id: `tds_sbx_${randomBytes(12).toString('hex')}`,
            createdAt: new Date(nowMs).toISOString(),
            expiresAt: new Date(nowMs + 10 * 60_000).toISOString(),
            ...(peek?.last4 ? { instrumentLabel: `${peek.brand ?? 'card'} ••••${peek.last4}` } : {}),
            request,
          };
          session.updatedAt = this.nowIso();
          if (this.pgStore) await this.pgStore.upsertSession(session);
          this.audit(session.tenantId, session.merchantId, `checkout:${session.id}`, 'three_ds.challenge_required', 'checkout_session', session.id, {
            challengeId: session.threeDsChallenge.id, simulated: true,
          });
          return { session: this.getHostedSessionView(session.id) };
        }
      }
      if (payment?.outcomeUnknown) {
        throw new AppError(409, 'INVALID_STATE', 'The previous payment attempt has no confirmed outcome yet. It cannot be retried.');
      }

      const nowIso = this.nowIso();
      const paymentId = payment?.id ?? `pay_sbx_${randomUUID().replaceAll('-', '').slice(0, 18)}`;
      const nextRetry = payment ? payment.retryCount + 1 : 0;

      const attempt = isApplePay
        ? await this.authorizeApplePay(session, input, nextRetry)
        : internal?.threeDs?.result === 'failed'
          ? this.failedAuthenticationAttempt(session, input, nowIso)
          : await this.authorizeSimulated(session, input, paymentId, mappedSandboxMethod, nowIso);
      if (session.captureMethod === 'MANUAL' && attempt.simulated && (attempt.status === 'SUCCEEDED' || attempt.status === 'AUTHORIZED')) {
        // Authorization only (held by the Go engine when it processed the payment); the merchant captures or voids it.
        attempt.status = 'AUTHORIZED';
        attempt.captureMethod = 'MANUAL';
        attempt.capturedAmountMinor = 0;
      }

      payment = {
        id: paymentId,
        sessionId: session.id,
        merchantId: session.merchantId,
        tenantId: session.tenantId,
        orderId: session.orderId,
        amountMinor: session.totalAmountMinor,
        taxMinor: session.taxMinor,
        refundedAmountMinor: 0,
        currency: session.currency,
        method: mappedSandboxMethod,
        tokenSummary: attempt.tokenSummary,
        status: attempt.status,
        ...(attempt.scenario ? { scenario: attempt.scenario } : {}),
        processorName: attempt.processorName,
        processorReference: attempt.processorReference,
        ...(attempt.failureCode ? { failureCode: attempt.failureCode } : {}),
        ...(attempt.failureReason ? { failureReason: attempt.failureReason } : {}),
        retryCount: nextRetry,
        maxRetries: 3,
        reconciliation: attempt.reconciliation,
        refunds: payment?.refunds ?? [],
        ...(attempt.captureMethod ? { captureMethod: attempt.captureMethod } : {}),
        ...(attempt.capturedAmountMinor !== undefined ? { capturedAmountMinor: attempt.capturedAmountMinor } : {}),
        ...(attempt.outcomeUnknown ? { outcomeUnknown: true } : {}),
        ...(internal?.threeDs ? { authentication: { method: '3ds_sandbox' as const, result: internal.threeDs.result, challengeId: internal.threeDs.challengeId, simulated: true as const } } : {}),
        ...(input.billingAddress ? { billingAddress: input.billingAddress } : {}),
        ...(simulatedWallet && input.walletSimulation
          ? { walletSimulator: { provider: simulatedWallet, ...SIMULATED_WALLET_CARDS[input.walletSimulation.card], simulated: true as const } }
          : {}),
        createdAt: payment?.createdAt ?? nowIso,
        updatedAt: nowIso,
        livemode: false,
        simulated: attempt.simulated,
      };

      if (input.billingAddress) session.billingAddress = input.billingAddress;
      if (input.customerEmail) session.customerEmail = input.customerEmail;
      if (input.customerPhone) session.customerPhone = input.customerPhone;
      session.paymentId = payment.id;
      this.applyPaymentToSession(session, payment);
      this.payments.set(payment.id, payment);
      const newMandate = session.mandateTerms && !session.mandate && (payment.status === 'SUCCEEDED' || payment.status === 'AUTHORIZED')
        ? this.createMandateFromCheckout(session, payment, input.instrumentToken ?? '', nowIso)
        : undefined;
      if (newMandate) await this.registerMandateInEngine(newMandate);
      this.sessions.set(session.id, session);
      if (this.pgStore) {
        await this.pgStore.upsertPayment(payment);
        await this.pgStore.upsertSession(session);
      }

      this.audit(session.tenantId, session.merchantId, `checkout:${session.id}`, `payment.${payment.status.toLowerCase()}`, 'payment', payment.id, {
        sessionId: session.id,
        orderId: session.orderId,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        method: payment.method,
        retryCount: payment.retryCount,
        processor: payment.processorName,
        simulated: payment.simulated,
        ...(payment.outcomeUnknown ? { outcomeUnknown: true } : {}),
      });
      this.emitPaymentWebhooks(session, payment);
      if (newMandate) this.enqueueWebhook(session.tenantId, session.merchantId, 'mandate.created', mandateWebhookData(newMandate));

      return {
        session: this.getHostedSessionView(session.id),
        payment: structuredClone(payment),
      };
    } catch (err) {
      // Nothing reached a processor (validation or eligibility failure): the session may be paid again.
      if ((session.status as CheckoutSessionRecord['status']) === 'PROCESSING') {
        session.status = previousStatus;
        session.updatedAt = this.nowIso();
      }
      throw err;
    } finally {
      this.payLocks.delete(session.id);
    }
  }

  /** A simulated 3-D Secure failure: recorded as a declined attempt; no processor call, the token is not used. */
  private failedAuthenticationAttempt(session: CheckoutSessionRecord, input: z.infer<typeof hostedPaySchema>, nowIso: string): PaymentAttempt {
    return {
      status: 'FAILED',
      processorName: this.processor.id,
      processorReference: '',
      failureCode: 'authentication_failed',
      failureReason: '3-D Secure authentication failed (sandbox simulation). Try again or use another card.',
      reconciliation: this.reconciliation('', session, 'NOT_APPLICABLE', nowIso, this.processor.id),
      simulated: true,
      scenario: input.scenario ?? 'SUCCEEDED',
      tokenSummary: input.instrumentToken ? input.instrumentToken.slice(0, 48) : 'MOCK_CARD_SANDBOX_TOKEN',
    };
  }

  /** Mock sandbox processor (and the Go execution engine) for the non-Apple-Pay sandbox methods. */
  private async authorizeSimulated(
    session: CheckoutSessionRecord,
    input: z.infer<typeof hostedPaySchema>,
    paymentId: string,
    method: SandboxPaymentMethod,
    nowIso: string,
  ): Promise<PaymentAttempt> {
    let scenario: MockPaymentScenario = input.scenario ?? 'SUCCEEDED';
    let tokenSummary = input.instrumentToken ? input.instrumentToken.slice(0, 48) : `${method}_SANDBOX_TOKEN`;
    let recordedSummary: string | undefined;
    if (input.walletSimulation) {
      const c = SIMULATED_WALLET_CARDS[input.walletSimulation.card];
      tokenSummary = `${input.method}_SIMULATOR (${c.brand} ••••${c.last4})`;
    }
    if (input.instrumentToken && (input.instrumentToken.startsWith('pmt_') || input.instrumentToken.startsWith('pm_'))) {
      // Only consume inside BFF local Vault when not delegating remote GoExecutionEngine (cmd/execution consumes remotely).
      if (!this.goEngine) {
        const summary = await this.vault.verifyOrConsume(session.tenantId, session.merchantId, input.instrumentToken, paymentId);
        if (summary.methodType === 'apple_pay') {
          throw new AppError(400, 'VALIDATION_FAILED', 'Apple Pay tokens can only be used with the Apple Pay method.');
        }
        tokenSummary = `${input.instrumentToken} (${summary.brand ?? summary.methodType}${summary.last4 ? ` ••••${summary.last4}` : ''})`;
        // Documented test cards decide their own simulated outcome, whatever the selector says.
        const forced = summary.sandboxBehavior ? TEST_CARD_SCENARIOS[summary.sandboxBehavior] : undefined;
        if (forced) scenario = forced;
      } else {
        tokenSummary = input.instrumentToken;
        // cmd/execution consumes the token itself; a non-consuming look at the masked summary still lets a documented
        // decline test card decide its simulated outcome (an unreadable token is left for the engine to refuse).
        const peek = this.vault.peekSummary
          ? await this.vault.peekSummary(session.tenantId, session.merchantId, input.instrumentToken).catch(() => undefined)
          : undefined;
        const forced = peek?.sandboxBehavior ? TEST_CARD_SCENARIOS[peek.sandboxBehavior] : undefined;
        if (forced) scenario = forced;
        // The engine gets the bare token; the payment record shows the masked card like every other path.
        if (peek) recordedSummary = `${input.instrumentToken} (${peek.brand ?? peek.methodType}${peek.last4 ? ` ••••${peek.last4}` : ''})`;
      }
    }
    recordedSummary ??= tokenSummary;
    session.status = 'PROCESSING';
    session.updatedAt = nowIso;
    let res;
    try {
      res = await this.processor.authorizeAndCapture({
        paymentId,
        sessionId: session.id,
        merchantId: session.merchantId,
        tenantId: session.tenantId,
        orderId: session.orderId,
        amountMinor: session.totalAmountMinor,
        currency: session.currency,
        method,
        tokenSummary,
        scenario,
        nowIso,
        ...(this.goEngine && session.captureMethod === 'MANUAL' ? { manualCapture: true } : {}),
      });
    } catch (err) {
      if (err instanceof AppError && err.status < 500) throw err;
      if (err instanceof EngineNotReachedError) {
        // The request never reached the engine: nothing was authorized, so the buyer may try again.
        return {
          status: 'FAILED',
          processorName: this.processor.id,
          processorReference: '',
          failureCode: 'processor_unavailable',
          failureReason: 'The payment service is temporarily unavailable. You were not charged; please try again.',
          reconciliation: this.reconciliation('', session, 'NOT_APPLICABLE', nowIso, this.processor.id),
          simulated: true,
          scenario,
          tokenSummary: recordedSummary,
        };
      }
      // The processor call itself failed: the outcome is unknown, so no new attempt may be made.
      return {
        status: 'TIMED_OUT',
        processorName: this.processor.id,
        processorReference: '',
        failureCode: 'processor_unreachable',
        failureReason: 'The payment processor did not confirm the outcome.',
        reconciliation: this.reconciliation('', session, 'EXCEPTION', nowIso, this.processor.id),
        simulated: true,
        scenario,
        tokenSummary: recordedSummary,
        outcomeUnknown: true,
      };
    }
    return {
      status: res.status,
      processorName: this.processor.id,
      processorReference: res.processorReference,
      ...(res.failureCode ? { failureCode: res.failureCode } : {}),
      ...(res.failureReason ? { failureReason: res.failureReason } : {}),
      reconciliation: res.reconciliation,
      simulated: true,
      scenario,
      tokenSummary: recordedSummary,
    };
  }

  /**
   * Apple Pay: the vault-verified single-use token goes to the Go execution engine, which consumes it and runs the
   * payment through its TEST processor connector. The BFF sees neither Apple's payment data nor the processor.
   */
  private async authorizeApplePay(
    session: CheckoutSessionRecord,
    input: z.infer<typeof hostedPaySchema>,
    attempt: number,
  ): Promise<PaymentAttempt> {
    const execution = this.applePay.execution;
    if (!this.applePayReady() || !execution) {
      throw new AppError(503, 'INVALID_STATE', 'Apple Pay is not available.', this.applePayUnavailableReason());
    }
    const tokenRef = input.instrumentToken;
    if (!tokenRef || !tokenRef.startsWith('pmt_')) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Apple Pay requires a verified Apple Pay token reference (pmt_) from the vault.');
    }
    // Check (without consuming) that the vault verified this token as Apple Pay for this merchant, so a card token
    // cannot be submitted as Apple Pay. BC-03 consumes it, bound to the engine's payment intent.
    const summary = await this.vault.verifyOrConsume(session.tenantId, session.merchantId, tokenRef);
    if (summary.methodType !== 'apple_pay') {
      throw new AppError(400, 'VALIDATION_FAILED', 'The token is not a verified Apple Pay token.');
    }
    const tokenSummary = `${tokenRef} (${summary.brand ?? 'apple_pay'}${summary.last4 ? ` ••••${summary.last4}` : ''})`;
    const terminal = this.terminals.get(this.profileKey(session.tenantId, session.merchantId));
    const captureMethod = terminal?.defaultCaptureMethod === 'MANUAL' ? 'MANUAL' : 'AUTOMATIC';
    const nowIso = this.nowIso();
    session.status = 'PROCESSING';
    session.updatedAt = nowIso;
    // The seed names the checkout attempt, not the token: a retry of this attempt on any BFF instance or after a
    // restart replays the same engine intent, and a second token sent for the same attempt (e.g. a race between
    // two instances) is refused by the engine as an idempotency conflict instead of becoming a second charge.
    const result = await execution.authorizeApplePay(this.execScope(session), {
      tokenRef,
      amountMinor: session.totalAmountMinor,
      currency: session.currency,
      manualCapture: captureMethod === 'MANUAL',
      merchantReference: session.orderId,
      seed: `apple_pay:${session.tenantId}:${session.merchantId}:${session.id}:attempt:${attempt}`,
    });
    const base = { processorName: execution.id, simulated: false, tokenSummary, captureMethod } as const;
    if (result.kind === 'UNKNOWN') {
      return {
        ...base,
        status: 'TIMED_OUT',
        processorReference: result.intentId ?? '',
        failureCode: 'processor_timeout',
        failureReason: `${result.reason} The outcome will be taken from the payment engine.`,
        outcomeUnknown: true,
        reconciliation: this.reconciliation(result.intentId ?? '', session, 'EXCEPTION', nowIso, execution.id),
      };
    }
    const snap = result.snapshot;
    const view = this.intentToPayment(snap, captureMethod);
    return {
      ...base,
      status: view.status,
      processorReference: snap.intentId,
      ...(view.failureCode ? { failureCode: view.failureCode } : {}),
      ...(view.failureReason ? { failureReason: view.failureReason } : {}),
      ...(view.outcomeUnknown ? { outcomeUnknown: true } : {}),
      ...(view.status === 'SUCCEEDED' ? { capturedAmountMinor: snap.amountCapturedMinor || session.totalAmountMinor } : {}),
      ...(view.status === 'AUTHORIZED' ? { capturedAmountMinor: 0 } : {}),
      reconciliation: this.reconciliation(snap.intentId, session,
        view.status === 'SUCCEEDED' || view.status === 'AUTHORIZED' || view.status === 'PENDING' ? 'PENDING_SETTLEMENT'
          : view.outcomeUnknown ? 'EXCEPTION' : 'NOT_APPLICABLE', nowIso, execution.id),
    };
  }

  /** Maps a BC-03 intent to the BFF payment status for a payment that has not been captured or canceled yet. */
  private intentToPayment(snap: ExecutionIntentSnapshot, captureMethod: 'AUTOMATIC' | 'MANUAL'): {
    status: PaymentTransactionRecord['status']; failureCode?: string; failureReason?: string; outcomeUnknown?: boolean;
  } {
    switch (snap.status) {
      case 'succeeded':
      case 'partially_captured':
        return { status: 'SUCCEEDED' };
      case 'requires_capture':
        return { status: captureMethod === 'MANUAL' ? 'AUTHORIZED' : 'PENDING' };
      case 'canceled':
        return { status: 'CANCELED', failureCode: 'canceled', failureReason: 'The payment was canceled.' };
      case 'failed':
      case 'requires_payment_method':
      case 'expired':
        return { status: 'FAILED', failureCode: 'declined', failureReason: 'The payment was declined or could not be processed.' };
      case 'processing':
        return snap.operationResolution === 'unknown'
          ? { status: 'TIMED_OUT', failureCode: 'processor_timeout', failureReason: 'The payment processor has not confirmed the outcome yet.', outcomeUnknown: true }
          : { status: 'PENDING', failureCode: 'awaiting_processor_confirmation', failureReason: 'The payment processor has not confirmed the outcome yet.' };
      default:
        return { status: 'PENDING', failureCode: 'awaiting_processor_confirmation', failureReason: 'The payment processor has not confirmed the outcome yet.' };
    }
  }

  private execScope(rec: { tenantId: string; merchantId: string }): ExecutionScope {
    const profile = this.profiles.get(this.profileKey(rec.tenantId, rec.merchantId));
    return { tenantId: rec.tenantId, merchantId: rec.merchantId, ...(profile?.legalEntityId ? { legalEntityId: profile.legalEntityId } : {}) };
  }

  private async checkApplePayProcessor(rec: { tenantId: string; merchantId: string }, legalEntityId?: string): Promise<boolean> {
    const key = this.profileKey(rec.tenantId, rec.merchantId);
    if (!this.applePayReady() || !this.applePay.execution) {
      this.applePayProcessorUp.set(key, false);
      return false;
    }
    const up = await this.applePay.execution
      .applePayProcessorAvailable({ tenantId: rec.tenantId, merchantId: rec.merchantId, ...(legalEntityId ? { legalEntityId } : {}) })
      .catch(() => false);
    this.applePayProcessorUp.set(key, up);
    return up;
  }

  private reconciliation(
    reference: string,
    session: CheckoutSessionRecord,
    status: ReconciliationRecord['status'],
    nowIso: string,
    adapter: string,
  ): ReconciliationRecord {
    return {
      reference: reference ? `rec_${reference}` : `rec_pending_${session.id}`,
      status,
      processorAdapter: adapter,
      expectedAmountMinor: session.totalAmountMinor,
      settledAmountMinor: 0,
      currency: session.currency,
      recordedAt: nowIso,
    };
  }

  private applyPaymentToSession(session: CheckoutSessionRecord, payment: PaymentTransactionRecord): void {
    session.updatedAt = this.nowIso();
    switch (payment.status) {
      case 'SUCCEEDED':
        session.status = 'COMPLETE';
        session.paymentStatus = 'PAID';
        break;
      case 'AUTHORIZED':
      case 'CAPTURE_PENDING':
      case 'CANCEL_PENDING':
        session.status = 'COMPLETE';
        session.paymentStatus = 'PENDING';
        break;
      case 'PENDING':
        session.status = 'PENDING';
        session.paymentStatus = 'PENDING';
        break;
      case 'TIMED_OUT':
        session.status = payment.outcomeUnknown ? 'PENDING' : 'FAILED';
        session.paymentStatus = payment.outcomeUnknown ? 'PENDING' : 'FAILED';
        break;
      case 'CANCELED':
        session.status = 'CANCELED';
        session.paymentStatus = 'CANCELED';
        break;
      case 'REFUNDED':
        session.paymentStatus = 'REFUNDED';
        break;
      case 'PARTIALLY_REFUNDED':
        break;
      default:
        session.status = 'FAILED';
        session.paymentStatus = 'FAILED';
    }
  }

  private emitPaymentWebhooks(session: CheckoutSessionRecord, payment: PaymentTransactionRecord): void {
    const t = session.tenantId;
    const m = session.merchantId;
    if (payment.status === 'SUCCEEDED') {
      this.enqueueWebhook(t, m, 'payment.succeeded', {
        payment_id: payment.id,
        session_id: session.id,
        order_id: session.orderId,
        amount_minor: payment.amountMinor,
        currency: payment.currency,
        method: payment.method,
        status: payment.status,
      });
    }
    if (payment.status === 'SUCCEEDED' || payment.status === 'AUTHORIZED') {
      this.enqueueWebhook(t, m, 'checkout.session.completed', {
        session_id: session.id,
        payment_id: payment.id,
        order_id: session.orderId,
        amount_minor: session.totalAmountMinor,
        currency: session.currency,
        payment_status: session.paymentStatus,
        ...(session.mandate ? { mandate_id: session.mandate.id } : {}),
      });
    } else if (payment.status === 'PENDING' || (payment.status === 'TIMED_OUT' && payment.outcomeUnknown)) {
      this.enqueueWebhook(t, m, 'payment.pending', {
        payment_id: payment.id,
        session_id: session.id,
        order_id: session.orderId,
        amount_minor: payment.amountMinor,
        currency: payment.currency,
        status: payment.status,
      });
    } else if (payment.status === 'FAILED' || payment.status === 'TIMED_OUT') {
      this.enqueueWebhook(t, m, 'payment.failed', {
        payment_id: payment.id,
        session_id: session.id,
        order_id: session.orderId,
        failure_code: payment.failureCode,
        failure_reason: payment.failureReason,
        status: payment.status,
      });
    }
  }

  /** Idempotent execution: replays the stored result for a repeated key and refuses a key reused for another request. */
  private async withIdempotency<T>(slot: string | undefined, digest: string, run: () => Promise<T>): Promise<{ value: T; replay: boolean }> {
    if (!slot) return { value: await run(), replay: false };
    const nowMs = this.now();
    for (const [k, v] of this.requestIdempotency) {
      if (!v.inFlight && nowMs - v.at > 24 * 3_600_000) this.requestIdempotency.delete(k);
    }
    const existing = this.requestIdempotency.get(slot);
    if (existing) {
      if (existing.digest !== digest) {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used for a different request.');
      }
      if (existing.inFlight) {
        throw new AppError(409, 'INVALID_STATE', 'A request with this Idempotency-Key is still being processed.');
      }
      return { value: structuredClone(existing.result) as T, replay: true };
    }
    const entry: { digest: string; result?: unknown; inFlight: boolean; at: number } = { digest, inFlight: true, at: nowMs };
    this.requestIdempotency.set(slot, entry);
    try {
      const value = await run();
      entry.result = structuredClone(value);
      entry.inFlight = false;
      return { value, replay: false };
    } catch (err) {
      // Requests that failed before anything was recorded may be retried with the same key.
      this.requestIdempotency.delete(slot);
      throw err;
    }
  }

  // ---- Apple Pay readiness, merchant validation and processor webhooks ----

  /** Apple Pay needs the merchant certificate, the Go execution engine and the isolated Go vault. */
  applePayReady(): boolean {
    return Boolean(this.applePay.config && this.applePay.execution && this.vault.kind === 'remote-go');
  }

  private applePayUnavailableReason(): string {
    const reasons = [...this.applePay.missing];
    if (!this.applePay.execution) reasons.push('Apple Pay runs in the Go execution engine: set GO_EXECUTION_URL (or ZP_EXECUTION_URL) and the service credentials.');
    if (this.vault.kind !== 'remote-go') reasons.push('Apple Pay tokens must be kept by the isolated Go vault: set ZP_VAULT_URL and ZP_VAULT_PUBLIC_URL.');
    return reasons.length > 0
      ? `Apple Pay needs the Apple Pay merchant certificate and payment processor credentials: ${reasons.join(' ')}`
      : 'Apple Pay is not configured.';
  }

  applePayStatus() {
    const cfg = this.applePay.config;
    return {
      ready: this.applePayReady(),
      merchantIdentifier: cfg?.merchantIdentifier ?? null,
      domain: cfg?.domain ?? null,
      wellKnownPath: '/.well-known/apple-developer-merchantid-domain-association',
      domainAssociationConfigured: Boolean(this.applePay.domainAssociation),
      merchantIdentityCertificateConfigured: Boolean(cfg),
      execution: this.applePay.execution?.id ?? null,
      missing: this.applePayReady() ? [] : [this.applePayUnavailableReason()],
      liveCertificatesActive: false,
    };
  }

  applePayDomainAssociation(): string | undefined {
    return this.applePay.domainAssociation;
  }

  private applePayWallet(session: CheckoutSessionRecord, enabled: boolean) {
    const cfg = this.applePay.config;
    const available = enabled && this.applePayReady() && Boolean(cfg);
    if (!available || !cfg) {
      return { sandboxOnly: true as const, enabled, available: false, unavailableReason: enabled ? this.applePayUnavailableReason() : 'Apple Pay is not enabled for this checkout.' };
    }
    return {
      sandboxOnly: true as const,
      enabled,
      available: true,
      paymentRequest: {
        countryCode: cfg.countryCode,
        currencyCode: session.currency,
        supportedNetworks: cfg.supportedNetworks,
        merchantCapabilities: cfg.merchantCapabilities,
        total: { label: session.merchantName, amount: minorToDecimal(session.totalAmountMinor, session.currency), type: 'final' as const },
      },
    };
  }

  async createApplePayMerchantSession(sessionId: string, origin: string, validationUrl: unknown): Promise<Record<string, unknown>> {
    const session = this.sessions.get(sessionId);
    if (!session) throw errors.notFound('Checkout session');
    this.refreshExpiry(session);
    if (session.status !== 'OPEN' && session.status !== 'FAILED') {
      throw new AppError(409, 'INVALID_STATE', 'This checkout session cannot start an Apple Pay payment.');
    }
    const cfg = this.applePay.config;
    if (!cfg || !this.applePayReady()) {
      throw new AppError(503, 'INVALID_STATE', 'Apple Pay is not available.', this.applePayUnavailableReason());
    }
    const view = await this.resolveHostedSessionView(sessionId);
    if (!view.availableMethods.some(m => m.canonicalMethod === 'apple_pay' && m.enabled)) {
      throw new AppError(403, 'FORBIDDEN', 'Apple Pay is not enabled for this checkout session.');
    }
    try {
      const merchantSession = await requestMerchantSession(String(validationUrl ?? ''), origin, cfg, this.applePay.merchantSessionTransport);
      this.audit(session.tenantId, session.merchantId, `checkout:${session.id}`, 'apple_pay.merchant_session.created', 'checkout_session', session.id, {});
      return merchantSession;
    } catch (err) {
      if (err instanceof MerchantValidationError) {
        throw new AppError(err.status, err.status === 403 ? 'FORBIDDEN' : err.status === 400 ? 'VALIDATION_FAILED' : 'INTERNAL', 'Apple Pay merchant validation failed.', err.message);
      }
      throw err;
    }
  }

  /**
   * Brings an Apple Pay payment up to date with the Go execution engine, which owns the outcome (processor
   * webhooks go to BC-04, not to the BFF). Skips payments with an operation in flight on this instance.
   * Returns true when the record changed.
   */
  async syncApplePayPayment(paymentId: string): Promise<boolean> {
    const p = this.payments.get(paymentId);
    const execution = this.applePay.execution;
    if (!p || !execution || !this.isProcessorPayment(p) || !p.processorReference || this.paymentLocks.has(p.id)) return false;
    const pendingRefunds = p.refunds.filter(r => r.status === 'PENDING' && r.processorReference);
    const open = p.outcomeUnknown || ['PENDING', 'TIMED_OUT', 'CAPTURE_PENDING', 'CANCEL_PENDING'].includes(p.status);
    if (!open && pendingRefunds.length === 0) return false;
    const scope = this.execScope(p);
    const nowIso = this.nowIso();
    let changed = false;
    if (open) {
      const snap = await execution.getIntent(scope, p.processorReference);
      changed = this.applyIntentSnapshot(p, snap, nowIso) || changed;
    }
    for (const r of pendingRefunds) {
      const rs = await execution.getRefund(scope, r.processorReference);
      if (rs.status === 'succeeded') {
        r.status = 'SUCCEEDED';
        r.updatedAt = nowIso;
        p.refundedAmountMinor += r.amountMinor;
        p.status = p.refundedAmountMinor >= p.amountMinor ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
        this.enqueueWebhook(p.tenantId, p.merchantId, 'payment.refunded', {
          refund_id: r.id, payment_id: p.id, session_id: p.sessionId, order_id: p.orderId,
          amount_minor: r.amountMinor, currency: p.currency, status: p.status,
        });
        this.audit(p.tenantId, p.merchantId, `engine:${execution.id}`, 'payment.refunded', 'refund', r.id, { paymentId: p.id, amountMinor: r.amountMinor });
        changed = true;
      } else if (rs.status === 'failed' || rs.status === 'canceled') {
        r.status = 'FAILED';
        r.failureReason = 'The payment processor did not complete the refund.';
        r.updatedAt = nowIso;
        this.audit(p.tenantId, p.merchantId, `engine:${execution.id}`, 'payment.refund_failed', 'refund', r.id, { paymentId: p.id });
        changed = true;
      }
    }
    if (!changed) return false;
    p.updatedAt = nowIso;
    const session = this.sessions.get(p.sessionId);
    if (session) {
      this.applyPaymentToSession(session, p);
      if (this.pgStore) await this.pgStore.upsertSession(session);
    }
    if (this.pgStore) await this.pgStore.upsertPayment(p);
    return true;
  }

  /** Syncs every open Apple Pay payment (pending outcomes, captures, cancels, refunds). */
  async syncPendingApplePayPayments(): Promise<number> {
    let n = 0;
    for (const p of [...this.payments.values()]) {
      if (await this.syncApplePayPayment(p.id).catch(() => false)) n++;
    }
    return n;
  }

  /** Polls the engine for open Apple Pay payments. Returns a stop function. */
  startApplePayStatusSync(intervalMs = 15_000): () => void {
    const t = setInterval(() => { void this.syncPendingApplePayPayments(); }, intervalMs);
    t.unref();
    return () => clearInterval(t);
  }

  private applyIntentSnapshot(p: PaymentTransactionRecord, snap: ExecutionIntentSnapshot, nowIso: string): boolean {
    const execution = this.applePay.execution;
    const actor = `engine:${execution?.id ?? 'go'}`;
    if (snap.amountMinor !== p.amountMinor || snap.currency !== p.currency) {
      if (p.reconciliation.status === 'EXCEPTION') return false;
      p.reconciliation = { ...p.reconciliation, status: 'EXCEPTION', recordedAt: nowIso };
      this.audit(p.tenantId, p.merchantId, actor, 'payment.processor_mismatch', 'payment', p.id, { detail: 'engine amount or currency differs from the payment' });
      return true;
    }
    const before = p.status;
    const wasOpenAuth = p.outcomeUnknown || p.status === 'PENDING' || p.status === 'TIMED_OUT';
    const session = this.sessions.get(p.sessionId);
    const clearFailure = () => {
      delete p.failureCode;
      delete p.failureReason;
    };
    if (wasOpenAuth) {
      const view = this.intentToPayment(snap, p.captureMethod ?? 'AUTOMATIC');
      if (view.status === p.status && Boolean(view.outcomeUnknown) === Boolean(p.outcomeUnknown)) return false;
      p.status = view.status;
      if (view.outcomeUnknown) p.outcomeUnknown = true;
      else delete p.outcomeUnknown;
      if (view.failureCode) {
        p.failureCode = view.failureCode;
        p.failureReason = view.failureReason ?? '';
      } else clearFailure();
      if (p.status === 'SUCCEEDED') p.capturedAmountMinor = snap.amountCapturedMinor || p.amountMinor;
      if (p.status === 'AUTHORIZED') p.capturedAmountMinor = 0;
      p.reconciliation = {
        ...p.reconciliation,
        reference: `rec_${snap.intentId}`,
        status: p.status === 'SUCCEEDED' || p.status === 'AUTHORIZED' ? 'PENDING_SETTLEMENT' : p.outcomeUnknown ? 'EXCEPTION' : 'NOT_APPLICABLE',
        recordedAt: nowIso,
      };
      this.audit(p.tenantId, p.merchantId, actor, `payment.${p.status.toLowerCase()}`, 'payment', p.id, { previous: before, engineStatus: snap.status });
      if (session) {
        this.applyPaymentToSession(session, p);
        this.emitPaymentWebhooks(session, p);
      }
      return true;
    }
    if (p.status === 'CAPTURE_PENDING') {
      if (snap.status === 'succeeded' || snap.status === 'partially_captured') {
        p.status = 'SUCCEEDED';
        p.capturedAmountMinor = snap.amountCapturedMinor || p.amountMinor;
        delete p.pendingOperation;
        clearFailure();
        this.audit(p.tenantId, p.merchantId, actor, 'payment.captured', 'payment', p.id, {});
        this.enqueueWebhook(p.tenantId, p.merchantId, 'payment.succeeded', {
          payment_id: p.id, session_id: p.sessionId, order_id: p.orderId, amount_minor: p.amountMinor, currency: p.currency, method: p.method, status: p.status,
        });
        return true;
      }
      if (snap.status === 'requires_capture' && snap.operationResolution === 'certain_negative') {
        p.status = 'AUTHORIZED';
        delete p.pendingOperation;
        p.failureCode = 'capture_failed';
        p.failureReason = 'The payment processor could not capture the payment.';
        this.audit(p.tenantId, p.merchantId, actor, 'payment.capture_failed', 'payment', p.id, {});
        return true;
      }
      return false;
    }
    if (p.status === 'CANCEL_PENDING') {
      if (snap.status === 'canceled') {
        p.status = 'CANCELED';
        delete p.pendingOperation;
        p.reconciliation = { ...p.reconciliation, status: 'NOT_APPLICABLE', recordedAt: nowIso };
        this.audit(p.tenantId, p.merchantId, actor, 'payment.canceled', 'payment', p.id, {});
        return true;
      }
      if (snap.status === 'requires_capture' && snap.operationResolution === 'certain_negative') {
        p.status = 'AUTHORIZED';
        delete p.pendingOperation;
        p.failureCode = 'cancel_failed';
        p.failureReason = 'The payment processor could not cancel the authorization.';
        this.audit(p.tenantId, p.merchantId, actor, 'payment.cancel_failed', 'payment', p.id, {});
        return true;
      }
    }
    return false;
  }

  // ---- Recurring mandates (TEST): consent at checkout, merchant-initiated charges later ----

  /** A recurring checkout must be paid with a card saved under exactly this checkout's authorization text. */
  private async assertRecurringConsent(session: CheckoutSessionRecord, input: z.infer<typeof hostedPaySchema>): Promise<void> {
    const terms = session.mandateTerms;
    if (!terms) return;
    if (!['card', 'MOCK_CARD'].includes(input.method)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'This checkout sets up recurring payments: pay with a card.');
    }
    const tok = input.instrumentToken ?? '';
    if (!tok.startsWith('pm_')) {
      throw new AppError(400, 'VALIDATION_FAILED', 'This checkout sets up recurring payments: save the card and accept the recurring authorization.');
    }
    const saved = (await this.vault.listSavedMethods(session.tenantId, session.merchantId, session.customerReference)).find(m => m.id === tok);
    if (!saved || saved.status !== 'ACTIVE' || saved.consentPurpose !== terms.consentText) {
      throw new AppError(400, 'VALIDATION_FAILED', 'The saved card does not carry this checkout\'s recurring authorization. Save the card again and accept the terms shown.');
    }
  }

  private createMandateFromCheckout(session: CheckoutSessionRecord, payment: PaymentTransactionRecord, paymentMethodId: string, nowIso: string): PaymentMandateRecord {
    const terms = session.mandateTerms;
    if (!terms) throw new AppError(500, 'INTERNAL', 'Checkout has no recurring terms.');
    const mandate: PaymentMandateRecord = {
      id: `mdt_sbx_${createHash('sha256').update(`${session.tenantId}|${session.id}`).digest('hex').slice(0, 24)}`,
      tenantId: session.tenantId,
      merchantId: session.merchantId,
      customerReference: session.customerReference,
      paymentMethodId,
      instrumentSummary: payment.tokenSummary.replace(/^\S+\s*/, '') || payment.tokenSummary,
      currency: session.currency,
      maxAmountMinor: terms.maxAmountMinor,
      interval: terms.interval,
      description: terms.description,
      consentText: terms.consentText,
      consentTextSha256: createHash('sha256').update(terms.consentText).digest('hex'),
      consentedAt: nowIso,
      sourceSessionId: session.id,
      sourcePaymentId: payment.id,
      status: 'ACTIVE',
      createdAt: nowIso,
      updatedAt: nowIso,
      livemode: false,
    };
    session.mandate = mandate;
    this.audit(session.tenantId, session.merchantId, `checkout:${session.id}`, 'mandate.created', 'payment', mandate.id, {
      paymentMethodId, maxAmountMinor: mandate.maxAmountMinor, interval: mandate.interval, consentTextSha256: mandate.consentTextSha256,
    });
    return mandate;
  }

  /**
   * Records the mandate in Go BC-03 (idempotent on the BFF mandate id). The buyer's payment already went through, so a
   * failure here does not undo the checkout: the mandate stays unregistered and the first charge registers it again.
   */
  private async registerMandateInEngine(mandate: PaymentMandateRecord): Promise<boolean> {
    if (!this.mandateEngine || mandate.engineMandateId) return true;
    try {
      const out = await this.mandateEngine.createMandate({ tenantId: mandate.tenantId, merchantId: mandate.merchantId }, {
        paymentMethodId: mandate.paymentMethodId, customerReference: mandate.customerReference, currency: mandate.currency,
        maxAmountMinor: mandate.maxAmountMinor, interval: mandate.interval, description: mandate.description,
        consentText: mandate.consentText, consentedAt: mandate.consentedAt,
      }, deterministicUuid(`${mandate.tenantId}|${mandate.id}:create`));
      mandate.engineMandateId = out.id;
      this.audit(mandate.tenantId, mandate.merchantId, 'system:mandates', 'mandate.engine_registered', 'payment', mandate.id, { engineMandateId: out.id });
      return true;
    } catch (err) {
      this.audit(mandate.tenantId, mandate.merchantId, 'system:mandates', 'mandate.engine_registration_failed', 'payment', mandate.id, {
        status: err instanceof AppError ? err.status : 0,
      });
      return false;
    }
  }

  private findMandate(tenantId: string, merchantId: string, mandateId: string): { session: CheckoutSessionRecord; mandate: PaymentMandateRecord } {
    for (const s of this.sessions.values()) {
      if (s.mandate?.id === mandateId && s.tenantId === tenantId && s.merchantId === merchantId) return { session: s, mandate: s.mandate };
    }
    throw errors.notFound('Mandate');
  }

  getMandate(tenantId: string, merchantId: string, mandateId: string) {
    return mandateView(this.findMandate(tenantId, merchantId, mandateId).mandate);
  }

  listMandates(tenantId: string, merchantId: string, customerReference?: string) {
    return [...this.sessions.values()]
      .flatMap(s => (s.mandate && s.tenantId === tenantId && s.merchantId === merchantId
        && (!customerReference || s.mandate.customerReference === customerReference) ? [mandateView(s.mandate)] : []));
  }

  /** Revoking twice returns the revoked mandate. Later charges are refused. */
  async revokeMandate(tenantId: string, merchantId: string, mandateId: string, actor: string) {
    const { session, mandate } = this.findMandate(tenantId, merchantId, mandateId);
    if (mandate.status !== 'REVOKED') {
      // The engine is told first: if it cannot be reached the revoke fails and can be retried, so the two never disagree.
      if (this.mandateEngine && mandate.engineMandateId) {
        await this.mandateEngine.revokeMandate({ tenantId, merchantId }, mandate.engineMandateId, deterministicUuid(`${tenantId}|${mandate.id}:revoke`));
      }
      await this.markMandateRevoked(session, mandate, actor);
    }
    return mandateView(mandate);
  }

  private async markMandateRevoked(session: CheckoutSessionRecord, mandate: PaymentMandateRecord, actor: string) {
    const nowIso = this.nowIso();
    mandate.status = 'REVOKED';
    mandate.revokedAt = nowIso;
    mandate.revokedBy = actor;
    mandate.updatedAt = nowIso;
    if (this.pgStore) await this.pgStore.upsertSession(session);
    this.audit(mandate.tenantId, mandate.merchantId, actor, 'mandate.revoked', 'payment', mandate.id, {});
    this.enqueueWebhook(mandate.tenantId, mandate.merchantId, 'mandate.revoked', mandateWebhookData(mandate));
  }

  private async revokeMandatesForMethod(tenantId: string, merchantId: string, paymentMethodId: string, actor: string) {
    for (const s of this.sessions.values()) {
      const m = s.mandate;
      if (m && m.status === 'ACTIVE' && m.tenantId === tenantId && m.merchantId === merchantId && m.paymentMethodId === paymentMethodId) {
        // The vault has already revoked the card, which the engine checks at confirm; telling it as well is best effort.
        if (this.mandateEngine && m.engineMandateId) {
          await this.mandateEngine.revokeMandate({ tenantId, merchantId }, m.engineMandateId, deterministicUuid(`${tenantId}|${m.id}:revoke`)).catch(() => undefined);
        }
        await this.markMandateRevoked(s, m, actor);
      }
    }
  }

  /**
   * Merchant-initiated charge under an active mandate (e.g. a subscription renewal). An Idempotency-Key is required:
   * the payment id is derived from the mandate and the key, so a retry (also after a restart, with PostgreSQL
   * persistence) returns the first result and never charges twice. Concurrent charges on one mandate are refused.
   */
  async chargeMandate(
    auth: { profile: MerchantPaymentProfile; credential: { id: string } },
    mandateId: string,
    rawBody: Record<string, unknown>,
    idempotencyKey: string | undefined,
  ): Promise<{ payment: PaymentTransactionRecord; idempotentReplay: boolean }> {
    if (!idempotencyKey) throw new AppError(400, 'VALIDATION_FAILED', 'Idempotency-Key header is required for merchant-initiated charges.');
    const key = checkIdempotencyKey(idempotencyKey);
    const parsed = mandateChargeSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid mandate charge', undefined,
        parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
    }
    const input = parsed.data;
    // With the Go engine, BC-03/BC-04 decide the outcome from the saved card; the engine's frozen intent contract
    // carries no per-charge outcome selector. Refuse a requested non-success outcome rather than ignore it and
    // charge (found by the full-stack verification, 2026-12-23). Declines come from the documented test cards.
    if (this.mandateEngine && input.scenario && input.scenario !== 'SUCCEEDED') {
      throw new AppError(400, 'VALIDATION_FAILED', 'The sandbox scenario selector is not available for mandate charges on the Go payment engine; nothing was charged. Save test card 4000 0000 0000 0341 to simulate declined renewals.');
    }
    const { profile, credential } = auth;
    const { session, mandate } = this.findMandate(profile.tenantId, profile.merchantId, mandateId);
    const digest = stableDigest({ mandateId, ...input });
    const paymentId = `pay_sbx_m${createHash('sha256').update(`${profile.tenantId}|${mandateId}|${key}`).digest('hex').slice(0, 20)}`;
    const existing = this.payments.get(paymentId);
    if (existing) {
      if (existing.requestDigest !== digest) {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used for a different charge.');
      }
      return { payment: structuredClone(existing), idempotentReplay: true };
    }
    const lock = `mandate:${mandateId}`;
    if (this.payLocks.has(lock)) throw new AppError(409, 'INVALID_STATE', 'Another charge on this mandate is being processed.');
    this.payLocks.add(lock);
    try {
      if (mandate.status !== 'ACTIVE') throw new AppError(409, 'INVALID_STATE', 'The mandate has been revoked; the customer must authorize again.');
      // One charge per order under a mandate: a second key for the same order (e.g. a retried renewal) is refused
      // unless every earlier attempt for that order failed.
      const sameOrder = [...this.payments.values()].find(p => p.mandateId === mandateId && p.orderId === input.orderId && p.status !== 'FAILED');
      if (sameOrder) {
        throw new AppError(409, 'INVALID_STATE', `Order ${input.orderId} was already charged under this mandate (${sameOrder.id}, ${sameOrder.status}).`);
      }
      if (input.amountMinor > mandate.maxAmountMinor) {
        throw new AppError(400, 'VALIDATION_FAILED', `Amount exceeds the authorized maximum of ${mandate.maxAmountMinor} minor units per charge.`);
      }
      // The saved card must still be active (revoked or expired cards end the mandate).
      let summary;
      try {
        summary = await this.vault.verifyOrConsume(mandate.tenantId, mandate.merchantId, mandate.paymentMethodId);
      } catch (err) {
        if (err instanceof AppError && err.status === 409) await this.markMandateRevoked(session, mandate, 'system:payment_method_unusable');
        throw err;
      }
      const nowIso = this.nowIso();
      // Documented decline test cards keep declining on merchant-initiated charges (off-session: no 3-D Secure).
      const scenario: MockPaymentScenario = (summary.sandboxBehavior ? MANDATE_TEST_CARD_SCENARIOS[summary.sandboxBehavior] : undefined) ?? input.scenario ?? 'SUCCEEDED';
      const tokenSummary = `${mandate.paymentMethodId} (${summary.brand ?? summary.methodType}${summary.last4 ? ` ••••${summary.last4}` : ''})`;
      let res: { status: PaymentTransactionRecord['status']; processorReference: string; failureCode?: string; failureReason?: string;
        reconciliation?: PaymentTransactionRecord['reconciliation'] } | undefined;
      let outcomeUnknown = false;
      if (this.mandateEngine) {
        if (!(await this.registerMandateInEngine(mandate))) {
          throw new AppError(503, 'INTERNAL', 'The payment engine could not record this mandate yet. Retry the charge with the same Idempotency-Key.');
        }
        if (this.pgStore) await this.pgStore.upsertSession(session);
        try {
          const out = await this.mandateEngine.chargeUnderMandate({ tenantId: mandate.tenantId, merchantId: mandate.merchantId }, {
            engineMandateId: mandate.engineMandateId ?? '', paymentMethodId: mandate.paymentMethodId, amountMinor: input.amountMinor,
            currency: mandate.currency, orderId: input.orderId,
          }, `${mandate.tenantId}|${paymentId}`);
          res = {
            status: out.status, processorReference: out.intentId,
            ...(out.status === 'FAILED' ? { failureCode: 'acquirer_declined', failureReason: 'Payment declined by the Go connector simulator.' } : {}),
            reconciliation: this.reconciliation(out.intentId, session, out.status === 'SUCCEEDED' ? 'MATCHED' : out.status === 'FAILED' ? 'NOT_APPLICABLE' : 'PENDING_SETTLEMENT', nowIso, 'ZOIKO_GO_EXECUTION_ENGINE'),
          };
        } catch (err) {
          // The engine refuses a revoked mandate (409): end it here too. Other refusals are returned unchanged.
          if (err instanceof AppError && err.status === 409) await this.markMandateRevoked(session, mandate, 'system:engine_mandate_revoked');
          if (err instanceof AppError && err.status < 500) throw err;
          if (err instanceof EngineNotReachedError) {
            throw new AppError(503, 'INTERNAL', 'The payment engine is unavailable. Nothing was charged; retry with the same Idempotency-Key.');
          }
          outcomeUnknown = true;
        }
      } else try {
        res = await this.processor.authorizeAndCapture({
          paymentId,
          sessionId: mandate.sourceSessionId,
          merchantId: mandate.merchantId,
          tenantId: mandate.tenantId,
          orderId: input.orderId,
          amountMinor: input.amountMinor,
          currency: mandate.currency,
          method: 'MOCK_CARD',
          tokenSummary,
          scenario,
          nowIso,
        });
      } catch (err) {
        if (err instanceof AppError && err.status < 500) throw err;
        outcomeUnknown = true;
      }
      const payment: PaymentTransactionRecord = {
        id: paymentId,
        sessionId: '',
        merchantId: mandate.merchantId,
        tenantId: mandate.tenantId,
        orderId: input.orderId,
        amountMinor: input.amountMinor,
        taxMinor: 0,
        refundedAmountMinor: 0,
        currency: mandate.currency,
        method: 'MOCK_CARD',
        tokenSummary,
        status: res ? res.status : 'TIMED_OUT',
        scenario,
        processorName: this.mandateEngine ? 'ZOIKO_GO_EXECUTION_ENGINE' : this.processor.id,
        processorReference: res?.processorReference ?? '',
        ...(res?.failureCode ? { failureCode: res.failureCode } : {}),
        ...(res?.failureReason ? { failureReason: res.failureReason } : {}),
        ...(outcomeUnknown ? { failureCode: 'processor_unreachable', failureReason: 'The payment processor did not confirm the outcome.', outcomeUnknown: true } : {}),
        retryCount: 0,
        maxRetries: 0,
        reconciliation: res?.reconciliation ?? this.reconciliation('', session, 'EXCEPTION', nowIso, this.processor.id),
        refunds: [],
        initiator: 'merchant',
        mandateId,
        requestDigest: digest,
        createdAt: nowIso,
        updatedAt: nowIso,
        livemode: false,
        simulated: true,
      };
      this.payments.set(payment.id, payment);
      if (this.pgStore) await this.pgStore.upsertPayment(payment);
      this.audit(mandate.tenantId, mandate.merchantId, `api_key:${credential.id}`, `payment.${payment.status.toLowerCase()}`, 'payment', payment.id, {
        mandateId, initiator: 'merchant', amountMinor: payment.amountMinor, currency: payment.currency, simulated: true,
      });
      const base = { payment_id: payment.id, mandate_id: mandateId, initiator: 'merchant', order_id: payment.orderId, amount_minor: payment.amountMinor, currency: payment.currency, status: payment.status };
      if (payment.status === 'SUCCEEDED') this.enqueueWebhook(mandate.tenantId, mandate.merchantId, 'payment.succeeded', { ...base, method: payment.method });
      else if (payment.status === 'FAILED') this.enqueueWebhook(mandate.tenantId, mandate.merchantId, 'payment.failed', { ...base, failure_code: payment.failureCode, failure_reason: payment.failureReason });
      else this.enqueueWebhook(mandate.tenantId, mandate.merchantId, 'payment.pending', base);
      return { payment: structuredClone(payment), idempotentReplay: false };
    } finally {
      this.payLocks.delete(lock);
    }
  }

  async cancelHostedSession(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) throw errors.notFound('Checkout session');
    this.refreshExpiry(session);
    if (session.status === 'COMPLETE') {
      throw new AppError(409, 'INVALID_STATE', 'Completed payment cannot be canceled from checkout.');
    }
    session.status = 'CANCELED';
    session.paymentStatus = 'CANCELED';
    session.updatedAt = this.nowIso();
    if (session.paymentId) {
      const payment = this.payments.get(session.paymentId);
      if (payment) {
        payment.status = 'CANCELED';
        payment.updatedAt = session.updatedAt;
        if (this.pgStore) await this.pgStore.upsertPayment(payment);
      }
    }
    if (this.pgStore) await this.pgStore.upsertSession(session);
    this.audit(session.tenantId, session.merchantId, `checkout:${session.id}`, 'checkout.session.canceled', 'checkout_session', session.id, {
      orderId: session.orderId,
    });
    return this.getHostedSessionView(session.id);
  }

  getMerchantPayment(tenantId: string, merchantId: string, paymentId: string): PaymentTransactionRecord {
    const p = this.payments.get(paymentId);
    if (!p || p.tenantId !== tenantId || p.merchantId !== merchantId) {
      throw errors.notFound('Payment');
    }
    return structuredClone(p);
  }

  /**
   * Refund. One refund per payment at a time (in-flight lock), pending refunds stay reserved against the
   * refundable amount, and an Idempotency-Key replays the first result instead of refunding again.
   */
  async refundPayment(
    tenantId: string,
    merchantId: string,
    paymentId: string,
    actor: string,
    rawBody: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<PaymentTransactionRecord> {
    const slot = idempotencyKey ? `refund:${tenantId}:${merchantId}:${checkIdempotencyKey(idempotencyKey)}` : undefined;
    const { value } = await this.withIdempotency(slot, stableDigest({ paymentId, rawBody }), () =>
      this.withPaymentLock(paymentId, () => this.refundPaymentOnce(tenantId, merchantId, paymentId, actor, rawBody, idempotencyKey)));
    return value;
  }

  private async withPaymentLock<T>(paymentId: string, run: () => Promise<T>): Promise<T> {
    if (this.paymentLocks.has(paymentId)) {
      throw new AppError(409, 'INVALID_STATE', 'Another operation on this payment is already in progress.');
    }
    this.paymentLocks.add(paymentId);
    try {
      return await run();
    } finally {
      this.paymentLocks.delete(paymentId);
    }
  }

  /** Apple Pay payments run in the Go execution engine (never simulated). */
  private isProcessorPayment(p: PaymentTransactionRecord): boolean {
    return Boolean(this.applePay.execution && p.processorName === this.applePay.execution.id && !p.simulated);
  }

  private async refundPaymentOnce(
    tenantId: string,
    merchantId: string,
    paymentId: string,
    actor: string,
    rawBody: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<PaymentTransactionRecord> {
    const p = this.payments.get(paymentId);
    if (!p || p.tenantId !== tenantId || p.merchantId !== merchantId) {
      throw errors.notFound('Payment');
    }
    if (p.status === 'AUTHORIZED') {
      throw new AppError(409, 'INVALID_STATE', 'This payment is authorized but not captured. Cancel the authorization instead of refunding.');
    }
    if (p.status !== 'SUCCEEDED' && p.status !== 'PARTIALLY_REFUNDED') {
      throw new AppError(409, 'INVALID_STATE', 'Only succeeded payments can be refunded.');
    }
    const parsed = refundSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid refund payload.');
    }
    const reserved = p.refunds.filter(r => r.status === 'PENDING').reduce((sum, r) => sum + r.amountMinor, 0);
    const remaining = p.amountMinor - p.refundedAmountMinor - reserved;
    if (remaining <= 0) {
      throw new AppError(409, 'INVALID_STATE', reserved > 0
        ? 'The rest of this payment is already reserved by refunds awaiting processor confirmation.'
        : 'This payment has been fully refunded.');
    }
    const refundAmount = parsed.data.amountMinor ?? remaining;
    if (refundAmount <= 0 || refundAmount > remaining) {
      throw new AppError(400, 'VALIDATION_FAILED', `Refund amount must be between 1 and ${remaining} minor units.`);
    }

    const nowIso = this.nowIso();
    const refundId = `ref_sbx_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

    if (this.isProcessorPayment(p)) {
      const execution = this.applePay.execution;
      if (!execution) throw new AppError(503, 'INVALID_STATE', 'The payment engine is not configured.');
      // The engine enforces the refundable amount in PostgreSQL across every BFF instance; the seed makes a retry
      // (same client key, or the same refund state) replay instead of refunding twice.
      const seed = idempotencyKey ? `refund:${p.id}:key:${idempotencyKey}` : `refund:${p.id}:auto:${p.refunds.length}:${refundAmount}`;
      let rs;
      try {
        rs = await execution.refundIntent(this.execScope(p), p.processorReference, refundAmount, parsed.data.reason, seed);
      } catch (err) {
        if (err instanceof AppError && err.status >= 500) {
          throw new AppError(503, 'INTERNAL', 'The refund outcome is unknown. Retry with the same Idempotency-Key; it will not refund twice.');
        }
        throw err;
      }
      const status = rs.status === 'succeeded' ? 'SUCCEEDED' : rs.status === 'failed' || rs.status === 'canceled' ? 'FAILED' : 'PENDING';
      p.refunds.push({
        id: refundId,
        paymentId: p.id,
        amountMinor: refundAmount,
        currency: p.currency,
        reason: parsed.data.reason,
        status,
        processorReference: rs.refundId,
        ...(status === 'FAILED' ? { failureReason: 'The payment processor did not complete the refund.' } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
        simulated: false,
      });
      if (status === 'SUCCEEDED') {
        p.refundedAmountMinor += refundAmount;
        p.status = p.refundedAmountMinor >= p.amountMinor ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
      }
      p.updatedAt = nowIso;
      if (this.pgStore) await this.pgStore.upsertPayment(p);
      this.audit(tenantId, merchantId, actor, status === 'SUCCEEDED' ? 'payment.refunded' : 'payment.refund_requested', 'refund', refundId, {
        paymentId: p.id,
        amountMinor: refundAmount,
        engineRefund: rs.refundId,
      });
      return structuredClone(p);
    }

    const procRes = await this.processor.refund({
      refundId,
      paymentId: p.id,
      tenantId,
      merchantId,
      processorReference: p.processorReference,
      amountMinor: refundAmount,
      currency: p.currency,
      reason: parsed.data.reason,
      nowIso,
    });
    if (procRes.status !== 'SUCCEEDED') {
      throw new AppError(502, 'INTERNAL', 'Simulated refund failed.');
    }

    p.refundedAmountMinor += refundAmount;
    p.status = p.refundedAmountMinor >= p.amountMinor ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
    p.updatedAt = nowIso;
    p.refunds.push({
      id: refundId,
      paymentId: p.id,
      amountMinor: refundAmount,
      currency: p.currency,
      reason: parsed.data.reason,
      status: 'SUCCEEDED',
      processorReference: procRes.processorReference,
      createdAt: nowIso,
      simulated: true,
    });

    const session = this.sessions.get(p.sessionId);
    if (session && p.status === 'REFUNDED') {
      session.paymentStatus = 'REFUNDED';
      session.updatedAt = nowIso;
      if (this.pgStore) await this.pgStore.upsertSession(session);
    }
    if (this.pgStore) await this.pgStore.upsertPayment(p);

    this.audit(tenantId, merchantId, actor, 'payment.refunded', 'refund', refundId, {
      paymentId: p.id,
      amountMinor: refundAmount,
      totalRefundedMinor: p.refundedAmountMinor,
    });
    this.enqueueWebhook(tenantId, merchantId, 'payment.refunded', {
      refund_id: refundId,
      payment_id: p.id,
      session_id: p.sessionId,
      order_id: p.orderId,
      amount_minor: refundAmount,
      currency: p.currency,
      status: p.status,
    });
    return structuredClone(p);
  }

  /** Captures a manually captured (AUTHORIZED) processor payment in full. The CAPTURE webhook decides the outcome. */
  async capturePayment(
    tenantId: string,
    merchantId: string,
    paymentId: string,
    actor: string,
    rawBody: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<PaymentTransactionRecord> {
    const slot = idempotencyKey ? `capture:${tenantId}:${merchantId}:${checkIdempotencyKey(idempotencyKey)}` : undefined;
    const { value } = await this.withIdempotency(slot, stableDigest({ paymentId, rawBody }), () =>
      this.withPaymentLock(paymentId, () => this.modifyAuthorization('capture', tenantId, merchantId, paymentId, actor, rawBody, idempotencyKey)));
    return value;
  }

  /** Cancels (voids) an AUTHORIZED processor payment. The CANCELLATION webhook decides the outcome. */
  async cancelPayment(
    tenantId: string,
    merchantId: string,
    paymentId: string,
    actor: string,
    idempotencyKey?: string,
  ): Promise<PaymentTransactionRecord> {
    const slot = idempotencyKey ? `cancel:${tenantId}:${merchantId}:${checkIdempotencyKey(idempotencyKey)}` : undefined;
    const { value } = await this.withIdempotency(slot, stableDigest({ paymentId }), () =>
      this.withPaymentLock(paymentId, () => this.modifyAuthorization('cancel', tenantId, merchantId, paymentId, actor, {}, idempotencyKey)));
    return value;
  }

  /**
   * Sandbox manual capture: capture all or part of a simulated authorization (the rest is released), or void it.
   * Runs under the payment lock; a second capture or void finds the payment no longer AUTHORIZED.
   */
  private async modifySimulatedAuthorization(
    kind: 'capture' | 'cancel', p: PaymentTransactionRecord, actor: string, rawBody: Record<string, unknown>,
  ): Promise<PaymentTransactionRecord> {
    if (p.status !== 'AUTHORIZED') {
      throw new AppError(409, 'INVALID_STATE', `Only an authorized, uncaptured payment can be ${kind === 'capture' ? 'captured' : 'canceled'} (status ${p.status}).`);
    }
    const session = p.sessionId ? this.sessions.get(p.sessionId) : undefined;
    const engineHeld = Boolean(this.goEngine && p.processorName === this.goEngine.id && p.processorReference.startsWith('pi_'));
    if (kind === 'capture') {
      const parsed = captureSchema.safeParse(rawBody);
      if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid capture payload.');
      const amount = parsed.data.amountMinor ?? p.amountMinor;
      if (amount < 1 || amount > p.amountMinor) {
        throw new AppError(400, 'VALIDATION_FAILED', `Capture amount must be between 1 and ${p.amountMinor} minor units.`);
      }
      if (engineHeld && amount !== p.amountMinor) {
        throw new AppError(400, 'VALIDATION_FAILED', `Only a full capture of ${p.amountMinor} minor units is supported.`);
      }
    }
    if (engineHeld && this.goEngine) {
      // The Go engine holds the authorization: it captures or voids it first; the BFF records the result.
      const settled = await this.goEngine.settleAuthorization(
        { tenantId: p.tenantId, merchantId: p.merchantId }, kind, p.processorReference, p.amountMinor, `${p.tenantId}|${p.id}`,
      ).catch(err => {
        if (err instanceof AppError && err.status < 500) throw err;
        throw new AppError(503, 'INTERNAL', `The payment engine did not confirm the ${kind === 'capture' ? 'capture' : 'cancellation'}. Retry; it will not be applied twice.`);
      });
      const expected = kind === 'capture' ? 'succeeded' : 'canceled';
      if (settled.status !== expected) {
        throw new AppError(409, 'INVALID_STATE', `The payment engine reports the authorization as ${settled.status}.`);
      }
    }
    const nowIso = this.nowIso();
    if (kind === 'capture') {
      const amount = captureSchema.parse(rawBody).amountMinor ?? p.amountMinor;
      if (amount < p.amountMinor) p.authorizedAmountMinor = p.amountMinor;
      p.amountMinor = amount;
      p.capturedAmountMinor = amount;
      p.status = 'SUCCEEDED';
      p.reconciliation = { ...p.reconciliation, status: 'MATCHED', expectedAmountMinor: amount, settledAmountMinor: amount, recordedAt: nowIso };
    } else {
      p.status = 'CANCELED';
      p.capturedAmountMinor = 0;
      p.reconciliation = { ...p.reconciliation, status: 'NOT_APPLICABLE', settledAmountMinor: 0, recordedAt: nowIso };
    }
    p.updatedAt = nowIso;
    if (session) {
      session.paymentStatus = kind === 'capture' ? 'PAID' : 'CANCELED';
      session.updatedAt = nowIso;
    }
    if (this.pgStore) {
      await this.pgStore.upsertPayment(p);
      if (session) await this.pgStore.upsertSession(session);
    }
    this.audit(p.tenantId, p.merchantId, actor, kind === 'capture' ? 'payment.captured' : 'payment.canceled', 'payment', p.id, {
      amountMinor: p.amountMinor, ...(p.authorizedAmountMinor ? { authorizedAmountMinor: p.authorizedAmountMinor } : {}), simulated: true,
    });
    const base = { payment_id: p.id, session_id: p.sessionId, order_id: p.orderId, amount_minor: p.amountMinor, currency: p.currency, status: p.status, capture_method: 'manual' };
    this.enqueueWebhook(p.tenantId, p.merchantId, kind === 'capture' ? 'payment.succeeded' : 'payment.canceled', { ...base, method: p.method });
    return structuredClone(p);
  }

  private async modifyAuthorization(
    kind: 'capture' | 'cancel',
    tenantId: string,
    merchantId: string,
    paymentId: string,
    actor: string,
    rawBody: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<PaymentTransactionRecord> {
    const p = this.payments.get(paymentId);
    if (!p || p.tenantId !== tenantId || p.merchantId !== merchantId) throw errors.notFound('Payment');
    if (p.simulated && p.captureMethod === 'MANUAL') return this.modifySimulatedAuthorization(kind, p, actor, rawBody);
    if (!this.isProcessorPayment(p)) {
      throw new AppError(409, 'INVALID_STATE', `Only payments authorized by the TEST payment processor can be ${kind === 'capture' ? 'captured' : 'canceled'} separately.`);
    }
    if (p.status !== 'AUTHORIZED') {
      throw new AppError(409, 'INVALID_STATE', `Only an authorized, uncaptured payment can be ${kind === 'capture' ? 'captured' : 'canceled'} (status ${p.status}).`);
    }
    if (kind === 'capture') {
      const parsed = captureSchema.safeParse(rawBody);
      if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid capture payload.');
      if (parsed.data.amountMinor !== undefined && parsed.data.amountMinor !== p.amountMinor) {
        throw new AppError(400, 'VALIDATION_FAILED', `Only a full capture of ${p.amountMinor} minor units is supported.`);
      }
    }
    const execution = this.applePay.execution;
    if (!execution) throw new AppError(503, 'INVALID_STATE', 'The payment engine is not configured.');
    const opId = `${kind === 'capture' ? 'cap' : 'can'}_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    // A full capture or a cancel happens once per payment; BC-03 refuses a second one on any instance.
    const seed = `${kind}:${p.id}:${idempotencyKey ? `key:${idempotencyKey}` : 'auto'}`;
    let snap: ExecutionIntentSnapshot | undefined;
    try {
      snap = kind === 'capture'
        ? await execution.captureIntent(this.execScope(p), p.processorReference, p.amountMinor, seed)
        : await execution.cancelIntent(this.execScope(p), p.processorReference, seed);
    } catch (err) {
      if (!(err instanceof AppError) || err.status < 500) {
        this.audit(tenantId, merchantId, actor, `payment.${kind}_rejected`, 'payment', p.id, { reason: err instanceof Error ? err.message : 'rejected' });
        throw err;
      }
      // No answer: the request may have reached the engine; record it as pending and let the sync settle it.
    }
    const nowIso = this.nowIso();
    p.status = kind === 'capture' ? 'CAPTURE_PENDING' : 'CANCEL_PENDING';
    p.pendingOperation = { id: opId, kind, requestedAt: nowIso };
    delete p.failureCode;
    delete p.failureReason;
    p.updatedAt = nowIso;
    const session = this.sessions.get(p.sessionId);
    if (session) {
      this.applyPaymentToSession(session, p);
      if (this.pgStore) await this.pgStore.upsertSession(session);
    }
    if (this.pgStore) await this.pgStore.upsertPayment(p);
    this.audit(tenantId, merchantId, actor, `payment.${kind}_requested`, 'payment', p.id, {
      operationId: opId,
      ...(snap ? {} : { outcomeUnknown: true }),
    });
    // The engine may already know the result (e.g. a processor that answers synchronously).
    if (snap && this.applyIntentSnapshot(p, snap, nowIso)) {
      if (session) {
        this.applyPaymentToSession(session, p);
        if (this.pgStore) await this.pgStore.upsertSession(session);
      }
      if (this.pgStore) await this.pgStore.upsertPayment(p);
    }
    return structuredClone(p);
  }

  async addWebhookEndpoint(
    tenantId: string,
    merchantId: string,
    actor: string,
    rawBody: Record<string, unknown>,
  ): Promise<{ endpoint: Omit<MerchantWebhookEndpoint, 'secretCurrent' | 'secretPrevious'>; signingSecretOnce: string }> {
    const profile = this.profiles.get(this.profileKey(tenantId, merchantId));
    if (!profile) throw errors.notFound('Merchant payment profile');
    const parsed = webhookCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid webhook endpoint configuration', undefined,
        parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
    }
    const urlCheck = validateWebhookEndpointUrl(parsed.data.url, this.allowLoopback);
    if (!urlCheck.ok) {
      throw new AppError(400, 'VALIDATION_FAILED', urlCheck.reason ?? 'Invalid webhook URL');
    }

    const secret = newWebhookSecret();
    const id = `whe_sbx_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const nowIso = this.nowIso();
    const endpoint: MerchantWebhookEndpoint = {
      id,
      merchantId,
      tenantId,
      url: parsed.data.url,
      description: parsed.data.description,
      events: parsed.data.events,
      secretMasked: maskWebhookSecret(secret),
      secretCurrent: secret,
      status: 'ACTIVE',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.webhooks.set(id, endpoint);
    if (this.pgStore) await this.pgStore.upsertWebhookEndpoint(endpoint);
    this.audit(tenantId, merchantId, actor, 'webhook_endpoint.created', 'webhook', id, { events: endpoint.events });
    const { secretCurrent: _sc, secretPrevious: _sp, ...safe } = endpoint;
    return { endpoint: safe, signingSecretOnce: secret };
  }

  async rotateWebhookSecret(tenantId: string, merchantId: string, endpointId: string, actor: string) {
    const endpoint = this.webhooks.get(endpointId);
    if (!endpoint || endpoint.tenantId !== tenantId || endpoint.merchantId !== merchantId) {
      throw errors.notFound('Webhook endpoint');
    }
    const nextSecret = newWebhookSecret();
    endpoint.secretPrevious = endpoint.secretCurrent;
    endpoint.previousSecretExpiresAt = new Date(this.now() + 24 * 60 * 60 * 1000).toISOString();
    endpoint.secretCurrent = nextSecret;
    endpoint.secretMasked = maskWebhookSecret(nextSecret);
    endpoint.updatedAt = this.nowIso();
    if (this.pgStore) await this.pgStore.upsertWebhookEndpoint(endpoint);
    this.audit(tenantId, merchantId, actor, 'webhook_endpoint.secret_rotated', 'webhook', endpointId, {});
    const { secretCurrent: _sc, secretPrevious: _sp, ...safe } = endpoint;
    return { endpoint: safe, signingSecretOnce: nextSecret };
  }

  async toggleWebhookEndpoint(tenantId: string, merchantId: string, endpointId: string, enabled: boolean, actor: string) {
    const endpoint = this.webhooks.get(endpointId);
    if (!endpoint || endpoint.tenantId !== tenantId || endpoint.merchantId !== merchantId) {
      throw errors.notFound('Webhook endpoint');
    }
    endpoint.status = enabled ? 'ACTIVE' : 'DISABLED';
    endpoint.updatedAt = this.nowIso();
    if (this.pgStore) await this.pgStore.upsertWebhookEndpoint(endpoint);
    this.audit(tenantId, merchantId, actor, enabled ? 'webhook_endpoint.enabled' : 'webhook_endpoint.disabled', 'webhook', endpointId, {});
    const { secretCurrent: _sc, secretPrevious: _sp, ...safe } = endpoint;
    return safe;
  }

  enqueueWebhook(tenantId: string, merchantId: string, eventType: MerchantWebhookEventType, data: Record<string, unknown>): void {
    const matching = [...this.webhooks.values()].filter(
      e => e.tenantId === tenantId && e.merchantId === merchantId && e.status !== 'DISABLED' && e.events.includes(eventType),
    );
    // `simulated` reflects the payment: sandbox scenarios are simulated, Apple Pay through the Go engine is not.
    const paymentId = typeof data.payment_id === 'string' ? data.payment_id : undefined;
    const simulated = paymentId ? (this.payments.get(paymentId)?.simulated ?? true) : true;
    for (const ep of matching) {
      const env = this.dispatcher.buildEnvelope(merchantId, eventType, {
        ...data,
        livemode: false,
        simulated,
      });
      const p = this.dispatcher.deliver(ep, env, log => {
        this.deliveries.set(log.id, log);
        if (log.status === 'DEAD_LETTER') ep.status = 'FAILING';
        else if (log.status === 'DELIVERED') ep.status = 'ACTIVE';
        if (this.pgStore) void this.pgStore.upsertWebhookDelivery(log).catch(() => undefined);
      }).finally(() => {
        this.pendingDeliveries.delete(p);
      });
      this.pendingDeliveries.add(p);
    }
  }

  async flushWebhooks(): Promise<void> {
    while (this.pendingDeliveries.size > 0) {
      await Promise.all([...this.pendingDeliveries]);
    }
  }

  async retryDelivery(tenantId: string, merchantId: string, deliveryId: string, actor: string): Promise<WebhookDeliveryLog> {
    const existing = this.deliveries.get(deliveryId);
    if (!existing || existing.tenantId !== tenantId || existing.merchantId !== merchantId) {
      throw errors.notFound('Webhook delivery');
    }
    const ep = this.webhooks.get(existing.endpointId);
    if (!ep) throw errors.notFound('Webhook endpoint');
    const env = this.dispatcher.buildEnvelope(merchantId, existing.eventType, {
      replayed_from_delivery: deliveryId,
      original_event_id: existing.eventId,
      livemode: false,
      simulated: true,
    });
    this.audit(tenantId, merchantId, actor, 'webhook_delivery.retried', 'webhook', deliveryId, { endpointId: ep.id });
    const log = await this.dispatcher.deliver(ep, env, upd => {
      this.deliveries.set(upd.id, upd);
      if (this.pgStore) void this.pgStore.upsertWebhookDelivery(upd).catch(() => undefined);
    });
    return log;
  }

  listSessions(tenantId: string, merchantId: string): CheckoutSessionRecord[] {
    return [...this.sessions.values()]
      .filter(s => s.tenantId === tenantId && s.merchantId === merchantId)
      .map(s => this.refreshExpiry(s))
      .reverse();
  }

  listPayments(tenantId: string, merchantId: string): PaymentTransactionRecord[] {
    return [...this.payments.values()]
      .filter(p => p.tenantId === tenantId && p.merchantId === merchantId)
      .map(p => structuredClone(p))
      .reverse();
  }

  listWebhooks(tenantId: string, merchantId: string) {
    return [...this.webhooks.values()]
      .filter(w => w.tenantId === tenantId && w.merchantId === merchantId)
      .map(({ secretCurrent: _sc, secretPrevious: _sp, ...rest }) => structuredClone(rest));
  }

  listDeliveries(tenantId: string, merchantId: string): WebhookDeliveryLog[] {
    return [...this.deliveries.values()]
      .filter(d => d.tenantId === tenantId && d.merchantId === merchantId)
      .map(d => structuredClone(d))
      .reverse();
  }

  listAuditLogs(tenantId: string, merchantId: string): PaymentAuditEntry[] {
    return this.auditLogs
      .filter(a => a.tenantId === tenantId && a.merchantId === merchantId)
      .map(a => structuredClone(a));
  }

  async getTerminalConfig(tenantId: string, merchantId: string, legalEntityId?: string): Promise<MerchantTerminalConfig> {
    if (this.goEngine) {
      const cfg = await this.goEngine.getTerminal(tenantId, merchantId, legalEntityId);
      this.terminals.set(this.profileKey(tenantId, merchantId), cfg);
      return structuredClone(cfg);
    }
    const key = this.profileKey(tenantId, merchantId);
    const existing = this.terminals.get(key);
    if (existing) return structuredClone(existing);
    const def: MerchantTerminalConfig = {
      terminalId: `trm_sbx_${merchantId.replace(/[^a-z0-9]/gi, '').slice(0, 16)}`,
      merchantId,
      tenantId,
      displayLabel: 'Sandbox Primary Terminal',
      statementDescriptor: 'ZOIKOPAY*SANDBOX',
      mcc: '5999',
      allowedCurrencies: ['GBP', 'USD', 'EUR', 'INR'],
      allowedMethods: ['card', 'upi', 'bank_transfer', 'wallet', 'subscription'],
      defaultCaptureMethod: 'AUTOMATIC',
      preferredConnectorId: 'mockpsp-sandbox',
      fallbackConnectorIds: ['direct-bank-sim', 'domestic-rail-sim'],
      maxRetryAttempts: 2,
      resolutionDeadlineSeconds: 300,
      liveEnabled: false,
      paymentsEnabled: false,
      status: 'ACTIVE',
      policyVersion: 'pol_sbx_v1',
    };
    this.terminals.set(key, def);
    return structuredClone(def);
  }

  async updateTerminalConfig(
    tenantId: string,
    merchantId: string,
    actor: string,
    rawBody: Record<string, unknown>,
  ): Promise<MerchantTerminalConfig> {
    const parsed = terminalUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid terminal configuration payload.', undefined,
        parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
    }
    if (parsed.data.liveEnabled) {
      throw new AppError(403, 'ENVIRONMENT_NOT_PERMITTED', 'Live terminal activation is blocked', 'Real-money acquiring remains locked until licensing and bank certifications complete.');
    }
    const dedupFallbacks = [...new Set(parsed.data.fallbackConnectorIds)].filter(c => c !== parsed.data.preferredConnectorId);
    let saved: MerchantTerminalConfig;
    if (this.goEngine) {
      saved = await this.goEngine.upsertTerminal(tenantId, merchantId, {
        ...parsed.data,
        fallbackConnectorIds: dedupFallbacks,
        liveEnabled: false,
      });
    } else {
      const prev = await this.getTerminalConfig(tenantId, merchantId);
      saved = {
        ...prev,
        ...parsed.data,
        fallbackConnectorIds: dedupFallbacks,
        liveEnabled: false,
        policyVersion: `pol_trm_${Math.floor(this.now() / 1000)}`,
      };
    }
    this.terminals.set(this.profileKey(tenantId, merchantId), saved);
    this.audit(tenantId, merchantId, actor, 'terminal.updated', 'terminal', saved.terminalId, {
      preferredConnectorId: saved.preferredConnectorId,
      fallbackConnectorIds: saved.fallbackConnectorIds,
      defaultCaptureMethod: saved.defaultCaptureMethod,
    });
    return structuredClone(saved);
  }
}
