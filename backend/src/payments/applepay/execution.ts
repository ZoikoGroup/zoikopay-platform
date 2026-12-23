/**
 * Apple Pay execution contract (ADR 0003, ADR 0006, OPEN_QUESTIONS Q43).
 *
 * The console BFF never contacts a payment processor and never sees Apple's payment data. The browser sends the
 * Apple Pay token straight to the isolated Go vault (cmd/vault), which verifies Apple's signature and seals it.
 * The BFF then asks the Go execution engine (cmd/execution: BC-03 payments, BC-04 connectors) to create and confirm
 * a payment intent with the opaque `pmt_` reference. BC-03 consumes the token, BC-04 obtains the sealed payload
 * from the vault over mTLS and calls the TEST processor (Adyen, provisional), and processor webhooks go to BC-04.
 *
 * Idempotency: every engine call carries an Idempotency-Key derived from stable inputs (the single-use token,
 * the intent, the client's own key). The engine stores keys in PostgreSQL, so a retry after a BFF restart, or the
 * same request reaching another BFF instance, replays the first result instead of charging or refunding twice.
 */
import { createHash } from 'node:crypto';

export interface ExecutionScope {
  tenantId: string;
  merchantId: string;
  legalEntityId?: string;
}

/** BC-03 PaymentIntent as the engine reports it (statuses and resolutions are lower-case on the wire). */
export interface ExecutionIntentSnapshot {
  intentId: string;
  status: string;
  operationResolution: string | null;
  amountMinor: number;
  amountCapturedMinor: number;
  currency: string;
}

export interface ExecutionRefundSnapshot {
  refundId: string;
  status: string;
  amountMinor: number;
}

export type ApplePayAuthorizeResult =
  | { kind: 'SNAPSHOT'; snapshot: ExecutionIntentSnapshot }
  /** The engine may have dispatched the payment but did not answer: never retry with a new token. */
  | { kind: 'UNKNOWN'; intentId?: string; reason: string };

export interface ApplePayExecution {
  readonly id: string;
  /** True when the engine has a registered, non-tripped connector that declares apple_pay. */
  applePayProcessorAvailable(scope: ExecutionScope): Promise<boolean>;
  authorizeApplePay(scope: ExecutionScope, req: {
    tokenRef: string;
    amountMinor: number;
    currency: string;
    manualCapture: boolean;
    merchantReference: string;
    /** Stable seed: the same seed always yields the same engine idempotency keys. */
    seed: string;
  }): Promise<ApplePayAuthorizeResult>;
  getIntent(scope: ExecutionScope, intentId: string): Promise<ExecutionIntentSnapshot>;
  captureIntent(scope: ExecutionScope, intentId: string, amountMinor: number, seed: string): Promise<ExecutionIntentSnapshot>;
  cancelIntent(scope: ExecutionScope, intentId: string, seed: string): Promise<ExecutionIntentSnapshot>;
  refundIntent(scope: ExecutionScope, intentId: string, amountMinor: number, reason: string, seed: string): Promise<ExecutionRefundSnapshot>;
  getRefund(scope: ExecutionScope, refundId: string): Promise<ExecutionRefundSnapshot>;
}

/**
 * A UUID-shaped key derived from a seed (SHA-256, RFC 9562 version 8 layout). The engine requires UUID keys; a
 * derived one is the same on every BFF instance and after restarts.
 */
export function deterministicUuid(seed: string): string {
  const h = createHash('sha256').update(`zoikopay:bff-execution-idem:v1\n${seed}`).digest();
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x80;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}
