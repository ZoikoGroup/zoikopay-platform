/**
 * Outgoing Merchant Webhooks System (SANDBOX MODE ONLY).
 *
 * Security & Reliability features:
 * - HTTPS required (http://localhost / 127.0.0.1 permitted in local TEST/sandbox only).
 * - Blocks embedded credentials, private metadata IPs (169.254.169.254), and redirect following.
 * - HMAC-SHA256 signatures over "<timestamp>.<rawBody>" via ZoikoPay-Signature & X-Zoiko-Signature.
 * - Secret rotation with configurable previous-secret verification grace window.
 * - Timestamp tolerance & replay protection (eventId nonce cache for receivers).
 * - Automatic exponential-backoff retries with delivery history and dead-letter monitoring.
 */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { MerchantWebhookEndpoint, MerchantWebhookEventType, WebhookDeliveryLog } from './types.js';

export const WEBHOOK_SIGNATURE_HEADER = 'ZoikoPay-Signature';
export const WEBHOOK_ALT_SIGNATURE_HEADER = 'X-Zoiko-Signature';
export const WEBHOOK_EVENT_ID_HEADER = 'ZoikoPay-Event-Id';
export const WEBHOOK_TIMESTAMP_HEADER = 'ZoikoPay-Timestamp';

export const DEFAULT_WEBHOOK_RETRY_DELAYS_MS = [0, 250, 1000, 3000] as const;

export function newWebhookSecret(): string {
  return `whsec_sbx_${randomBytes(24).toString('base64url').replace(/[-_]/g, 'x').slice(0, 32)}`;
}

export function maskWebhookSecret(secret: string): string {
  return `whsec_••••${secret.slice(-4)}`;
}

export function signWebhookPayload(secret: string, rawBody: string, timestampSeconds: number): string {
  const v1 = createHmac('sha256', secret).update(`${timestampSeconds}.${rawBody}`, 'utf8').digest('hex');
  return `t=${timestampSeconds},v1=${v1}`;
}

export function parseSignatureHeader(header: string): { timestamp?: number; signatures: string[] } {
  let timestamp: number | undefined;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === 't') {
      const n = Number(v);
      if (Number.isInteger(n)) timestamp = n;
    } else if (k === 'v1' && /^[a-f0-9]{64}$/.test(v)) {
      signatures.push(v);
    }
  }
  return { timestamp, signatures };
}

export class WebhookReplayGuard {
  private readonly seen = new Map<string, number>();

  constructor(private readonly ttlMs = 15 * 60 * 1000) {}

  consume(eventId: string, nowMs = Date.now()): boolean {
    for (const [id, exp] of this.seen) {
      if (exp <= nowMs) this.seen.delete(id);
    }
    if (!eventId || this.seen.has(eventId)) return false;
    this.seen.set(eventId, nowMs + this.ttlMs);
    return true;
  }
}

export function verifyMerchantWebhook(opts: {
  signatureHeader: string;
  rawBody: string;
  secrets: readonly string[];
  nowSeconds: number;
  toleranceSeconds?: number;
  eventId?: string;
  replayGuard?: WebhookReplayGuard;
}): { valid: boolean; reason?: string } {
  const parsed = parseSignatureHeader(opts.signatureHeader);
  if (parsed.timestamp === undefined || parsed.signatures.length === 0) {
    return { valid: false, reason: 'malformed_signature_header' };
  }
  const tolerance = opts.toleranceSeconds ?? 300;
  if (Math.abs(opts.nowSeconds - parsed.timestamp) > tolerance) {
    return { valid: false, reason: 'timestamp_outside_tolerance' };
  }

  let matched = false;
  for (const secret of opts.secrets) {
    if (!secret) continue;
    const expectedHex = createHmac('sha256', secret)
      .update(`${parsed.timestamp}.${opts.rawBody}`, 'utf8')
      .digest('hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    for (const candidate of parsed.signatures) {
      const candBuf = Buffer.from(candidate, 'hex');
      if (candBuf.length === expectedBuf.length && timingSafeEqual(candBuf, expectedBuf)) {
        matched = true;
        break;
      }
    }
    if (matched) break;
  }
  if (!matched) return { valid: false, reason: 'signature_mismatch' };

  if (opts.replayGuard) {
    let resolvedId = opts.eventId;
    if (!resolvedId) {
      try {
        const body = JSON.parse(opts.rawBody) as { id?: unknown };
        if (typeof body.id === 'string') resolvedId = body.id;
      } catch { /* ignore */ }
    }
    if (!resolvedId || !opts.replayGuard.consume(resolvedId, opts.nowSeconds * 1000)) {
      return { valid: false, reason: 'replayed_or_missing_event_id' };
    }
  }
  return { valid: true };
}

export function validateWebhookEndpointUrl(raw: string, allowLoopbackTest = true): { ok: boolean; reason?: string } {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'Invalid URL syntax.' };
  }
  if (u.username || u.password || u.hash) {
    return { ok: false, reason: 'Webhook URL must not include credentials or URL fragments.' };
  }
  const host = u.hostname.toLowerCase();
  if (host === '169.254.169.254' || host === 'metadata.google.internal') {
    return { ok: false, reason: 'Cloud metadata addresses are forbidden.' };
  }
  if (u.protocol === 'https:') {
    return { ok: true };
  }
  if (allowLoopbackTest && u.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]')) {
    return { ok: true };
  }
  return { ok: false, reason: 'Webhook endpoint must use https:// (http://localhost allowed in local sandbox tests only).' };
}

