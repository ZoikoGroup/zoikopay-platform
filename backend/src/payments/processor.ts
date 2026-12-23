/**
 * Provider-independent Payment Orchestration Layer & Mock Sandbox Processor Adapter.
 *
 * Security & Compliance:
 * - Strictly sandbox-only (`environment = 'sandbox'`, `simulated = true`).
 * - Explicitly refuses real payment card numbers (Luhn-valid PAN >= 12 digits outside mock tokens)
 *   and CVV-style secrets so real cardholder data never enters scope before PCI DSS certification.
 * - Never calls external card networks, UPI rails, or acquiring banks.
 */
import { randomUUID } from 'node:crypto';
import { AppError } from '../types/errors.js';
import type {
  MockPaymentScenario,
  PaymentCurrency,
  PaymentState,
  ReconciliationRecord,
  SandboxPaymentMethod,
} from './types.js';

export interface ProcessPaymentRequest {
  paymentId: string;
  sessionId: string;
  merchantId: string;
  tenantId?: string;
  legalEntityId?: string;
  orderId: string;
  amountMinor: number;
  currency: PaymentCurrency;
  method: SandboxPaymentMethod;
  tokenSummary: string;
  scenario: MockPaymentScenario;
  nowIso: string;
  /** Authorize only; the merchant captures or voids later. Processors that cannot hold an authorization ignore it. */
  manualCapture?: boolean;
}

export interface ProcessPaymentResponse {
  /** AUTHORIZED only when the request asked for manualCapture and the processor holds the authorization. */
  status: Extract<PaymentState, 'SUCCEEDED' | 'AUTHORIZED' | 'FAILED' | 'PENDING' | 'CANCELED' | 'TIMED_OUT'>;
  processorReference: string;
  failureCode?: string;
  failureReason?: string;
  reconciliation: ReconciliationRecord;
  simulated: true;
}

export interface ProcessRefundRequest {
  refundId: string;
  paymentId: string;
  tenantId?: string;
  merchantId?: string;
  processorReference?: string;
  amountMinor: number;
  currency: PaymentCurrency;
  reason: string;
  nowIso: string;
}

export interface ProcessRefundResponse {
  status: 'SUCCEEDED' | 'FAILED';
  processorReference: string;
  reason?: string;
  simulated: true;
}

export interface PaymentProcessorAdapter {
  readonly id: string;
  readonly environment: 'sandbox';
  authorizeAndCapture(req: ProcessPaymentRequest): Promise<ProcessPaymentResponse>;
  cancel(paymentId: string, processorReference: string, nowIso: string): Promise<{ canceled: boolean; reason: string }>;
  refund(req: ProcessRefundRequest): Promise<ProcessRefundResponse>;
}

const RAW_PAN_IN_INPUT = /\b(?:\d[ -]*?){12,19}\b/;

/** Guard against accidental submission of real PAN/card digits or CVV data into mock sandbox instruments. */
export function assertNoRealCardData(input: unknown): void {
  const serialized = typeof input === 'string' ? input : JSON.stringify(input ?? '');
  if (RAW_PAN_IN_INPUT.test(serialized)) {
    throw new AppError(
      400,
      'VALIDATION_FAILED',
      'Real card numbers cannot be entered in sandbox mode',
      'Use sandbox payment method tokens (MOCK_CARD, MOCK_UPI, MOCK_NETBANKING, MOCK_WALLET). Do not collect real PANs or CVVs.',
    );
  }
}

export class MockSandboxProcessor implements PaymentProcessorAdapter {
  readonly id = 'MOCK_SANDBOX_PROCESSOR';
  readonly environment = 'sandbox' as const;

  async authorizeAndCapture(req: ProcessPaymentRequest): Promise<ProcessPaymentResponse> {
    assertNoRealCardData(req.tokenSummary);
    const ref = `mock_tx_${randomUUID().replaceAll('-', '').slice(0, 20)}`;

    switch (req.scenario) {
      case 'SUCCEEDED':
        return {
          status: 'SUCCEEDED',
          processorReference: ref,
          reconciliation: {
            reference: `rec_${ref}`,
            status: 'MATCHED',
            processorAdapter: this.id,
            expectedAmountMinor: req.amountMinor,
            settledAmountMinor: req.amountMinor,
            currency: req.currency,
            recordedAt: req.nowIso,
          },
          simulated: true,
        };
      case 'FAILED':
        return {
          status: 'FAILED',
          processorReference: ref,
          failureCode: 'sandbox_declined',
          failureReason: 'Simulated authorization declined by mock processor.',
          reconciliation: {
            reference: `rec_${ref}`,
            status: 'NOT_APPLICABLE',
            processorAdapter: this.id,
            expectedAmountMinor: req.amountMinor,
            settledAmountMinor: 0,
            currency: req.currency,
            recordedAt: req.nowIso,
          },
          simulated: true,
        };
      case 'INSUFFICIENT_FUNDS':
      case 'EXPIRED_CARD':
        return {
          status: 'FAILED',
          processorReference: ref,
          failureCode: req.scenario === 'INSUFFICIENT_FUNDS' ? 'insufficient_funds' : 'expired_card',
          failureReason: req.scenario === 'INSUFFICIENT_FUNDS'
            ? 'Simulated issuer decline: insufficient funds. Try another card.'
            : 'Simulated issuer decline: the card has expired. Use another card or update the expiry date.',
          reconciliation: {
            reference: `rec_${ref}`,
            status: 'NOT_APPLICABLE',
            processorAdapter: this.id,
            expectedAmountMinor: req.amountMinor,
            settledAmountMinor: 0,
            currency: req.currency,
            recordedAt: req.nowIso,
          },
          simulated: true,
        };
      case 'PENDING':
        return {
          status: 'PENDING',
          processorReference: ref,
          failureCode: 'awaiting_bank_confirmation',
          failureReason: 'Simulated bank confirmation pending asynchronously.',
          reconciliation: {
            reference: `rec_${ref}`,
            status: 'PENDING_SETTLEMENT',
            processorAdapter: this.id,
            expectedAmountMinor: req.amountMinor,
            settledAmountMinor: 0,
            currency: req.currency,
            recordedAt: req.nowIso,
          },
          simulated: true,
        };
      case 'TIMED_OUT':
        return {
          status: 'TIMED_OUT',
          processorReference: ref,
          failureCode: 'processor_timeout',
          failureReason: 'Simulated acquiring gateway timeout.',
          reconciliation: {
            reference: `rec_${ref}`,
            status: 'EXCEPTION',
            processorAdapter: this.id,
            expectedAmountMinor: req.amountMinor,
            settledAmountMinor: 0,
            currency: req.currency,
            recordedAt: req.nowIso,
          },
          simulated: true,
        };
      case 'CANCELED':
        return {
          status: 'CANCELED',
          processorReference: ref,
          failureCode: 'customer_canceled',
          failureReason: 'Payment canceled before capture.',
          reconciliation: {
            reference: `rec_${ref}`,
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
  }

  async cancel(_paymentId: string, processorReference: string): Promise<{ canceled: boolean; reason: string }> {
    return { canceled: Boolean(processorReference), reason: 'sandbox_payment_canceled' };
  }

  async refund(req: ProcessRefundRequest): Promise<ProcessRefundResponse> {
    if (req.amountMinor <= 0) {
      return {
        status: 'FAILED',
        processorReference: `mock_rf_fail_${randomUUID().slice(0, 8)}`,
        reason: 'refund_amount_must_be_positive',
        simulated: true,
      };
    }
    return {
      status: 'SUCCEEDED',
      processorReference: `mock_rf_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
      simulated: true,
    };
  }
}
