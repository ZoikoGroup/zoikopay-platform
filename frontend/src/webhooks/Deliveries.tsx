import { RotateCw, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Card } from "../components/Card";
import { Drawer } from "../components/Overlay";
import { EmptyState, ErrorState, TableSkeleton } from "../components/States";
import { StatusBadge } from "../components/StatusBadge";
import { useApi } from "../hooks/useApi";
import { formatDateTime } from "../services/format";
import { newKey, webhooks, type Delivery, type Endpoint } from "./api";
import type { ApiError } from "../services/http";
import { asApiError, Problem, useAction } from "./shared";
import { attemptWords, deliveryWords, KIND_WORDS, limitWords } from "./words";

const PAGE = 50;
const FINAL = ["acknowledged", "quarantined", "exhausted"];
const FILTERS: { key: string; label: string; match: (d: Delivery) => boolean }[] = [
  { key: "all", label: "All", match: () => true },
  { key: "delivered", label: "Delivered", match: (d) => d.status === "acknowledged" },
  { key: "retrying", label: "Retrying or no answer yet", match: (d) => ["retry_scheduled", "queued", "leased"].includes(d.status) },
  { key: "rejected", label: "Rejected by endpoint", match: (d) => d.status === "quarantined" },
  { key: "gave_up", label: "Gave up", match: (d) => d.status === "exhausted" },
  { key: "held", label: "Held", match: (d) => d.status === "held" },
];

/** A finished event delivery to an active endpoint may be resent (internal/notify/app/resend.go). */
export const canResend = (d: Delivery, ep: Endpoint) => d.kind !== "test" && FINAL.includes(d.status) && ep.status === "active";

const unix = (iso?: string) => (iso ? Math.floor(Date.parse(iso) / 1000) : undefined);

/** Every attempt of one delivery: time, signing key, HTTP status or "no answer", latency, our classification, and what was signed. */
export function DeliveryDrawer({ merchant, endpoint, id, canManage, onClose, onResent }: {
  merchant: string; endpoint: Endpoint; id: string; canManage: boolean; onClose: () => void; onResent: (newId: string) => void;
}) {
  const res = useApi((s) => webhooks.delivery(merchant, id, s), `wh-delivery ${merchant} ${id}`);
  const eventId = res.data?.event_id;
  const event = useApi(eventId ? (s) => webhooks.event(merchant, eventId, s) : null, `wh-event ${merchant} ${eventId ?? ""}`);
  const action = useAction();
  const d = res.data;
  const last = d?.attempts?.[d.attempts.length - 1];
  const limit = d && limitWords(d);
  return (
    <Drawer title={<span className="mono">{id}</span>} subtitle={d ? `${KIND_WORDS[d.kind]} · ${d.event_type ?? ""}` : "Delivery"} onClose={onClose}
      footer={d && canManage && canResend(d, endpoint) ? (
        <button className="btn btn-sm" disabled={action.busy} onClick={() => { void action.run(() => webhooks.resend(merchant, d.id, newKey()), (r) => onResent(r.data.delivery_id)); }}>
          <RotateCw size={14} aria-hidden="true" /> Resend this event
        </button>
      ) : undefined}>
      {action.dialogs}
      <Problem error={action.error} />
      {res.error ? <ErrorState error={res.error} onRetry={res.refetch} /> : !d ? <TableSkeleton rows={3} /> : (
        <div className="wh-form">
          <p><StatusBadge status={deliveryWords(d).key} label={deliveryWords(d).label} /></p>
          <dl className="wh-summary">
            <dt>Event</dt><dd className="mono">{d.event_id}</dd>
            {d.resend_of && <><dt>Resend of</dt><dd className="mono">{d.resend_of}</dd></>}
            <dt>Created</dt><dd>{formatDateTime(d.created_at)}</dd>
            {d.next_attempt_at && <><dt>Next attempt</dt><dd>{formatDateTime(d.next_attempt_at)}</dd></>}
            {limit?.when && <><dt>{limit.term}</dt><dd>{formatDateTime(limit.when)}{limit.note && <> <span className="subtle">({limit.note})</span></>}</dd></>}
          </dl>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Attempts</caption>
              <thead><tr><th scope="col">#</th><th scope="col">Started</th><th scope="col">Signing key</th><th scope="col">Result</th><th scope="col" className="num">Time</th></tr></thead>
              <tbody>
                {(d.attempts ?? []).map((a) => (
                  <tr key={a.id}>
                    <td>{a.attempt_number}</td>
                    <td>{formatDateTime(a.started_at)}</td>
                    <td className="mono">{a.signing_secret_id ?? "—"}</td>
                    <td>{attemptWords(a)}</td>
                    <td className="num">{Math.max(0, Date.parse(a.finished_at) - Date.parse(a.started_at))} ms</td>
                  </tr>
                ))}
                {!d.attempts?.length && <tr><td colSpan={5} className="subtle">No attempt yet.</td></tr>}
              </tbody>
            </table>
          </div>
          <div>
            <div className="eyebrow">Signed headers</div>
            <pre className="wh-code mono">{[
              `ZoikoPay-Event-Id: ${d.event_id}`, `ZoikoPay-Delivery-Id: ${d.id}`, `ZoikoPay-Endpoint-Id: ${d.endpoint_id}`,
              `ZoikoPay-Signature: v1,t=${unix(last?.signed_at) ?? "…"},kid=${last?.signing_secret_id ?? "…"},sig=…`,
            ].join("\n")}</pre>
            <p className="subtle">The signature value is not kept. Check it on your server with the signing secret.</p>
          </div>
          <div>
            <div className="eyebrow">Body</div>
            {event.error ? <p className="subtle">The event is not available.</p> : !event.data ? <p className="subtle">Loading…</p>
              : <pre className="wh-code mono">{JSON.stringify(event.data.body, null, 2)}</pre>}
          </div>
        </div>
      )}
    </Drawer>
  );
}

