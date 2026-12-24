import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { Card } from "../components/Card";
import { ErrorState, TableSkeleton } from "../components/States";
import { StatusBadge } from "../components/StatusBadge";
import { useApi } from "../hooks/useApi";
import { webhooks, type EventType } from "./api";
import { groupsOf, sampleEvent } from "./EventPicker";
import { RECEIVER_CHECK, RECEIVER_HEADERS, RECEIVER_USAGE, SIGNATURE_PROFILE, TOLERANCE_SECONDS } from "./receiver";

function EventEntry({ t }: { t: EventType }) {
  return (
    <li className="wh-event" data-available={t.available}>
      <div className="row">
        <span className="mono">{t.name}</span>
        {t.available ? <StatusBadge status="AVAILABLE" label="Available" /> : <StatusBadge status="UNAVAILABLE" label="Not available yet" />}
      </div>
      {t.meaning && <p>{t.meaning}</p>}
      {t.not_meaning && <p className="muted">It does not mean: {t.not_meaning}</p>}
      {!t.available && t.unavailable_reason && <p className="subtle">{t.unavailable_reason}</p>}
      {t.available && (
        <details className="wh-details">
          <summary>Sample body (schema {t.schema_version})</summary>
          <pre className="wh-code mono">{sampleEvent(t)}</pre>
        </details>
      )}
    </li>
  );
}

/**
 * The event catalogue and how to receive events (OPEN_QUESTIONS Q45 phase 3):
 * every event type with what it means and does not mean, a sample body, and a
 * receiver check for the ZP-WH-HMAC-V1 signature (tested against 04-07 §6.2).
 */
export function Catalogue() {
  const types = useApi((s) => webhooks.eventTypes(s), "webhook-event-types");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const all = types.data?.data ?? [];
  const shown = all.filter((t) => !q || t.name.includes(q) || t.meaning.toLowerCase().includes(q) || t.group.toLowerCase().includes(q));
  // The endpoints list's "See the signature check" lands here (#check-signature).
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#check-signature") document.getElementById("check-signature")?.scrollIntoView?.({ block: "start" });
  }, [hash]);

  return (
    <div className="wh-tab">
      <Card title="Event types" eyebrow={types.data ? `${all.filter((t) => t.available).length} of ${all.length} available` : undefined} actions={
        <label className="field"><span className="sr-only">Search event types</span>
          <span className="wh-search"><Search size={14} aria-hidden="true" /><input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search events" /></span>
        </label>}>
        {types.error ? <ErrorState error={types.error} onRetry={types.refetch} /> : !types.data ? <TableSkeleton rows={4} /> : (
          <div className="wh-catalog">
            {!shown.length && <p className="muted">No event type matches.</p>}
            {groupsOf(shown).map(([group, list]) => (
              <section key={group} aria-label={group}>
                <h3 className="wh-group-title">{group}</h3>
                <ul className="wh-events">{list.map((t) => <EventEntry key={t.name} t={t} />)}</ul>
              </section>
            ))}
          </div>
        )}
      </Card>

      <Card title="How deliveries work">
        <ul className="wh-rules">
          <li>Any 2xx answer means the event was delivered. Answer quickly, then do the work.</li>
          <li>408, 425, 429, a 5xx answer or no answer: Zoiko Pay tries again, for up to 24 hours.</li>
          <li>A redirect is not followed, and any other answer stops the delivery. Fix your server, then resend it from the endpoint&apos;s Deliveries tab.</li>
          <li>The same event can arrive more than once, for example after a resend. Skip event IDs you have already handled.</li>
        </ul>
      </Card>

      <Card id="check-signature" title="Check the signature on your server" eyebrow={SIGNATURE_PROFILE}>
        <div className="wh-form">
          <p className="muted">
            Every delivery is signed with the endpoint&apos;s signing secret (HMAC-SHA256). Check the signature over the exact raw body before you trust
            the event, and refuse a timestamp more than {TOLERANCE_SECONDS / 60} minutes away from your clock.
          </p>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Headers sent with every delivery</caption>
              <thead><tr><th scope="col">Header</th><th scope="col">What it holds</th></tr></thead>
              <tbody>{RECEIVER_HEADERS.map((h) => <tr key={h.name}><td className="mono">{h.name}</td><td>{h.meaning}</td></tr>)}</tbody>
            </table>
          </div>
          <div>
            <div className="eyebrow">Node.js</div>
            <pre className="wh-code mono" aria-label="Receiver check in Node.js">{`${RECEIVER_CHECK}\n\n${RECEIVER_USAGE}`}</pre>
          </div>
          <p className="subtle">During a secret roll, accept both the active and the next signing key until the switch is done. The signing key ID is in the kid part of the header.</p>
        </div>
      </Card>
    </div>
  );
}
