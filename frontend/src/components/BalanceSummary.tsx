import { Download } from "lucide-react";
import { Card } from "./Card";
import { EmptyState, ErrorState, SourceBadge, TableSkeleton } from "./States";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";
import { formatMoney } from "../services/format";
import type { BalanceSummary as Row } from "../types/api";

/** Columns of the balance summary: label, amount field, and whether it reduces the balance. */
const COLUMNS: { key: keyof Row; label: string; minus?: boolean }[] = [
  { key: "grossMinor", label: "Payments (gross)" },
  { key: "feesMinor", label: "Fees", minus: true },
  { key: "refundedMinor", label: "Refunds", minus: true },
  { key: "disputesHeldMinor", label: "Disputes held", minus: true },
  { key: "disputesLostMinor", label: "Disputes lost", minus: true },
  { key: "payoutsPaidMinor", label: "Paid out", minus: true },
  { key: "payoutsInProgressMinor", label: "Payouts in progress", minus: true },
];

const toMajor = (minor: string) => {
  const v = BigInt(minor);
  return `${v / 100n}.${String(v % 100n).padStart(2, "0")}`;
};

function exportCsv(rows: Row[]) {
  const head = ["Merchant", "Currency", "Payments", "Failed payments", ...COLUMNS.map((c) => c.label), "Available"];
  const lines = rows.map((r) => [r.merchant, r.currency, String(r.payments), String(r.failedPayments), ...COLUMNS.map((c) => toMajor(String(r[c.key]))), toMajor(r.availableMinor)]);
  const csv = [head, ...lines].map((l) => l.map((v) => `"${v.replaceAll('"', '""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "balance-summary-test.csv";
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Reports → Balance summary (Stripe-style): for each merchant, money in, what
 * came off it, and what is left to pay out. The server works it out with the
 * same rule that limits payouts.
 */
export function BalanceSummary({ merchantId }: { merchantId?: string }) {
  const res = useApi((s) => api.balanceReport(merchantId, s), `balance-${merchantId ?? "all"}`);
  const rows = res.data?.items ?? [];
  return (
    <Card title="Balance summary" eyebrow="Money in, money out, what is left · TEST"
      actions={<><SourceBadge source={res.meta?.source} /><button className="btn btn-sm" disabled={!rows.length} onClick={() => exportCsv(rows)}><Download size={13} aria-hidden="true" /> Export CSV</button></>}
      footer={res.data && <span className="subtle" style={{ fontSize: "var(--fs-xs)" }}>{res.data.notice}</span>} flush>
      {res.error ? <ErrorState error={res.error} onRetry={res.refetch} /> : !res.data ? <TableSkeleton /> : rows.length === 0 ? (
        <EmptyState title="No merchants in your scope">Widen the merchant filter in the header.</EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Merchant</th>
                <th scope="col" className="num">Payments</th>
                {COLUMNS.map((c) => <th key={c.key} scope="col" className="num">{c.label}</th>)}
                <th scope="col" className="num">Available</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.merchantId}>
                  <td><strong>{r.merchant}</strong><br /><span className="subtle mono" style={{ fontSize: "var(--fs-xs)" }}>{r.merchantId}</span></td>
                  <td className="num">{r.payments}{r.failedPayments ? <span className="subtle"> · {r.failedPayments} failed</span> : null}</td>
                  {COLUMNS.map((c) => {
                    const v = String(r[c.key]);
                    return <td key={c.key} className="num">{v === "0" ? <span className="subtle">—</span> : `${c.minus ? "− " : ""}${formatMoney(v, r.currency)}`}</td>;
                  })}
                  <td className="num"><strong>{formatMoney(r.availableMinor, r.currency)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
