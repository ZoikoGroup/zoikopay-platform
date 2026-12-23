import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Brand } from '../components/Brand';
import { formatMoney } from '../services/format';

/**
 * Zoiko Pay Hosted Sandbox Checkout (`/pay/cs_sbx_...`).
 *
 * Security & Compliance:
 * - No console sign-in required; the unguessable cs_sbx_ session ID scopes access to one session only.
 * - Capability-driven: renders only payment methods permitted by merchant KYC, terminal policy,
 *   currency rules, and healthy acquiring connectors.
 * - Never renders raw card number or CVV inputs inside the checkout DOM; card/UPI/bank instruments
 *   are tokenized via the isolated Hosted Fields frame (`tks_` session) which emits only `pmt_`/`pm_` refs.
 */

/**
 * The Apple Pay token as the vault accepts it: Apple's signed paymentData unchanged, plus only the paymentMethod
 * fields and transaction id the vault checks. Other fields Safari may add are dropped (the Go vault refuses
 * unknown fields).
 */
function applePayTokenForVault(token: unknown) {
  const t = (token ?? {}) as { paymentData?: unknown; paymentMethod?: { displayName?: unknown; network?: unknown; type?: unknown }; transactionIdentifier?: unknown };
  const pm = t.paymentMethod ?? {};
  return {
    paymentData: t.paymentData,
    paymentMethod: { displayName: pm.displayName, network: pm.network, type: pm.type },
    transactionIdentifier: t.transactionIdentifier,
  };
}

export type SandboxMethod = 'MOCK_CARD' | 'MOCK_UPI' | 'MOCK_NETBANKING' | 'MOCK_WALLET' | 'MOCK_SUBSCRIPTION';
export type CanonicalMethod = 'card' | 'apple_pay' | 'apple_pay_simulator' | 'google_pay' | 'upi' | 'bank_transfer' | 'wallet' | 'subscription';

/** Synthetic cards in the wallet SIMULATOR sheets (no card numbers; fixed sandbox data). */
const SIMULATED_WALLET_CARDS: Array<{ id: 'visa_4242' | 'mastercard_4444' | 'amex_0005'; label: string }> = [
  { id: 'visa_4242', label: 'Visa ••••4242' },
  { id: 'mastercard_4444', label: 'Mastercard ••••4444' },
  { id: 'amex_0005', label: 'American Express ••••0005' },
];
export type SandboxScenario = 'SUCCEEDED' | 'FAILED' | 'PENDING' | 'CANCELED' | 'TIMED_OUT' | 'INSUFFICIENT_FUNDS' | 'EXPIRED_CARD';
/** Outcome selector value; THREE_DS asks for a simulated 3-D Secure challenge before a successful authorization. */
type OutcomeChoice = SandboxScenario | 'THREE_DS';

const BILLING_COUNTRIES: Array<[string, string]> = [['GB', 'United Kingdom'], ['US', 'United States'], ['IN', 'India'], ['DE', 'Germany'], ['FR', 'France'], ['IE', 'Ireland'], ['AU', 'Australia'], ['CA', 'Canada'], ['SG', 'Singapore']];

export interface CapabilityItem {
  id: SandboxMethod;
  canonicalMethod: CanonicalMethod;
  label: string;
  enabled: boolean;
  reasonIfDisabled?: string;
  requiresHostedFields?: boolean;
  requiresWalletEnvelope?: boolean;
  sandboxOnly: true;
}

export interface SavedMethodView {
  id: string;
  methodType: CanonicalMethod;
  summary: { brand?: string; last4?: string; maskedHandle?: string; bankRail?: string; expMonth?: number; expYear?: number };
  status: 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED';
}

export interface HostedSessionView {
  id: string;
  tenantId?: string;
  merchantName: string;
  brandColor: string;
  orderId: string;
  subtotalMinor: number;
  taxMinor: number;
  totalAmountMinor: number;
  currency: string;
  productDescription: string;
  customerReference?: string;
  customerEmail?: string;
  customerPhone?: string;
  allowedPaymentMethods: SandboxMethod[];
  availableMethods?: CapabilityItem[];
  status: 'OPEN' | 'PROCESSING' | 'COMPLETE' | 'PENDING' | 'FAILED' | 'CANCELED' | 'EXPIRED';
  paymentStatus: 'UNPAID' | 'PAID' | 'PENDING' | 'FAILED' | 'CANCELED' | 'REFUNDED';
  paymentId?: string;
  failureReason?: string;
  retryCount: number;
  maxRetries: number;
  expiresAt: string;
  cancelReturnUrl: string;
  redirectUrl: string | null;
  livemode: false;
  /** False only when a TEST processor executed the payment (Apple Pay through the Go engine). */
  simulated: boolean;
  /** Recurring authorization requested by the merchant (TEST); accepted in the hosted card fields. */
  mandateTerms?: { description: string; interval: 'month' | 'year'; maxAmountMinor: number; consentText: string };
  mandateId?: string;
  /** Pending simulated 3-D Secure challenge (sandbox stand-in for the card issuer). */
  threeDsChallenge?: { id: string; expiresAt: string; instrumentLabel: string | null; simulated: true };
  billingAddressCollection?: 'auto' | 'required';
  captureMethod?: 'automatic' | 'manual';
  walletCapabilities?: {
    applePay?: {
      available: boolean;
      unavailableReason?: string;
      paymentRequest?: ApplePayPaymentRequestView;
    };
  };
}

