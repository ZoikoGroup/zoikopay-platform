import { ArrowLeft, Pause, Play, Send } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Card } from "../components/Card";
import { ErrorState, TableSkeleton } from "../components/States";
import { StatusBadge } from "../components/StatusBadge";
import { useApi } from "../hooks/useApi";
import { formatDateTime } from "../services/format";
import { TestResult, URL_RULES } from "./AddEndpoint";
import { newKey, webhooks, type Delivery, type Endpoint } from "./api";
import { DeliveriesTab } from "./Deliveries";
import { Details } from "./Details";
import { EventPicker } from "./EventPicker";
import { Performance } from "./Performance";
import { SecretsTab } from "./Secrets";
import { Problem, useAction } from "./shared";
import { deliveryWords, endpointWords } from "./words";

const TABS = [
  { key: "overview", label: "Overview" }, { key: "deliveries", label: "Deliveries" },
  { key: "secret", label: "Signing secret" }, { key: "settings", label: "Settings" },
] as const;
type Tab = (typeof TABS)[number]["key"];

function Overview({ merchant, endpoint }: { merchant: string; endpoint: Endpoint }) {
  const types = useApi((s) => webhooks.eventTypes(s), "wh-event-types");
  const recent = useApi((s) => webhooks.deliveries(merchant, endpoint.id, { limit: 100 }, s), `wh-health ${merchant} ${endpoint.id} ${endpoint.version}`);
  const last = recent.data?.data[0];
  return (
    <div className="wh-tab">
      <Performance merchant={merchant} endpoint={endpoint} />
      <div className="wh-overview">
      <Card title="Latest">
        <dl className="wh-summary">
          <dt>Last delivery</dt><dd>{last ? <><StatusBadge status={deliveryWords(last).key} label={deliveryWords(last).label} /> {formatDateTime(last.created_at)}</> : <span className="subtle">None yet</span>}</dd>
        </dl>
      </Card>
      <Card title="Events" flush>
        {!endpoint.enabled_events.length ? <p className="muted wh-pad">No events: only test events are sent.</p> : (
          <ul className="wh-events">
            {endpoint.enabled_events.map((name) => {
              const t = types.data?.data.find((x) => x.name === name);
              return <li key={name}><span className="mono">{name}</span>{t && <span className="subtle">{t.meaning} Not: {t.not_meaning}</span>}</li>;
            })}
          </ul>
        )}
      </Card>
      </div>
    </div>
  );
}

function Settings({ merchant, endpoint, canManage, onSaved, onDeleted }: {
  merchant: string; endpoint: Endpoint; canManage: boolean; onSaved: (e: Endpoint) => void; onDeleted: () => void;
}) {
  const types = useApi((s) => webhooks.eventTypes(s), "wh-event-types");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState(endpoint.description ?? "");
  const [events, setEvents] = useState(endpoint.enabled_events);
  const [confirm, setConfirm] = useState("");
  const [saved, setSaved] = useState(false);
  const save = useAction();
  const del = useAction();
  if (!canManage) return <Card title="Settings"><p className="muted">A developer or the account owner can change this endpoint.</p></Card>;
  if (endpoint.status === "revoked") return <Card title="Settings"><p className="muted">This endpoint was deleted. Its history stays readable.</p></Card>;
  const sameEvents = events.length === endpoint.enabled_events.length && events.every((e) => endpoint.enabled_events.includes(e));
  const changes = {
    ...(url.trim() ? { url: url.trim() } : {}),
    ...(description.trim() !== (endpoint.description ?? "") ? { description: description.trim() } : {}),
    ...(!sameEvents ? { enabled_events: events } : {}),
  };
  return (
    <div className="wh-tab">
      <Card title="Edit">
        <div className="wh-form">
          {save.dialogs}
          <label className="field">
            <span className="label">New URL <span className="subtle">(leave empty to keep {endpoint.url_host})</span></span>
            <input className="input mono" value={url} onChange={(e) => { setUrl(e.target.value); setSaved(false); }} placeholder="https://…" autoComplete="off" spellCheck={false} />
          </label>
          {url.trim() && <p className="subtle">A new URL must be verified again with a test event before events are sent to it. Rules: {URL_RULES.join("; ")}.</p>}
          <label className="field">
            <span className="label">Description <span className="subtle">(what this endpoint is for)</span></span>
            <input className="input" maxLength={200} value={description} onChange={(e) => { setDescription(e.target.value); setSaved(false); }} />
          </label>
          {types.data ? <EventPicker types={types.data.data} selected={events} onChange={(e) => { setEvents(e); setSaved(false); }} /> : <p className="subtle">Loading the event catalogue…</p>}
          <Problem error={save.error} />
          {saved && <div className="banner" role="status"><span>Saved.</span></div>}
          <div><button className="btn btn-primary btn-sm" disabled={save.busy || !Object.keys(changes).length} onClick={() => {
            void save.run(() => webhooks.update(merchant, endpoint.id, endpoint.version, changes), (r) => { setUrl(""); setSaved(true); onSaved(r.data); });
          }}>Save changes</button></div>
        </div>
      </Card>
      <Card title="Delete endpoint" eyebrow="Needs your password again">
        <div className="wh-form">
          {del.dialogs}
          <p className="muted">Nothing more is sent to this endpoint and its secrets stop working. Its deliveries stay readable. This cannot be undone.</p>
          <label className="field">
            <span className="label">Type the host <span className="mono">{endpoint.url_host}</span> to confirm</span>
            <input className="input mono" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <Problem error={del.error} />
          <div><button className="btn btn-sm" disabled={del.busy || confirm.trim() !== endpoint.url_host} onClick={() => {
            void del.run(() => webhooks.remove(merchant, endpoint.id, confirm.trim()), onDeleted);
          }}>Delete endpoint</button></div>
        </div>
      </Card>
    </div>
  );
}

