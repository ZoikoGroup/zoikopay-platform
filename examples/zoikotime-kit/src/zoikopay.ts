/**
 * Minimal Zoiko Pay merchant client (sandbox secret key) and webhook signature verification.
 * Server-side only: the secret key and webhook secret never reach the browser.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface ZoikoPayApi {
  createCheckoutSession(body: Record<string, unknown>, idempotencyKey: string): Promise<{ id: string; checkoutUrl: string; status: string }>;
  getCheckoutSession(id: string): Promise<Record<string, unknown>>;
  getPayment(id: string): Promise<{ id: string; status: string; amountMinor: number; currency: string; orderId: string; refundedAmountMinor: number; mandateId?: string; tokenSummary?: string; simulated?: boolean }>;
  refundPayment(id: string, amountMinor: number, idempotencyKey: string): Promise<{ id: string; status: string; refundedAmountMinor: number }>;
  chargeMandate(mandateId: string, body: { amountMinor: number; orderId: string; description?: string; scenario?: string }, idempotencyKey: string):
    Promise<{ id: string; status: string; amountMinor: number; currency: string; failureReason?: string }>;
  revokeMandate(mandateId: string): Promise<{ id: string; status: string }>;
  getMandate(mandateId: string): Promise<{ id: string; status: string; instrument?: string; maxAmountMinor: number; interval: string }>;
}

export class ZoikoPayError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class ZoikoPayClient implements ZoikoPayApi {
  private readonly baseUrl: string;
  private readonly secretKey: string;

  constructor(baseUrl: string, secretKey: string) {
    if (!/^sk_test_/.test(secretKey)) throw new Error('ZoikoTime TEST kit only accepts a sandbox sk_test_ key.');
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.secretKey = secretKey;
  }

  private async call<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const res = await fetch(`${this.baseUrl}/api/v1/checkout${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    // Errors are RFC 9457 problem+json: { code, title, detail }.
    const json = await res.json().catch(() => ({})) as { data?: T; code?: string; title?: string; detail?: string; meta?: { livemode?: boolean } };
    if (!res.ok) throw new ZoikoPayError(res.status, json.code ?? 'error', json.detail ?? json.title ?? `Zoiko Pay returned ${res.status}`);
    if (json.meta?.livemode !== false) throw new ZoikoPayError(500, 'livemode', 'Refusing a Zoiko Pay response that is not TEST mode.');
    return json.data as T;
  }

  createCheckoutSession(body: Record<string, unknown>, idempotencyKey: string) {
    return this.call<{ id: string; checkoutUrl: string; status: string }>('POST', '/sessions', body, idempotencyKey);
  }
  getCheckoutSession(id: string) { return this.call<Record<string, unknown>>('GET', `/sessions/${encodeURIComponent(id)}`); }
  getPayment(id: string) { return this.call<Awaited<ReturnType<ZoikoPayApi['getPayment']>>>('GET', `/payments/${encodeURIComponent(id)}`); }
  refundPayment(id: string, amountMinor: number, idempotencyKey: string) {
    return this.call<{ id: string; status: string; refundedAmountMinor: number }>('POST', `/payments/${encodeURIComponent(id)}/refund`, { amountMinor }, idempotencyKey);
  }
  chargeMandate(mandateId: string, body: { amountMinor: number; orderId: string; description?: string; scenario?: string }, idempotencyKey: string) {
    return this.call<Awaited<ReturnType<ZoikoPayApi['chargeMandate']>>>('POST', `/mandates/${encodeURIComponent(mandateId)}/charges`, body, idempotencyKey);
  }
  revokeMandate(mandateId: string) { return this.call<{ id: string; status: string }>('POST', `/mandates/${encodeURIComponent(mandateId)}/revoke`, {}); }
  getMandate(mandateId: string) {
    return this.call<Awaited<ReturnType<ZoikoPayApi['getMandate']>>>('GET', `/mandates/${encodeURIComponent(mandateId)}`);
  }
}

/** Verifies `ZoikoPay-Signature: t=<unix>,v1=<hex hmac-sha256("<t>.<rawBody>")>` within a tolerance. */
export function verifyWebhookSignature(header: string, rawBody: string, secret: string, nowSeconds: number, toleranceSeconds = 300): boolean {
  let t: number | undefined;
  const sigs: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't' && /^\d{1,12}$/.test(v)) t = Number(v);
    if (k === 'v1' && /^[a-f0-9]{64}$/.test(v)) sigs.push(v);
  }
  if (t === undefined || sigs.length === 0 || !secret) return false;
  if (Math.abs(nowSeconds - t) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest();
  return sigs.some(s => {
    const b = Buffer.from(s, 'hex');
    return b.length === expected.length && timingSafeEqual(b, expected);
  });
}

export function signWebhookForTest(secret: string, rawBody: string, t: number): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest('hex')}`;
}
