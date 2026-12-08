import { ArrowDown, ArrowUp, Check, ChevronLeft, Copy, ChevronRight, Download, Search, ShieldAlert, Undo2 } from "lucide-react";
import { useState, type FormEvent, type MouseEvent } from "react";
import { Link } from "react-router";
import { useApi } from "../hooks/useApi";
import { useDebounced } from "../hooks/ui";
import { useSession } from "../hooks/useSession";
import { areaForScreen } from "../navigation/navConfig";
import { api, type PaymentQuery } from "../services/api";
import { formatDateTime, formatDateTimeFull, humanize, shortId } from "../services/format";
import { INTENT_STATUSES, type EvidenceEvent, type Payment } from "../types/api";
import { LocalActionButtons, useDemoStatus } from "./DemoExtras";
import { Money } from "./Money";
import { Dialog, Drawer } from "./Overlay";
import { showToast } from "./LocalDrafts";
import { ApiError } from "../services/http";
import { ErrorState, EmptyState, SourceBadge, StaleIndicator, TableSkeleton } from "./States";
import { StatusBadge, StatusGlyph } from "./StatusBadge";

const PROVENANCE_LABEL: Record<EvidenceEvent["provenance"], string> = {
  provider_confirmed: "Provider confirmed",
  internal_record: "Internal record",
  pending_evidence: "Pending evidence",
};

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  return (
    <nav className="table-foot" aria-label="Pagination">
      <span className="num">{from}–{to} of {total.toLocaleString("en-GB")}</span>
      <div className="row">
        <button className="icon-btn" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft size={16} /></button>
        <span className="num">Page {page} of {pages}</span>
        <button className="icon-btn" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight size={16} /></button>
      </div>
    </nav>
  );
}

function SortHeader({ label, active, order, onClick, align }: { label: string; active: boolean; order: "asc" | "desc"; onClick: () => void; align?: "right" }) {
  return (
    <th className={align} aria-sort={active ? (order === "asc" ? "ascending" : "descending") : "none"}>
      <button className="sort" onClick={onClick}>
        {label}
        {active ? (order === "asc" ? <ArrowUp size={11} aria-hidden="true" /> : <ArrowDown size={11} aria-hidden="true" />) : null}
      </button>
    </th>
  );
}

type View = NonNullable<PaymentQuery["view"]>;

