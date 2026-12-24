import { Check, Copy, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Drawer } from "../components/Overlay";
import { ErrorState } from "../components/States";
import { StatusBadge } from "../components/StatusBadge";
import { useApi } from "../hooks/useApi";
import { useDebounced } from "../hooks/ui";
import { setupProgressChanged } from "../hooks/useSetupGuide";
import type { ApiError } from "../services/http";
import { newKey, webhooks, type Delivery, type Endpoint, type EndpointCreated } from "./api";
import { EventPicker } from "./EventPicker";
import { asApiError } from "./shared";
import { attemptWords, endpointWords } from "./words";

/** The fourth step is the part after "Add endpoint": store the secret shown once, then verify with a test event. */
const STEPS = ["Where", "What", "Confirm", "Store secret and test"] as const;
const eventCount = (n: number) => (n === 1 ? "1 event" : `${n} events`);

type Check = { state: "idle" | "checking" } | { state: "allowed"; host: string } | { state: "refused"; reason: string } | { state: "error"; error: ApiError };

/** The rules a webhook URL must meet, in words (04-07 §8; Q45 45.7). */
export const URL_RULES = ["https:// only, on port 443", "no user name or password in the address", "a public host name, not an IP address or an internal name"];

/** Shows a new signing secret once. It is gone from the page once the merchant says it is stored. */
export function SecretOnce({ secret, onStored, label = "Signing secret" }: { secret: string; onStored: () => void; label?: string }) {
  const [stored, setStored] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="wh-secret" role="group" aria-label={label}>
      <p><strong>{label}.</strong> Copy it now and keep it on your server. It is shown only this once; Zoiko Pay cannot show it again.</p>
      <div className="row wh-secret-value">
        <input className="input mono" readOnly value={secret} aria-label={label} onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="btn btn-sm" onClick={() => { void navigator.clipboard?.writeText(secret).then(() => setCopied(true), () => undefined); }}>
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <label className="row"><input type="checkbox" checked={stored} onChange={(e) => setStored(e.target.checked)} /> I have stored the secret somewhere safe</label>
      <button type="button" className="btn btn-primary btn-sm" disabled={!stored} onClick={onStored}>Continue</button>
    </div>
  );
}

/** The result of a test delivery, in words. */
export function TestResult({ delivery, endpoint }: { delivery: Delivery; endpoint?: Endpoint }) {
  const attempt = delivery.attempts?.[delivery.attempts.length - 1];
  const ok = delivery.status === "acknowledged";
  return (
    <div className="banner" data-tone={ok ? undefined : "strong"} role="status">
      <span>
        <strong>{ok ? "Test event acknowledged." : "Test event not acknowledged."}</strong>{" "}
        {attempt ? attemptWords(attempt) : "Waiting for the first attempt."}
        {endpoint && <> The endpoint is now <StatusBadge status={endpointWords(endpoint.status).key} label={endpointWords(endpoint.status).label} />.</>}
        {!ok && " Fix your server and send another test event."}
      </span>
    </div>
  );
}

/**
 * Add endpoint, in four steps: where (URL and description, checked as you
 * type), what (the events), confirm, then store the secret and test: the
 * signing secret is shown once and a signed test event verifies the endpoint.
 * It is Active only once a test delivery is acknowledged with a 2xx; until then
 * it "Needs verification". Before "Add endpoint", a finished step can be
 * opened again from the step list; after it, nothing goes back.
 */
