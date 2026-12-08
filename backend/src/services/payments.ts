import { canRead, hasPermission } from "../authorization/policy.js";
import type { IntentStatus, Payment } from "../types/domain.js";
import { errors } from "../types/errors.js";
import type { PaymentListQuery } from "../validators/payments.js";
import { auditActor, type CallContext, type Services } from "./context.js";
import { compareMinor } from "./money.js";

export interface PaymentView {
  id: string;
  merchantId: string;
  merchantName: string;
  legalEntityId: string;
  environment: string;
  amountMinor: string;
  currency: string;
  status: IntentStatus;
  attemptStatus: string;
  createdAt: string;
  updatedAt: string;
  /** null when the caller may not see payment-method detail. */
  method: { type: string; brand: string; last4: string } | null;
  customerEmailMasked: string;
  risk: { score: number; outcome: string } | null;
  connector: string;
  description: string | null;
}

export interface PaymentDetailView extends PaymentView {
  timeline: Payment["timeline"];
  /** Estimated TEST processing fee and net amount; null when nothing was captured. */
  fee: { feeMinor: string; netMinor: string; rule: string } | null;
  links: NonNullable<Payment["links"]>;
}

/** The TEST fee rule (Stripe-style 1.5% + 20 minor units). Not a contracted price; no fee engine exists yet. */
export const TEST_FEE_RULE = "1.5% + 0.20 (TEST estimate)";
export function testFee(amountMinor: string): { feeMinor: string; netMinor: string } {
  const amount = BigInt(amountMinor);
  const fee = (amount * 15n + 500n) / 1000n + 20n;
  const capped = fee > amount ? amount : fee;
  return { feeMinor: String(capped), netMinor: String(amount - capped) };
}

export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}•••@${domain}`;
}

function merchantName(s: Services, ctx: CallContext, merchantId: string): string {
  return s.data.merchants(ctx.principal.environment).find((m) => m.id === merchantId)?.displayName ?? merchantId;
}

function toView(s: Services, ctx: CallContext, p: Payment): PaymentView {
  const pr = ctx.principal;
  return {
    id: p.id,
    merchantId: p.merchantId,
    merchantName: merchantName(s, ctx, p.merchantId),
    legalEntityId: p.legalEntityId,
    environment: p.environment,
    amountMinor: p.amountMinor,
    currency: p.currency,
    status: p.status,
    attemptStatus: p.attemptStatus,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    method: hasPermission(pr, "payments.method.view") ? p.method : null,
    customerEmailMasked: maskEmail(p.customerEmail),
    risk: hasPermission(pr, "risk.read") ? p.risk : null, // 02-02 RISK.CASE.READ: PRISK, PCOMP, POR
    connector: p.connector,
    description: p.description ?? null,
  };
}

/**
 * Payment ids with a refund or dispute case on the Refunds & Disputes screen
 * (ZP-BRW-008). "Refunded" means a refund succeeded or part of the payment was
 * already refunded; "Disputed" means any dispute case. TEST fixtures only.
 */
function caseIds(s: Services, kind: "refunded" | "disputed"): Set<string> {
  const ids = new Set<string>();
  for (const r of s.screens.rawRows("ZP-BRW-008")) {
    const f = r.fields as { caseType?: string; paymentId?: string; refunded?: { minor?: string } };
    if (!f.paymentId) continue;
    const hit = kind === "disputed"
      ? f.caseType === "DISPUTE"
      : f.caseType === "REFUND" && (r.status === "SUCCEEDED" || (f.refunded?.minor ?? "0") !== "0");
    if (hit) ids.add(f.paymentId);
  }
  return ids;
}

/** The test for one Stripe quick filter. Refunded/Disputed/Blocked reveal case and risk facts, so they need those permissions. */
function viewFilter(s: Services, ctx: CallContext, view: PaymentListQuery["view"]): (p: Payment) => boolean {
  const pr = ctx.principal;
  const needs = view === "blocked" ? "risk.read" : view === "refunded" || view === "disputed" ? "area.refunds_disputes" : null;
  if (needs && !hasPermission(pr, needs)) {
    s.audit.append({ ...auditActor(ctx), action: `payments.list.${view}`, outcome: "DENIED" });
    throw errors.forbidden();
  }
  switch (view) {
    case "succeeded": return (p) => p.status === "SUCCEEDED";
    case "failed": return (p) => p.status === "FAILED";
    case "uncaptured": return (p) => p.status === "REQUIRES_CAPTURE";
    case "blocked": return (p) => p.risk.outcome === "blocked";
    case "refunded": case "disputed": { const ids = caseIds(s, view); return (p) => ids.has(p.id); }
    default: return () => true;
  }
}

export function listPayments(s: Services, ctx: CallContext, q: PaymentListQuery) {
  const pr = ctx.principal;
  if (!hasPermission(pr, "payments.read")) {
    s.audit.append({ ...auditActor(ctx), action: "payments.list", outcome: "DENIED" });
    throw errors.forbidden();
  }
  const needle = q.q?.toLowerCase();
  const inView = viewFilter(s, ctx, q.view);
  const rows = s.data.payments(pr.environment).filter((p) =>
    canRead(pr, "payments.read", p) &&
    inView(p) &&
    (!q.status?.length || q.status.includes(p.status)) &&
    (!q.merchantId || p.merchantId === q.merchantId) &&
    (!q.legalEntityId || p.legalEntityId === q.legalEntityId) &&
    (!q.currency || p.currency === q.currency) &&
    (!q.from || p.createdAt >= q.from) &&
    (!q.to || p.createdAt <= q.to) &&
    (!needle || p.id.toLowerCase().includes(needle) || p.merchantId.includes(needle) ||
      merchantName(s, ctx, p.merchantId).toLowerCase().includes(needle) || (p.description ?? "").toLowerCase().includes(needle)));

  const dir = q.order === "asc" ? 1 : -1;
  rows.sort((a, b) =>
    q.sort === "amount"
      // Amounts in different currencies are not comparable: group by currency first.
      ? (a.currency.localeCompare(b.currency) || compareMinor(a.amountMinor, b.amountMinor)) * dir
      : a.createdAt.localeCompare(b.createdAt) * dir);

  const start = (q.page - 1) * q.pageSize;
  return {
    items: rows.slice(start, start + q.pageSize).map((p) => toView(s, ctx, p)),
    total: rows.length,
    page: q.page,
    pageSize: q.pageSize,
  };
}

export function getPayment(s: Services, ctx: CallContext, id: string): PaymentDetailView {
  const pr = ctx.principal;
  const p = s.data.payments(pr.environment).find((x) => x.id === id);
  // Out-of-scope and non-existent look identical, so IDs cannot be probed.
  if (!p || !canRead(pr, "payments.read", p)) {
    s.audit.append({ ...auditActor(ctx), action: "payments.read", outcome: "DENIED", resource: { type: "payment", id } });
    throw errors.notFound("Payment");
  }
  const captured = p.status === "SUCCEEDED" || p.status === "PARTIALLY_CAPTURED";
  return { ...toView(s, ctx, p), timeline: p.timeline, fee: captured ? { ...testFee(p.amountMinor), rule: TEST_FEE_RULE } : null, links: p.links ?? [] };
}
