import { inScope } from "../authorization/policy.js";
import { balanceSummary, type BalanceSummary } from "../screens/balance.js";
import { errors } from "../types/errors.js";
import { auditActor, type CallContext, type Services } from "./context.js";

/**
 * Reports → Balance summary: per merchant in the caller's scope, money in, fees,
 * refunds, disputes, payouts and what is left. TEST records only; the same
 * calculation decides how much a payout may be.
 */
export function balanceReport(s: Services, ctx: CallContext, q: { merchantId?: string }): { items: BalanceSummary[]; notice: string } {
  const p = ctx.principal;
  if (p.environment !== "TEST") throw errors.liveUnavailable();
  const merchants = s.data.merchants("TEST").filter((m) => (!q.merchantId || m.id === q.merchantId) &&
    inScope(p, { tenantId: m.tenantId, merchantId: m.id, legalEntityId: m.legalEntityId, environment: "TEST" }));
  const payments = s.data.payments("TEST");
  const payouts = s.screens.rawRows("ZP-BRW-010");
  const cases = s.screens.rawRows("ZP-BRW-008");
  s.audit.append({ ...auditActor(ctx), action: "reports.balance_summary.read", outcome: "SUCCEEDED", detail: { merchants: merchants.length } });
  return {
    items: merchants.map((m) => balanceSummary(m, payments, payouts, cases)),
    notice: "TEST balance worked out from console records (fee rule 1.5% + 0.20). Not a ledger balance; no money moves.",
  };
}