export function AddEndpoint({ merchant, simulated, onClose }: { merchant: string; simulated: boolean; onClose: () => void }) {
  const types = useApi((s) => webhooks.eventTypes(s), "wh-event-types");
  const [step, setStep] = useState(0);
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<string[]>([]);
  /** The last answer of the URL check, for the address it was asked about. */
  const [checked, setChecked] = useState<{ url: string; result: Check }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [created, setCreated] = useState<EndpointCreated>();
  const [secret, setSecret] = useState<string>();
  const [test, setTest] = useState<{ delivery: Delivery; endpoint: Endpoint }>();
  const [mustStore, setMustStore] = useState(false);
  /** One key per "Add endpoint" request, reused if it is retried (04-08). */
  const createKey = useRef<string>(undefined);
  const debounced = useDebounced(url.trim(), 400);

  useEffect(() => {
    if (!debounced) return;
    let live = true;
    const done = (result: Check) => { if (live) setChecked({ url: debounced, result }); };
    webhooks.checkUrl(merchant, debounced, newKey()).then(
      (r) => done(r.data.allowed && r.data.host ? { state: "allowed", host: r.data.host } : { state: "refused", reason: r.data.reason ?? "The URL is not allowed." }),
      (e: unknown) => done(asApiError(e).status === 422 ? { state: "refused", reason: "Enter the full address, starting with https://." } : { state: "error", error: asApiError(e) }),
    );
    return () => { live = false; };
  }, [debounced, merchant]);
  const check: Check = !url.trim() ? { state: "idle" } : checked && checked.url === url.trim() ? checked.result : { state: "checking" };

  const allowedNow = check.state === "allowed";
  const create = async () => {
    setBusy(true); setError(undefined);
    createKey.current ??= newKey();
    try {
      const r = await webhooks.create(merchant, { url: url.trim(), ...(description.trim() ? { description: description.trim() } : {}), enabled_events: events }, createKey.current);
      setCreated(r.data);
      setSecret(r.data.signing_secret?.secret);
      setupProgressChanged(); // ticks the Setup guide's "Add a webhook endpoint" now
    } catch (e) {
      setError(asApiError(e));
    } finally { setBusy(false); }
  };
  const sendTest = async () => {
    if (!created) return;
    setBusy(true); setError(undefined);
    try {
      const t = await webhooks.sendTest(merchant, created.endpoint.id, newKey());
      const [d, ep] = await Promise.all([webhooks.delivery(merchant, t.data.delivery_id), webhooks.endpoint(merchant, created.endpoint.id)]);
      setTest({ delivery: d.data, endpoint: ep.data });
    } catch (e) {
      setError(asApiError(e));
    } finally { setBusy(false); }
  };
  // Changing what is sent makes a new request: a new key.
  const edit = <T,>(set: (v: T) => void) => (v: T) => { createKey.current = undefined; set(v); };

  const status = test?.endpoint.status ?? created?.endpoint.status;
  const current = created ? 3 : step;
  const footer = created ? (
    <button className="btn btn-primary" onClick={onClose} disabled={!!secret}>Done</button>
  ) : (
    <div className="row" style={{ justifyContent: "space-between", width: "100%" }}>
      <button className="btn" onClick={step ? () => setStep(step - 1) : onClose}>{step ? "Back" : "Cancel"}</button>
      {step < 2 && <button className="btn btn-primary" disabled={step === 0 && !allowedNow} onClick={() => setStep(step + 1)}>Next</button>}
      {step === 2 && <button className="btn btn-primary" disabled={busy || !allowedNow} onClick={() => { void create(); }}>Add endpoint</button>}
    </div>
  );

  return (
    <Drawer title="Add a webhook endpoint" subtitle="Developers → Webhooks" onClose={() => { if (secret) setMustStore(true); else onClose(); }} footer={footer}>
      <ol className="wh-steps" aria-label="Steps">
        {STEPS.map((s, i) => {
          const text = `${i + 1}. ${s}${i === 1 && events.length ? ` · ${eventCount(events.length)}` : ""}`;
          return (
            <li key={s} aria-current={i === current ? "step" : undefined} data-done={i < current || (i === 3 && status === "active")}>
              {i < current && !created ? <button type="button" className="wh-step-back" onClick={() => setStep(i)}>{text}</button> : text}
            </li>
          );
        })}
      </ol>
      {error && (error.status === 401 || error.status >= 500 || error.status === 0
        ? <ErrorState error={error} />
        : <div className="banner" data-tone="strong" role="alert"><span><strong>{error.title}.</strong> {error.detail}</span></div>)}

      {step === 0 && (
        <div className="wh-form">
          <label className="field" data-invalid={check.state === "refused"}>
            <span className="label">Endpoint URL</span>
            <input className="input mono" value={url} onChange={(e) => edit(setUrl)(e.target.value)} placeholder="https://api.your-shop.com/zoikopay/webhooks"
              autoComplete="off" spellCheck={false} aria-describedby="wh-url-check" />
          </label>
          <div id="wh-url-check" aria-live="polite" className="wh-check">
            {check.state === "checking" && <span className="subtle">Checking…</span>}
            {check.state === "allowed" && <span><StatusBadge status="ALLOWED" label="Allowed" /> Events will go to <span className="mono">{check.host}</span>.</span>}
            {check.state === "refused" && <span className="field-error">{check.reason}</span>}
            {check.state === "error" && <span className="field-error">{check.error.title}. {check.error.detail}</span>}
          </div>
          <ul className="subtle wh-rules">{URL_RULES.map((r) => <li key={r}>{r}</li>)}</ul>
          {simulated && <p className="subtle">TEST fixtures check the form of the address only. Zoiko Pay&apos;s API also checks that every address the host resolves to is public and that its certificate is valid.</p>}
          <label className="field">
            <span className="label">Description <span className="subtle">(optional: what this endpoint is for)</span></span>
            <input className="input" value={description} maxLength={200} onChange={(e) => edit(setDescription)(e.target.value)} placeholder="Order service" />
          </label>
        </div>
      )}

      {step === 1 && (types.error ? <ErrorState error={types.error} onRetry={types.refetch} />
        : !types.data ? <p className="subtle">Loading the event catalogue…</p>
        : <EventPicker types={types.data.data} selected={events} onChange={edit(setEvents)} />)}

      {step === 2 && !created && (
        <dl className="wh-summary">
          <dt>Host</dt><dd className="mono">{check.state === "allowed" ? check.host : "…"}</dd>
          <dt>Description</dt><dd>{description.trim() || <span className="subtle">None</span>}</dd>
          <dt>Events</dt><dd>{events.length ? events.map((e) => <div key={e} className="mono">{e}</div>) : <span className="subtle">Test events only</span>}</dd>
          <dt>Next</dt><dd>A signing secret is shown once. Then send a test event: the endpoint becomes Active when your server answers it with a 2xx.</dd>
        </dl>
      )}

      {created && (
        <div className="wh-form">
          <p><StatusBadge status="SUCCEEDED" label="Endpoint added" /> <span className="mono">{created.endpoint.url_host}</span></p>
          {secret && mustStore && <div className="banner" data-tone="strong" role="alert"><span><strong>Store the secret first.</strong> It cannot be shown again once this panel closes.</span></div>}
          {secret
            ? <SecretOnce secret={secret} onStored={() => { setSecret(undefined); setMustStore(false); }} />
            : (
              <>
                <p>Status: {status && <StatusBadge status={endpointWords(status).key} label={endpointWords(status).label} />}</p>
                {status !== "active" && <p>Send a signed test event. Your server must answer it with a 2xx before Zoiko Pay sends real events.</p>}
                <button className="btn btn-sm" disabled={busy} onClick={() => { void sendTest(); }}><Send size={14} aria-hidden="true" /> Send test event</button>
                {simulated && <p className="subtle">TEST fixtures: nothing is sent. A host starting with “reject”, “busy” or “slow” simulates a refusal, a busy server or no answer; any other host acknowledges.</p>}
                {test && <TestResult delivery={test.delivery} endpoint={test.endpoint} />}
              </>
            )}
        </div>
      )}
    </Drawer>
  );
}
