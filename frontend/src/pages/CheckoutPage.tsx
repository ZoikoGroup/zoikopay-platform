import { useEffect, useState, type FormEvent } from "react";
import { Brand } from "../components/Brand";
import { formatMoney } from "../services/format";

/**
 * Hosted payment page (Stripe Checkout), TEST only. A shop's server creates a
 * checkout session with its sk_test_ key and sends the buyer to /pay/<id>.
 * This page needs no console sign-in: the unguessable session id is the
 * buyer's only credential, and it can see and pay that one session only.
 * Only public test card numbers are accepted; no real card is ever charged.
 */
interface Hosted {
  id: string; merchant_name: string; description: string; amount_minor: string; currency: string;
  status: "open" | "complete" | "expired"; payment_status: "paid" | "unpaid";
  cancel_url: string | null; redirect_url?: string | null; test_cards: string[];
}
interface Problem { title?: string; detail?: string }

const SESSION_ID = /^cs_test_[a-f0-9]{32}$/;

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method, credentials: "omit",
    headers: body ? { "Content-Type": "application/json" } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as T & Problem;
  if (!res.ok) throw new Error([json.title, json.detail].filter(Boolean).join(". ") || "Something went wrong. Try again.");
  return json;
}

/** Only http(s) addresses are followed, so a bad success_url cannot run script. */
const safeUrl = (u: string | null | undefined) => (u && /^https?:\/\//i.test(u) ? u : undefined);

export function CheckoutPage({ sessionId }: { sessionId: string }) {
  const [info, setInfo] = useState<Hosted>();
  const valid = SESSION_ID.test(sessionId);
  const [loadError, setLoadError] = useState<string | undefined>(valid ? undefined : "This payment link is not valid.");
  const [card, setCard] = useState("");
  const [expiry, setExpiry] = useState("");
  const [cvc, setCvc] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [paid, setPaid] = useState<{ payment: string; redirect?: string }>();

  useEffect(() => {
    if (!valid) return;
    call<Hosted>("GET", `/v1/checkout/hosted/${sessionId}`).then(setInfo, (e: Error) => setLoadError(e.message));
  }, [sessionId, valid]);

  useEffect(() => {
    const to = safeUrl(paid?.redirect);
    if (!to) return;
    const t = window.setTimeout(() => window.location.assign(to), 2500);
    return () => window.clearTimeout(t);
  }, [paid]);

  const pay = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    call<{ payment: string; redirect_url: string | null }>("POST", `/v1/checkout/hosted/${sessionId}/pay`, { card_number: card, expiry, cvc })
      .then((r) => setPaid({ payment: r.payment, ...(r.redirect_url ? { redirect: r.redirect_url } : {}) }), (err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };

  const amount = info ? formatMoney(info.amount_minor, info.currency) : "";
  return (
    <main style={{ minHeight: "100%", display: "grid", placeItems: "center", padding: 24, background: "var(--bg, #f6f8fa)" }}>
      <div className="card" style={{ width: "min(460px, 100%)" }}>
        <div className="card-body stack" style={{ gap: 18 }}>
          <div className="row-between"><Brand /><span className="badge">TEST MODE</span></div>
          {loadError ? (
            <div className="banner" data-tone="strong" role="alert"><span>{loadError}</span></div>
          ) : !info ? (
            <div className="skeleton" style={{ height: 120 }} role="status" aria-label="Loading payment" />
          ) : paid || info.status === "complete" ? (
            <section className="stack" style={{ gap: 10, textAlign: "center" }} aria-live="polite">
              <h1 style={{ margin: 0 }}>Payment successful ✓</h1>
              <p>{amount} paid to <strong>{info.merchant_name}</strong>.</p>
              {paid && <p className="subtle mono" style={{ fontSize: 12 }}>{paid.payment}</p>}
              {safeUrl(paid?.redirect ?? info.redirect_url) ? <p className="subtle">Taking you back to {info.merchant_name}…</p> : <p className="subtle">You can close this page.</p>}
            </section>
          ) : info.status === "expired" ? (
            <div className="banner" data-tone="strong" role="alert"><span>This payment link has expired. Ask {info.merchant_name} for a new one.</span></div>
          ) : (
            <>
              <section className="stack" style={{ gap: 4 }}>
                <span className="subtle">Pay {info.merchant_name}</span>
                <h1 style={{ margin: 0, fontSize: 32 }}>{amount}</h1>
                <span>{info.description}</span>
              </section>
              <form className="stack" style={{ gap: 12 }} onSubmit={pay} noValidate>
                <div className="field">
                  <label htmlFor="co-card">Card number</label>
                  <input id="co-card" className="input mono" inputMode="numeric" autoComplete="off" placeholder="4242 4242 4242 4242" value={card} onChange={(e) => setCard(e.target.value)} />
                </div>
                <div className="row" style={{ gap: 12 }}>
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="co-exp">Expiry</label>
                    <input id="co-exp" className="input mono" autoComplete="off" placeholder="12/34" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
                  </div>
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="co-cvc">CVC</label>
                    <input id="co-cvc" className="input mono" inputMode="numeric" autoComplete="off" placeholder="123" value={cvc} onChange={(e) => setCvc(e.target.value)} />
                  </div>
                </div>
                {error && <div className="banner" data-tone="strong" role="alert"><span>{error}</span></div>}
                <button className="btn btn-primary" disabled={busy} style={{ width: "100%", justifyContent: "center" }}>{busy ? "Paying…" : `Pay ${amount}`}</button>
                {safeUrl(info.cancel_url) && <a className="btn btn-ghost" href={safeUrl(info.cancel_url)} style={{ justifyContent: "center" }}>Cancel and go back</a>}
              </form>
              <details className="subtle" style={{ fontSize: 12 }}>
                <summary>Test cards (no real card is charged)</summary>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{info.test_cards.map((c) => <li key={c} className="mono">{c}</li>)}</ul>
                <p style={{ margin: "6px 0 0" }}>Use any future expiry (e.g. 12/34) and any 3-digit CVC.</p>
              </details>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
