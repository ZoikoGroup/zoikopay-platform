import { Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Card } from "../components/Card";
import { EmptyState, ErrorState, TableSkeleton } from "../components/States";
import { StatusBadge } from "../components/StatusBadge";
import { useApi } from "../hooks/useApi";
import { formatRelative } from "../services/format";
import { AddEndpoint } from "./AddEndpoint";
import { webhooks, type Delivery, type Endpoint } from "./api";
import { deliveryWords, endpointWords } from "./words";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The share of finished deliveries in the last 24 hours that were
 * acknowledged. With nothing finished there is no rate: "No data", never green.
 */
export function successRate(deliveries: Delivery[], now = Date.now()): string {
  const done = deliveries.filter((d) => Date.parse(d.created_at) > now - DAY_MS && ["acknowledged", "quarantined", "exhausted"].includes(d.status));
  if (!done.length) return "No data";
  const ok = done.filter((d) => d.status === "acknowledged").length;
  return `${Math.round((ok / done.length) * 100)}% of ${done.length}`;
}

function Health({ merchant, endpoint }: { merchant: string; endpoint: Endpoint }) {
  const res = useApi((s) => webhooks.deliveries(merchant, endpoint.id, { limit: 100 }, s), `wh-health ${merchant} ${endpoint.id} ${endpoint.version}`);
  if (res.error) return <><td className="subtle">Not available</td><td className="subtle">Not available</td></>;
  if (!res.data) return <><td className="subtle">…</td><td className="subtle">…</td></>;
  const last = res.data.data[0];
  const words = last && deliveryWords(last);
  return (
    <>
      <td>{last && words ? <span className="wh-last"><StatusBadge status={words.key} label={words.label} /><span className="subtle">{formatRelative(last.created_at)}</span></span> : <span className="subtle">No deliveries yet</span>}</td>
      <td className="num">{successRate(res.data.data)}</td>
    </>
  );
}

/** Developers → Webhooks: the merchant's endpoints, by host only (the full URL is never shown or returned). */
export function EndpointsList({ merchant, canManage, simulated }: { merchant: string; canManage: boolean; simulated: boolean }) {
  const res = useApi((s) => webhooks.endpoints(merchant, s), `wh-endpoints ${merchant}`);
  const [params, setParams] = useSearchParams();
  const open = (id: string) => setParams((p) => { p.set("endpoint", id); p.delete("tab"); return p; });
  const [addingNow, setAdding] = useState(false);
  // The Setup guide's "Add a webhook endpoint" opens the panel straight away (&add=1).
  const adding = addingNow || (canManage && params.get("add") === "1");
  const [showDeleted, setShowDeleted] = useState(false);
  const all = res.data?.data ?? [];
  const rows = all.filter((e) => showDeleted || e.status !== "revoked");
  const deleted = all.length - all.filter((e) => e.status !== "revoked").length;
  const suspended = all.filter((e) => e.status === "suspended");

  return (
    <>
      {suspended.map((e) => (
        <div key={e.id} className="banner" data-tone="strong" role="alert">
          <span><strong>{e.url_host} is suspended.</strong> Its events are held. Send a test event from the endpoint to resume it.</span>
        </div>
      ))}
      <Card title="Endpoints" flush
        actions={<>
          {deleted > 0 && (
            <label className="row wh-toggle"><input type="checkbox" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} /> Show deleted ({deleted})</label>
          )}
          {canManage && <button className="btn btn-primary btn-sm" onClick={() => setAdding(true)}><Plus size={14} aria-hidden="true" /> Add endpoint</button>}
        </>}>
        {res.error ? <ErrorState error={res.error} onRetry={res.refetch} />
          : !res.data ? <TableSkeleton rows={3} />
          : !rows.length ? (
            <EmptyState title="No endpoints yet" action={canManage && <button className="btn btn-sm" onClick={() => setAdding(true)}><Plus size={14} aria-hidden="true" /> Add your first endpoint</button>}>
              An endpoint is an HTTPS address on your server. Zoiko Pay sends it a signed message when something happens to a payment.
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <caption className="sr-only">Webhook endpoints</caption>
                <thead><tr><th scope="col">Endpoint</th><th scope="col">Status</th><th scope="col">Listens to</th><th scope="col">Last delivery</th><th scope="col" className="num">Delivered (24 h)</th></tr></thead>
                <tbody>
                  {rows.map((e) => {
                    const w = endpointWords(e.status);
                    return (
                      <tr key={e.id}>
                        <td>
                          <button className="wh-host mono wh-open" onClick={() => open(e.id)}>{e.url_host}</button>
                          {e.description && <div className="subtle">{e.description}</div>}
                        </td>
                        <td><StatusBadge status={w.key} label={w.label} /></td>
                        <td>{e.enabled_events.length === 1 ? "1 event" : `${e.enabled_events.length} events`}</td>
                        <Health merchant={merchant} endpoint={e} />
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </Card>
      {adding && <AddEndpoint merchant={merchant} simulated={simulated} onClose={() => {
        setAdding(false);
        setParams((p) => { p.delete("add"); return p; }, { replace: true });
        res.refetch();
      }} />}
    </>
  );
}
