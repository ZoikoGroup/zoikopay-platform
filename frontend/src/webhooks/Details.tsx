import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { useApi } from "../hooks/useApi";
import { formatDateTime } from "../services/format";
import { webhooks, type Endpoint } from "./api";

function CopyId({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="wh-id">
      <span className="mono">{value}</span>
      <button type="button" className="btn btn-sm btn-ghost" aria-label={copied ? `${label} copied` : `Copy ${label}`}
        onClick={() => { void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => undefined); }}>
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
    </span>
  );
}

/**
 * The endpoint's details, beside every tab of its page (under the header on a
 * narrow screen). The host, status and description are in the page header. The
 * signing key is named by its ID (kid_…) only: a secret is never shown here.
 */
export function Details({ merchant, endpoint, refresh }: { merchant: string; endpoint: Endpoint; refresh: number }) {
  const keys = useApi((s) => webhooks.secrets(merchant, endpoint.id, s), `wh-details-keys ${merchant} ${endpoint.id} ${refresh}`);
  const active = keys.data?.data.find((k) => k.state === "active");
  const waiting = keys.data?.data.some((k) => k.state === "next");
  const n = endpoint.enabled_events.length;
  return (
    <aside className="wh-details-panel card" aria-labelledby="wh-details-title">
      <h2 id="wh-details-title" className="eyebrow">Details</h2>
      <dl className="wh-facts">
        <dt>Endpoint ID</dt><dd><CopyId value={endpoint.id} label="endpoint ID" /></dd>
        <dt>Environment</dt><dd>{endpoint.environment === "live" ? "LIVE" : "TEST"}</dd>
        <dt>Listens to</dt><dd>{n ? (n === 1 ? "1 event" : `${n} events`) : "Test events only"}</dd>
        <dt>Signing key</dt>
        <dd>{keys.error ? <span className="subtle">Not available</span> : !keys.data ? "…" : active
          ? <><CopyId value={active.id} label="signing key ID" />{waiting && <span className="subtle">A new key is waiting to be switched in.</span>}</>
          : <span className="subtle">None active</span>}</dd>
        <dt>API version</dt><dd className="mono">{endpoint.api_version}</dd>
        <dt>Verified</dt><dd>{endpoint.verified_at ? formatDateTime(endpoint.verified_at) : <span className="subtle">Not yet</span>}</dd>
        <dt>Created</dt><dd>{formatDateTime(endpoint.created_at)}</dd>
        <dt>Last changed</dt><dd>{formatDateTime(endpoint.updated_at)}</dd>
        {endpoint.deleted_at && <><dt>Deleted</dt><dd>{formatDateTime(endpoint.deleted_at)}</dd></>}
      </dl>
    </aside>
  );
}
