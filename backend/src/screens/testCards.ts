import { DAY, iso, money } from "./fixtureKit.js";
import type { Money, ScreenRecord } from "./types.js";

/**
 * Stripe's public test card numbers and what each one does in TEST. Only these
 * numbers are accepted: the console never takes a real card number, and only
 * the brand and last four digits are ever stored.
 */
export interface TestCard {
  brand: string;
  last4: string;
  outcome: "succeeded" | "declined" | "disputed";
  /** Stripe decline code, for declined cards. */
  declineCode?: string;
  label: string;
}

export const TEST_CARDS: Record<string, TestCard> = {
  "4242424242424242": { brand: "visa", last4: "4242", outcome: "succeeded", label: "Visa: payment succeeds" },
  "5555555555554444": { brand: "mastercard", last4: "4444", outcome: "succeeded", label: "Mastercard: payment succeeds" },
  "4000000000000002": { brand: "visa", last4: "0002", outcome: "declined", declineCode: "card_declined", label: "Declined: generic decline" },
  "4000000000009995": { brand: "visa", last4: "9995", outcome: "declined", declineCode: "insufficient_funds", label: "Declined: insufficient funds" },
  "4000000000000069": { brand: "visa", last4: "0069", outcome: "declined", declineCode: "expired_card", label: "Declined: expired card" },
  "4000000000000259": { brand: "visa", last4: "0259", outcome: "disputed", label: "Succeeds, then the customer disputes it" },
};

/** A test card from what was typed (spaces and dashes ignored), or undefined. */
export function findTestCard(typed: string): TestCard | undefined {
  const digits = typed.replace(/[\s-]/g, "");
  return /^\d{12,19}$/.test(digits) ? TEST_CARDS[digits] : undefined;
}

/** A TEST dispute case (Refunds & Disputes, ZP-BRW-008) opened by the customer's bank on a payment. */
export function disputeRecord(input: {
  id: string; paymentId: string; amount: Money; merchant: string; at: string;
  tenantId?: string; merchantId?: string; legalEntityId?: string;
}): ScreenRecord {
  const { id, paymentId, amount, merchant, at } = input;
  return {
    id, status: "OPEN", version: 1, tenantId: input.tenantId, merchantId: input.merchantId, legalEntityId: input.legalEntityId, environment: "TEST",
    fields: {
      caseType: "DISPUTE", paymentId, merchant,
      captured: amount, refunded: money(0, amount.currency), availableToRefund: money(0, amount.currency), amount,
      reasonCode: "product_not_received (TEST)", deadline: iso(Date.parse(at) + 7 * DAY).slice(0, 10), pspStatus: "Evidence needed",
      ledgerNote: "Disputed amount held from the balance until the dispute is won (TEST)",
    },
    timeline: [{ at, event: "Dispute opened by the customer's bank (TEST)", actor: "mockpsp" }],
    updatedAt: at,
  };
}
