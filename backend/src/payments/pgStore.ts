/**
 * PostgreSQL persistence helper for Merchant Payment Integration (SANDBOX / TEST ONLY).
 * Matches onboarding migration 0004_merchant_payment_integration.sql with tenant RLS via app.tenant_id.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import type {
  CheckoutSessionRecord,
  MerchantApiCredential,
  MerchantPaymentProfile,
  MerchantWebhookEndpoint,
  PaymentAuditEntry,
  PaymentTransactionRecord,
  WebhookDeliveryLog,
} from './types.js';

export class PgPaymentStore {
  private readonly pool: Pool;
  private readonly encryptionKey?: Buffer;

  constructor(connectionString: string, encryptionKey?: Buffer) {
    this.pool = new Pool({ connectionString });
    this.encryptionKey = encryptionKey;
  }

  private sealSecret(plain?: string): string | undefined {
    if (!plain || !this.encryptionKey || this.encryptionKey.length !== 32) return undefined;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${ct.toString('hex')}`;
  }

  private unsealSecret(sealed?: string): string | undefined {
    if (!sealed || !this.encryptionKey || this.encryptionKey.length !== 32) return undefined;
    const [ver, ivHex, tagHex, ctHex] = sealed.split(':');
    if (ver !== 'v1' || !ivHex || !tagHex || !ctHex) return undefined;
    try {
      const iv = Buffer.from(ivHex, 'hex');
      const tag = Buffer.from(tagHex, 'hex');
      const ct = Buffer.from(ctHex, 'hex');
      const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
      return undefined;
    }
  }

  async withTenant<T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async upsertProfile(p: MerchantPaymentProfile): Promise<void> {
    await this.withTenant(p.tenantId, c => c.query(
      `INSERT INTO onboarding.merchant_payment_profiles
       (tenant_id, merchant_id, legal_entity_id, display_name, kyc_status, live_enabled, payments_enabled, allowed_domains, allowed_return_urls, profile, updated_at)
       VALUES ($1, $2, $3, $4, $5, false, false, $6::jsonb, $7::jsonb, $8::jsonb, $9)
       ON CONFLICT (tenant_id, merchant_id) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         kyc_status = EXCLUDED.kyc_status,
         allowed_domains = EXCLUDED.allowed_domains,
         allowed_return_urls = EXCLUDED.allowed_return_urls,
         profile = EXCLUDED.profile,
         updated_at = EXCLUDED.updated_at`,
      [p.tenantId, p.merchantId, p.legalEntityId, p.displayName, p.kycStatus, JSON.stringify(p.allowedDomains), JSON.stringify(p.allowedReturnUrls), JSON.stringify(p), p.updatedAt],
    ));
  }

  async upsertCredential(k: MerchantApiCredential): Promise<void> {
    const { secretHash: _h, ...meta } = k;
    await this.withTenant(k.tenantId, c => c.query(
      `INSERT INTO onboarding.merchant_api_keys
       (id, tenant_id, merchant_id, environment, publishable_key, secret_hash, secret_masked, status, metadata, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         publishable_key = EXCLUDED.publishable_key,
         secret_hash = EXCLUDED.secret_hash,
         secret_masked = EXCLUDED.secret_masked,
         status = EXCLUDED.status,
         metadata = EXCLUDED.metadata`,
      [k.id, k.tenantId, k.merchantId, k.environment, k.publishableKey, k.secretHash, k.secretMasked, k.status, JSON.stringify(meta), k.createdAt],
    ));
  }

  async upsertSession(s: CheckoutSessionRecord): Promise<void> {
    await this.withTenant(s.tenantId, c => c.query(
      `INSERT INTO onboarding.checkout_sessions
       (tenant_id, id, merchant_id, idempotency_key, request_digest, status, payment_status, total_amount_minor, currency, payload, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         status = EXCLUDED.status,
         payment_status = EXCLUDED.payment_status,
         payload = EXCLUDED.payload`,
      [s.tenantId, s.id, s.merchantId, s.idempotencyKey, s.requestDigest, s.status, s.paymentStatus, s.totalAmountMinor, s.currency, JSON.stringify(s), s.createdAt, s.expiresAt],
    ));
  }

  async upsertPayment(p: PaymentTransactionRecord): Promise<void> {
    await this.withTenant(p.tenantId, c => c.query(
      `INSERT INTO onboarding.payment_transactions
       (tenant_id, id, session_id, merchant_id, status, amount_minor, currency, payload, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         status = EXCLUDED.status,
         payload = EXCLUDED.payload,
         updated_at = EXCLUDED.updated_at`,
      [p.tenantId, p.id, p.sessionId, p.merchantId, p.status, p.amountMinor, p.currency, JSON.stringify(p), p.createdAt, p.updatedAt],
    ));
  }

  async upsertWebhookEndpoint(e: MerchantWebhookEndpoint): Promise<void> {
    const sealedCurrent = this.sealSecret(e.secretCurrent);
    const sealedPrevious = this.sealSecret(e.secretPrevious);
    await this.withTenant(e.tenantId, c => c.query(
      `INSERT INTO onboarding.merchant_webhook_endpoints
       (tenant_id, id, merchant_id, url, status, payload, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         url = EXCLUDED.url,
         status = EXCLUDED.status,
         payload = EXCLUDED.payload`,
      [
        e.tenantId,
        e.id,
        e.merchantId,
        e.url,
        e.status,
        JSON.stringify({
          ...e,
          secretCurrent: undefined,
          secretPrevious: undefined,
          ...(sealedCurrent ? { secretCurrentCipher: sealedCurrent } : {}),
          ...(sealedPrevious ? { secretPreviousCipher: sealedPrevious } : {}),
        }),
        e.createdAt,
      ],
    ));
  }

  async upsertWebhookDelivery(d: WebhookDeliveryLog): Promise<void> {
    await this.withTenant(d.tenantId, c => c.query(
      `INSERT INTO onboarding.merchant_webhook_deliveries
       (id, tenant_id, merchant_id, endpoint_id, event_id, event_type, status, attempt_count, payload, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         status = EXCLUDED.status,
         attempt_count = EXCLUDED.attempt_count,
         payload = EXCLUDED.payload,
         updated_at = EXCLUDED.updated_at`,
      [d.id, d.tenantId, d.merchantId, d.endpointId, d.eventId, d.eventType, d.status, d.attemptCount, JSON.stringify(d), d.updatedAt],
    ));
  }

  async appendAudit(entry: PaymentAuditEntry): Promise<void> {
    await this.withTenant(entry.tenantId, c => c.query(
      `INSERT INTO onboarding.payment_audit_logs
       (id, tenant_id, merchant_id, actor, action, resource_type, resource_id, detail, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [entry.id, entry.tenantId, entry.merchantId, entry.actor, entry.action, entry.resourceType, entry.resourceId, JSON.stringify(entry.detail), entry.at],
    ));
  }

  async listSessions(tenantId: string): Promise<CheckoutSessionRecord[]> {
    const r = await this.withTenant(tenantId, c => c.query<{ payload: CheckoutSessionRecord }>(
      'SELECT payload FROM onboarding.checkout_sessions ORDER BY created_at DESC LIMIT 200',
    ));
    return r.rows.map(x => x.payload);
  }

  async listPayments(tenantId: string): Promise<PaymentTransactionRecord[]> {
    const r = await this.withTenant(tenantId, c => c.query<{ payload: PaymentTransactionRecord }>(
      'SELECT payload FROM onboarding.payment_transactions ORDER BY created_at DESC LIMIT 200',
    ));
    return r.rows.map(x => x.payload);
  }

  async loadTenantSnapshot(tenantId: string): Promise<{
    profiles: MerchantPaymentProfile[];
    credentials: MerchantApiCredential[];
    sessions: CheckoutSessionRecord[];
    payments: PaymentTransactionRecord[];
    webhooks: MerchantWebhookEndpoint[];
    deliveries: WebhookDeliveryLog[];
    auditLogs: PaymentAuditEntry[];
  }> {
    return this.withTenant(tenantId, async c => {
      const profilesR = await c.query<{ profile: MerchantPaymentProfile }>('SELECT profile FROM onboarding.merchant_payment_profiles');
      const credsR = await c.query<{ secret_hash: string; metadata: Omit<MerchantApiCredential, 'secretHash'> }>(
        'SELECT secret_hash, metadata FROM onboarding.merchant_api_keys ORDER BY created_at ASC',
      );
      const sessionsR = await c.query<{ payload: CheckoutSessionRecord }>('SELECT payload FROM onboarding.checkout_sessions ORDER BY created_at ASC LIMIT 500');
      const paymentsR = await c.query<{ payload: PaymentTransactionRecord }>('SELECT payload FROM onboarding.payment_transactions ORDER BY created_at ASC LIMIT 500');
      const webhooksR = await c.query<{ payload: MerchantWebhookEndpoint & { secretCurrentCipher?: string; secretPreviousCipher?: string } }>(
        'SELECT payload FROM onboarding.merchant_webhook_endpoints ORDER BY created_at ASC',
      );
      const deliveriesR = await c.query<{ payload: WebhookDeliveryLog }>('SELECT payload FROM onboarding.merchant_webhook_deliveries ORDER BY updated_at ASC LIMIT 500');
      const auditsR = await c.query<{ id: string; tenant_id: string; merchant_id: string; actor: string; action: string; resource_type: PaymentAuditEntry['resourceType']; resource_id: string; detail: Record<string, unknown>; at: string }>(
        'SELECT id, tenant_id, merchant_id, actor, action, resource_type, resource_id, detail, at FROM onboarding.payment_audit_logs ORDER BY seq DESC LIMIT 500',
      );
      return {
        profiles: profilesR.rows.map(r => r.profile),
        credentials: credsR.rows.map(r => ({ ...r.metadata, secretHash: r.secret_hash })),
        sessions: sessionsR.rows.map(r => r.payload),
        payments: paymentsR.rows.map(r => r.payload),
        webhooks: webhooksR.rows.map(({ payload }) => {
          const { secretCurrentCipher, secretPreviousCipher, ...rest } = payload;
          const secretCurrent = this.unsealSecret(secretCurrentCipher) ?? '';
          const secretPrevious = this.unsealSecret(secretPreviousCipher);
          return { ...rest, secretCurrent, ...(secretPrevious ? { secretPrevious } : {}) };
        }),
        deliveries: deliveriesR.rows.map(r => r.payload),
        auditLogs: auditsR.rows.map(r => ({
          id: r.id,
          tenantId: r.tenant_id,
          merchantId: r.merchant_id,
          actor: r.actor,
          action: r.action,
          resourceType: r.resource_type,
          resourceId: r.resource_id,
          detail: r.detail,
          at: new Date(r.at).toISOString(),
        })),
      };
    });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
