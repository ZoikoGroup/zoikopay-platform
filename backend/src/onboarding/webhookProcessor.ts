import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AppError } from '../types/errors.js';
import type { Application } from './service.js';
import type { Repository } from './repository.js';
type AppCheck = Application['checks'][number];
import type { Governance } from './verificationGate.js';
import { DEFAULT_GOVERNANCE, providerGate } from './verificationGate.js';
import { VerificationRuntime } from './verificationRuntime.js';
import { TruliooRuntime, truliooInputs } from './trulioo.js';
import { CashfreeRuntime, authenticateCashfreeCallback, CASHFREE_SECUREID_EVENT_TYPES, type ParsedCashfreeCallback } from './cashfree.js';
import {
  NonSandboxEventError,
  NonSandboxTruliooEventError,
  authenticateTruliooCallback,
  verifySumsubWebhook,
  type ParsedSumsubWebhook,
  type VerifiedTruliooCallback,
} from './providerSecurity.js';
import { loadWebhookConfig, type WebhookProvider, type WebhookRuntimeConfig } from './webhookConfig.js';
import { compareDate, compareIdentifier, compareName } from './matching.js';
import { classifyProviderFraudLabels } from './documentFraud.js';
import { identityNumberMatches } from './aadhaar.js';
import { applicationLifecycle, type DashboardVerificationStatus } from './verificationStatus.js';
import { notify, type OnboardingNotification } from './notifications.js';

export type SignatureOutcome = 'VALID' | 'INVALID' | 'MISSING' | 'NON_SANDBOX_REFUSED';
export type WebhookProcessingStatus =
  | 'RECEIVED'
  | 'PROCESSING'
  | 'PROCESSED'
  | 'STALE'
  | 'IGNORED_DUPLICATE'
  | 'FAILED_RETRYABLE'
  | 'DEAD_LETTER';

export type StoredDashboardStatus =
  | 'NOT_STARTED'
  | 'VERIFICATION_PENDING'
  | 'VERIFIED'
  | 'FAILED'
  | 'RESUBMISSION_REQUIRED'
  | 'ADDITIONAL_REVIEW_REQUIRED'
  | 'PROVIDER_UNAVAILABLE'
  | 'UNKNOWN';

export interface WebhookEventRecord {
  id: string;
  provider: WebhookProvider;
  tenantId: string;
  applicationId?: string;
  merchantId?: string;
  verificationRequestId?: string;
  providerReference?: string;
  dedupFingerprint: string;
  eventType: string;
  verificationStatus: StoredDashboardStatus;
  signatureOutcome: SignatureOutcome;
  processingStatus: WebhookProcessingStatus;
  receivedAt: string;
  processedAt?: string;
  retryCount: number;
  nextRetryAt?: string;
  errorCategory?: string;
  auditMetadata: Record<string, string | number | boolean | null>;
  environment: 'TEST' | 'LIVE';
  /** In-memory normalized descriptor (never persisted to DB metadata column as raw PII/payload). */
  normalizedPayload?: NormalizedWebhookPayload;
}

export interface NormalizedWebhookPayload {
  provider: WebhookProvider;
  eventType: string;
  providerReference: string;
  verificationRequestId?: string;
  externalUserId?: string;
  providerTimestampMs: number;
  targetOutcome: 'PENDING' | 'VERIFIED' | 'FAILED' | 'RESUBMISSION' | 'MANUAL_REVIEW' | 'ADVERSE_CHANGE' | 'UNAVAILABLE';
  checkKindHint?: AppCheck['kind'];
  reason: string;
  reviewAnswer?: 'GREEN' | 'RED';
  reviewRejectType?: 'RETRY' | 'FINAL';
  rejectLabels?: string[];
  fieldClaims?: Record<string, string>;
}

export interface WebhookMetrics {
  received: number;
  processed: number;
  duplicates: number;
  stale: number;
  failedRetryable: number;
  deadLetter: number;
  signatureFailures: number;
  providerOutageAlerts: number;
  pendingQueue: number;
}

export interface WebhookStore {
  insert(event: WebhookEventRecord): Promise<{ inserted: boolean; existing?: WebhookEventRecord }>;
  get(tenantId: string, id: string): Promise<WebhookEventRecord | undefined>;
  getById(id: string): Promise<WebhookEventRecord | undefined>;
  update(event: WebhookEventRecord): Promise<void>;
  list(tenantId: string, limit?: number): Promise<WebhookEventRecord[]>;
  listDue(nowMs: number, limit?: number, tenants?: readonly string[]): Promise<WebhookEventRecord[]>;
  latestProviderTimestamp(tenantId: string, applicationId: string, provider: WebhookProvider, reference?: string): Promise<number | undefined>;
}

const SENSITIVE_META_KEY = /(secret|token|password|signature|authorization|aadhaar|submittedValue|returnedValue|rawBody|documentContent|photo|xml)/i;

export function sanitizeWebhookMetadata(input: Record<string, string | number | boolean | null | undefined>): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined || SENSITIVE_META_KEY.test(k)) continue;
    if (typeof v === 'string' && v.length > 256) out[k] = v.slice(0, 256);
    else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
  }
  return out;
}

export class MemoryWebhookStore implements WebhookStore {
  private events = new Map<string, WebhookEventRecord>();
  private dedupIndex = new Map<string, string>();
  private latestTs = new Map<string, number>();

  async insert(event: WebhookEventRecord): Promise<{ inserted: boolean; existing?: WebhookEventRecord }> {
    const dk = `${event.provider}:${event.dedupFingerprint}`;
    const existingId = this.dedupIndex.get(dk);
    if (existingId) {
      const existing = this.events.get(existingId);
      return { inserted: false, existing: existing ? structuredClone(existing) : undefined };
    }
    this.events.set(event.id, structuredClone(event));
    this.dedupIndex.set(dk, event.id);
    return { inserted: true };
  }

  async get(tenantId: string, id: string): Promise<WebhookEventRecord | undefined> {
    const row = this.events.get(id);
    if (!row || row.tenantId !== tenantId) return undefined;
    return structuredClone(row);
  }

  async getById(id: string): Promise<WebhookEventRecord | undefined> {
    const row = this.events.get(id);
    return row ? structuredClone(row) : undefined;
  }

  async update(event: WebhookEventRecord): Promise<void> {
    this.events.set(event.id, structuredClone(event));
    if (event.processingStatus === 'PROCESSED' && event.applicationId && event.normalizedPayload) {
      const key = `${event.tenantId}:${event.applicationId}:${event.provider}:${event.providerReference ?? ''}`;
      const prev = this.latestTs.get(key) ?? 0;
      if (event.normalizedPayload.providerTimestampMs > prev) {
        this.latestTs.set(key, event.normalizedPayload.providerTimestampMs);
      }
    }
  }

  async list(tenantId: string, limit = 100): Promise<WebhookEventRecord[]> {
    return [...this.events.values()]
      .filter(e => e.tenantId === tenantId)
      .sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt))
      .slice(0, limit)
      .map(e => structuredClone(e));
  }

  async listDue(nowMs: number, limit = 50, tenants?: readonly string[]): Promise<WebhookEventRecord[]> {
    const allowed = tenants?.length ? new Set(tenants) : undefined;
    return [...this.events.values()]
      .filter(e => (!allowed || allowed.has(e.tenantId)) && (e.processingStatus === 'RECEIVED' || (e.processingStatus === 'FAILED_RETRYABLE' && (!e.nextRetryAt || Date.parse(e.nextRetryAt) <= nowMs))))
      .slice(0, limit)
      .map(e => structuredClone(e));
  }

  async latestProviderTimestamp(tenantId: string, applicationId: string, provider: WebhookProvider, reference?: string): Promise<number | undefined> {
    return this.latestTs.get(`${tenantId}:${applicationId}:${provider}:${reference ?? ''}`);
  }
}

/** Postgres store targeting onboarding.provider_webhook_events (0003_provider_webhooks.sql) with strict tenant RLS. */
export class PgWebhookStore implements WebhookStore {
  private pool: Pool;
  private ownsPool: boolean;
  private normalizedCache = new Map<string, NormalizedWebhookPayload>();
  private latestTs = new Map<string, number>();

  constructor(databaseUrlOrPool: string | Pool) {
    this.ownsPool = typeof databaseUrlOrPool === 'string';
    this.pool = typeof databaseUrlOrPool === 'string'
      ? new Pool({ connectionString: databaseUrlOrPool, max: 5, connectionTimeoutMillis: 3000 })
      : databaseUrlOrPool;
  }

  async close(): Promise<void> {
    if (this.ownsPool) await this.pool.end();
  }

  private async withTenant<T>(tenantId: string, fn: (q: Pool['query']) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      const result = await fn(c.query.bind(c) as Pool['query']);
      await c.query('COMMIT');
      return result;
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }

  async insert(event: WebhookEventRecord): Promise<{ inserted: boolean; existing?: WebhookEventRecord }> {
    const meta = sanitizeWebhookMetadata(event.auditMetadata);
    return this.withTenant(event.tenantId, async query => {
      const res = await query(
        `INSERT INTO onboarding.provider_webhook_events
         (id, provider, tenant_id, application_id, merchant_id, verification_request_id, provider_reference,
          dedup_fingerprint, event_type, verification_status, signature_outcome, processing_status,
          received_at, processed_at, retry_count, next_retry_at, error_category, audit_metadata, environment)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19)
         ON CONFLICT (provider, dedup_fingerprint) DO NOTHING
         RETURNING id`,
        [
          event.id, event.provider, event.tenantId, event.applicationId ?? null, event.merchantId ?? null,
          event.verificationRequestId ?? null, event.providerReference ?? null, event.dedupFingerprint,
          event.eventType, event.verificationStatus, event.signatureOutcome, event.processingStatus,
          event.receivedAt, event.processedAt ?? null, event.retryCount, event.nextRetryAt ?? null,
          event.errorCategory ?? null, JSON.stringify(meta), event.environment,
        ],
      );
      if (res.rowCount && res.rowCount > 0) {
        if (event.normalizedPayload) this.normalizedCache.set(event.id, event.normalizedPayload);
        return { inserted: true };
      }
      const existingRes = await query(
        `SELECT * FROM onboarding.provider_webhook_events WHERE provider = $1 AND dedup_fingerprint = $2 LIMIT 1`,
        [event.provider, event.dedupFingerprint],
      );
      return { inserted: false, existing: existingRes.rows[0] ? this.mapRow(existingRes.rows[0]) : undefined };
    });
  }

