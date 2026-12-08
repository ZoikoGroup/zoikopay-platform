import { testFee } from "../services/payments.js";
import type { Merchant } from "../types/domain.js";
import type { Money, ScreenRecord } from "./types.js";

/**
 * A merchant's TEST balance in its main currency, Stripe "balance summary"
 * style. Not a ledger balance: it is worked out from the console's TEST records
 * (succeeded payments, refund and dispute cases, payouts requested in the
 * console). The payout check and the Reports balance summary both use it, so
 * they always agree.
 */
export interface BalanceSummary {
  merchantId: string;
  merchant: string;
  currency: string;
  payments: number;
  failedPayments: number;
  /** All amounts are minor units, as strings. */
  grossMinor: string;
  feesMinor: string;
  netMinor: string;
  refundedMinor: string;
  /** Disputes opened in the console and not yet decided: held. */
  disputesHeldMinor: string;
  /** Disputes lost or accepted: gone back to the customer. */
  disputesLostMinor: string;
  payoutsPaidMinor: string;
  payoutsInProgressMinor: string;
  availableMinor: string;
}

type PaymentLike = { merchantId: string; currency: string; status: string; amountMinor: string };

const amountOf = (r: ScreenRecord) => BigInt((r.fields.amount as Money).minor);
const sum = (rows: ScreenRecord[]) => rows.reduce((t, r) => t + amountOf(r), 0n);

export function balanceSummary(m: Merchant, payments: PaymentLike[], payouts: ScreenRecord[], cases: ScreenRecord[]): BalanceSummary {
  const currency = m.currencies[0] ?? "GBP";
  const mine = payments.filter((p) => p.merchantId === m.id && p.currency === currency);
  const ok = mine.filter((p) => p.status === "SUCCEEDED");
  let gross = 0n;
  let fees = 0n;
  for (const p of ok) {
    gross += BigInt(p.amountMinor);
    fees += BigInt(testFee(p.amountMinor).feeMinor);
  }
  const inCurrency = (r: ScreenRecord) => r.merchantId === m.id && (r.fields.amount as Money | undefined)?.currency === currency;
  const refunded = sum(cases.filter((r) => inCurrency(r) && r.fields.caseType === "REFUND" && (r.status === "APPROVED" || r.status === "SUCCEEDED")));
  // Only disputes opened in the console move the balance (fixture disputes are sample history).
  const disputes = cases.filter((r) => inCurrency(r) && r.fields.caseType === "DISPUTE" && r.id.startsWith("dp_new_"));
  const lost = sum(disputes.filter((r) => r.status === "LOST"));
  const held = sum(disputes.filter((r) => r.status !== "LOST" && r.status !== "WON"));
  // Only payouts requested in the console count (fixture payouts are sample history).
  const own = payouts.filter((r) => inCurrency(r) && r.id.startsWith("po_new_") && r.status !== "CANCELED");
  const paid = sum(own.filter((r) => r.status === "SUCCEEDED"));
  const inProgress = sum(own.filter((r) => r.status !== "SUCCEEDED"));
  const net = gross - fees;
  const out = refunded + held + lost + paid + inProgress;
  return {
    merchantId: m.id, merchant: m.displayName, currency, payments: ok.length, failedPayments: mine.filter((p) => p.status === "FAILED").length,
    grossMinor: String(gross), feesMinor: String(fees), netMinor: String(net), refundedMinor: String(refunded),
    disputesHeldMinor: String(held), disputesLostMinor: String(lost), payoutsPaidMinor: String(paid), payoutsInProgressMinor: String(inProgress),
    availableMinor: String(net > out ? net - out : 0n),
  };
}
