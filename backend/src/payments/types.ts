/**
 * Merchant Website Payment Integration domain types (SANDBOX MODE ONLY).
 *
 * Security & Compliance guarantees:
 * - liveEnabled stays false; paymentsEnabled (real money movement) stays false.
 * - No real card numbers (PAN), CVVs, or live credentials are collected or stored.
 * - Secrets (API keys, webhook signing secrets) are stored as salted/SHA-256 digests or encrypted/masked;
 *   plaintext credentials are returned once on creation/rotation only.
 */

export const SUPPORTED_PAYMENT_CURRENCIES = ['GBP', 'USD', 'EUR', 'INR'] as const;
export type PaymentCurrency = typeof SUPPORTED_PAYMENT_CURRENCIES[number];

export const SANDBOX_PAYMENT_METHODS = [
  'MOCK_CARD',
  'MOCK_UPI',
  'MOCK_NETBANKING',
  'MOCK_WALLET',
  'MOCK_SUBSCRIPTION',
] as const;
export type SandboxPaymentMethod = typeof SANDBOX_PAYMENT_METHODS[number];

export const CANONICAL_PAYMENT_METHODS = [
  'card',
  'apple_pay',
  'google_pay',
  // Sandbox-only simulated Apple Pay sheet; never the genuine Apple Pay integration (that is 'apple_pay').
  'apple_pay_simulator',
  'upi',
  'bank_transfer',
  'wallet',
  'subscription',
] as const;
export type CanonicalPaymentMethod = typeof CANONICAL_PAYMENT_METHODS[number];

export const MOCK_SCENARIOS = [
  'SUCCEEDED',
  'FAILED',
  'PENDING',
  'CANCELED',
  'TIMED_OUT',
  // Issuer decline variants (simulated): specific decline codes for test cards and the outcome selector.
  'INSUFFICIENT_FUNDS',
  'EXPIRED_CARD',
] as const;
export type MockPaymentScenario = typeof MOCK_SCENARIOS[number];

export const MERCHANT_WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.expired',
  'payment.succeeded',
  'payment.failed',
  'payment.pending',
  'payment.refunded',
  'payment.canceled',
  'mandate.created',
  'mandate.revoked',
] as const;
export type MerchantWebhookEventType = typeof MERCHANT_WEBHOOK_EVENTS[number];

export interface MerchantPaymentProfile {
  merchantId: string;
  tenantId: string;
  legalEntityId: string;
  displayName: string;
  brandColor: string;
  supportEmail?: string;
  kycStatus: 'APPROVED' | 'PENDING_KYC' | 'NOT_APPROVED';
  sandboxActive: boolean;
  liveEnabled: false;
  paymentsEnabled: false;
  allowedDomains: string[];
  allowedReturnUrls: string[];
  allowedCurrencies: PaymentCurrency[];
  allowedPaymentMethods: SandboxPaymentMethod[];
  updatedAt: string;
}

export interface MerchantApiCredential {
  id: string;
  merchantId: string;
  tenantId: string;
  environment: 'SANDBOX' | 'LIVE';
  label: string;
  publishableKey: string;
  secretMasked: string;
  secretHash: string;
  status: 'ACTIVE' | 'REVOKED' | 'INACTIVE_UNAPPROVED';
  createdAt: string;
  rotatedAt?: string;
  revokedAt?: string;
  lastUsedAt?: string;
}

export interface CreatedCredentialResponse {
  credential: Omit<MerchantApiCredential, 'secretHash'>;
  secretOnce?: string;
}

export type CheckoutSessionStatus =
  | 'OPEN'
  | 'PROCESSING'
  | 'COMPLETE'
  | 'PENDING'
  | 'FAILED'
  | 'CANCELED'
  | 'EXPIRED';

export interface CheckoutSessionRecord {
  id: string;
  merchantId: string;
  tenantId: string;
  merchantName: string;
  brandColor: string;
  orderId: string;
  subtotalMinor: number;
  taxMinor: number;
  totalAmountMinor: number;
  currency: PaymentCurrency;
  productDescription: string;
  customerReference: string;
  customerEmail?: string;
  customerPhone?: string;
  allowedPaymentMethods: SandboxPaymentMethod[];
  successUrl: string;
  cancelUrl: string;
  pendingUrl?: string;
  checkoutUrl: string;
  status: CheckoutSessionStatus;
  paymentStatus: 'UNPAID' | 'PAID' | 'PENDING' | 'FAILED' | 'CANCELED' | 'REFUNDED';
  paymentId?: string;
  idempotencyKey: string;
  requestDigest: string;
  metadata?: Record<string, string>;
  /** Recurring authorization the buyer is asked to give (customer-initiated first payment, then merchant-initiated). */
  mandateTerms?: MandateTerms;
  /** The mandate created when this checkout was paid with the buyer's recurring consent. */
  mandate?: PaymentMandateRecord;
  /** MANUAL: a simulated card payment is only authorized; the merchant captures or voids it later. */
  captureMethod?: 'AUTOMATIC' | 'MANUAL';
  /** 'required': the buyer must give a billing address (country-specific checks) to pay. */
  billingAddressCollection?: 'auto' | 'required';
  billingAddress?: BillingAddress;
  /** Pending simulated 3-D Secure challenge: the payment runs only after the buyer completes it. */
  threeDsChallenge?: ThreeDsChallengeRecord;
  createdAt: string;
  expiresAt: string;
  updatedAt: string;
  livemode: false;
  simulated: true;
}

