import type { Permission } from "../authorization/permissions.js";
import type { ScreenRecord } from "../screens/types.js";
import { errors } from "../types/errors.js";
import type { CallContext, Services } from "./context.js";

/** One step of the TEST "Getting started" checklist. */
export interface GuideStep {
  key: string;
  title: string;
  text: string;
  /** The demo login that does this step. */
  login: string;
  /** Where in the console it happens, and the permission needed to open it. */
  to: string;
  permission: Permission;
  done: boolean;
}

/**
 * The Stripe-style "set up your account" checklist for TEST mode. A step is
 * done when the console holds a record someone made for it (fixtures do not
 * count). Only yes/no per step is returned, never record contents.
 */
export function guide(s: Services, ctx: CallContext): { steps: GuideStep[]; notice: string } {
  if (ctx.principal.environment !== "TEST") throw errors.liveUnavailable();
  const changed = (id: string, test: (r: ScreenRecord) => boolean) => s.screens.changedRows(id).some(test);
  const payments = s.screens.testPaymentStatuses();
  const step = (key: string, title: string, text: string, login: string, to: string, permission: Permission, done: boolean): GuideStep =>
    ({ key, title, text, login, to, permission, done });

  return {
    steps: [
      step("kyb_apply", "Apply for a merchant account (KYB)", "File a KYB application under a Northwind merchant with the business and owner details.",
        "compliance.officer", "/merchants?screen=ZP-BRW-002", "area.merchants", changed("ZP-BRW-002", (r) => r.id.startsWith("app_new_"))),
      step("kyb_approve", "Approve the application", "A second person reviews and approves it. This creates the new merchant and its TEST API keys.",
        "risk.analyst", "/merchants?screen=ZP-BRW-002", "area.merchants", changed("ZP-BRW-002", (r) => r.id.startsWith("app_new_") && r.status === "APPROVED")),
      step("card_on", "Turn on card payments", "Activate the new merchant's card capability. Until then its payments are refused.",
        "risk.analyst", "/merchants?screen=ZP-BRW-003", "area.merchants",
        changed("ZP-BRW-003", (r) => !!r.merchantId?.startsWith("mer_new_") && r.fields.method === "card" && r.status === "ACTIVE")),
      step("payment", "Take a test payment", "Create Payment → Pay with test card 4242 4242 4242 4242.",
        "merchant.finance", "/payments?screen=ZP-BRW-004", "area.payment_operations", payments.some((x) => x === "SUCCEEDED" || x === "REQUIRES_CAPTURE")),
      step("declined", "Try a declined card", "Pay with 4000 0000 0000 0002 and see the payment fail.",
        "merchant.finance", "/payments?screen=ZP-BRW-004", "area.payment_operations", payments.includes("FAILED")),
      step("refund", "Refund a payment", "merchant.finance requests a refund; ops.agent approves it and clicks “Simulate refund sent”.",
        "ops.agent", "/refunds", "area.refunds_disputes", changed("ZP-BRW-008", (r) => r.fields.caseType === "REFUND" && r.status === "SUCCEEDED")),
      step("dispute", "Handle a dispute", "Pay with 4000 0000 0000 0259 (it gets disputed), submit evidence, then simulate won or lost.",
        "ops.agent", "/refunds?screen=ZP-BRW-008", "area.refunds_disputes", changed("ZP-BRW-008", (r) => r.id.startsWith("dp_new_") && (r.status === "WON" || r.status === "LOST"))),
      step("bank", "Verify a bank account", "Payouts need a verified bank account.",
        "fin.controller.a", "/treasury?screen=ZP-STR-027", "area.finance", changed("ZP-STR-027", (r) => r.status === "ACTIVE")),
      step("payout", "Pay out your balance", "merchant.finance requests a payout; fin.controller.a approves it and clicks “Simulate bank payment”.",
        "fin.controller.a", "/payouts", "area.payouts", changed("ZP-BRW-010", (r) => r.id.startsWith("po_new_") && r.status === "SUCCEEDED")),
      step("webhook", "Add a webhook endpoint", "Developers → Webhooks → add an HTTPS endpoint, send a test event, then see it under Events.",
        "merchant.owner", "/developers?view=webhook-endpoints", "area.developers",
        changed("ZP-BRW-013", (r) => r.fields.kind === "Webhook endpoint")
          || s.audit.list({ action: "webhooks.createWebhookEndpoint", outcome: "SUCCEEDED" }).some((e) => e.environment === "TEST")),
      step("invoice", "Send and collect an invoice", "Create an invoice for a customer, finalise it and simulate a card payment.",
        "merchant.finance", "/commerce?screen=ZP-COM-005", "area.payment_operations", changed("ZP-COM-005", (r) => r.status === "PAID" && r.fields.source === "One-off invoice")),
      step("subscription", "Bill a subscription", "Create a subscription for a recurring product, then click “Simulate next billing”.",
        "merchant.finance", "/commerce?screen=ZP-COM-004", "area.payment_operations", changed("ZP-COM-004", (r) => Number(r.fields.invoicesPaid ?? 0) > 0)),
    ],
    notice: "TEST mode: every step uses test data. No real card is charged and no money moves. All demo logins use the same demo password.",
  };
}