export type WebhookTransport = (url: string, init: {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}) => Promise<{ status: number }>;

export interface BuiltWebhookEnvelope {
  id: string;
  object: 'event';
  type: MerchantWebhookEventType;
  created_at: string;
  livemode: false;
  simulated: true;
  merchant_id: string;
  data: Record<string, unknown>;
}

export class MerchantWebhookDispatcher {
  private readonly delaysMs: readonly number[];
  private readonly transport: WebhookTransport;
  private readonly allowLoopback: boolean;
  private readonly now: () => number;

  constructor(opts: {
    retryDelaysMs?: readonly number[];
    transport?: WebhookTransport;
    allowLoopback?: boolean;
    now?: () => number;
  } = {}) {
    this.delaysMs = opts.retryDelaysMs?.length ? opts.retryDelaysMs : DEFAULT_WEBHOOK_RETRY_DELAYS_MS;
    this.allowLoopback = opts.allowLoopback ?? true;
    this.now = opts.now ?? Date.now;
    this.transport = opts.transport ?? (async (url, init) => {
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
        headers: init.headers,
        body: init.body,
      });
      await res.body?.cancel().catch(() => undefined);
      return { status: res.status };
    });
  }

  buildEnvelope(merchantId: string, eventType: MerchantWebhookEventType, data: Record<string, unknown>): BuiltWebhookEnvelope {
    return {
      id: `evt_sbx_${randomUUID().replaceAll('-', '').slice(0, 24)}`,
      object: 'event',
      type: eventType,
      created_at: new Date(this.now()).toISOString(),
      livemode: false,
      simulated: true,
      merchant_id: merchantId,
      data,
    };
  }

  async deliver(
    endpoint: MerchantWebhookEndpoint,
    envelope: BuiltWebhookEnvelope,
    onUpdate?: (log: WebhookDeliveryLog) => void | Promise<void>,
  ): Promise<WebhookDeliveryLog> {
    const rawBody = JSON.stringify(envelope);
    const payloadDigest = createHash('sha256').update(rawBody, 'utf8').digest('hex');
    const id = `whd_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const nowIso = new Date(this.now()).toISOString();

    const log: WebhookDeliveryLog = {
      id,
      eventId: envelope.id,
      endpointId: endpoint.id,
      merchantId: endpoint.merchantId,
      tenantId: endpoint.tenantId,
      eventType: envelope.type,
      url: endpoint.url,
      attemptCount: 0,
      maxAttempts: this.delaysMs.length,
      status: 'RETRYING',
      lastOutcome: 'Queued for delivery',
      timestampHeader: Math.floor(this.now() / 1000),
      payloadDigest,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const urlCheck = validateWebhookEndpointUrl(endpoint.url, this.allowLoopback);
    if (!urlCheck.ok) {
      log.status = 'DEAD_LETTER';
      log.lastOutcome = urlCheck.reason ?? 'Blocked webhook URL';
      await onUpdate?.(structuredClone(log));
      return log;
    }

    for (let i = 0; i < this.delaysMs.length; i++) {
      const delay = this.delaysMs[i] ?? 0;
      if (delay > 0) {
        await new Promise(resolve => setTimeout(resolve, delay));
      }
      const ts = Math.floor(this.now() / 1000);
      const sig = signWebhookPayload(endpoint.secretCurrent, rawBody, ts);
      log.attemptCount = i + 1;
      log.timestampHeader = ts;
      log.updatedAt = new Date(this.now()).toISOString();

      try {
        const res = await this.transport(endpoint.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'ZoikoPay-MerchantWebhooks/1.0 (SANDBOX)',
            [WEBHOOK_SIGNATURE_HEADER]: sig,
            [WEBHOOK_ALT_SIGNATURE_HEADER]: sig,
            [WEBHOOK_EVENT_ID_HEADER]: envelope.id,
            [WEBHOOK_TIMESTAMP_HEADER]: String(ts),
          },
          body: rawBody,
        });
        log.lastHttpStatus = res.status;
        if (res.status >= 200 && res.status < 300) {
          log.status = 'DELIVERED';
          log.lastOutcome = `${res.status} OK`;
          delete log.nextRetryAt;
          await onUpdate?.(structuredClone(log));
          return log;
        }
        log.lastOutcome = `HTTP ${res.status} from merchant webhook`;
      } catch (err) {
        log.lastOutcome = err instanceof Error ? err.message.slice(0, 120) : 'Network failure';
      }

      const hasMore = i + 1 < this.delaysMs.length;
      if (hasMore) {
        log.status = 'RETRYING';
        log.nextRetryAt = new Date(this.now() + (this.delaysMs[i + 1] ?? 1000)).toISOString();
      } else {
        log.status = 'DEAD_LETTER';
        delete log.nextRetryAt;
      }
      await onUpdate?.(structuredClone(log));
    }

    return log;
  }
}