/** Copies a full ID (the table shows it shortened). Does not open the row. */
export function CopyIdButton({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  const copy = (e: MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(value).then(
      () => { setDone(true); showToast("Transaction ID copied"); setTimeout(() => setDone(false), 1500); },
      () => showToast(value),
    );
  };
  return (
    <button type="button" className="icon-btn" onClick={copy} title="Copy full ID" aria-label={`Copy ID ${value}`}
      style={{ marginLeft: 4, verticalAlign: "middle", width: 22, height: 22 }}>
      {done ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
    </button>
  );
}

/** CSV of payments as the caller sees them (emails masked, restricted fields left empty). Amounts in minor units, exact. */
function downloadPaymentsCsv(rows: Payment[]) {
  const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const head = ["id", "created_at", "description", "customer_email_masked", "merchant", "method", "amount_minor", "currency", "status", "environment"];
  const lines = rows.map((p) => [p.id, p.createdAt, p.description ?? "", p.customerEmailMasked, p.merchantName,
    p.method ? `${p.method.brand} ${p.method.last4}` : "", p.amountMinor, p.currency, p.status, p.environment].map((v) => cell(String(v))).join(","));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv" }));
  a.download = `payments-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

/**
 * Stripe's Transactions quick filters. Refunded and Disputed need the Refunds &
 * Disputes area, Blocked needs risk read; hidden chips are also refused by the server.
 */
const VIEWS: { id: View; label: string; needs?: "area.refunds_disputes" | "risk.read" }[] = [
  { id: "all", label: "All" },
  { id: "succeeded", label: "Succeeded" },
  { id: "refunded", label: "Refunded", needs: "area.refunds_disputes" },
  { id: "disputed", label: "Disputed", needs: "area.refunds_disputes" },
  { id: "failed", label: "Failed" },
  { id: "uncaptured", label: "Uncaptured" },
  { id: "blocked", label: "Blocked", needs: "risk.read" },
];

/**
 * Payments table with quick filters, search, status filter, sorting and
 * pagination. Scope (merchant, legal entity) comes from the header selection;
 * the server applies the caller's real scope regardless.
 */
export function PaymentsTable({ compact, onOpen, selectedId }: { compact?: boolean; onOpen: (id: string) => void; selectedId?: string }) {
  const { selection, can } = useSession();
  const [view, setView] = useState<View>("all");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<string>("");
  const [sort, setSort] = useState<"createdAt" | "amount">("createdAt");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const dq = useDebounced(q);
  const pageSize = compact ? 8 : 25;

  const query: PaymentQuery = {
    q: dq || undefined,
    view: view === "all" ? undefined : view,
    status: status ? [status] : undefined,
    merchantId: selection.merchantId || undefined,
    legalEntityId: selection.legalEntityId || undefined,
    currency: selection.currency,
    from: from ? new Date(`${from}T00:00:00Z`).toISOString() : undefined,
    to: to ? new Date(`${to}T23:59:59Z`).toISOString() : undefined,
    sort, order, page, pageSize,
  };
  const key = JSON.stringify(query);
  const res = useApi((s) => api.payments(query, s), key);

  const [exporting, setExporting] = useState(false);
  /** Exports every payment matching the current filters (not only this page), in pages of 100, up to 5,000 rows. */
  const exportAll = async () => {
    setExporting(true);
    try {
      const rows: Payment[] = [];
      for (let p = 1; p <= 50; p++) {
        const r = await api.payments({ ...query, page: p, pageSize: 100 });
        rows.push(...r.data.items);
        if (rows.length >= r.data.total || !r.data.items.length) break;
      }
      downloadPaymentsCsv(rows);
      showToast(`Exported ${rows.length} payments (TEST)`);
    } catch {
      showToast("Export failed. Try again.");
    } finally {
      setExporting(false);
    }
  };

  const toggleSort = (k: "createdAt" | "amount") => {
    if (sort === k) setOrder(order === "asc" ? "desc" : "asc");
    else {
      setSort(k);
      setOrder("desc");
    }
    setPage(1);
  };

  return (
    <div>
      {!compact && (
        <div className="filters" style={{ paddingBottom: 0 }}>
          <div className="segmented" role="group" aria-label="Quick filter">
            {VIEWS.filter((v) => !v.needs || can(v.needs)).map((v) => (
              <button key={v.id} aria-pressed={view === v.id} onClick={() => { setView(v.id); setStatus(""); setPage(1); }}>{v.label}</button>
            ))}
          </div>
        </div>
      )}
      <div className="filters" role="search" aria-label="Filter payments">
        <div className="search">
          <Search size={14} className="lead" aria-hidden="true" />
          <input className="input" placeholder="Search payment ID or merchant" value={q} aria-label="Search payments"
            onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        </div>
        <select className="select" value={status} aria-label="Filter by status" onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          {INTENT_STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
        </select>
        {!compact && (
          <>
            <input className="input" type="date" aria-label="Created from (UTC)" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
            <input className="input" type="date" aria-label="Created to (UTC)" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
          </>
        )}
        <div style={{ marginLeft: "auto" }} className="row">
          <SourceBadge source={res.meta?.source} />
          <StaleIndicator stale={res.stale} loadedAt={res.loadedAt} onRefresh={res.refetch} />
          {!compact && (
            <button className="btn btn-sm" disabled={exporting || !res.data?.total} onClick={() => { void exportAll(); }}>
              <Download size={13} aria-hidden="true" /> {exporting ? "Exporting…" : "Export CSV"}
            </button>
          )}
        </div>
      </div>

      {res.error ? (
        <ErrorState error={res.error} onRetry={res.refetch} />
      ) : !res.data && res.loading ? (
        <TableSkeleton rows={compact ? 6 : 10} />
      ) : res.data && res.data.items.length === 0 ? (
        <EmptyState title="No payments match">Try a different search or status, or widen the merchant and jurisdiction scope in the header.</EmptyState>
      ) : res.data ? (
        <>
          <div className="table-wrap" aria-busy={res.loading}>
            <table className="table">
              <caption className="sr-only">Payments. Select a row to open its details and evidence.</caption>
              <thead>
                <tr>
                  <SortHeader label="Date & time" active={sort === "createdAt"} order={order} onClick={() => toggleSort("createdAt")} />
                  <th>Transaction ID</th>
                  {!compact && <th>Description</th>}
                  {!compact && <th>Customer</th>}
                  <th>Merchant</th>
                  <th>Method</th>
                  <SortHeader label="Amount" active={sort === "amount"} order={order} onClick={() => toggleSort("amount")} align="right" />
                  <th>Status</th>
                  {!compact && <th>Env</th>}
                  <th><span className="sr-only">Action</span></th>
                </tr>
              </thead>
              <tbody>
                {res.data.items.map((p) => (
                  <PaymentRow key={p.id} p={p} compact={compact} selected={p.id === selectedId} onOpen={() => onOpen(p.id)} />
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={res.data.page} pageSize={res.data.pageSize} total={res.data.total} onPage={setPage} />
        </>
      ) : null}
    </div>
  );
}

function PaymentRow({ p, compact, selected, onOpen }: { p: Payment; compact?: boolean; selected: boolean; onOpen: () => void }) {
  const statusOf = useDemoStatus("ZP-BRW-005");
  return (
    <tr className="clickable" aria-selected={selected} onClick={onOpen}>
      <td className="num">{formatDateTime(p.createdAt)}</td>
      <td style={{ whiteSpace: "nowrap" }}><span className="mono" title={p.id}>{shortId(p.id, compact ? 8 : 12)}</span><CopyIdButton value={p.id} /></td>
      {!compact && <td>{p.description ?? <span className="subtle">—</span>}</td>}
      {!compact && <td><span className="mono">{p.customerEmailMasked}</span></td>}
      <td>{p.merchantName}</td>
      <td>{p.method ? <span>{p.method.brand.toUpperCase()} <span className="mono subtle">•• {p.method.last4}</span></span> : <span className="subtle" title="Not available for your role">Restricted</span>}</td>
      <td className="right"><Money minor={p.amountMinor} currency={p.currency} /></td>
      <td><StatusBadge status={statusOf(p.id, p.status)} /></td>
      {!compact && <td><span className="badge env-badge" data-env={p.environment}>{p.environment}</span></td>}
      <td className="right">
        <button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); onOpen(); }} aria-label={`Investigate payment ${p.id}`}>Investigate</button>
      </td>
    </tr>
  );
}

/** Evidence drawer: one payment's facts and its evidence timeline, each with provenance. */
/** "12345" minor units → "123.45" (two-decimal display currency; exact, no floats). */
function toMajor(minor: string): string {
  const v = BigInt(minor);
  return `${v / 100n}.${String(v % 100n).padStart(2, "0")}`;
}

/**
 * Stripe's "Refund" on a payment: raises a TEST refund case on the server
 * (ZP-BRW-008). An independent reviewer approves it with a password; nothing
 * reaches a provider and no money moves.
 */
function RefundDialog({ payment, onClose }: { payment: { id: string; merchantId: string; amountMinor: string; currency: string }; onClose: () => void }) {
  const [amount, setAmount] = useState(toMajor(payment.amountMinor));
  const [reason, setReason] = useState("requested_by_customer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [created, setCreated] = useState<string>();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{1,13}(\.\d{1,2})?$/.test(amount.trim())) { setError("Enter an amount such as 12.50."); return; }
    setBusy(true);
    setError(undefined);
    api.create("ZP-BRW-008", { merchantId: payment.merchantId, values: { paymentId: payment.id, amount: amount.trim(), reason } })
      .then((r) => { setCreated(r.data.id); showToast("Refund requested (TEST)"); })
      .catch((err: unknown) => setError(err instanceof ApiError ? `${err.title}. ${err.detail ?? ""}` : "The server refused this request."))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog
      title="Request refund"
      description={`Payment ${payment.id}. The refund waits for another person to approve it with their password. TEST only: no provider call, no money moves.`}
      onClose={onClose}
      footer={created ? <><Link className="btn" to={`/refunds?screen=ZP-BRW-008&record=${encodeURIComponent(created)}`} onClick={onClose}>Open refund</Link><button className="btn btn-primary" onClick={onClose}>Done</button></>
        : <><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="refund-form" disabled={busy} data-autofocus>{busy ? "Requesting…" : "Request refund"}</button></>}
    >
      {created ? (
        <div className="banner" role="status"><span><strong>Refund requested.</strong> Case <span className="mono">{created}</span> is waiting for approval in Refunds &amp; Disputes.</span></div>
      ) : (
        <form id="refund-form" className="stack" onSubmit={submit} noValidate>
          <div className="field" data-invalid={!!error}>
            <label htmlFor="refund-amount">Refund amount · {payment.currency}</label>
            <input id="refund-amount" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <span className="subtle" style={{ fontSize: "var(--fs-xs)" }}>At most the amount not yet refunded. The server checks this.</span>
          </div>
          <div className="field">
            <label htmlFor="refund-reason">Reason</label>
            <select id="refund-reason" className="select" value={reason} onChange={(e) => setReason(e.target.value)}>
              {["requested_by_customer", "duplicate", "fraudulent", "product_unavailable"].map((r) => <option key={r} value={r}>{humanize(r)}</option>)}
            </select>
          </div>
          {error && <div className="banner" data-tone="strong" role="alert"><span>{error}</span></div>}
        </form>
      )}
    </Dialog>
  );
}

export function PaymentDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const res = useApi((s) => api.payment(id, s), id);
  const statusOf = useDemoStatus("ZP-BRW-005");
  const { can } = useSession();
  const [refunding, setRefunding] = useState(false);
  const p = res.data;
  return (
    <Drawer
      title={<span className="mono">{id}<CopyIdButton value={id} /></span>}
      subtitle={p ? `${p.merchantName} · ${p.environment} · ${p.legalEntityId}` : "Loading…"}
      onClose={onClose}
      footer={<><SourceBadge source={res.meta?.source} /><span style={{ flex: 1 }} /><button className="btn" onClick={onClose}>Close</button></>}
    >
      {res.error ? (
        <ErrorState error={res.error} onRetry={res.refetch} />
      ) : !p ? (
        <TableSkeleton rows={8} />
      ) : (
        <>
          <section className="stack" style={{ gap: 12 }} aria-label="Summary">
            <div className="row-between">
              <div className="kpi-value"><Money minor={p.amountMinor} currency={p.currency} /></div>
              <StatusBadge status={statusOf(p.id, p.status)} />
            </div>
            <dl className="kv">
              <dt>Intent status</dt><dd><StatusBadge status={p.status} /> <span className="subtle">(06-01)</span></dd>
              <dt>Attempt status</dt><dd className="mono">{p.attemptStatus}</dd>
              <dt>Merchant</dt><dd>{p.merchantName} <span className="mono subtle">{p.merchantId}</span></dd>
              <dt>Legal entity</dt><dd className="mono">{p.legalEntityId}</dd>
              <dt>Connector</dt><dd className="mono">{p.connector}</dd>
              <dt>Payment method</dt><dd>{p.method ? `${p.method.brand.toUpperCase()} •• ${p.method.last4}` : <span className="subtle">Restricted for your role</span>}</dd>
              <dt>Customer</dt><dd className="mono">{p.customerEmailMasked} <span className="subtle">(masked)</span></dd>
              {p.risk && (<><dt>Risk</dt><dd><StatusBadge status={p.risk.outcome} label={`${humanize(p.risk.outcome)} · score ${p.risk.score}`} /></dd></>)}
              {p.description && (<><dt>Description</dt><dd>{p.description}</dd></>)}
              {p.fee && (<>
                <dt>Fee</dt><dd><Money minor={p.fee.feeMinor} currency={p.currency} /> <span className="subtle">({p.fee.rule})</span></dd>
                <dt>Net</dt><dd><Money minor={p.fee.netMinor} currency={p.currency} /></dd>
              </>)}
              <dt>Created</dt><dd className="num">{formatDateTimeFull(p.createdAt)}</dd>
              <dt>Last updated</dt><dd className="num">{formatDateTimeFull(p.updatedAt)}</dd>
            </dl>
          </section>

          {!!p.links?.length && (
            <section className="stack" style={{ gap: 8 }} aria-label="Related records">
              <h3>Related</h3>
              <ul className="stack" style={{ gap: 4, listStyle: "none", padding: 0, margin: 0 }}>
                {p.links.map((l) => {
                  const area = areaForScreen(l.screenId);
                  return <li key={l.screenId + l.recordId}>{area
                    ? <Link to={`${area.path}?screen=${encodeURIComponent(l.screenId)}&record=${encodeURIComponent(l.recordId)}`} onClick={onClose}>{l.label} <span className="mono subtle">{l.recordId}</span></Link>
                    : <span>{l.label} <span className="mono subtle">{l.recordId}</span></span>}</li>;
                })}
              </ul>
            </section>
          )}

          {p.status === "SUCCEEDED" && can("area.refunds_disputes") && (
            <div className="row" style={{ flexWrap: "wrap" }}>
              <button className="btn btn-primary btn-sm" onClick={() => setRefunding(true)}><Undo2 size={13} aria-hidden="true" /> Request refund</button>
              <span className="subtle" style={{ fontSize: "var(--fs-xs)" }}>A second person approves it in Refunds &amp; Disputes (TEST).</span>
            </div>
          )}
          <LocalActionButtons screenId="ZP-BRW-005" id={p.id} status={statusOf(p.id, p.status)} fields={{}} />

          <hr className="divider" />

          <section className="stack" style={{ gap: 12 }} aria-labelledby="evidence-h">
            <div className="row-between">
              <h3 id="evidence-h">Evidence timeline</h3>
              <span className="subtle" style={{ fontSize: "var(--fs-xs)" }}>{p.timeline.length} events</span>
            </div>
            <ol className="timeline">
              {p.timeline.map((e, i) => (
                <li key={`${e.at}-${i}`}>
                  <span className="node"><StatusGlyph tone={e.provenance === "provider_confirmed" ? "positive" : e.provenance === "pending_evidence" ? "pending" : "neutral"} /></span>
                  <div style={{ display: "grid", gap: 2 }}>
                    <span className="event-title">{humanize(e.type.replace(".", "_"))} → <span className="mono">{e.status}</span></span>
                    <span className="event-meta">
                      <span className="num">{formatDateTimeFull(e.at)}</span>
                      <span>· source <span className="mono">{e.source}</span></span>
                      <span>· {PROVENANCE_LABEL[e.provenance]}</span>
                      {e.operationId && <span>· <span className="mono">{shortId(e.operationId, 8)}</span></span>}
                    </span>
                    {e.note && <span className="muted" style={{ fontSize: "var(--fs-xs)" }}>{e.note}</span>}
                  </div>
                </li>
              ))}
            </ol>
            <div className="banner" data-tone="dashed" role="note">
              <ShieldAlert size={16} aria-hidden="true" />
              <span>Provider settlement, bank and ledger states (ZP-BRW-005) are not shown: the reconciliation and ledger services (BC-05, BC-06) do not exist yet. A succeeded payment is not proof of bank settlement.</span>
            </div>
          </section>
        </>
      )}
      {refunding && p && <RefundDialog payment={p} onClose={() => setRefunding(false)} />}
    </Drawer>
  );
}