/** One endpoint: test event and pause in the header; overview, deliveries, signing secret and settings as tabs; its details beside every tab. */
export function EndpointPage({ merchant, id, canManage, simulated }: { merchant: string; id: string; canManage: boolean; simulated: boolean }) {
  const [params, setParams] = useSearchParams();
  const res = useApi((s) => webhooks.endpoint(merchant, id, s), `wh-endpoint ${merchant} ${id}`);
  const [test, setTest] = useState<{ delivery: Delivery; endpoint: Endpoint }>();
  /** Bumped when the page reloads the endpoint, so the details panel reloads its signing key too. */
  const [refresh, setRefresh] = useState(0);
  const reload = () => { res.refetch(); setRefresh((n) => n + 1); };
  const action = useAction();
  const tab = (TABS.find((t) => t.key === params.get("tab"))?.key ?? "overview") as Tab;
  const go = (changes: Record<string, string | undefined>) => setParams((p) => {
    for (const [k, v] of Object.entries(changes)) { if (v) p.set(k, v); else p.delete(k); }
    return p;
  });
  const back = <button className="btn btn-sm" onClick={() => go({ endpoint: undefined, tab: undefined })}><ArrowLeft size={14} aria-hidden="true" /> All endpoints</button>;

  if (res.error) return <>{back}<div className="card"><ErrorState error={res.error} onRetry={res.refetch} /></div></>;
  if (!res.data) return <>{back}<div className="card"><TableSkeleton rows={4} /></div></>;
  const ep = res.data;
  const w = endpointWords(ep.status);
  const testable = ["pending_verification", "active", "suspended"].includes(ep.status);

  return (
    <div className="wh-endpoint">
      {back}
      {action.dialogs}
      <header className="wh-endpoint-head">
        <div>
          <h2 className="mono">{ep.url_host}</h2>
          <div className="row">{<StatusBadge status={w.key} label={w.label} />}{ep.description && <span className="muted">{ep.description}</span>}</div>
        </div>
        {canManage && ep.status !== "revoked" && (
          <div className="row">
            {testable && <button className="btn btn-sm" disabled={action.busy} onClick={() => {
              void action.run(async () => {
                const t = await webhooks.sendTest(merchant, ep.id, newKey());
                const [d, e] = await Promise.all([webhooks.delivery(merchant, t.data.delivery_id), webhooks.endpoint(merchant, ep.id)]);
                return { delivery: d.data, endpoint: e.data };
              }, (r) => { setTest(r); reload(); });
            }}><Send size={14} aria-hidden="true" /> Send test event</button>}
            {ep.status === "disabled"
              ? <button className="btn btn-sm" disabled={action.busy} onClick={() => { void action.run(() => webhooks.enable(merchant, ep.id, newKey()), reload); }}><Play size={14} aria-hidden="true" /> Resume</button>
              : <button className="btn btn-sm" disabled={action.busy} onClick={() => { void action.run(() => webhooks.disable(merchant, ep.id, newKey()), reload); }}><Pause size={14} aria-hidden="true" /> Pause</button>}
          </div>
        )}
      </header>
      <Problem error={action.error} />
      {ep.status === "pending_verification" && <div className="banner" role="note"><span><strong>Needs verification.</strong> Send a test event; events are sent once your server answers it with a 2xx.{simulated && " (TEST fixtures: simulated.)"}</span></div>}
      {ep.status === "disabled" && <div className="banner" role="note"><span><strong>Paused.</strong> New events are held. Resume to send them, within 24 hours of each event.</span></div>}
      {test && <TestResult delivery={test.delivery} endpoint={test.endpoint} />}
      <div className="wh-endpoint-body">
        <div className="wh-endpoint-main">
          <div className="tabs" role="tablist" aria-label="Endpoint">
            {TABS.map((t) => <button key={t.key} role="tab" className="tab" aria-selected={tab === t.key} onClick={() => go({ tab: t.key === "overview" ? undefined : t.key })}>{t.label}</button>)}
          </div>
          <div role="tabpanel" aria-label={TABS.find((t) => t.key === tab)?.label}>
            {tab === "overview" && <Overview merchant={merchant} endpoint={ep} />}
            {tab === "deliveries" && <DeliveriesTab merchant={merchant} endpoint={ep} canManage={canManage} />}
            {tab === "secret" && <SecretsTab merchant={merchant} endpoint={ep} canManage={canManage} onChanged={reload} />}
            {tab === "settings" && <Settings key={ep.version} merchant={merchant} endpoint={ep} canManage={canManage} onSaved={reload}
              onDeleted={() => go({ endpoint: undefined, tab: undefined })} />}
          </div>
        </div>
        <Details merchant={merchant} endpoint={ep} refresh={refresh} />
      </div>
    </div>
  );
}