export interface BillingAddress {
  country: string;
  line1?: string;
  city?: string;
  state?: string;
  postalCode?: string;
}

/** Simulated 3-D Secure challenge (sandbox ACS stand-in, not a real issuer). Holds no card data. */
export interface ThreeDsChallengeRecord {
  id: string;
  createdAt: string;
  expiresAt: string;
  instrumentLabel?: string;
  /** The pay request to run once the challenge is completed (opaque token reference only). */
  request: Record<string, unknown>;
}

export type SandboxCardBehavior = 'decline' | 'insufficient_funds' | 'expired_card' | 'three_ds_challenge' | 'decline_recurring';

export interface MandateTerms {
  description: string;
  interval: 'month' | 'year';
  /** Cap for any single merchant-initiated charge, in minor units of the checkout currency. */
  maxAmountMinor: number;
  /** Exact text the buyer agrees to; generated by the server and stored verbatim as the consent record. */
  consentText: string;
}

/**
 * Customer consent for merchant-initiated (recurring) charges on one saved payment method, kept separate from the
 * vault token (Business Requirements: distinct consent/mandate). TEST only.
 */
export interface PaymentMandateRecord {
  id: string;
  tenantId: string;
  merchantId: string;
  customerReference: string;
  paymentMethodId: string;
  instrumentSummary: string;
  currency: PaymentCurrency;
  maxAmountMinor: number;
  interval: 'month' | 'year';
  description: string;
  consentText: string;
  consentTextSha256: string;
  consentedAt: string;
  sourceSessionId: string;
  sourcePaymentId: string;
  status: 'ACTIVE' | 'REVOKED';
  revokedAt?: string;
  revokedBy?: string;
  /** Mandate id in the Go execution engine when payments run there. */
  engineMandateId?: string;
  createdAt: string;
  updatedAt: string;
  livemode: false;
}

export type PaymentState =
  | 'CREATED'
  | 'PROCESSING'
  | 'AUTHORIZED'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'PENDING'
  | 'CANCELED'
  | 'TIMED_OUT'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED'
  /** Capture requested from the processor; the CAPTURE webhook decides. */
  | 'CAPTURE_PENDING'
  /** Cancel (void) requested from the processor; the CANCELLATION webhook decides. */
  | 'CANCEL_PENDING';

export interface RefundRecord {
  id: string;
  paymentId: string;
  amountMinor: number;
  currency: PaymentCurrency;
  reason: string;
  /** PENDING: accepted by the processor, final outcome arrives by webhook. The amount stays reserved. */
  status: 'SUCCEEDED' | 'FAILED' | 'PENDING';
  processorReference: string;
  failureReason?: string;
  createdAt: string;
  updatedAt?: string;
  simulated: boolean;
}

/** A processor operation that was sent but whose outcome is not yet known. */
export interface PendingProcessorOperation {
  id: string;
  kind: 'capture' | 'cancel';
  requestedAt: string;
  processorReference?: string;
}

export interface ReconciliationRecord {
  reference: string;
  status: 'MATCHED' | 'PENDING_SETTLEMENT' | 'EXCEPTION' | 'NOT_APPLICABLE';
  processorAdapter: string;
  expectedAmountMinor: number;
  settledAmountMinor: number;
  currency: PaymentCurrency;
  recordedAt: string;
}