/** Server-priced Apple Pay payment request (Apple Pay JS ApplePayPaymentRequest). */
export interface ApplePayPaymentRequestView {
  countryCode: string;
  currencyCode: string;
  supportedNetworks: string[];
  merchantCapabilities: string[];
  total: { label: string; amount: string; type: 'final' };
}

/** The parts of Safari's built-in ApplePaySession (Apple Pay JS) this page uses; not in TypeScript's DOM types. */
interface ApplePaySessionLike {
  onvalidatemerchant: ((event: { validationURL: string }) => void) | null;
  onpaymentauthorized: ((event: { payment: { token: unknown } }) => void) | null;
  oncancel: (() => void) | null;
  begin(): void;
  abort(): void;
  completeMerchantValidation(merchantSession: unknown): void;
  completePayment(status: number): void;
}
interface ApplePaySessionConstructor {
  new (version: number, request: ApplePayPaymentRequestView): ApplePaySessionLike;
  canMakePayments(): boolean;
  readonly STATUS_SUCCESS: number;
  readonly STATUS_FAILURE: number;
}

function applePaySessionApi(): ApplePaySessionConstructor | undefined {
  const api = (window as unknown as { ApplePaySession?: ApplePaySessionConstructor }).ApplePaySession;
  try {
    return api && api.canMakePayments() ? api : undefined;
  } catch {
    // canMakePayments throws outside a secure (HTTPS) context.
    return undefined;
  }
}

const SESSION_ID = /^cs_sbx_[a-f0-9]{32}$/;

const METHOD_LABELS: Record<SandboxMethod, { title: string; hint: string; canonical: CanonicalMethod }> = {
  MOCK_CARD: { title: 'Card (Sandbox Test Token)', hint: 'Isolated Hosted Fields or sandbox test token — never enter real cards', canonical: 'card' },
  MOCK_UPI: { title: 'UPI / Instant Pay (Sandbox)', hint: 'India INR UPI VPA or intent flow', canonical: 'upi' },
  MOCK_NETBANKING: { title: 'Bank Transfer (Sandbox Bank)', hint: 'FPS / SEPA / ACH / IMPS acquiring rail simulation', canonical: 'bank_transfer' },
  MOCK_WALLET: { title: 'Digital Wallet (Sandbox)', hint: 'Simulated wallet payment: not a real Apple Pay or Google Pay transaction', canonical: 'wallet' },
  MOCK_SUBSCRIPTION: { title: 'Recurring Mandate (Sandbox)', hint: 'Simulated recurring billing consent', canonical: 'subscription' },
};

const safeHttpUrl = (raw: string | null | undefined): string | undefined =>
  raw && /^https?:\/\//i.test(raw) ? raw : undefined;

async function checkoutRequest<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'omit',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: T; title?: string; detail?: string };
  if (!res.ok) {
    throw new Error([json.title, json.detail].filter(Boolean).join('. ') || 'Payment request could not be completed.');
  }
  return json.data as T;
}