function toLocalInput(ms: number): string {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

/** Resend every finished event delivery in a range: at most 100, a range of up to 7 days, with password re-entry. */
function BulkResend({ merchant, endpoint, onDone }: { merchant: string; endpoint: Endpoint; onDone: () => void }) {
  const [from, setFrom] = useState(() => toLocalInput(Date.now() - 24 * 3_600_000));
  const [to, setTo] = useState(() => toLocalInput(Date.now()));
  const [result, setResult] = useState<string>();
  const action = useAction();
  const valid = !!from && !!to && Date.parse(from) < Date.parse(to) && Date.parse(to) - Date.parse(from) <= 7 * 86_400_000;
  return (
    <Card title="Resend a range" eyebrow="Needs your password again">
      {action.dialogs}
      <div className="wh-form">
        <p className="muted">Sends again every finished delivery of an event in the range (at most 100; a range of up to 7 days). Each event is resent at most five times.</p>
        <div className="row wh-range">
          <label className="field"><span className="label">From</span><input className="input" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field"><span className="label">To</span><input className="input" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        {!valid && <p className="field-error">Choose a range of up to 7 days.</p>}
        <Problem error={action.error} />
        {result && <div className="banner" role="status"><span>{result}</span></div>}
        <div><button className="btn btn-sm" disabled={!valid || action.busy || endpoint.status !== "active"} onClick={() => {
          void action.run(() => webhooks.bulkResend(merchant, { endpoint_id: endpoint.id, from: new Date(from).toISOString(), to: new Date(to).toISOString() }, newKey()), (r) => {
            setResult(`${r.data.queued.length} resent${r.data.skipped ? `, ${r.data.skipped} skipped (resend limit reached)` : ""}.`);
            onDone();
          });
        }}><RotateCw size={14} aria-hidden="true" /> Resend range</button></div>
        {endpoint.status !== "active" && <p className="subtle">Only an active endpoint can receive resends.</p>}
      </div>
    </Card>
  );
}

/** Deliveries tab: newest first, filtered by status and searched by event, delivery or resource ID; each opens its attempts. */
export function DeliveriesTab({ merchant, endpoint, canManage }: { merchant: string; endpoint: Endpoint; canManage: boolean }) {
  const [rows, setRows] = useState<Delivery[]>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string>();
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<string>();

  useEffect(() => {
    let live = true;
    webhooks.deliveries(merchant, endpoint.id, { limit: PAGE }).then(
      (r) => { if (live) { setRows(r.data.data); setMore(!!r.data.has_more); setError(undefined); } },
      (e: unknown) => { if (live) setError(asApiError(e)); },
    );
    return () => { live = false; };
  }, [merchant, endpoint.id, tick]);

  const loadMore = () => {
    const last = rows?.[rows.length - 1];
    if (!last) return;
    void webhooks.deliveries(merchant, endpoint.id, { limit: PAGE, startingAfter: last.id }).then((r) => {
      setRows((x) => [...(x ?? []), ...r.data.data]);
      setMore(!!r.data.has_more);
    }, (e: unknown) => setError(asApiError(e)));
  };
  const q = query.trim().toLowerCase();
  const match = FILTERS.find((f) => f.key === filter)?.match ?? (() => true);
  const shown = (rows ?? []).filter((d) => match(d) && (!q || d.id.includes(q) || d.event_id.includes(q) || (d.event_type ?? "").includes(q) || (d.resend_of ?? "").includes(q)));

  return (
    <div className="wh-tab">
      {notice && <div className="banner" role="status"><span>{notice}</span></div>}
      <Card title="Deliveries" flush actions={
        <div className="row wh-filters">
          <label className="field"><span className="sr-only">Status</span>
            <select className="input" value={filter} onChange={(e) => setFilter(e.target.value)}>{FILTERS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select>
          </label>
          <label className="field"><span className="sr-only">Search by evt_, dlv_ or event type</span>
            <span className="wh-search"><Search size={14} aria-hidden="true" /><input className="input mono" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="evt_… or dlv_…" /></span>
          </label>
        </div>}>
        {error ? <ErrorState error={error} onRetry={() => setTick((t) => t + 1)} /> : !rows ? <TableSkeleton rows={5} /> : !shown.length ? (
          <EmptyState title={rows.length ? "No delivery matches" : "No deliveries yet"}>{rows.length ? "Change the filter or the search." : "Deliveries appear here when an event is sent to this endpoint."}</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Deliveries</caption>
              <thead><tr><th scope="col">Created</th><th scope="col">Event</th><th scope="col">Kind</th><th scope="col">Status</th><th scope="col" className="num">Attempts</th><th scope="col">Delivery</th></tr></thead>
              <tbody>
                {shown.map((d) => {
                  const w = deliveryWords(d);
                  return (
                    <tr key={d.id}>
                      <td>{formatDateTime(d.created_at)}</td>
                      <td className="mono">{d.event_type}</td>
                      <td>{KIND_WORDS[d.kind]}</td>
                      <td><StatusBadge status={w.key} label={w.label} /></td>
                      <td className="num">{d.attempt_count}</td>
                      <td><button className="btn btn-sm mono" onClick={() => setOpen(d.id)} aria-label={`Open delivery ${d.id}`}>{d.id.slice(0, 16)}…</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {more && <div className="table-foot"><button className="btn btn-sm" onClick={loadMore}>Load more</button></div>}
      </Card>
      {canManage && <BulkResend merchant={merchant} endpoint={endpoint} onDone={() => setTick((t) => t + 1)} />}
      {open && <DeliveryDrawer merchant={merchant} endpoint={endpoint} id={open} canManage={canManage} onClose={() => setOpen(undefined)}
        onResent={(id) => { setNotice(`Resent as ${id}.`); setOpen(undefined); setTick((t) => t + 1); }} />}
    </div>
  );
}