  private mapRow(r: Record<string, unknown>): WebhookEventRecord {
    const id = String(r.id);
    const provider = r.provider as WebhookProvider;
    const eventType = String(r.event_type);
    const providerReference = r.provider_reference ? String(r.provider_reference) : undefined;
    const verificationRequestId = r.verification_request_id ? String(r.verification_request_id) : undefined;
    const receivedAt = new Date(String(r.received_at)).toISOString();
    const auditMetadata = (r.audit_metadata as Record<string, string | number | boolean | null>) ?? {};
    const signatureOutcome = r.signature_outcome as SignatureOutcome;
    const reconstructed = signatureOutcome === 'VALID'
      ? reconstructNormalizedPayload(provider, eventType, providerReference, verificationRequestId, receivedAt, auditMetadata)
      : undefined;
    return {
      id,
      provider,
      tenantId: String(r.tenant_id),
      applicationId: r.application_id ? String(r.application_id) : undefined,
      merchantId: r.merchant_id ? String(r.merchant_id) : undefined,
      verificationRequestId,
      providerReference,
      dedupFingerprint: String(r.dedup_fingerprint),
      eventType,
      verificationStatus: r.verification_status as StoredDashboardStatus,
      signatureOutcome,
      processingStatus: r.processing_status as WebhookProcessingStatus,
      receivedAt,
      processedAt: r.processed_at ? new Date(String(r.processed_at)).toISOString() : undefined,
      retryCount: Number(r.retry_count ?? 0),
      nextRetryAt: r.next_retry_at ? new Date(String(r.next_retry_at)).toISOString() : undefined,
      errorCategory: r.error_category ? String(r.error_category) : undefined,
      auditMetadata,
      environment: (r.environment as 'TEST' | 'LIVE') ?? 'TEST',
      normalizedPayload: this.normalizedCache.get(id) ?? reconstructed,
    };
  }

