import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Card } from "../components/Card";
import { Drawer } from "../components/Overlay";
import { EmptyState, ErrorState, TableSkeleton } from "../components/States";
import { StatusBadge } from "../components/StatusBadge";
import { useApi } from "../hooks/useApi";
import { formatDateTime } from "../services/format";
import type { ApiError } from "../services/http";
import { webhooks, type EventType, type WebhookEvent } from "./api";
import { asApiError } from "./shared";

const PAGE = 50;

/** Where an event went, in words: the number of endpoint deliveries, or that no endpoint listens for it. */
export function sentTo(count: number): { key: string; label: string } {
  if (count === 0) return { key: "NONE", label: "No endpoint listens" };
  return { key: "ok", label: count === 1 ? "Sent to 1 endpoint" : `Sent to ${count} endpoints` };
}

function EventDrawer({ merchant, id, types, onClose }: { merchant: string; id: string; types: EventType[]; onClose: () => void }) {
  const res = useApi((s) => webhooks.event(merchant, id, s), `wh-event ${merchant} ${id}`);
  const e = res.data;
  const type = e && types.find((t) => t.name === e.type);
  return (
    <Drawer title={<span className="mono">{id}</span>} subtitle={e?.type ?? "Event"} onClose={onClose}>
      {res.error ? <ErrorState error={res.error} onRetry={res.refetch} /> : !e ? <TableSkeleton rows={3} /> : (
        <div className="wh-form">
          <p><StatusBadge status={sentTo(e.delivery_count).key} label={sentTo(e.delivery_count).label} /></p>
          {type?.meaning && <p className="muted">{type.meaning} {type.not_meaning}</p>}
          <dl className="wh-summary">
            <dt>Type</dt><dd className="mono">{e.type}</dd>
            <dt>Happened</dt><dd>{formatDateTime(e.occurred_at)}</dd>
            <dt>Recorded</dt><dd>{formatDateTime(e.created_at)}</dd>
            <dt>Schema</dt><dd>{e.schema_version}</dd>
            <dt>API version</dt><dd>{e.api_version}</dd>
            <dt>Environment</dt><dd>{e.environment.toUpperCase()}{e.simulated ? " · simulated" : ""}</dd>
          </dl>
          <div>
            <div className="eyebrow">Body</div>
            <pre className="wh-code mono">{JSON.stringify(e.body, null, 2)}</pre>
          </div>
          <p className="subtle">Each endpoint's deliveries of this event, with every attempt, are on that endpoint's Deliveries tab.</p>
        </div>
      )}
    </Drawer>
  );
}

/**
 * Every public event of the merchant, newest first, and where it went
 * (OPEN_QUESTIONS Q45 phase 3). An event no endpoint listens for is shown too,
 * so a missing subscription is easy to see.
 */
export function EventsLog({ merchant }: { merchant: string }) {
  const types = useApi((s) => webhooks.eventTypes(s), "webhook-event-types");
  const [rows, setRows] = useState<WebhookEvent[]>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [tick, setTick] = useState(0);
  const [type, setType] = useState("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string>();

  useEffect(() => {
    let live = true;
    webhooks.events(merchant, { limit: PAGE }).then(
      (r) => { if (live) { setRows(r.data.data); setMore(!!r.data.has_more); setError(undefined); } },
      (e: unknown) => { if (live) setError(asApiError(e)); },
    );
    return () => { live = false; };
  }, [merchant, tick]);

  const loadMore = () => {
    const last = rows?.[rows.length - 1];
    if (!last) return;
    void webhooks.events(merchant, { limit: PAGE, startingAfter: last.id }).then((r) => {
      setRows((x) => [...(x ?? []), ...r.data.data]);
      setMore(!!r.data.has_more);
    }, (e: unknown) => setError(asApiError(e)));
  };

  const names = [...new Set((rows ?? []).map((e) => e.type))].sort();
  const q = query.trim().toLowerCase();
  const shown = (rows ?? []).filter((e) => (type === "all" || e.type === type) && (!q || e.id.includes(q) || e.type.includes(q)));

  return (
    <div className="wh-tab">
      <Card title="Events" flush actions={
        <div className="row wh-filters">
          <label className="field"><span className="sr-only">Event type</span>
            <select className="input" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="all">All event types</option>
              {names.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="field"><span className="sr-only">Search by evt_ or event type</span>
            <span className="wh-search"><Search size={14} aria-hidden="true" /><input className="input mono" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="evt_…" /></span>
          </label>
        </div>}>
        {error ? <ErrorState error={error} onRetry={() => setTick((t) => t + 1)} /> : !rows ? <TableSkeleton rows={5} /> : !shown.length ? (
          <EmptyState title={rows.length ? "No event matches" : "No events yet"} action={!rows.length &&
            <Link className="btn btn-sm" to={`?view=webhook-endpoints&merchant=${encodeURIComponent(merchant)}`}>Go to endpoints</Link>}>
            {rows.length ? "Change the event type or the search." : "Events appear here when something happens to your payments. To see one now, send a test event from an endpoint."}
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Events</caption>
              <thead><tr><th scope="col">Happened</th><th scope="col">Event type</th><th scope="col">Where it went</th><th scope="col">Event</th></tr></thead>
              <tbody>
                {shown.map((e) => {
                  const w = sentTo(e.delivery_count);
                  return (
                    <tr key={e.id}>
                      <td>{formatDateTime(e.occurred_at)}</td>
                      <td><span className="mono">{e.type}</span>{e.simulated && <span className="subtle"> · simulated</span>}</td>
                      <td><StatusBadge status={w.key} label={w.label} /></td>
                      <td><button className="btn btn-sm mono" onClick={() => setOpen(e.id)} aria-label={`Open event ${e.id}`}>{e.id.slice(0, 16)}…</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {more && <div className="table-foot"><button className="btn btn-sm" onClick={loadMore}>Load more</button></div>}
      </Card>
      {open && <EventDrawer merchant={merchant} id={open} types={types.data?.data ?? []} onClose={() => setOpen(undefined)} />}
    </div>
  );
}