export interface PaymentTransactionRecord {
  id: string;
  sessionId: string;
  merchantId: string;
  tenantId: string;
  orderId: string;
  amountMinor: number;
  taxMinor: number;
  refundedAmountMinor: number;
  currency: PaymentCurrency;
  method: SandboxPaymentMethod;
  tokenSummary: string;
  status: PaymentState;
  /** Mock processor outcome scenario; absent for payments sent to a real TEST processor. */
  scenario?: MockPaymentScenario;
  processorName: string;
  processorReference: string;
  failureCode?: string;
  failureReason?: string;
  retryCount: number;
  maxRetries: number;
  reconciliation: ReconciliationRecord;
  refunds: RefundRecord[];
  /** Real TEST processor payments only. */
  captureMethod?: 'AUTOMATIC' | 'MANUAL';
  capturedAmountMinor?: number;
  /** True while the processor has not confirmed the authorization outcome (timeout); no new attempt is allowed. */
  outcomeUnknown?: boolean;
  pendingOperation?: PendingProcessorOperation;
  /** 'merchant' for a merchant-initiated charge under a mandate (no buyer present); otherwise the buyer paid. */
  initiator?: 'customer' | 'merchant';
  mandateId?: string;
  /** Digest of the merchant-initiated charge request, for Idempotency-Key replay checks. */
  requestDigest?: string;
  /** Amount originally authorized when a manual capture took less (partial capture). */
  authorizedAmountMinor?: number;
  /** Simulated 3-D Secure result for this attempt (sandbox ACS stand-in). */
  authentication?: { method: '3ds_sandbox'; result: 'authenticated' | 'failed'; challengeId: string; simulated: true };
  billingAddress?: BillingAddress;
  /** Set when the buyer paid through a wallet SIMULATOR (no Apple Pay / Google Pay sheet, device or token). */
  walletSimulator?: { provider: 'apple_pay' | 'google_pay'; brand: string; last4: string; simulated: true };
  createdAt: string;
  updatedAt: string;
  livemode: false;
  /** False only for payments handled by a real TEST processor (no simulated outcome). */
  simulated: boolean;
}

export interface MerchantWebhookEndpoint {
  id: string;
  merchantId: string;
  tenantId: string;
  url: string;
  description: string;
  events: MerchantWebhookEventType[];
  secretMasked: string;
  secretCurrent: string;
  secretPrevious?: string;
  previousSecretExpiresAt?: string;
  status: 'ACTIVE' | 'DISABLED' | 'FAILING';
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryLog {
  id: string;
  eventId: string;
  endpointId: string;
  merchantId: string;
  tenantId: string;
  eventType: MerchantWebhookEventType;
  url: string;
  attemptCount: number;
  maxAttempts: number;
  status: 'DELIVERED' | 'RETRYING' | 'FAILED' | 'DEAD_LETTER';
  lastHttpStatus?: number;
  lastOutcome: string;
  nextRetryAt?: string;
  timestampHeader: number;
  payloadDigest: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentAuditEntry {
  id: string;
  tenantId: string;
  merchantId: string;
  actor: string;
  action: string;
  resourceType: 'credential' | 'profile' | 'checkout_session' | 'payment' | 'refund' | 'webhook' | 'terminal';
  resourceId: string;
  detail: Record<string, unknown>;
  at: string;
}

export interface MerchantTerminalConfig {
  terminalId: string;
  merchantId: string;
  tenantId: string;
  displayLabel: string;
  statementDescriptor: string;
  mcc: string;
  allowedCurrencies: PaymentCurrency[];
  allowedMethods: string[];
  defaultCaptureMethod: 'AUTOMATIC' | 'MANUAL';
  preferredConnectorId: string;
  fallbackConnectorIds: string[];
  maxRetryAttempts: number;
  resolutionDeadlineSeconds: number;
  liveEnabled: false;
  paymentsEnabled: boolean;
  status: 'ACTIVE' | 'SUSPENDED' | 'DRAFT';
  policyVersion: string;
}

export interface CheckoutMethodCapability {
  id: SandboxPaymentMethod;
  canonicalMethod: CanonicalPaymentMethod;
  label: string;
  enabled: boolean;
  reasonIfDisabled?: string;
  requiresHostedFields?: boolean;
  requiresWalletEnvelope?: boolean;
  sandboxOnly: true;
}

export interface MaskedInstrumentSummary {
  methodType: CanonicalPaymentMethod;
  brand?: string;
  last4?: string;
  expMonth?: number;
  expYear?: number;
  funding?: string;
  maskedHandle?: string;
  bankRail?: string;
  walletNetwork?: string;
  /** Behaviour of a documented sandbox test card (decline codes, 3-D Secure challenge). Local sandbox vault only. */
  sandboxBehavior?: SandboxCardBehavior;
}

export interface SavedPaymentMethodSummary {
  id: string;
  methodType: CanonicalPaymentMethod;
  summary: MaskedInstrumentSummary;
  status: 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED';
  consentGrantedAt: string;
  consentPurpose: string;
  expiresAt: string;
}

export interface CreatedTokenSessionView {
  tokenSessionId: string;
  csrfNonce: string;
  allowedOrigin: string;
  vaultIntakeUrl: string;
  methodTypes: CanonicalPaymentMethod[];
  expiresAt: string;
}
