import { useState } from "react";
import { Link } from "react-router";
import { useApi } from "../hooks/useApi";
import { useSession } from "../hooks/useSession";
import { api } from "../services/api";
import { formatDateTime, shortId } from "../services/format";
import type { MoneyValue, Permission, RecordView } from "../types/api";
import { Money } from "./Money";
import { EmptyState, ErrorState, TableSkeleton } from "./States";
import { StatusBadge } from "./StatusBadge";

/** One row of Stripe's Transactions → All activity. */
interface Row { key: string; at: string; type: string; id: string; merchantId?: string; merchant: string; amount: MoneyValue | null; status: string; to?: string; paymentId?: string }

/** Screen-backed money movements that join the payments list, each with the permission it needs. */
const SOURCES: { screen: string; type: string; needs: Permission; path: string }[] = [
  { screen: "ZP-BRW-010", type: "Payout", needs: "area.payouts", path: "/payouts" },
  { screen: "ZP-STR-010", type: "Top-up", needs: "area.finance", path: "/money" },
  { screen: "ZP-STR-011", type: "Transfer", needs: "area.finance", path: "/money" },
  { screen: "ZP-STR-012", type: "Collected fee", needs: "area.finance", path: "/money" },
];

const isMoney = (v: unknown): v is MoneyValue => !!v && typeof v === "object" && "minor" in v && "currency" in v;

function fromRecords(src: (typeof SOURCES)[number], items: RecordView[] | undefined): Row[] {
  return (items ?? []).map((r) => ({
    key: `${src.screen}:${r.id}`, at: r.updatedAt, type: src.type, id: r.id, merchantId: r.merchantId, merchant: String(r.fields.merchant ?? "—"),
    amount: isMoney(r.fields.amount) ? r.fields.amount : null, status: r.status,
    to: `${src.path}?screen=${src.screen}&record=${encodeURIComponent(r.id)}`,
  }));
}

/**
 * Stripe's "All activity": payments, payouts, top-ups, transfers and collected
 * fees in one list, newest first, in the selected currency and merchant. Each
 * source is fetched only when the role may see it. TEST records only.
 */
export function AllActivity({ onOpenPayment }: { onOpenPayment: (id: string) => void }) {
  const { can, selection } = useSession();
  const [type, setType] = useState("All");
  const scopeKey = JSON.stringify(selection);
  const payments = useApi(can("payments.read") ? (s) => api.payments({ merchantId: selection.merchantId || undefined, legalEntityId: selection.legalEntityId || undefined, currency: selection.currency, pageSize: 100 }, s) : null, scopeKey);
  const payouts = useApi(can("area.payouts") ? (s) => api.screen("ZP-BRW-010", {}, s) : null, "ZP-BRW-010");
  const topups = useApi(can("area.finance") ? (s) => api.screen("ZP-STR-010", {}, s) : null, "ZP-STR-010");
  const transfers = useApi(can("area.finance") ? (s) => api.screen("ZP-STR-011", {}, s) : null, "ZP-STR-011");
  const fees = useApi(can("area.finance") ? (s) => api.screen("ZP-STR-012", {}, s) : null, "ZP-STR-012");
  const lists = [payouts, topups, transfers, fees];

  const error = [payments, ...lists].find((r) => r.error)?.error;
  const loading = [payments, ...lists].some((r) => r.loading && !r.data);
  const rows: Row[] = [
    ...(payments.data?.items ?? []).map((p) => ({
      key: `pay:${p.id}`, at: p.createdAt, type: "Payment", id: p.id, merchantId: p.merchantId, merchant: p.merchantName,
      amount: { minor: p.amountMinor, currency: p.currency }, status: p.status, paymentId: p.id,
    })),
    ...SOURCES.flatMap((src, i) => (can(src.needs) ? fromRecords(src, lists[i]?.data?.items) : [])),
  ]
    .filter((r) => !r.amount || r.amount.currency === selection.currency)
    .filter((r) => !selection.merchantId || r.merchantId === selection.merchantId)
    .sort((a, b) => b.at.localeCompare(a.at));
  const types = ["All", ...new Set(rows.map((r) => r.type))];
  const shown = type === "All" ? rows : rows.filter((r) => r.type === type);

  return (
    <div>
      <div className="filters">
        <div className="segmented" role="group" aria-label="Activity type">
          {types.map((t) => <button key={t} aria-pressed={type === t} onClick={() => setType(t)}>{t}</button>)}
        </div>
        <span className="subtle" style={{ marginLeft: "auto", fontSize: "var(--fs-xs)" }}>TEST records · newest 100 payments plus every visible money movement · {selection.currency}</span>
      </div>
      {error ? <ErrorState error={error} /> : loading ? <TableSkeleton rows={8} /> : shown.length === 0 ? (
        <EmptyState title="No activity">Nothing in {selection.currency} for the selected scope.</EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">All activity, newest first.</caption>
            <thead><tr><th>Date &amp; time</th><th>Type</th><th>ID</th><th>Merchant</th><th className="right">Amount</th><th>Status</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} className={r.paymentId ? "clickable" : undefined} onClick={() => { if (r.paymentId) onOpenPayment(r.paymentId); }}>
                  <td className="num">{formatDateTime(r.at)}</td>
                  <td>{r.type}</td>
                  <td>{r.to ? <Link className="mono" to={r.to}>{shortId(r.id, 14)}</Link> : <span className="mono" title={r.id}>{shortId(r.id, 14)}</span>}</td>
                  <td>{r.merchant}</td>
                  <td className="right">{r.amount ? <Money minor={r.amount.minor} currency={r.amount.currency} /> : "—"}</td>
                  <td><StatusBadge status={r.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