  async get(tenantId: string, id: string): Promise<WebhookEventRecord | undefined> {
    return this.withTenant(tenantId, async query => {
      const res = await query(`SELECT * FROM onboarding.provider_webhook_events WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
      return res.rows[0] ? this.mapRow(res.rows[0]) : undefined;
    });
  }

  async getById(id: string): Promise<WebhookEventRecord | undefined> {
    // Only used internally by in-process worker which tracks tenantId via queue; try cached lookup first.
    const cached = this.normalizedCache.get(id);
    void cached;
    return undefined;
  }

  async update(event: WebhookEventRecord): Promise<void> {
    const meta = sanitizeWebhookMetadata(event.auditMetadata);
    await this.withTenant(event.tenantId, async query => {
      await query(
        `UPDATE onboarding.provider_webhook_events
         SET application_id=$3, merchant_id=$4, verification_request_id=$5, provider_reference=$6,
             verification_status=$7, processing_status=$8, processed_at=$9, retry_count=$10,
             next_retry_at=$11, error_category=$12, audit_metadata=$13::jsonb
         WHERE id=$1 AND tenant_id=$2`,
        [
          event.id, event.tenantId, event.applicationId ?? null, event.merchantId ?? null,
          event.verificationRequestId ?? null, event.providerReference ?? null, event.verificationStatus,
          event.processingStatus, event.processedAt ?? null, event.retryCount, event.nextRetryAt ?? null,
          event.errorCategory ?? null, JSON.stringify(meta),
        ],
      );
    });
    if (event.processingStatus === 'PROCESSED' && event.applicationId && event.normalizedPayload) {
      const key = `${event.tenantId}:${event.applicationId}:${event.provider}:${event.providerReference ?? ''}`;
      const prev = this.latestTs.get(key) ?? 0;
      if (event.normalizedPayload.providerTimestampMs > prev) this.latestTs.set(key, event.normalizedPayload.providerTimestampMs);
    }
  }

  async list(tenantId: string, limit = 100): Promise<WebhookEventRecord[]> {
    return this.withTenant(tenantId, async query => {
      const res = await query(
        `SELECT * FROM onboarding.provider_webhook_events WHERE tenant_id = $1 ORDER BY received_at DESC, id DESC LIMIT $2`,
        [tenantId, limit],
      );
      return res.rows.map(r => this.mapRow(r));
    });
  }

  async listDue(nowMs: number, limit = 50, tenants: readonly string[] = []): Promise<WebhookEventRecord[]> {
    const out: WebhookEventRecord[] = [];
    const nowIso = new Date(nowMs).toISOString();
    for (const tenantId of tenants) {
      if (out.length >= limit) break;
      const rows = await this.withTenant(tenantId, async query => {
        const res = await query(
          `SELECT * FROM onboarding.provider_webhook_events
           WHERE tenant_id = $1
             AND (processing_status = 'RECEIVED'
                  OR (processing_status = 'FAILED_RETRYABLE' AND (next_retry_at IS NULL OR next_retry_at <= $2::timestamptz)))
           ORDER BY received_at ASC, id ASC
           LIMIT $3`,
          [tenantId, nowIso, limit - out.length],
        );
        return res.rows.map(r => this.mapRow(r));
      });
      out.push(...rows);
    }
    return out;
  }

  async latestProviderTimestamp(tenantId: string, applicationId: string, provider: WebhookProvider, reference?: string): Promise<number | undefined> {
    const mem = this.latestTs.get(`${tenantId}:${applicationId}:${provider}:${reference ?? ''}`);
    const dbMax = await this.withTenant(tenantId, async query => {
      const res = await query(
        `SELECT MAX((audit_metadata->>'providerTimestampMs')::bigint) AS max_ts
         FROM onboarding.provider_webhook_events
         WHERE tenant_id = $1
           AND application_id = $2
           AND provider = $3
           AND processing_status = 'PROCESSED'
           AND ($4::text IS NULL OR provider_reference = $4)
           AND (audit_metadata->>'providerTimestampMs') ~ '^[0-9]{10,16}$'`,
        [tenantId, applicationId, provider, reference ?? null],
      );
      const raw = res.rows[0]?.max_ts;
      return raw !== null && raw !== undefined ? Number(raw) : undefined;
    }).catch(() => undefined);
    if (mem !== undefined && dbMax !== undefined) return Math.max(mem, dbMax);
    return dbMax ?? mem;
  }
}

export interface ProcessorOptions {
  repo: Repository;
  store?: WebhookStore;
  sumsub?: VerificationRuntime;
  trulioo?: TruliooRuntime;
  cashfree?: CashfreeRuntime;
  governance?: Governance;
  env?: NodeJS.ProcessEnv;
  webhookConfig?: WebhookRuntimeConfig;
  knownTenants?: readonly string[];
  now?: () => number;
  maxRetries?: number;
  baseBackoffMs?: number;
  onNotification?: (n: OnboardingNotification) => void;
}

const sha256Hex = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export function toStoredStatus(status: DashboardVerificationStatus): StoredDashboardStatus {
  switch (status) {
    case 'Not started': return 'NOT_STARTED';
    case 'Verification pending': return 'VERIFICATION_PENDING';
    case 'Verified': return 'VERIFIED';
    case 'Failed': return 'FAILED';
    case 'Resubmission required': return 'RESUBMISSION_REQUIRED';
    case 'Additional review required': return 'ADDITIONAL_REVIEW_REQUIRED';
    case 'Provider unavailable': return 'PROVIDER_UNAVAILABLE';
  }
}

function outcomeToStoredStatus(outcome: NormalizedWebhookPayload['targetOutcome']): StoredDashboardStatus {
  switch (outcome) {
    case 'VERIFIED': return 'VERIFIED';
    case 'PENDING': return 'VERIFICATION_PENDING';
    case 'FAILED':
    case 'ADVERSE_CHANGE':
      return 'FAILED';
    case 'RESUBMISSION': return 'RESUBMISSION_REQUIRED';
    case 'MANUAL_REVIEW': return 'ADDITIONAL_REVIEW_REQUIRED';
    case 'UNAVAILABLE': return 'PROVIDER_UNAVAILABLE';
  }
}

export interface ReceiveResult {
  accepted: boolean;
  eventId: string;
  provider: WebhookProvider;
  status: WebhookProcessingStatus;
  duplicate?: boolean;
  stale?: boolean;
}

export class VerificationEventProcessor {
  private readonly store: WebhookStore;
  private readonly governance: Governance;
  private readonly now: () => number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly pendingJobs = new Map<string, Promise<void>>();
  private readonly pendingQueue = new Map<string, string>(); // eventId -> tenantId
  private recoveryTimer?: ReturnType<typeof setInterval>;
  private retrying = false;
  private activeRetryRun?: Promise<number>;
  private stopping = false;
  private readonly counters = {
    received: 0,
    processed: 0,
    duplicates: 0,
    stale: 0,
    failedRetryable: 0,
    deadLetter: 0,
    signatureFailures: 0,
    providerOutageAlerts: 0,
  };
  private readonly notifications: OnboardingNotification[] = [];

  constructor(private readonly opts: ProcessorOptions) {
    this.store = opts.store ?? new MemoryWebhookStore();
    this.governance = opts.governance ?? DEFAULT_GOVERNANCE;
    this.now = opts.now ?? (() => Date.now());
    this.maxRetries = opts.maxRetries ?? 5;
    this.baseBackoffMs = opts.baseBackoffMs ?? 30000;
  }

  private emitNotification(app: Application, eventName: string) {
    const before = app.notifications?.length ?? 0;
    notify(app, eventName);
    const added = (app.notifications ?? []).slice(before);
    for (const note of added) {
      this.notifications.push(note);
      this.opts.onNotification?.(note);
    }
  }

  getNotifications(): readonly OnboardingNotification[] {
    return this.notifications;
  }

  private async getConfig(): Promise<WebhookRuntimeConfig> {
    if (this.opts.webhookConfig) return this.opts.webhookConfig;
    return loadWebhookConfig(this.opts.env ?? process.env);
  }

  private async isMockProvider(provider: WebhookProvider): Promise<boolean> {
    try {
      if (provider === 'SUMSUB' && this.opts.sumsub) return Boolean((await this.opts.sumsub.gatewayStatus()).mockSimulation);
      if (provider === 'TRULIOO' && this.opts.trulioo) return Boolean((await this.opts.trulioo.gatewayStatus()).mockSimulation);
      if (provider === 'CASHFREE_SECUREID' && this.opts.cashfree) return Boolean((await this.opts.cashfree.gatewayStatus()).mockSimulation);
    } catch {
      return false;
    }
    return false;
  }

  private async candidateTenants(provider: WebhookProvider): Promise<string[]> {
    const tenants = new Set<string>(this.opts.knownTenants ?? []);
    try {
      if (provider === 'SUMSUB' && this.opts.sumsub) {
        const g = await this.opts.sumsub.gatewayStatus();
        for (const t of g.config.tenants) tenants.add(t);
      } else if (provider === 'TRULIOO' && this.opts.trulioo) {
        const g = await this.opts.trulioo.gatewayStatus();
        for (const t of g.config.tenants) tenants.add(t);
      } else if (provider === 'CASHFREE_SECUREID' && this.opts.cashfree) {
        const g = await this.opts.cashfree.gatewayStatus();
        for (const t of g.config.tenants) tenants.add(t);
      }
    } catch {
      // Gateway may not be file-configured if only webhookConfig + repo tenants are supplied in synthetic tests.
    }
    return [...tenants];
  }

  private async resolveWebhookSecret(provider: WebhookProvider, cfg: WebhookRuntimeConfig): Promise<string | undefined> {
    if (cfg.environment === 'production' && !cfg.liveAuthorized) return undefined;
    if (cfg.providers[provider]?.webhookSecret) return cfg.providers[provider].webhookSecret;
    try {
      if (provider === 'SUMSUB' && this.opts.sumsub) return (await this.opts.sumsub.gatewayStatus()).webhookSecret;
      if (provider === 'TRULIOO' && this.opts.trulioo) return (await this.opts.trulioo.gatewayStatus()).webhookSecret;
      if (provider === 'CASHFREE_SECUREID' && this.opts.cashfree) return (await this.opts.cashfree.gatewayStatus()).webhookSecret;
    } catch {
      return undefined;
    }
    return undefined;
  }

  private async recordSecurityFailure(
    provider: WebhookProvider,
    rawBody: Buffer,
    eventType: string,
    signatureOutcome: Exclude<SignatureOutcome, 'VALID'>,
    errorCategory: string,
  ) {
    this.counters.signatureFailures++;
    if (signatureOutcome === 'NON_SANDBOX_REFUSED') this.counters.providerOutageAlerts++;
    const nowIso = new Date(this.now()).toISOString();
    const record: WebhookEventRecord = {
      id: randomUUID(),
      provider,
      tenantId: (this.opts.knownTenants?.[0]) ?? 'security-audit',
      dedupFingerprint: sha256Hex(Buffer.concat([Buffer.from(provider + ':' + nowIso + ':' + errorCategory + ':'), rawBody])),
      eventType: eventType.slice(0, 100) || 'webhook_rejected',
      verificationStatus: signatureOutcome === 'NON_SANDBOX_REFUSED' ? 'PROVIDER_UNAVAILABLE' : 'UNKNOWN',
      signatureOutcome,
      processingStatus: 'DEAD_LETTER',
      receivedAt: nowIso,
      processedAt: nowIso,
      retryCount: 0,
      errorCategory,
      auditMetadata: sanitizeWebhookMetadata({ reason: errorCategory, bodyBytes: rawBody.length }),
      environment: 'TEST',
    };
    await this.store.insert(record).catch(() => {});
  }

  /** Verify raw-body signature, parse payload schema, normalize & validate supported event type. */
  private async authenticateAndNormalize(
    provider: WebhookProvider,
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
  ): Promise<{ normalized: NormalizedWebhookPayload; digest: string }> {
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const nowMs = this.now();

    if (provider === 'SUMSUB') {
      if (!h['x-payload-digest'] || !h['x-payload-digest-alg']) {
        await this.recordSecurityFailure(provider, rawBody, 'sumsub_missing_sig', 'MISSING', 'missing_signature_header');
        throw new AppError(401, 'UNAUTHENTICATED', 'Missing Sumsub webhook signature');
      }
      let parsed: ParsedSumsubWebhook;
      try {
        parsed = verifySumsubWebhook(rawBody, h, secret, nowMs);
      } catch (err) {
        if (err instanceof NonSandboxEventError) {
          this.opts.sumsub?.triggerDisable(err.externalUserId);
          await this.recordSecurityFailure(provider, rawBody, 'non_sandbox_event', 'NON_SANDBOX_REFUSED', 'non_sandbox_event_refused');
          throw new AppError(403, 'FORBIDDEN', 'Non-sandbox Sumsub event refused; provider disabled');
        }
        const msg = err instanceof Error ? err.message : '';
        if (err instanceof SyntaxError || msg.includes('Unsupported Sumsub') || msg.includes('Expected') || err?.constructor?.name === 'ZodError') {
          throw new AppError(400, 'VALIDATION_FAILED', 'Invalid or unsupported Sumsub webhook payload');
        }
        await this.recordSecurityFailure(provider, rawBody, 'sumsub_invalid_sig', 'INVALID', 'invalid_signature');
        throw new AppError(401, 'UNAUTHENTICATED', 'Invalid Sumsub webhook signature');
      }
      return {
        digest: parsed.eventDigest,
        normalized: normalizeSumsub(parsed),
      };
    }

    if (provider === 'TRULIOO') {
      if (!h['x-trulioo-signature']) {
        await this.recordSecurityFailure(provider, rawBody, 'trulioo_missing_sig', 'MISSING', 'missing_signature_header');
        throw new AppError(401, 'UNAUTHENTICATED', 'Missing Trulioo webhook signature');
      }
      let parsed: VerifiedTruliooCallback;
      try {
        parsed = authenticateTruliooCallback(rawBody, h, secret, nowMs);
      } catch (err) {
        if (err instanceof NonSandboxTruliooEventError) {
          this.opts.trulioo?.disable('non_sandbox_event');
          await this.recordSecurityFailure(provider, rawBody, 'non_sandbox_event', 'NON_SANDBOX_REFUSED', 'non_sandbox_event_refused');
          throw new AppError(403, 'FORBIDDEN', 'Non-sandbox Trulioo event refused; provider disabled');
        }
        const msg = err instanceof Error ? err.message : '';
        if (err instanceof SyntaxError || err?.constructor?.name === 'ZodError' || msg.includes('missing transaction reference')) {
          throw new AppError(400, 'VALIDATION_FAILED', 'Invalid or unsupported Trulioo webhook payload');
        }
        await this.recordSecurityFailure(provider, rawBody, 'trulioo_invalid_sig', 'INVALID', 'invalid_signature');
        throw new AppError(401, 'UNAUTHENTICATED', 'Invalid Trulioo webhook signature');
      }
      return {
        digest: parsed.eventDigest,
        normalized: normalizeTrulioo(parsed),
      };
    }

    // CASHFREE_SECUREID
    if (!h['x-webhook-signature'] || !h['x-webhook-timestamp']) {
      await this.recordSecurityFailure(provider, rawBody, 'cashfree_missing_sig', 'MISSING', 'missing_signature_header');
      throw new AppError(401, 'UNAUTHENTICATED', 'Missing Cashfree Secure ID webhook signature');
    }
    let parsed: ParsedCashfreeCallback;
    try {
      parsed = authenticateCashfreeCallback(rawBody, h, secret, nowMs);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (err instanceof SyntaxError || err?.constructor?.name === 'ZodError') {
        throw new AppError(400, 'VALIDATION_FAILED', 'Invalid Cashfree Secure ID webhook payload');
      }
      if (msg.includes('signature') || msg.includes('timestamp') || msg.includes('callback')) {
        await this.recordSecurityFailure(provider, rawBody, 'cashfree_invalid_sig', 'INVALID', 'invalid_signature');
        throw new AppError(401, 'UNAUTHENTICATED', 'Invalid Cashfree Secure ID webhook signature');
      }
      throw new AppError(400, 'VALIDATION_FAILED', 'Malformed Cashfree Secure ID webhook payload');
    }
    if (parsed.eventType && !(CASHFREE_SECUREID_EVENT_TYPES as readonly string[]).includes(parsed.eventType)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Unsupported Cashfree event type (payment gateway events are not accepted here)');
    }
    if (!parsed.eventType && !parsed.verificationId && !parsed.referenceId) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Cashfree Secure ID webhook missing event_type and verification reference');
    }
    return {
      digest: parsed.digest,
      normalized: normalizeCashfree(parsed),
    };
  }

  /** Match verified webhook strictly to a single merchant application without cross-merchant leakage. */
  private async matchApplication(
    provider: WebhookProvider,
    normalized: NormalizedWebhookPayload,
  ): Promise<{ tenantId: string; app: Application; matchedCheck?: AppCheck; sessionId?: string }> {
    const tenants = await this.candidateTenants(provider);
    const matches: { tenantId: string; app: Application; matchedCheck?: AppCheck; sessionId?: string }[] = [];

    for (const tenantId of tenants) {
      const apps = await this.opts.repo.list(tenantId);
      for (const app of apps) {
        if (provider === 'SUMSUB') {
          const session = (app.hostedSessions ?? []).find(
            s => s.provider === 'SUMSUB' && s.applicantId === normalized.providerReference && s.externalUserId === normalized.externalUserId,
          );
          if (session) {
            matches.push({ tenantId, app, sessionId: session.id, matchedCheck: app.checks.find(c => c.kind === 'IDENTITY' && c.slot === 'IDENTITY:' + session.subject) });
            continue;
          }
          // Reject cross-merchant partial collision explicitly.
          const applicantCollision = (app.hostedSessions ?? []).some(s => s.provider === 'SUMSUB' && s.applicantId === normalized.providerReference && s.externalUserId !== normalized.externalUserId);
          const userCollision = (app.hostedSessions ?? []).some(s => s.provider === 'SUMSUB' && s.externalUserId === normalized.externalUserId && s.applicantId !== normalized.providerReference);
          if (applicantCollision || userCollision) {
            throw new AppError(404, 'NOT_FOUND', 'Webhook transaction does not match the claimed merchant identity');
          }
        } else if (provider === 'TRULIOO') {
          const refs = new Set([normalized.providerReference, normalized.verificationRequestId].filter((v): v is string => Boolean(v)));
          const byCheck = app.checks.find(c =>
            ['BUSINESS', 'OWNERSHIP'].includes(c.kind) && (
              (c.reference && refs.has(c.reference)) ||
              (normalized.externalUserId && (normalized.externalUserId === `${app.id}:${c.id}` || normalized.externalUserId === c.id))
            ),
          );
          if (byCheck) {
            // Check cross-merchant country/reference consistency.
            const claimCountry = normalized.fieldClaims?.country;
            if (claimCountry && claimCountry !== app.profile.country) {
              throw new AppError(404, 'NOT_FOUND', 'Cross-merchant country mismatch on verification event');
            }
            if (normalized.externalUserId && normalized.externalUserId !== `${app.id}:${byCheck.id}` && normalized.externalUserId !== byCheck.id) {
              throw new AppError(404, 'NOT_FOUND', 'Cross-merchant reference mismatch');
            }
            matches.push({ tenantId, app, matchedCheck: byCheck });
          }
        } else {
          // CASHFREE_SECUREID
          const refs = new Set([normalized.providerReference, normalized.verificationRequestId].filter((v): v is string => Boolean(v)));
          const session = (app.hostedSessions ?? []).find(
            s => s.provider === 'CASHFREE_DIGILOCKER' && (refs.has(s.id) || (s.applicantId && refs.has(s.applicantId))),
          );
          if (session) {
            const check = app.checks.find(c => c.kind === 'IDENTITY' && c.slot === 'IDENTITY:' + session.subject);
            matches.push({ tenantId, app, sessionId: session.id, matchedCheck: check });
            continue;
          }
          const byCheck = app.checks.find(c =>
            (c.reference && refs.has(c.reference)) ||
            (normalized.externalUserId && (normalized.externalUserId === `${app.id}:${c.id}` || normalized.externalUserId === c.id)),
          );
          if (byCheck) {
            matches.push({ tenantId, app, matchedCheck: byCheck });
          }
        }
      }
    }

    const first = matches[0];
    if (matches.length !== 1 || !first) {
      throw new AppError(404, 'NOT_FOUND', matches.length === 0 ? 'Unknown merchant or verification transaction' : 'Ambiguous verification reference');
    }
    return first;
  }

  /**
   * Receive incoming provider webhook: authenticate raw bytes, validate schema & event type,
   * match merchant, persist deduplicated event, and enqueue asynchronous processing.
   */
  async receive(
    provider: WebhookProvider,
    rawBody: Buffer,
    headers: Record<string, string>,
    options: { syncForTest?: boolean } = {},
  ): Promise<ReceiveResult> {
    if (!Buffer.isBuffer(rawBody) || !rawBody.length) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Non-empty raw JSON body required');
    }
    const cfg = await this.getConfig();
    const secret = await this.resolveWebhookSecret(provider, cfg);
    if (!secret) {
      throw new AppError(503, 'INVALID_STATE', `${provider} webhook integration is not configured or is blocked`);
    }

    const { normalized, digest } = await this.authenticateAndNormalize(provider, rawBody, headers, secret);
    const matched = await this.matchApplication(provider, normalized);
    const { tenantId, app, matchedCheck, sessionId } = matched;

    this.counters.received++;
    const fingerprint = sha256Hex([
      provider,
      tenantId,
      app.id,
      normalized.eventType,
      normalized.providerReference,
      normalized.verificationRequestId ?? '',
      digest,
    ].join('|'));

    const latestTs = await this.store.latestProviderTimestamp(tenantId, app.id, provider, normalized.providerReference);
    const isStaleByTimestamp = latestTs !== undefined && normalized.providerTimestampMs < latestTs;
    const isStaleByBinding = Boolean(
      (sessionId && app.hostedSessions?.find(s => s.id === sessionId)?.binding !== app.binding) ||
      (matchedCheck && matchedCheck.binding !== app.binding),
    );
    const stale = isStaleByTimestamp || isStaleByBinding;

    const nowIso = new Date(this.now()).toISOString();
    const record: WebhookEventRecord = {
      id: randomUUID(),
      provider,
      tenantId,
      applicationId: app.id,
      merchantId: app.legalEntity,
      verificationRequestId: sessionId ?? matchedCheck?.id ?? normalized.verificationRequestId,
      providerReference: normalized.providerReference,
      dedupFingerprint: fingerprint,
      eventType: normalized.eventType,
      verificationStatus: outcomeToStoredStatus(normalized.targetOutcome),
      signatureOutcome: 'VALID',
      processingStatus: stale ? 'STALE' : 'RECEIVED',
      receivedAt: nowIso,
      ...(stale ? { processedAt: nowIso, errorCategory: isStaleByBinding ? 'binding_changed_stale' : 'out_of_order_stale' } : {}),
      retryCount: 0,
      auditMetadata: sanitizeWebhookMetadata({
        eventType: normalized.eventType,
        country: app.profile.country,
        targetOutcome: normalized.targetOutcome,
        providerTimestampMs: normalized.providerTimestampMs,
        reason: normalized.reason,
        checkKind: matchedCheck?.kind ?? normalized.checkKindHint ?? null,
        reviewAnswer: normalized.reviewAnswer ?? null,
        reviewRejectType: normalized.reviewRejectType ?? null,
        staleReason: stale ? (isStaleByBinding ? 'binding_mismatch' : 'older_than_latest') : null,
      }),
      environment: cfg.environment === 'production' ? 'LIVE' : 'TEST',
      normalizedPayload: normalized,
    };

    const inserted = await this.store.insert(record);
    if (!inserted.inserted) {
      this.counters.duplicates++;
      return {
        accepted: true,
        eventId: inserted.existing?.id ?? record.id,
        provider,
        status: 'IGNORED_DUPLICATE',
        duplicate: true,
      };
    }

    if (stale) {
      this.counters.stale++;
      await this.opts.repo.command(tenantId, `webhook:${provider}`, randomUUID(), sha256Hex(`${record.id}|stale`), app.id, record.id, async current => {
        if (!current) throw new AppError(404, 'NOT_FOUND', 'Application missing');
        const next = structuredClone(current);
        next.version++;
        next.updated = new Date(this.now()).toISOString();
        return {
          app: next,
          event: { name: 'verification.webhook.stale', detail: { eventId: record.id, provider, eventType: normalized.eventType } },
        };
      }).catch(() => {});
      return { accepted: true, eventId: record.id, provider, status: 'STALE', stale: true };
    }

    this.pendingQueue.set(record.id, tenantId);
    const job = this.runJob(tenantId, record.id);
    this.pendingJobs.set(record.id, job);
    if (options.syncForTest) await job;

    return { accepted: true, eventId: record.id, provider, status: 'RECEIVED' };
  }

  private runJob(tenantId: string, eventId: string): Promise<void> {
    const p = new Promise<void>(resolve => {
      queueMicrotask(() => {
        void this.processEvent(tenantId, eventId).finally(() => {
          this.pendingJobs.delete(eventId);
          resolve();
        });
      });
    });
    return p;
  }

  /** Opt-in automatic retry recovery loop. Idempotent: calling twice never starts duplicate workers. */
  startRecovery(intervalMs = 30000): void {
    if (this.recoveryTimer) return;
    this.stopping = false;
    const interval = Number.isFinite(intervalMs) ? Math.max(10, Math.floor(intervalMs)) : 30000;
    this.recoveryTimer = setInterval(() => {
      if (this.stopping) return;
      void this.processRetries().catch(() => {});
    }, interval);
    this.recoveryTimer.unref();
  }

  /** Stop scheduling new automatic retry sweeps and signal active retry loop to yield cleanly. */
  stopRecovery(): void {
    this.stopping = true;
    if (this.recoveryTimer) {
      clearInterval(this.recoveryTimer);
      this.recoveryTimer = undefined;
    }
  }

  isRecoveryRunning(): boolean {
    return Boolean(this.recoveryTimer);
  }

  /** Wait for all currently queued async webhook tasks and active retry sweeps to finish cleanly. */
  async drain(): Promise<void> {
    while (this.pendingJobs.size > 0 || this.activeRetryRun) {
      const pending = [...this.pendingJobs.values()];
      if (this.activeRetryRun) pending.push(this.activeRetryRun.then(() => {}));
      await Promise.all(pending);
    }
  }

  /** Gracefully stop recovery, drain in-flight tasks, and close owned store connections. */
  async close(): Promise<void> {
    this.stopRecovery();
    await this.drain();
    const closable = this.store as { close?: () => Promise<void> };
    if (typeof closable.close === 'function') await closable.close();
  }

  /** Process retries for DUE FAILED_RETRYABLE (and restart-recovered RECEIVED) events without overlapping sweeps. */
  async processRetries(): Promise<number> {
    if (this.retrying) return 0;
    this.retrying = true;
    const run = (async () => {
      const allTenants = new Set<string>(this.opts.knownTenants ?? []);
      for (const p of ['SUMSUB', 'TRULIOO', 'CASHFREE_SECUREID'] as const) {
        for (const t of await this.candidateTenants(p)) allTenants.add(t);
      }
      const due = await this.store.listDue(this.now(), 50, [...allTenants]);
      let processed = 0;
      for (const ev of due) {
        if (this.stopping) break;
        await this.processEvent(ev.tenantId, ev.id);
        processed++;
      }
      return processed;
    })();
    this.activeRetryRun = run;
    try {
      return await run;
    } finally {
      this.retrying = false;
      this.activeRetryRun = undefined;
    }
  }

  /** Core event processor pipeline: country routing -> authoritative inquiry/field matching -> policy & notifications. */
  async processEvent(tenantId: string, eventId: string): Promise<WebhookEventRecord> {
    const event = await this.store.get(tenantId, eventId);
    if (!event) throw new AppError(404, 'NOT_FOUND', 'Webhook event not found');
    if (event.signatureOutcome !== 'VALID') {
      throw new AppError(403, 'FORBIDDEN', 'Cannot process unauthenticated webhook event');
    }
    const normalized = event.normalizedPayload;
    if (!event.applicationId || !normalized) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Webhook event has no normalized payload');
    }

    event.processingStatus = 'PROCESSING';
    await this.store.update(event);

    try {
      const app = await this.opts.repo.get(tenantId, event.applicationId);
      if (!app) throw new AppError(404, 'NOT_FOUND', 'Application missing');

      const kind = normalized.checkKindHint ?? (event.provider === 'TRULIOO' ? 'BUSINESS' : 'IDENTITY');
      const gate = providerGate(event.provider, kind, { country: app.profile.country }, this.governance);
      if (!gate.allowed) {
        event.processingStatus = 'PROCESSED';
        event.verificationStatus = 'PROVIDER_UNAVAILABLE';
        event.processedAt = new Date(this.now()).toISOString();
        event.errorCategory = 'country_routing_blocked';
        event.auditMetadata = sanitizeWebhookMetadata({ ...event.auditMetadata, gateReason: gate.reason });
        await this.store.update(event);
        this.pendingQueue.delete(event.id);
        this.counters.processed++;
        return event;
      }

      if (event.provider === 'SUMSUB') {
        await this.processSumsub(tenantId, app, event, normalized);
      } else if (event.provider === 'TRULIOO') {
        await this.processTrulioo(tenantId, app, event, normalized);
      } else {
        await this.processCashfree(tenantId, app, event, normalized);
      }

      const updated = await this.opts.repo.get(tenantId, app.id);
      if (updated) {
        const life = applicationLifecycle(updated, () => true, this.now());
        event.verificationStatus = toStoredStatus(life.phase === 'DRAFT' ? 'Not started'
          : life.phase === 'NEEDS_RESUBMISSION' || life.phase === 'EXPIRED' ? 'Resubmission required'
          : life.phase === 'MANUAL_REVIEW_REQUIRED' || life.phase === 'ESCALATED' || life.phase === 'WAITING_INDEPENDENT_REVIEW' ? 'Additional review required'
          : life.phase === 'PROVIDER_UNAVAILABLE' ? 'Provider unavailable'
          : life.phase === 'REJECTED' || life.phase === 'SUSPENDED' || life.phase === 'RESTRICTED' ? 'Failed'
          : life.phase === 'APPROVED' && updated.checks.every(c => c.state === 'PASSED') ? 'Verified'
          : 'Verification pending');
      }

      event.processingStatus = 'PROCESSED';
      event.processedAt = new Date(this.now()).toISOString();
      event.nextRetryAt = undefined;
      event.errorCategory = undefined;
      await this.store.update(event);
      this.pendingQueue.delete(event.id);
      this.counters.processed++;
      return event;
    } catch (err) {
      const retryable = isTransientError(err);
      if (retryable && event.retryCount + 1 < this.maxRetries) {
        event.retryCount++;
        event.processingStatus = 'FAILED_RETRYABLE';
        event.nextRetryAt = new Date(this.now() + this.baseBackoffMs * 2 ** (event.retryCount - 1)).toISOString();
        event.errorCategory = 'provider_transient_outage';
        this.counters.failedRetryable++;
        await this.store.update(event);
        return event;
      }

      event.retryCount = Math.min(this.maxRetries, event.retryCount + (retryable ? 1 : 0));
      event.processingStatus = 'DEAD_LETTER';
      event.processedAt = new Date(this.now()).toISOString();
      event.nextRetryAt = undefined;
      event.errorCategory = retryable ? 'provider_outage_exhausted' : 'processing_failed';
      this.counters.deadLetter++;
      if (retryable) {
        this.counters.providerOutageAlerts++;
        await this.markCheckUnavailable(tenantId, event.applicationId, event.verificationRequestId, event.provider);
      }
      await this.store.update(event);
      this.pendingQueue.delete(event.id);
      return event;
    }
  }

  private async markCheckUnavailable(tenantId: string, appId: string, checkOrSessionId: string | undefined, provider: WebhookProvider) {
    await this.opts.repo.command(tenantId, `webhook:${provider}`, randomUUID(), sha256Hex(`${appId}|outage|${this.now()}`), appId, 'outage', async current => {
      if (!current) throw new AppError(404, 'NOT_FOUND', 'Missing application');
      const next = structuredClone(current);
      const target = next.checks.find(c => c.id === checkOrSessionId || c.slot === 'IDENTITY:' + next.hostedSessions?.find(s => s.id === checkOrSessionId)?.subject);
      if (target && !['PASSED', 'FAILED'].includes(target.state)) {
        target.state = 'UNAVAILABLE';
        target.reason = 'provider_outage_webhook_dead_letter';
      }
      next.version++;
      next.updated = new Date(this.now()).toISOString();
      this.emitNotification(next, 'verification.provider_update');
      return { app: next, event: { name: 'verification.webhook.dead_letter', detail: { provider, checkId: target?.id } } };
    }).catch(() => {});
  }

  private async applyCheckOutcome(
    tenantId: string,
    appId: string,
    provider: WebhookProvider,
    event: WebhookEventRecord,
    targetCheckId: string | undefined,
    kindHint: AppCheck['kind'],
    outcome: {
      state: AppCheck['state'];
      reason: string;
      reference?: string;
      manualReview?: boolean;
      adverse?: boolean;
      adverseFinal?: boolean;
      matches?: { field: string; status: 'MATCH' | 'MISMATCH' | 'MISSING'; reason: string }[];
    },
  ) {
    await this.opts.repo.command(tenantId, `webhook:${provider}`, randomUUID(), sha256Hex(`${event.id}|${outcome.state}|${outcome.reason}`), appId, event.id, async current => {
      if (!current) throw new AppError(404, 'NOT_FOUND', 'Missing application');
      const next = structuredClone(current);
      const c = next.checks.find(x => (targetCheckId && x.id === targetCheckId) || x.kind === kindHint);
      if (!c) throw new AppError(404, 'NOT_FOUND', 'Verification check missing');

      const isMock = await this.isMockProvider(provider);
      const wasApproved = next.state === 'APPROVED';
      c.state = outcome.state;
      c.source = 'PROVIDER_SANDBOX';
      c.reason = outcome.reason;
      c.reference = outcome.reference ?? c.reference ?? event.providerReference;
      c.attempts++;
      if (isMock) {
        c.simulated = true;
        c.mode = 'MOCK_SIMULATION';
      }
      if (outcome.matches?.length) {
        c.evidence = {
          provider,
          reference: c.reference ?? event.providerReference ?? '',
          at: new Date(this.now()).toISOString(),
          matches: outcome.matches,
        };
      }

      if (c.state !== 'PASSED') {
        next.recommendation = undefined;
      }

      if (wasApproved && (outcome.adverse || outcome.state === 'FAILED' || outcome.manualReview)) {
        // Never allow previously approved merchant to stay APPROVED on a subsequent adverse verification event.
        next.state = outcome.adverseFinal ? 'SUSPENDED' : 'INFORMATION_REQUIRED';
        this.emitNotification(next, 'verification.adverse_change');
      } else if (outcome.state === 'FAILED') {
        if (outcome.reason === 'resubmission_requested' || outcome.reason.includes('resubmission')) {
          this.emitNotification(next, 'verification.resubmission_required');
        } else {
          this.emitNotification(next, 'verification.check_failed');
        }
      } else if (outcome.manualReview) {
        this.emitNotification(next, 'verification.manual_review_required');
      } else {
        this.emitNotification(next, 'verification.provider_update');
      }

      // Preserve two-reviewer approval policy: never transition to APPROVED automatically here.
      if (next.state === 'VERIFICATION_PENDING' && next.checks.every(x => x.state === 'PASSED')) {
        next.state = 'UNDER_REVIEW';
      }

      next.version++;
      next.updated = new Date(this.now()).toISOString();
      return {
        app: next,
        event: {
          name: wasApproved && outcome.adverse ? 'verification.webhook.adverse_change' : 'verification.webhook.processed',
          detail: { eventId: event.id, provider, checkId: c.id, state: c.state, reason: c.reason },
        },
      };
    });
  }

  private async processSumsub(tenantId: string, app: Application, event: WebhookEventRecord, normalized: NormalizedWebhookPayload) {
    const session = (app.hostedSessions ?? []).find(s => s.id === event.verificationRequestId && s.provider === 'SUMSUB');
    if (this.opts.sumsub && session) {
      if (normalized.eventType === 'applicantCreated' || normalized.eventType === 'applicantPending' || normalized.eventType === 'applicantActionPending') {
        await this.applyCheckOutcome(tenantId, app.id, 'SUMSUB', event, event.verificationRequestId, 'IDENTITY', {
          state: 'PENDING',
          reason: normalized.reason,
          reference: normalized.providerReference,
        });
        return;
      }
      if (normalized.eventType === 'applicantOnHold' || normalized.eventType === 'applicantActionOnHold') {
        await this.applyCheckOutcome(tenantId, app.id, 'SUMSUB', event, event.verificationRequestId, 'IDENTITY', {
          state: 'PENDING',
          reason: 'provider_review',
          manualReview: true,
          adverse: true,
        });
        return;
      }
      if (normalized.eventType === 'applicantReset' || normalized.eventType === 'applicantDeleted') {
        await this.applyCheckOutcome(tenantId, app.id, 'SUMSUB', event, event.verificationRequestId, 'IDENTITY', {
          state: 'FAILED',
          reason: normalized.eventType === 'applicantDeleted' ? 'sumsub_applicant_deleted' : 'resubmission_requested',
          adverse: true,
          adverseFinal: normalized.eventType === 'applicantDeleted',
        });
        return;
      }
      // Reviewed / WorkflowCompleted / PersonalInfoChanged / LevelChanged -> always pull authoritative status from Sumsub API.
      await this.opts.sumsub.refresh(tenantId, app.id, session.id, { allowApprovedAdverse: true });
      const refreshed = await this.opts.repo.get(tenantId, app.id);
      if (refreshed) {
        const check = refreshed.checks.find(c => c.kind === 'IDENTITY' && c.slot === 'IDENTITY:' + session.subject);
        if (check?.state === 'FAILED') {
          this.emitNotification(refreshed, app.state === 'APPROVED' ? 'verification.adverse_change' : 'verification.check_failed');
        } else if (refreshed.state === 'VERIFICATION_PENDING' && refreshed.checks.every(c => c.state === 'PASSED')) {
          await this.opts.repo.command(tenantId, 'webhook:SUMSUB', randomUUID(), sha256Hex(`${event.id}|under_review`), app.id, event.id, async current => {
            if (!current) throw new AppError(404, 'NOT_FOUND', 'Missing application');
            const next = structuredClone(current);
            if (next.state === 'VERIFICATION_PENDING' && next.checks.every(c => c.state === 'PASSED')) {
              next.state = 'UNDER_REVIEW';
              this.emitNotification(next, 'verification.provider_update');
              next.version++;
              next.updated = new Date(this.now()).toISOString();
            }
            return { app: next, event: { name: 'verification.webhook.processed', detail: { eventId: event.id, provider: 'SUMSUB', state: next.state } } };
          });
        }
      }
      return;
    }

    // Fallback when Sumsub runtime is absent in pure processor unit test: still strictly respect GREEN/RED & never auto-approve.
    const isFinalRed = normalized.reviewAnswer === 'RED' && normalized.reviewRejectType === 'FINAL';
    const isManual = normalized.targetOutcome === 'MANUAL_REVIEW' || normalized.targetOutcome === 'VERIFIED';
    const nextState: AppCheck['state'] =
      normalized.targetOutcome === 'PENDING' || isManual ? 'PENDING'
      : 'FAILED';
    await this.applyCheckOutcome(tenantId, app.id, 'SUMSUB', event, event.verificationRequestId, 'IDENTITY', {
      state: nextState,
      reason: isManual ? 'provider_review' : normalized.reason,
      manualReview: isManual,
      adverse: normalized.reviewAnswer === 'RED' || normalized.targetOutcome === 'RESUBMISSION' || normalized.targetOutcome === 'MANUAL_REVIEW',
      adverseFinal: isFinalRed,
    });
  }

  private async processTrulioo(tenantId: string, app: Application, event: WebhookEventRecord, normalized: NormalizedWebhookPayload) {
    const check = app.checks.find(c => c.id === event.verificationRequestId) ?? app.checks.find(c => ['BUSINESS', 'OWNERSHIP'].includes(c.kind));
    if (!check) throw new AppError(404, 'NOT_FOUND', 'Trulioo target check not found');

    if (normalized.targetOutcome === 'PENDING' || normalized.targetOutcome === 'UNAVAILABLE') {
      await this.applyCheckOutcome(tenantId, app.id, 'TRULIOO', event, check.id, check.kind, {
        state: normalized.targetOutcome === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'PENDING',
        reason: normalized.targetOutcome === 'UNAVAILABLE' ? normalized.reason : 'trulioo_verification_pending',
        reference: normalized.providerReference,
      });
      return;
    }

    if (this.opts.trulioo) {
      // Authoritative inquiry via Normalized API v3 GET /v3/verifications/transactionrecord/{id}
      const res = await this.opts.trulioo.inquireTransaction(normalized.providerReference, app, check);
      if (res.outcome === 'UNKNOWN') {
        throw new Error('Provider temporarily unavailable during Trulioo inquiry');
      }
      const manualReview = !['PASSED', 'FAILED', 'PENDING', 'UNAVAILABLE'].includes(res.outcome);
      const state: AppCheck['state'] =
        res.outcome === 'PASSED' ? 'PASSED'
        : res.outcome === 'FAILED' ? 'FAILED'
        : res.outcome === 'UNAVAILABLE' ? 'UNAVAILABLE'
        : 'PENDING';
      await this.applyCheckOutcome(tenantId, app.id, 'TRULIOO', event, check.id, check.kind, {
        state,
        reason: manualReview ? 'provider_review' : res.reason,
        manualReview,
        reference: res.reference ?? normalized.providerReference,
        adverse: state === 'FAILED' || manualReview,
        adverseFinal: state === 'FAILED',
        matches: res.matches,
      });
      return;
    }

    // Strict character-by-character check if fieldClaims are supplied without live runtime
    const input = truliooInputs(app, check);
    if (normalized.fieldClaims && input) {
      const nameMatch = compareName(input.name, normalized.fieldClaims.businessName, 'businessName');
      const regMatch = compareIdentifier('REGISTRATION', input.registration, normalized.fieldClaims.registrationNumber, 'registration');
      if (nameMatch.status !== 'MATCH' || regMatch.status !== 'MATCH' || normalized.targetOutcome === 'FAILED') {
        await this.applyCheckOutcome(tenantId, app.id, 'TRULIOO', event, check.id, check.kind, {
          state: 'FAILED',
          reason: nameMatch.status !== 'MATCH' ? nameMatch.reason : regMatch.status !== 'MATCH' ? regMatch.reason : normalized.reason,
          adverse: true,
          adverseFinal: true,
          matches: [
            { field: nameMatch.field, status: nameMatch.status, reason: nameMatch.reason },
            { field: regMatch.field, status: regMatch.status, reason: regMatch.reason },
          ],
        });
        return;
      }
      await this.applyCheckOutcome(tenantId, app.id, 'TRULIOO', event, check.id, check.kind, {
        state: 'PASSED',
        reason: 'trulioo_business_verified',
        reference: normalized.providerReference,
        matches: [
          { field: nameMatch.field, status: nameMatch.status, reason: nameMatch.reason },
          { field: regMatch.field, status: regMatch.status, reason: regMatch.reason },
        ],
      });
      return;
    }

    await this.applyCheckOutcome(tenantId, app.id, 'TRULIOO', event, check.id, check.kind, {
      state: normalized.targetOutcome === 'FAILED' ? 'FAILED' : 'PENDING',
      reason: normalized.targetOutcome === 'FAILED' ? normalized.reason : 'provider_review',
      manualReview: normalized.targetOutcome !== 'FAILED',
      adverse: normalized.targetOutcome === 'FAILED',
      adverseFinal: normalized.targetOutcome === 'FAILED',
    });
  }

  private async processCashfree(tenantId: string, app: Application, event: WebhookEventRecord, normalized: NormalizedWebhookPayload) {
    if (normalized.eventType.startsWith('DIGILOCKER')) {
      if (this.opts.cashfree && event.verificationRequestId) {
        const updated = await this.opts.cashfree.refreshDigiLocker(tenantId, app.id, event.verificationRequestId);
        const session = updated.hostedSessions?.find(s => s.id === event.verificationRequestId);
        const check = updated.checks.find(c => c.kind === 'IDENTITY' && c.slot === 'IDENTITY:' + session?.subject);
        if (session?.state === 'FAILED' && check && check.state !== 'FAILED') {
          await this.applyCheckOutcome(tenantId, app.id, 'CASHFREE_SECUREID', event, check.id, 'IDENTITY', {
            state: 'FAILED',
            reason: session.reason ?? normalized.reason,
            adverse: app.state === 'APPROVED',
            adverseFinal: true,
          });
        } else if (check?.state === 'FAILED' && app.state === 'APPROVED') {
          await this.applyCheckOutcome(tenantId, app.id, 'CASHFREE_SECUREID', event, check.id, 'IDENTITY', {
            state: 'FAILED',
            reason: check.reason,
            adverse: true,
            adverseFinal: true,
          });
        } else if (updated.state === 'VERIFICATION_PENDING' && updated.checks.every(c => c.state === 'PASSED')) {
          await this.opts.repo.command(tenantId, 'webhook:CASHFREE_SECUREID', randomUUID(), sha256Hex(`${event.id}|under_review`), app.id, event.id, async current => {
            if (!current) throw new AppError(404, 'NOT_FOUND', 'Missing application');
            const next = structuredClone(current);
            if (next.state === 'VERIFICATION_PENDING' && next.checks.every(c => c.state === 'PASSED')) {
              next.state = 'UNDER_REVIEW';
              this.emitNotification(next, 'verification.provider_update');
              next.version++;
              next.updated = new Date(this.now()).toISOString();
            }
            return { app: next, event: { name: 'verification.webhook.processed', detail: { eventId: event.id, provider: 'CASHFREE_SECUREID', state: next.state } } };
          });
        }
        return;
      }
      const claims = normalized.fieldClaims ?? {};
      const person = app.profile.people[0];
      const numCheck = person ? identityNumberMatches('AADHAAR', person.identityReference, claims.uid) : 'MISSING';
      const nameCheck = person ? compareName(person.name, claims.name, 'name') : { field: 'name', status: 'MISSING' as const, reason: 'missing' };
      const dobCheck = person ? compareDate(person.dob, claims.dob, 'dob') : { field: 'dob', status: 'MISSING' as const, reason: 'missing' };
      const passed = normalized.targetOutcome === 'VERIFIED' && numCheck === 'MATCH' && nameCheck.status === 'MATCH' && dobCheck.status === 'MATCH';
      await this.applyCheckOutcome(tenantId, app.id, 'CASHFREE_SECUREID', event, event.verificationRequestId, 'IDENTITY', {
        state: normalized.targetOutcome === 'PENDING' ? 'PENDING' : passed ? 'PASSED' : 'FAILED',
        reason: numCheck === 'UNMASKED_AADHAAR' ? 'provider_returned_unmasked_aadhaar_refused' : passed ? 'digilocker_aadhaar_masked_match' : normalized.reason,
        adverse: !passed && normalized.targetOutcome !== 'PENDING',
      });
      return;
    }

    // Bank account / PAN / GST / CIN webhooks (strict field matching + adverse change regression)
    const kind = normalized.checkKindHint ?? 'BANK';
    const check = app.checks.find(c => c.id === event.verificationRequestId) ?? app.checks.find(c => c.kind === kind);
    if (!check) throw new AppError(404, 'NOT_FOUND', 'Cashfree target check missing');

    // If the backend restarted before retry/replay of a non-DigiLocker Cashfree webhook, raw PII claims are not stored in Postgres.
    // Never mark VERIFIED without claims: reconcile via Cashfree API if configured, or fail closed to UNAVAILABLE.
    if (!normalized.fieldClaims && normalized.targetOutcome === 'VERIFIED') {
      if (this.opts.cashfree) {
        await this.opts.cashfree.verifyChecks(tenantId, app.id);
        return;
      }
      await this.applyCheckOutcome(tenantId, app.id, 'CASHFREE_SECUREID', event, check.id, kind, {
        state: 'UNAVAILABLE',
        reason: 'cashfree_claims_unavailable_after_restart',
      });
      return;
    }

    if (normalized.targetOutcome === 'PENDING') {
      await this.applyCheckOutcome(tenantId, app.id, 'CASHFREE_SECUREID', event, check.id, kind, {
        state: 'PENDING',
        reason: normalized.reason,
      });
      return;
    }
    if (normalized.targetOutcome === 'UNAVAILABLE') {
      await this.applyCheckOutcome(tenantId, app.id, 'CASHFREE_SECUREID', event, check.id, kind, {
        state: 'UNAVAILABLE',
        reason: normalized.reason,
      });
      return;
    }
    if (normalized.targetOutcome === 'FAILED' || normalized.targetOutcome === 'ADVERSE_CHANGE') {
      await this.applyCheckOutcome(tenantId, app.id, 'CASHFREE_SECUREID', event, check.id, kind, {
        state: 'FAILED',
        reason: normalized.reason,
        adverse: true,
        adverseFinal: true,
      });
      return;
    }

    const claims = normalized.fieldClaims ?? {};
    const mismatches: { field: string; status: 'MATCH' | 'MISMATCH' | 'MISSING'; reason: string }[] = [];
    if (kind === 'BANK') {
      const acct = compareIdentifier('BANK_ACCOUNT', app.profile.bank?.account, claims.bankAccount, 'bankAccount');
      const ifsc = compareIdentifier('IFSC', app.profile.bank?.ifsc, claims.ifsc, 'ifsc');
      const holder = compareName(app.profile.legalName, claims.nameAtBank ?? app.profile.legalName, 'nameAtBank');
      mismatches.push(acct, ifsc, holder);
    } else if (kind === 'PAN') {
      const pan = compareIdentifier('PAN', app.profile.pan, claims.pan, 'pan');
      const legal = compareName(app.profile.legalName, claims.registeredName, 'registeredName');
      mismatches.push(pan, legal);
    } else if (kind === 'GST') {
      const gst = compareIdentifier('GSTIN', app.profile.gstin, claims.gstin, 'gstin');
      const legal = compareName(app.profile.legalName, claims.legalName, 'legalName');
      mismatches.push(gst, legal);
    } else if (kind === 'BUSINESS') {
      const cin = compareIdentifier('CIN', app.profile.registration, claims.cin, 'cin');
      const legal = compareName(app.profile.legalName, claims.companyName, 'companyName');
      mismatches.push(cin, legal);
    }

    const bad = mismatches.find(m => m.status !== 'MATCH');
    if (bad || mismatches.length === 0) {
      await this.applyCheckOutcome(tenantId, app.id, 'CASHFREE_SECUREID', event, check.id, kind, {
        state: 'FAILED',
        reason: bad?.reason ?? 'cashfree_verification_mismatch',
        adverse: app.state === 'APPROVED',
        matches: mismatches,
      });
      return;
    }

    await this.applyCheckOutcome(tenantId, app.id, 'CASHFREE_SECUREID', event, check.id, kind, {
      state: 'PASSED',
      reason: `cashfree_${kind.toLowerCase()}_verified`,
      reference: normalized.providerReference,
      matches: mismatches,
    });
  }

  /** Reconcile missed webhooks proactively using provider status inquiry APIs. */
  async reconcileMissed(tenantId: string, applicationId: string): Promise<{ reconciled: number }> {
    const app = await this.opts.repo.get(tenantId, applicationId);
    if (!app) throw new AppError(404, 'NOT_FOUND', 'Application not found');
    let reconciled = 0;

    if (this.opts.sumsub) {
      for (const s of app.hostedSessions ?? []) {
        if (s.provider === 'SUMSUB' && ['PENDING', 'CAPTURE_REQUIRED', 'UNKNOWN'].includes(s.state)) {
          await this.opts.sumsub.refresh(tenantId, applicationId, s.id, { allowApprovedAdverse: true }).catch(() => {});
          reconciled++;
        }
      }
    }
    if (this.opts.cashfree) {
      for (const s of app.hostedSessions ?? []) {
        if (s.provider === 'CASHFREE_DIGILOCKER' && ['PENDING', 'CAPTURE_REQUIRED', 'UNKNOWN'].includes(s.state)) {
          await this.opts.cashfree.refreshDigiLocker(tenantId, applicationId, s.id).catch(() => {});
          reconciled++;
        }
      }
    }
    if (this.opts.trulioo && app.profile.country !== 'IN') {
      for (const c of app.checks) {
        if (['BUSINESS', 'OWNERSHIP'].includes(c.kind) && ['PENDING', 'UNAVAILABLE', 'UNKNOWN'].includes(c.state) && c.reference) {
          const res = await this.opts.trulioo.inquireTransaction(c.reference, app, c).catch(() => undefined);
          if (res && res.outcome !== 'UNKNOWN' && res.outcome !== 'PENDING') {
            const fakeEvent: WebhookEventRecord = {
              id: randomUUID(),
              provider: 'TRULIOO',
              tenantId,
              applicationId,
              merchantId: app.legalEntity,
              verificationRequestId: c.id,
              providerReference: c.reference,
              dedupFingerprint: sha256Hex(`reconcile|${tenantId}|${applicationId}|${c.id}|${this.now()}`),
              eventType: 'status_reconciliation',
              verificationStatus: res.outcome === 'PASSED' ? 'VERIFIED' : res.outcome === 'FAILED' ? 'FAILED' : 'PROVIDER_UNAVAILABLE',
              signatureOutcome: 'VALID',
              processingStatus: 'PROCESSED',
              receivedAt: new Date(this.now()).toISOString(),
              processedAt: new Date(this.now()).toISOString(),
              retryCount: 0,
              auditMetadata: { source: 'status_reconciliation' },
              environment: 'TEST',
            };
            await this.store.insert(fakeEvent);
            await this.applyCheckOutcome(tenantId, applicationId, 'TRULIOO', fakeEvent, c.id, c.kind, {
              state: res.outcome === 'PASSED' ? 'PASSED' : res.outcome === 'FAILED' ? 'FAILED' : 'PENDING',
              reason: res.outcome === 'PASSED' || res.outcome === 'FAILED' ? res.reason : 'provider_review',
              manualReview: res.outcome !== 'PASSED' && res.outcome !== 'FAILED',
              reference: res.reference ?? c.reference,
              matches: res.matches,
            });
            reconciled++;
          }
        }
      }
    }
    return { reconciled };
  }

  /** Authorized reviewer replay of failed, dead-letter, or stale webhook events. */
  async replay(tenantId: string, actor: string, eventId: string, idempotencyKey: string): Promise<WebhookEventRecord> {
    if (!idempotencyKey || idempotencyKey.length < 8) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Idempotency-Key required for replay');
    }
    const ev = await this.store.get(tenantId, eventId);
    if (!ev) throw new AppError(404, 'NOT_FOUND', 'Webhook event not found for this tenant');
    if (ev.signatureOutcome !== 'VALID') {
      throw new AppError(403, 'FORBIDDEN', 'Unauthenticated or invalid-signature events cannot be replayed');
    }
    if (!ev.normalizedPayload) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Webhook event payload cannot be replayed');
    }
    ev.auditMetadata = sanitizeWebhookMetadata({ ...ev.auditMetadata, replayedBy: actor, replayKey: idempotencyKey });
    ev.processingStatus = 'RECEIVED';
    ev.retryCount = 0;
    ev.nextRetryAt = undefined;
    await this.store.update(ev);
    return this.processEvent(tenantId, eventId);
  }

  async listEvents(tenantId: string, limit = 100): Promise<WebhookEventRecord[]> {
    return this.store.list(tenantId, limit);
  }

  async metrics(tenantId: string): Promise<WebhookMetrics> {
    const rows = await this.store.list(tenantId, 1000);
    return {
      received: rows.length || this.counters.received,
      processed: rows.filter(r => r.processingStatus === 'PROCESSED').length,
      duplicates: this.counters.duplicates,
      stale: rows.filter(r => r.processingStatus === 'STALE').length,
      failedRetryable: rows.filter(r => r.processingStatus === 'FAILED_RETRYABLE').length,
      deadLetter: rows.filter(r => r.processingStatus === 'DEAD_LETTER' && r.signatureOutcome === 'VALID').length,
      signatureFailures: Math.max(rows.filter(r => r.signatureOutcome !== 'VALID').length, this.counters.signatureFailures),
      providerOutageAlerts: this.counters.providerOutageAlerts,
      pendingQueue: this.pendingQueue.size,
    };
  }
}

function isTransientError(err: unknown): boolean {
  if (err instanceof AppError && err.status >= 400 && err.status < 500) return false;
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  return (
    msg.includes('temporarily unavailable') ||
    msg.includes('timeout') ||
    msg.includes('econn') ||
    msg.includes('outage') ||
    msg.includes('network') ||
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('429') ||
    msg.includes('transient')
  );
}

function normalizeSumsub(p: ParsedSumsubWebhook): NormalizedWebhookPayload {
  let targetOutcome: NormalizedWebhookPayload['targetOutcome'] = 'PENDING';
  let reason = `sumsub_${p.eventType}`;
  if (p.eventType === 'applicantOnHold' || p.eventType === 'applicantActionOnHold') {
    targetOutcome = 'MANUAL_REVIEW';
    reason = 'sumsub_applicant_on_hold';
  } else if (p.eventType === 'applicantReset') {
    targetOutcome = 'RESUBMISSION';
    reason = 'resubmission_required';
  } else if (p.eventType === 'applicantDeleted') {
    targetOutcome = 'ADVERSE_CHANGE';
    reason = 'sumsub_applicant_deleted';
  } else if (p.eventType === 'applicantReviewed' || p.eventType === 'applicantActionReviewed' || p.eventType === 'applicantWorkflowCompleted') {
    if (p.reviewAnswer === 'GREEN') {
      targetOutcome = 'VERIFIED';
      reason = 'sumsub_reviewed_green';
    } else if (p.reviewAnswer === 'RED') {
      const classified = classifyProviderFraudLabels(p.rejectLabels, p.reviewRejectType);
      targetOutcome = classified.resubmissionRequested ? 'RESUBMISSION' : 'FAILED';
      reason = classified.reason;
    } else {
      targetOutcome = 'MANUAL_REVIEW';
      reason = 'sumsub_review_inconclusive';
    }
  } else if (p.eventType === 'applicantPersonalInfoChanged' || p.eventType === 'applicantLevelChanged') {
    targetOutcome = 'ADVERSE_CHANGE';
    reason = `sumsub_${p.eventType}`;
  }
  return {
    provider: 'SUMSUB',
    eventType: p.eventType,
    providerReference: p.applicantId,
    externalUserId: p.externalUserId,
    verificationRequestId: p.correlationId,
    providerTimestampMs: p.timestampMs,
    targetOutcome,
    checkKindHint: 'IDENTITY',
    reason,
    reviewAnswer: p.reviewAnswer,
    reviewRejectType: p.reviewRejectType,
    rejectLabels: p.rejectLabels,
  };
}

function normalizeTrulioo(p: VerifiedTruliooCallback): NormalizedWebhookPayload {
  const rec = (p.rawObject.Record as Record<string, unknown> | undefined) ?? {};
  const business = (rec.Business as Record<string, unknown> | undefined) ?? (p.rawObject.Business as Record<string, unknown> | undefined) ?? {};
  const rawStatus = (p.recordStatus ?? p.status ?? '').toLowerCase();
  let targetOutcome: NormalizedWebhookPayload['targetOutcome'] = 'PENDING';
  let reason = 'trulioo_verification_pending';
  if (rawStatus === 'match' || rawStatus === 'completed' || rawStatus === 'verified') {
    targetOutcome = 'VERIFIED';
    reason = 'trulioo_record_match';
  } else if (rawStatus === 'nomatch' || rawStatus === 'failed' || rawStatus === 'error' || rawStatus === 'rejected') {
    targetOutcome = 'FAILED';
    reason = `trulioo_${rawStatus}`;
  } else if (rawStatus === 'unavailable' || rawStatus === 'timeout') {
    targetOutcome = 'UNAVAILABLE';
    reason = `trulioo_${rawStatus}`;
  }

  const fieldClaims: Record<string, string> = {};
  if (typeof p.rawObject.CountryCode === 'string') fieldClaims.country = p.rawObject.CountryCode;
  if (typeof business.BusinessName === 'string') fieldClaims.businessName = business.BusinessName;
  if (typeof business.BusinessRegistrationNumber === 'string') fieldClaims.registrationNumber = business.BusinessRegistrationNumber;

  const ref = p.transactionRecordId ?? p.transactionId ?? p.customerReferenceId ?? '';
  return {
    provider: 'TRULIOO',
    eventType: p.status ? `trulioo_${p.status.toLowerCase()}` : 'trulioo_business_verify_callback',
    providerReference: ref,
    verificationRequestId: p.transactionId ?? p.transactionRecordId,
    externalUserId: p.customerReferenceId,
    providerTimestampMs: p.timestampMs,
    targetOutcome,
    checkKindHint: 'BUSINESS',
    reason,
    fieldClaims,
  };
}

function normalizeCashfree(p: ParsedCashfreeCallback): NormalizedWebhookPayload {
  const eventType = p.eventType ?? 'DIGILOCKER_VERIFICATION_UPDATED';
  const d = p.data;
  let targetOutcome: NormalizedWebhookPayload['targetOutcome'] = 'PENDING';
  let checkKindHint: AppCheck['kind'] = 'IDENTITY';

  if (eventType.startsWith('PAN_')) checkKindHint = 'PAN';
  else if (eventType.startsWith('GSTIN_')) checkKindHint = 'GST';
  else if (eventType.startsWith('CIN_')) checkKindHint = 'BUSINESS';
  else if (eventType.startsWith('BANK_') || eventType.startsWith('RPD_')) checkKindHint = 'BANK';

  if (eventType.endsWith('_SUCCESS') || eventType.endsWith('_VERIFIED')) {
    targetOutcome = 'VERIFIED';
  } else if (eventType.endsWith('_TIMEOUT') || eventType.endsWith('_UNAVAILABLE')) {
    targetOutcome = 'UNAVAILABLE';
  } else if (
    eventType.endsWith('_FAILED') ||
    eventType.endsWith('_FAILURE') ||
    eventType.endsWith('_REJECTED') ||
    eventType.endsWith('_DENIED') ||
    eventType.endsWith('_EXPIRED') ||
    eventType.endsWith('_REVERSED')
  ) {
    targetOutcome = eventType.endsWith('_REVERSED') ? 'ADVERSE_CHANGE' : 'FAILED';
  }

  const fieldClaims: Record<string, string> = {};
  const copyString = (srcKey: string, dstKey: string) => {
    const val = d?.[srcKey];
    if (typeof val === 'string' && val.trim()) fieldClaims[dstKey] = val;
  };
  copyString('bank_account', 'bankAccount');
  copyString('ifsc', 'ifsc');
  copyString('name_at_bank', 'nameAtBank');
  copyString('pan', 'pan');
  copyString('registered_name', 'registeredName');
  copyString('gstin', 'gstin');
  copyString('legal_name_of_business', 'legalName');
  copyString('cin', 'cin');
  copyString('company_name', 'companyName');
  copyString('uid', 'uid');
  copyString('name', 'name');
  copyString('dob', 'dob');

  return {
    provider: 'CASHFREE_SECUREID',
    eventType,
    providerReference: p.referenceId ?? p.verificationId ?? '',
    verificationRequestId: p.verificationId ?? p.referenceId,
    providerTimestampMs: p.timestampMs,
    targetOutcome,
    checkKindHint,
    reason: `cashfree_${eventType.toLowerCase()}`,
    fieldClaims,
  };
}

const VALID_OUTCOMES = new Set<NormalizedWebhookPayload['targetOutcome']>([
  'PENDING', 'VERIFIED', 'FAILED', 'RESUBMISSION', 'MANUAL_REVIEW', 'ADVERSE_CHANGE', 'UNAVAILABLE',
]);

/** Reconstruct non-PII control descriptor for restart-safe retry/replay from DB columns + sanitized metadata. */
function reconstructNormalizedPayload(
  provider: WebhookProvider,
  eventType: string,
  providerReference: string | undefined,
  verificationRequestId: string | undefined,
  receivedAt: string,
  meta: Record<string, string | number | boolean | null>,
): NormalizedWebhookPayload | undefined {
  const outcome = typeof meta.targetOutcome === 'string' && VALID_OUTCOMES.has(meta.targetOutcome as NormalizedWebhookPayload['targetOutcome'])
    ? (meta.targetOutcome as NormalizedWebhookPayload['targetOutcome'])
    : undefined;
  if (!outcome) return undefined;
  const ts = typeof meta.providerTimestampMs === 'number' && Number.isFinite(meta.providerTimestampMs)
    ? meta.providerTimestampMs
    : Date.parse(receivedAt);
  return {
    provider,
    eventType,
    providerReference: providerReference ?? '',
    verificationRequestId,
    providerTimestampMs: Number.isFinite(ts) ? ts : Date.now(),
    targetOutcome: outcome,
    checkKindHint: typeof meta.checkKind === 'string' ? (meta.checkKind as AppCheck['kind']) : undefined,
    reason: typeof meta.reason === 'string' ? meta.reason : `${provider.toLowerCase()}_replayed`,
    reviewAnswer: meta.reviewAnswer === 'GREEN' || meta.reviewAnswer === 'RED' ? meta.reviewAnswer : undefined,
    reviewRejectType: meta.reviewRejectType === 'RETRY' || meta.reviewRejectType === 'FINAL' ? meta.reviewRejectType : undefined,
  };
}