export function HostedCheckout({ sessionId }: { sessionId: string }) {
  const valid = SESSION_ID.test(sessionId);
  const [session, setSession] = useState<HostedSessionView>();
  const [loadError, setLoadError] = useState<string | undefined>(valid ? undefined : 'This checkout link is invalid.');
  const [method, setMethod] = useState<SandboxMethod>('MOCK_CARD');
  const [canonicalMethod, setCanonicalMethod] = useState<CanonicalMethod>('card');
  const [scenario, setScenario] = useState<OutcomeChoice>('SUCCEEDED');
  const [billing, setBilling] = useState({ country: '', line1: '', city: '', state: '', postalCode: '' });
  const [editingPm, setEditingPm] = useState<{ id: string; month: string; year: string }>();
  const [walletCard, setWalletCard] = useState<string>();
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const [savedMethods, setSavedMethods] = useState<SavedMethodView[]>([]);
  const [activeTokenRef, setActiveTokenRef] = useState<string>();
  const [activeTokenLabel, setActiveTokenLabel] = useState<string>();
  const [hostedFrame, setHostedFrame] = useState<{
    tokenSessionId: string;
    csrfNonce: string;
    vaultIntakeUrl: string;
    frameSrc: string;
  }>();

  useEffect(() => {
    if (!valid) return;
    checkoutRequest<HostedSessionView>('GET', `/api/v1/checkout/hosted/${sessionId}`)
      .then(data => {
        setSession(data);
        const firstEnabled = data.availableMethods?.find(m => m.enabled);
        if (firstEnabled) {
          setMethod(firstEnabled.id);
          setCanonicalMethod(firstEnabled.canonicalMethod);
        } else {
          const fallback = data.allowedPaymentMethods[0] ?? 'MOCK_CARD';
          setMethod(fallback);
          setCanonicalMethod(METHOD_LABELS[fallback].canonical);
        }
        if (data.customerEmail) setEmail(data.customerEmail);
        if (data.customerPhone) setPhone(data.customerPhone);
        if (data.customerReference) {
          void checkoutRequest<SavedMethodView[]>('GET', `/api/v1/checkout/hosted/${sessionId}/saved-methods`)
            .then(list => setSavedMethods(list.filter(m => m.status === 'ACTIVE')))
            .catch(() => undefined);
        }
      })
      .catch((err: Error) => setLoadError(err.message));
  }, [sessionId, valid]);

  useEffect(() => {
    const target = safeHttpUrl(session?.redirectUrl);
    if (!target) return;
    const timer = window.setTimeout(() => window.location.assign(target), 2500);
    return () => window.clearTimeout(timer);
  }, [session?.redirectUrl]);

  // Listen strictly for tokenized postMessage replies from our own origin & expected sessionNonce.
  useEffect(() => {
    function onMsg(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      const d = event.data as {
        type?: string;
        sessionNonce?: string;
        tokenRef?: string;
        summary?: { brand?: string; last4?: string; maskedHandle?: string; methodType?: string };
      } | null;
      if (!d || d.type !== 'ZOIKO_HOSTED_TOKENIZED' || !hostedFrame || d.sessionNonce !== hostedFrame.csrfNonce || !d.tokenRef) {
        return;
      }
      setActiveTokenRef(d.tokenRef);
      const label = d.summary?.last4
        ? `${d.summary.brand ?? d.summary.methodType} ••••${d.summary.last4}`
        : d.summary?.maskedHandle ?? d.tokenRef;
      setActiveTokenLabel(label);
    }
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [hostedFrame]);

  const displayedCapabilities: CapabilityItem[] = useMemo(() => {
    if (!session) return [];
    if (session.availableMethods && session.availableMethods.length > 0) {
      return session.availableMethods;
    }
    return session.allowedPaymentMethods.map(m => ({
      id: m,
      canonicalMethod: METHOD_LABELS[m].canonical,
      label: METHOD_LABELS[m].title,
      enabled: true,
      sandboxOnly: true as const,
    }));
  }, [session]);

  const enabledCapabilities = displayedCapabilities.filter(c => c.enabled);
  const applePayApi = useMemo(() => applePaySessionApi(), []);
  const applePayView = session?.walletCapabilities?.applePay;
  const isApplePay = canonicalMethod === 'apple_pay';
  const applePayBlockedReason = !isApplePay
    ? undefined
    : !applePayView?.available || !applePayView.paymentRequest
      ? applePayView?.unavailableReason ?? 'Apple Pay is not available for this checkout.'
      : !applePayApi
        ? 'Apple Pay needs Safari on a supported Apple device with Apple Pay set up.'
        : undefined;
  const disabledCapabilities = displayedCapabilities.filter(c => !c.enabled && session?.allowedPaymentMethods.includes(c.id));

  async function openHostedFields(frameMethod: 'card' | 'upi' | 'bank_transfer') {
    if (!session) return;
    setError(undefined);
    try {
      const ts = await checkoutRequest<{
        tokenSessionId: string;
        csrfNonce: string;
        allowedOrigin: string;
        vaultIntakeUrl: string;
      }>('POST', `/api/v1/checkout/hosted/${session.id}/token-session`, {
        frameOrigin: window.location.origin,
      });
      const qs = new URLSearchParams({
        tenant: session.tenantId ?? '',
        method: frameMethod,
        origin: window.location.origin,
        vaultUrl: ts.vaultIntakeUrl,
        saveAllowed: session.customerReference ? 'true' : 'false',
        ...(session.mandateTerms ? { terms: session.mandateTerms.consentText } : {}),
      });
      const frameSrc = `/embed/hosted-fields/${encodeURIComponent(ts.tokenSessionId)}?${qs.toString()}#nonce=${encodeURIComponent(ts.csrfNonce)}`;
      setHostedFrame({
        tokenSessionId: ts.tokenSessionId,
        csrfNonce: ts.csrfNonce,
        vaultIntakeUrl: ts.vaultIntakeUrl,
        frameSrc,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open isolated Hosted Fields.');
    }
  }

  async function revokeSaved(pmId: string) {
    if (!session) return;
    await checkoutRequest('POST', `/api/v1/checkout/hosted/${session.id}/saved-methods/${pmId}/revoke`, {});
    setSavedMethods(prev => prev.filter(m => m.id !== pmId));
    if (activeTokenRef === pmId) {
      setActiveTokenRef(undefined);
      setActiveTokenLabel(undefined);
    }
  }

  async function saveExpiry() {
    if (!session || !editingPm) return;
    setError(undefined);
    try {
      const updated = await checkoutRequest<SavedMethodView>('POST', `/api/v1/checkout/hosted/${session.id}/saved-methods/${editingPm.id}/update`, {
        exp_month: Number(editingPm.month),
        exp_year: Number(editingPm.year.length === 2 ? `20${editingPm.year}` : editingPm.year),
      });
      setSavedMethods(prev => prev.map(m => (m.id === updated.id ? updated : m)));
      setEditingPm(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the saved card.');
    }
  }

  async function completeThreeDs(result: 'authenticated' | 'failed' | 'abandoned') {
    const challenge = session?.threeDsChallenge;
    if (!session || !challenge) return;
    setBusy(true);
    setError(undefined);
    try {
      const out = await checkoutRequest<{ session: HostedSessionView }>('POST', `/api/v1/checkout/hosted/${session.id}/3ds/${challenge.id}`, { result });
      setSession(out.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : '3-D Secure could not be completed.');
      const fresh = await checkoutRequest<HostedSessionView>('GET', `/api/v1/checkout/hosted/${session.id}`).catch(() => undefined);
      if (fresh) setSession(fresh);
    } finally {
      setBusy(false);
    }
  }

  const billingEntered = Boolean(billing.country || billing.line1 || billing.city || billing.postalCode);
  const walletSimulator = canonicalMethod === 'google_pay' ? 'Google Pay' : canonicalMethod === 'apple_pay_simulator' ? 'Apple Pay' : undefined;

  async function handlePay(e: FormEvent) {
    e.preventDefault();
    // Apple Pay starts only from the Apple Pay button (the sheet authorizes the payment).
    if (!session || canonicalMethod === 'apple_pay') return;
    if ((session.billingAddressCollection === 'required' || billingEntered) && !billing.country) {
      setError('Choose your billing country.');
      return;
    }
    if (walletSimulator && !walletCard) {
      setError(`Choose a card in the ${walletSimulator} simulator.`);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const out = await checkoutRequest<{ session: HostedSessionView }>('POST', `/api/v1/checkout/hosted/${session.id}/pay`, {
        method: session.availableMethods ? canonicalMethod : method,
        scenario: scenario === 'THREE_DS' ? 'SUCCEEDED' : scenario,
        ...(scenario === 'THREE_DS' && canonicalMethod === 'card' ? { authentication: 'challenge' } : {}),
        ...(billing.country ? {
          billingAddress: Object.fromEntries(Object.entries(billing).filter(([, v]) => v.trim() !== '').map(([k, v]) => [k, v.trim()])),
        } : {}),
        ...(walletSimulator ? { walletSimulation: { card: walletCard } } : activeTokenRef ? { instrumentToken: activeTokenRef } : {}),
        ...(email.trim() ? { customerEmail: email.trim() } : {}),
        ...(phone.trim() ? { customerPhone: phone.trim() } : {}),
      });
      setSession(out.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment attempt failed.');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Apple Pay JS flow. `begin()` must run synchronously inside the click handler. The server validates the merchant,
   * the vault verifies the token's Apple signature, and the payment processor decides the outcome; the sheet
   * reports success only for a confirmed authorization.
   */
  function startApplePay() {
    const api = applePaySessionApi();
    const request = session?.walletCapabilities?.applePay?.paymentRequest;
    if (!session || !api || !request) return;
    const current = session;
    setError(undefined);
    setBusy(true);
    const apSession = new api(3, request);
    const fail = (message: string) => {
      setError(message);
      setBusy(false);
    };
    apSession.onvalidatemerchant = event => {
      checkoutRequest<{ merchantSession: unknown }>('POST', `/api/v1/checkout/hosted/${current.id}/apple-pay/merchant-session`, {
        validationURL: event.validationURL,
      })
        .then(out => apSession.completeMerchantValidation(out.merchantSession))
        .catch((err: Error) => {
          apSession.abort();
          fail(err.message || 'Apple Pay could not be started.');
        });
    };
    apSession.onpaymentauthorized = event => {
      void (async () => {
        try {
          const ts = await checkoutRequest<{ tokenSessionId: string; csrfNonce: string; vaultIntakeUrl: string }>(
            'POST', `/api/v1/checkout/hosted/${current.id}/token-session`, { frameOrigin: window.location.origin });
          const vaultRes = await fetch(ts.vaultIntakeUrl, {
            method: 'POST',
            credentials: 'omit',
            headers: {
              'Content-Type': 'application/json',
              'X-Zoiko-Token-Nonce': ts.csrfNonce,
              'X-Zoiko-Tenant-Id': current.tenantId ?? '',
            },
            body: JSON.stringify({ token_session_id: ts.tokenSessionId, tenant_id: current.tenantId, method_type: 'apple_pay', apple_pay: applePayTokenForVault(event.payment.token) }),
          });
          const vaultJson = (await vaultRes.json().catch(() => ({}))) as { token_ref?: string; title?: string; detail?: string };
          if (!vaultRes.ok || !vaultJson.token_ref) {
            throw new Error([vaultJson.title, vaultJson.detail].filter(Boolean).join('. ') || 'Apple Pay token was rejected.');
          }
          const res = await fetch(`/api/v1/checkout/hosted/${current.id}/pay`, {
            method: 'POST',
            credentials: 'omit',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `ap-${crypto.randomUUID()}` },
            body: JSON.stringify({
              method: 'apple_pay',
              instrumentToken: vaultJson.token_ref,
              ...(email.trim() ? { customerEmail: email.trim() } : {}),
              ...(phone.trim() ? { customerPhone: phone.trim() } : {}),
            }),
          });
          const payJson = (await res.json().catch(() => ({}))) as {
            data?: { session: HostedSessionView; payment: { status: string } };
            title?: string;
            detail?: string;
          };
          if (!res.ok || !payJson.data) {
            throw new Error([payJson.title, payJson.detail].filter(Boolean).join('. ') || 'Apple Pay payment failed.');
          }
          const confirmed = ['SUCCEEDED', 'AUTHORIZED'].includes(payJson.data.payment.status);
          apSession.completePayment(confirmed ? api.STATUS_SUCCESS : api.STATUS_FAILURE);
          setSession(payJson.data.session);
          setBusy(false);
        } catch (err) {
          apSession.completePayment(api.STATUS_FAILURE);
          fail(err instanceof Error ? err.message : 'Apple Pay payment failed.');
        }
      })();
    };
    apSession.oncancel = () => setBusy(false);
    apSession.begin();
  }

  async function handleCancel() {
    if (!session) return;
    setBusy(true);
    setError(undefined);
    try {
      const out = await checkoutRequest<HostedSessionView>('POST', `/api/v1/checkout/hosted/${session.id}/cancel`, {});
      setSession(out);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel session.');
    } finally {
      setBusy(false);
    }
  }

  const subtotalText = session ? formatMoney(String(session.subtotalMinor), session.currency) : '';
  const taxText = session ? formatMoney(String(session.taxMinor), session.currency) : '';
  const totalText = session ? formatMoney(String(session.totalAmountMinor), session.currency) : '';

  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20, background: 'var(--bg, #f4f6f8)' }}>
      <div className="card" style={{ width: 'min(540px, 100%)', borderTop: `4px solid ${session?.brandColor ?? '#0f766e'}` }}>
        <div className="card-body stack" style={{ gap: 18 }}>
          <div className="row-between">
            <Brand />
            <span className="badge" data-testid="sandbox-mode-badge">SANDBOX · SIMULATED</span>
          </div>

          {loadError ? (
            <div className="banner" data-tone="strong" role="alert"><span>{loadError}</span></div>
          ) : !session ? (
            <div className="skeleton" style={{ height: 140 }} role="status" aria-label="Loading hosted checkout" />
          ) : (
            <>
              <section aria-label="Order summary" className="stack" style={{ gap: 6, paddingBottom: 12, borderBottom: '1px solid var(--border, #e2e8f0)' }}>
                <span className="subtle">Pay {session.merchantName} · Order {session.orderId}</span>
                <h1 style={{ margin: 0, fontSize: 30 }}>{totalText}</h1>
                <p style={{ margin: 0 }}>{session.productDescription}</p>
                <div className="row-between subtle" style={{ fontSize: 13 }}>
                  <span>Subtotal</span><span>{subtotalText}</span>
                </div>
                <div className="row-between subtle" style={{ fontSize: 13 }}>
                  <span>Taxes &amp; fees</span><span>{taxText}</span>
                </div>
                <div className="row-between" style={{ fontWeight: 600 }}>
                  <span>Total</span><span>{totalText}</span>
                </div>
              </section>

              {session.status === 'COMPLETE' ? (
                <section aria-live="polite" data-testid="checkout-succeeded" className="stack" style={{ gap: 10 }}>
                  <h2 style={{ margin: 0 }}>{session.paymentStatus === 'PENDING' && session.captureMethod === 'manual' ? 'Payment authorized (Sandbox) ✓' : 'Payment confirmed (Sandbox) ✓'}</h2>
                  <p>Payment <span className="mono">{session.paymentId}</span> for {totalText} {session.paymentStatus === 'PENDING' && session.captureMethod === 'manual'
                    ? `was authorized in sandbox simulation; ${session.merchantName} captures it later.`
                    : session.simulated ? 'succeeded in sandbox simulation.' : 'was confirmed by the TEST payment processor.'}</p>
                  {safeHttpUrl(session.redirectUrl) && (
                    <a className="btn btn-primary" href={safeHttpUrl(session.redirectUrl)}>Return to {session.merchantName}</a>
                  )}
                </section>
              ) : session.status === 'PENDING' ? (
                <section aria-live="polite" data-testid="checkout-pending" className="stack" style={{ gap: 10 }}>
                  <h2 style={{ margin: 0 }}>Payment pending confirmation</h2>
                  <p>Transaction <span className="mono">{session.paymentId}</span> is awaiting asynchronous bank confirmation in sandbox mode.</p>
                  {safeHttpUrl(session.redirectUrl) ? (
                    <a className="btn btn-primary" href={safeHttpUrl(session.redirectUrl)}>Continue to {session.merchantName}</a>
                  ) : (
                    <a className="btn" href={safeHttpUrl(session.cancelReturnUrl)}>Return to {session.merchantName}</a>
                  )}
                </section>
              ) : session.status === 'EXPIRED' ? (
                <section aria-live="polite" data-testid="checkout-expired" className="stack" style={{ gap: 10 }}>
                  <div className="banner" data-tone="strong" role="alert">
                    <span>This checkout session has expired. Return to {session.merchantName} to start a new payment.</span>
                  </div>
                  {safeHttpUrl(session.cancelReturnUrl) && (
                    <a className="btn" href={safeHttpUrl(session.cancelReturnUrl)}>Return to {session.merchantName}</a>
                  )}
                </section>
              ) : session.status === 'CANCELED' ? (
                <section aria-live="polite" data-testid="checkout-canceled" className="stack" style={{ gap: 10 }}>
                  <h2 style={{ margin: 0 }}>Payment canceled</h2>
                  <p>No charge was recorded for order {session.orderId}.</p>
                  {safeHttpUrl(session.cancelReturnUrl) && (
                    <a className="btn" href={safeHttpUrl(session.cancelReturnUrl)}>Back to {session.merchantName}</a>
                  )}
                </section>
              ) : (
                <form className="stack" style={{ gap: 14 }} onSubmit={e => void handlePay(e)} noValidate>
                  {session.status === 'FAILED' && (
                    <div className="banner" data-tone="strong" role="alert" data-testid="checkout-failed">
                      <span>{session.failureReason ?? 'Previous sandbox attempt failed.'} You can retry ({session.retryCount}/{session.maxRetries} retries used).</span>
                    </div>
                  )}

                  <div className="field">
                    <label htmlFor="hc-email">Contact email</label>
                    <input id="hc-email" type="email" className="input" placeholder="buyer@example.test" value={email} onChange={e => setEmail(e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor="hc-phone">Contact phone (optional)</label>
                    <input id="hc-phone" type="tel" className="input" placeholder="+447700900000" value={phone} onChange={e => setPhone(e.target.value)} />
                  </div>

                  {savedMethods.length > 0 && (
                    <section aria-label="Saved payment methods" className="stack" style={{ gap: 6 }}>
                      <strong style={{ fontSize: 13 }}>Saved Payment Methods (Tokenized)</strong>
                      {savedMethods.map(pm => (
                        <div key={pm.id} className="row-between" style={{ padding: '6px 10px', border: '1px solid var(--border, #e2e8f0)', borderRadius: 6 }}>
                          <label className="row" style={{ gap: 8 }}>
                            <input
                              type="radio"
                              name="savedMethod"
                              checked={activeTokenRef === pm.id}
                              onChange={() => {
                                setActiveTokenRef(pm.id);
                                setActiveTokenLabel(`${pm.summary.brand ?? pm.methodType} ••••${pm.summary.last4 ?? ''}`);
                                setCanonicalMethod(pm.methodType);
                              }}
                            />
                            <span>{pm.summary.brand ?? pm.methodType} ••••{pm.summary.last4 ?? ''}{pm.summary.expMonth ? ` · exp ${String(pm.summary.expMonth).padStart(2, '0')}/${pm.summary.expYear}` : ''}</span>
                          </label>
                          <span className="row" style={{ gap: 4 }}>
                            {pm.methodType === 'card' && (
                              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditingPm({ id: pm.id, month: String(pm.summary.expMonth ?? ''), year: String(pm.summary.expYear ?? '') })}>Update</button>
                            )}
                            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void revokeSaved(pm.id)}>Revoke</button>
                          </span>
                        </div>
                      ))}
                      {editingPm && (
                        <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }} data-testid="saved-card-update">
                          <label className="field" style={{ flex: 1 }}>New exp month
                            <input className="input mono" inputMode="numeric" value={editingPm.month} onChange={e => setEditingPm({ ...editingPm, month: e.target.value })} />
                          </label>
                          <label className="field" style={{ flex: 1 }}>New exp year
                            <input className="input mono" inputMode="numeric" value={editingPm.year} onChange={e => setEditingPm({ ...editingPm, year: e.target.value })} />
                          </label>
                          <button type="button" className="btn btn-sm" onClick={() => void saveExpiry()}>Save expiry</button>
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditingPm(undefined)}>Cancel</button>
                        </div>
                      )}
                    </section>
                  )}

                  <fieldset className="stack" style={{ gap: 8, border: 'none', padding: 0, margin: 0 }} aria-label="Billing address">
                    <legend style={{ fontWeight: 600, marginBottom: 4 }}>Billing address{session.billingAddressCollection === 'required' ? '' : ' (optional)'}</legend>
                    <div className="field">
                      <label htmlFor="hc-country">Country</label>
                      <select id="hc-country" className="select" value={billing.country} onChange={e => setBilling({ ...billing, country: e.target.value })}>
                        <option value="">Select country</option>
                        {BILLING_COUNTRIES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="hc-line1">Address</label>
                      <input id="hc-line1" className="input" autoComplete="address-line1" value={billing.line1} onChange={e => setBilling({ ...billing, line1: e.target.value })} />
                    </div>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <div className="field" style={{ flex: '1 1 140px' }}>
                        <label htmlFor="hc-city">City</label>
                        <input id="hc-city" className="input" autoComplete="address-level2" value={billing.city} onChange={e => setBilling({ ...billing, city: e.target.value })} />
                      </div>
                      <div className="field" style={{ flex: '1 1 100px' }}>
                        <label htmlFor="hc-state">State / region</label>
                        <input id="hc-state" className="input" autoComplete="address-level1" value={billing.state} onChange={e => setBilling({ ...billing, state: e.target.value })} />
                      </div>
                      <div className="field" style={{ flex: '1 1 100px' }}>
                        <label htmlFor="hc-postal">Postal code</label>
                        <input id="hc-postal" className="input" autoComplete="postal-code" value={billing.postalCode} onChange={e => setBilling({ ...billing, postalCode: e.target.value })} />
                      </div>
                    </div>
                  </fieldset>

                  <fieldset className="stack" style={{ gap: 8, border: 'none', padding: 0, margin: 0 }}>
                    <legend style={{ fontWeight: 600, marginBottom: 4 }}>Eligible Payment Methods (Capability-Driven)</legend>
                    {enabledCapabilities.map(cap => (
                      <label key={`${cap.id}-${cap.canonicalMethod}`} className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
                        <input
                          type="radio"
                          name="method"
                          value={cap.canonicalMethod}
                          checked={canonicalMethod === cap.canonicalMethod}
                          onChange={() => {
                            setMethod(cap.id);
                            setCanonicalMethod(cap.canonicalMethod);
                          }}
                        />
                        <span>
                          <strong>{cap.label}</strong>
                          <small className="subtle" style={{ display: 'block' }}>{cap.canonicalMethod === 'apple_pay'
                            ? 'Genuine Apple Pay through the TEST payment processor (Safari with Apple Pay set up); not simulated'
                            : cap.canonicalMethod === 'apple_pay_simulator'
                              ? 'Sandbox simulator: no Apple Pay sheet, device or token; outcome simulated'
                              : cap.canonicalMethod === 'google_pay'
                                ? 'Sandbox simulator: no Google Pay sheet or wallet token; outcome simulated'
                                : METHOD_LABELS[cap.id].hint}</small>
                        </span>
                      </label>
                    ))}
                  </fieldset>

                  {disabledCapabilities.length > 0 && (
                    <div className="subtle" data-testid="ineligible-methods" style={{ fontSize: 12 }}>
                      Unavailable here: {disabledCapabilities.map(d => `${d.canonicalMethod} (${d.reasonIfDisabled})`).join('; ')}
                    </div>
                  )}

                  {(['card', 'upi', 'bank_transfer'] as CanonicalMethod[]).includes(canonicalMethod) && (
                    <div className="stack" style={{ gap: 8 }}>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void openHostedFields(canonicalMethod as 'card' | 'upi' | 'bank_transfer')}
                      >
                        {hostedFrame ? 'Refresh Isolated Hosted Fields' : 'Open Isolated Hosted Fields (PCI Tokenization)'}
                      </button>
                      {activeTokenRef && (
                        <div className="banner" role="status" data-testid="tokenized-instrument-badge">
                          <span>Tokenized ref: <code className="mono">{activeTokenRef}</code> ({activeTokenLabel})</span>
                        </div>
                      )}
                      {hostedFrame && (
                        <iframe
                          title="Zoiko Pay Hosted Payment Fields"
                          src={hostedFrame.frameSrc}
                          sandbox="allow-scripts allow-same-origin allow-forms"
                          style={{ width: '100%', minHeight: 280, border: '1px solid var(--border, #cbd5e1)', borderRadius: 8 }}
                        />
                      )}
                    </div>
                  )}

                  {walletSimulator && (
                    <section aria-label={`${walletSimulator} simulator`} data-testid="wallet-simulator" className="stack" style={{ gap: 6, padding: 12, border: '1px dashed var(--border, #cbd5e1)', borderRadius: 8 }}>
                      <strong>{walletSimulator} SIMULATOR (sandbox)</strong>
                      <span className="subtle" style={{ fontSize: 12 }}>
                        This is not {walletSimulator}. No {walletSimulator} sheet, device or payment token is used, and the outcome is simulated. Choose a synthetic card:
                      </span>
                      {SIMULATED_WALLET_CARDS.map(c => (
                        <label key={c.id} className="row" style={{ gap: 8 }}>
                          <input type="radio" name="walletCard" value={c.id} checked={walletCard === c.id} onChange={() => setWalletCard(c.id)} />
                          <span>{c.label}</span>
                        </label>
                      ))}
                    </section>
                  )}

                  {!isApplePay && <div className="field">
                    <label htmlFor="hc-scenario">Sandbox outcome simulation</label>
                    <select id="hc-scenario" className="select" value={scenario} onChange={e => setScenario(e.target.value as OutcomeChoice)}>
                      <option value="SUCCEEDED">Succeed immediately (MOCK_SUCCESS)</option>
                      <option value="PENDING">Pending async bank confirmation (MOCK_PENDING)</option>
                      <option value="FAILED">Decline / fail (MOCK_FAILED)</option>
                      <option value="INSUFFICIENT_FUNDS">Decline: insufficient funds (MOCK_INSUFFICIENT_FUNDS)</option>
                      <option value="EXPIRED_CARD">Decline: expired card (MOCK_EXPIRED_CARD)</option>
                      {canonicalMethod === 'card' && <option value="THREE_DS">3-D Secure challenge, then succeed (MOCK_3DS)</option>}
                      <option value="TIMED_OUT">Processor timeout (MOCK_TIMEOUT)</option>
                    </select>
                    {canonicalMethod === 'card' && (
                      <small className="subtle" style={{ fontSize: 12 }}>
                        Test cards: 4000 0000 0000 0002 declines, 4000 0000 0000 9995 insufficient funds, 4000 0000 0000 0069 expired card, 4000 0000 0000 3220 asks for 3-D Secure.
                      </small>
                    )}
                  </div>}

                  <p className="subtle" style={{ fontSize: 12, margin: 0 }}>
                    PCI DSS-aligned boundary: parent checkout accepts only opaque Vault references (`pmt_` / `pm_`) and blocks raw card data or live credentials.
                  </p>

                  {error && <div className="banner" data-tone="strong" role="alert"><span>{error}</span></div>}

                  {session.threeDsChallenge ? (
                    <section aria-label="3-D Secure authentication" data-testid="three-ds-challenge" className="stack" style={{ gap: 8, padding: 12, border: '1px solid var(--border, #cbd5e1)', borderRadius: 8 }}>
                      <strong>3-D Secure check (sandbox simulation)</strong>
                      <span className="subtle" style={{ fontSize: 13 }}>
                        Your bank would ask you to confirm this payment of {totalText}{session.threeDsChallenge.instrumentLabel ? ` with ${session.threeDsChallenge.instrumentLabel}` : ''}. This sandbox screen stands in for the bank: no real authentication takes place.
                      </span>
                      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void completeThreeDs('authenticated')} style={{ justifyContent: 'center' }}>Complete authentication</button>
                      <button type="button" className="btn" disabled={busy} onClick={() => void completeThreeDs('failed')} style={{ justifyContent: 'center' }}>Fail authentication</button>
                      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void completeThreeDs('abandoned')} style={{ justifyContent: 'center' }}>Close without authenticating</button>
                    </section>
                  ) : isApplePay ? (
                    applePayBlockedReason ? (
                      <div className="banner" role="status" data-testid="apple-pay-unavailable"><span>{applePayBlockedReason}</span></div>
                    ) : (
                      <button
                        type="button"
                        className="apple-pay-button"
                        data-testid="apple-pay-button"
                        aria-label={`Pay ${totalText} with Apple Pay`}
                        lang="en"
                        disabled={busy}
                        onClick={startApplePay}
                      />
                    )
                  ) : (
                    <button type="submit" className="btn btn-primary" disabled={busy || enabledCapabilities.length === 0} style={{ width: '100%', justifyContent: 'center' }}>
                      {busy ? 'Processing payment…' : walletSimulator ? `Pay ${totalText} with ${walletSimulator} SIMULATOR` : session.status === 'FAILED' ? `Retry Pay ${totalText}` : `Pay Now ${totalText}`}
                    </button>
                  )}
                  <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void handleCancel()} style={{ justifyContent: 'center' }}>
                    Cancel and return to {session.merchantName}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
