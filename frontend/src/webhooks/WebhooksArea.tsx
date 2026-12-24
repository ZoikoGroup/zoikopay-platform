import { FlaskConical, MailWarning } from "lucide-react";
import { useSearchParams } from "react-router";
import { PageHead } from "../components/Card";
import { ErrorState, SourceBadge, TableSkeleton } from "../components/States";
import { useApi } from "../hooks/useApi";
import { useSession } from "../hooks/useSession";
import { webhooks, type WebhookContext } from "./api";
import { Catalogue } from "./Catalogue";
import { EndpointPage } from "./EndpointPage";
import { EndpointsList } from "./EndpointsList";
import { EventsLog } from "./EventsLog";
import "./webhooks.css";

/** The merchant whose webhooks are shown: the link's, else the header selection, else the first one the caller may see. */
function pickMerchant(ctx: WebhookContext, fromLink: string | null, selected: string): string | undefined {
  const ids = ctx.merchants.map((m) => m.id);
  if (fromLink && ids.includes(fromLink)) return fromLink;
  if (ids.includes(selected)) return selected;
  return ids[0];
}

const VIEWS = [
  { key: "webhook-endpoints", label: "Endpoints" },
  { key: "webhook-events", label: "Events" },
  { key: "webhook-catalog", label: "Event catalogue" },
] as const;

/**
 * Developers → Webhooks (OPEN_QUESTIONS Q45 phase 3), reached at
 * /developers?view=webhook-endpoints, webhook-events and webhook-catalog. TEST fixtures until ADR 0009: nothing is
 * sent. This is the console's one webhook screen: the side rail, the
 * Developers bar and the Setup guide open it, and the old
 * /developers?view=webhooks address redirects here. The Developer Hub's old
 * webhook records and their sender stay in the backend until ADR 0009.
 */
export function WebhooksArea() {
  const [params, setParams] = useSearchParams();
  const { selection } = useSession();
  const ctx = useApi((s) => webhooks.context(s), "webhooks-context");
  const set = (changes: Record<string, string | undefined>) => setParams((p) => {
    for (const [k, v] of Object.entries(changes)) { if (v) p.set(k, v); else p.delete(k); }
    return p;
  });

  const head = (
    <PageHead title="Webhooks" screen={<SourceBadge source={ctx.meta?.source} />}
      description="Send signed events about your payments to your own servers. Add an endpoint, choose its events, verify it, and follow every delivery." />
  );
  if (ctx.error) return <>{head}<div className="card"><ErrorState error={ctx.error} onRetry={ctx.refetch} /></div></>;
  if (!ctx.data) return <>{head}<div className="card"><TableSkeleton rows={4} /></div></>;

  const c = ctx.data;
  const merchant = pickMerchant(c, params.get("merchant"), selection.merchantId);
  // The person's own sandbox: changes wait for a verified email, as its API keys do. Business verification is not needed in TEST.
  const needsEmail = !!c.merchants.find((m) => m.id === merchant)?.own_sandbox && c.email_verified !== true;
  const canManage = c.can_manage && !needsEmail;
  const view = VIEWS.find((v) => v.key === params.get("view"))?.key ?? "webhook-endpoints";
  const endpoint = view === "webhook-endpoints" ? params.get("endpoint") : null;
  return (
    <>
      {head}
      {c.simulated && (
        <div className="banner" data-tone="dashed" role="note">
          <FlaskConical size={16} aria-hidden="true" />
          <span><strong>TEST fixtures.</strong> Nothing is sent to your servers yet: test events, secret checks and resends are simulated.
            The real deliveries start when the console reaches Zoiko Pay&apos;s webhook API.</span>
        </div>
      )}
      <div className="wh-bar">
        {c.merchants.length > 1 && (
          <label className="field wh-merchant">
            <span className="label">Merchant</span>
            <select className="input" value={merchant} onChange={(e) => set({ merchant: e.target.value, endpoint: undefined, tab: undefined })}>
              {c.merchants.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
            </select>
          </label>
        )}
        {!c.can_manage && view !== "webhook-catalog" && <p className="muted wh-viewonly">View only: a developer or the account owner can add and change endpoints.</p>}
      </div>
      {needsEmail && view !== "webhook-catalog" && (
        <div className="banner" data-tone="strong" role="status">
          <MailWarning size={16} aria-hidden="true" />
          <span><strong>Verify your email to add webhook endpoints.</strong> Select Verify email and we'll send you a link. You can look around until then.</span>
          <form method="post" action="/auth/verify-email"><button type="submit" className="btn btn-sm btn-primary">Verify email</button></form>
        </div>
      )}
      <div className="tabs" role="tablist" aria-label="Webhooks">
        {VIEWS.map((v) => (
          <button key={v.key} role="tab" className="tab" aria-selected={view === v.key}
            onClick={() => set({ view: v.key, endpoint: undefined, tab: undefined })}>{v.label}</button>
        ))}
      </div>
      <div role="tabpanel" aria-label={VIEWS.find((v) => v.key === view)?.label} className="wh-panel">
        {view === "webhook-catalog"
          ? <Catalogue />
          : !merchant
            ? <div className="card"><div className="state" role="status"><h3>No merchant to show</h3><p>Your role does not cover a merchant with webhooks.</p></div></div>
            : view === "webhook-events"
              ? <EventsLog key={merchant} merchant={merchant} />
              : endpoint
                ? <EndpointPage key={`${merchant} ${endpoint}`} merchant={merchant} id={endpoint} canManage={canManage} simulated={c.simulated} />
                : <EndpointsList key={merchant} merchant={merchant} canManage={canManage} simulated={c.simulated} needsEmail={needsEmail} />}
      </div>
    </>
  );
}
