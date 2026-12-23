import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Card, PageHead } from '../components/Card';
import { http } from '../services/http';
import { formatMoney } from '../services/format';

interface MerchantProfile {
  merchantId: string;
  tenantId: string;
  displayName: string;
  kycStatus: 'APPROVED' | 'PENDING_KYC' | 'NOT_APPROVED';
  sandboxActive: boolean;
  liveEnabled: false;
  paymentsEnabled: false;
  allowedDomains: string[];
  allowedReturnUrls: string[];
  allowedCurrencies: string[];
  allowedPaymentMethods: string[];
}

interface ApiCredential {
  id: string;
  environment: 'SANDBOX' | 'LIVE';
  label: string;
  publishableKey: string;
  secretMasked: string;
  status: 'ACTIVE' | 'REVOKED' | 'INACTIVE_UNAPPROVED';
  createdAt: string;
  lastUsedAt?: string;
}

interface WebhookEndpoint {
  id: string;
  url: string;
  description: string;
  events: string[];
  secretMasked: string;
  status: 'ACTIVE' | 'DISABLED' | 'FAILING';
}

interface DeliveryLog {
  id: string;
  eventId: string;
  eventType: string;
  url: string;
  status: string;
  attemptCount: number;
  lastOutcome: string;
  updatedAt: string;
}

interface CheckoutSession {
  id: string;
  orderId: string;
  totalAmountMinor: number;
  currency: string;
  status: string;
  paymentStatus: string;
  checkoutUrl: string;
  createdAt: string;
}

interface PaymentTx {
  id: string;
  orderId: string;
  amountMinor: number;
  refundedAmountMinor: number;
  currency: string;
  method: string;
  status: string;
  reconciliation: { status: string; reference: string };
  createdAt: string;
}

interface TerminalConfig {
  terminalId: string;
  displayLabel: string;
  statementDescriptor: string;
  mcc: string;
  allowedCurrencies: string[];
  allowedMethods: string[];
  defaultCaptureMethod: 'AUTOMATIC' | 'MANUAL';
  preferredConnectorId: string;
  fallbackConnectorIds: string[];
  maxRetryAttempts: number;
  liveEnabled: false;
  paymentsEnabled: boolean;
  status: 'ACTIVE' | 'SUSPENDED' | 'DRAFT';
  policyVersion: string;
}

interface OverviewPayload {
  profile: MerchantProfile;
  terminal?: TerminalConfig;
  credentials: ApiCredential[];
  webhooks: WebhookEndpoint[];
  deliveries: DeliveryLog[];
  sessions: CheckoutSession[];
  payments: PaymentTx[];
  auditLogs: { id: string; action: string; resourceId: string; at: string }[];
}

export function PaymentIntegrationPage() {
  const [data, setData] = useState<OverviewPayload>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const [newKeyLabel, setNewKeyLabel] = useState('Merchant Storefront Backend');
  const [secretOnce, setSecretOnce] = useState<string>();

  const [domainsText, setDomainsText] = useState('');
  const [returnUrlsText, setReturnUrlsText] = useState('');

  const [hookUrl, setHookUrl] = useState('https://merchant.example.test/webhooks/zoikopay');
  const [hookDesc, setHookDesc] = useState('Merchant Order Webhook');
  const [webhookSecretOnce, setWebhookSecretOnce] = useState<string>();

  const [termLabel, setTermLabel] = useState('Sandbox Primary Terminal');
  const [termDesc, setTermDesc] = useState('ZOIKOPAY*SANDBOX');
  const [termMcc, setTermMcc] = useState('5999');
  const [termCapture, setTermCapture] = useState<'AUTOMATIC' | 'MANUAL'>('AUTOMATIC');
  const [termConnector, setTermConnector] = useState('mockpsp-sandbox');
  const [termFallbacks, setTermFallbacks] = useState('direct-bank-sim, domestic-rail-sim');
  const [termRetries, setTermRetries] = useState(2);
  const [termMethods, setTermMethods] = useState<string[]>(['card', 'upi', 'bank_transfer', 'wallet', 'subscription']);

  const applyOverview = useCallback((overview: OverviewPayload) => {
    setData(overview);
    setDomainsText(overview.profile.allowedDomains.join(', '));
    setReturnUrlsText(overview.profile.allowedReturnUrls.join(', '));
    if (overview.terminal) {
      setTermLabel(overview.terminal.displayLabel);
      setTermDesc(overview.terminal.statementDescriptor);
      setTermMcc(overview.terminal.mcc);
      setTermCapture(overview.terminal.defaultCaptureMethod);
      setTermConnector(overview.terminal.preferredConnectorId);
      setTermFallbacks(overview.terminal.fallbackConnectorIds.join(', '));
      setTermRetries(overview.terminal.maxRetryAttempts);
      setTermMethods(overview.terminal.allowedMethods);
    }
    setError('');
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await http.get<OverviewPayload>('/api/v1/payment-integration/overview');
      applyOverview(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load payment integration workspace.');
    }
  }, [applyOverview]);

  useEffect(() => {
    let active = true;
    http.get<OverviewPayload>('/api/v1/payment-integration/overview').then(
      res => { if (active) applyOverview(res.data); },
      err => { if (active) setError(err instanceof Error ? err.message : 'Unable to load payment integration workspace.'); },
    );
    return () => { active = false; };
  }, [applyOverview]);

  async function createKey(environment: 'SANDBOX' | 'LIVE') {
    setBusy(true);
    setError('');
    try {
      const res = await http.post<{ credential: ApiCredential; secretOnce?: string }>('/api/v1/payment-integration/keys', {
        label: newKeyLabel.trim() || 'Sandbox API Key',
        environment,
      });
      setSecretOnce(res.data.secretOnce);
      setNotice(
        res.data.secretOnce
          ? 'Sandbox key generated. Copy the secret now — it will never be displayed again.'
          : 'Live credentials remain inactive until merchant KYC/KYB and live authorization are approved.',
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Key creation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function rotateKey(id: string) {
    setBusy(true);
    setError('');
    try {
      const res = await http.post<{ secretOnce?: string }>(`/api/v1/payment-integration/keys/${id}/rotate`, {});
      setSecretOnce(res.data.secretOnce);
      setNotice('Key rotated. Previous secret stopped immediately; copy the new secret once.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Key rotation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function revokeKey(id: string) {
    setBusy(true);
    setError('');
    try {
      await http.post(`/api/v1/payment-integration/keys/${id}/revoke`, {});
      setNotice('API key revoked.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Key revocation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function saveDomains(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const allowedDomains = domainsText.split(',').map(s => s.trim()).filter(Boolean);
      const allowedReturnUrls = returnUrlsText.split(',').map(s => s.trim()).filter(Boolean);
      await http.put('/api/v1/payment-integration/domains', { allowedDomains, allowedReturnUrls });
      setNotice('Allowed website domains and return URLs updated.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update allowed domains.');
    } finally {
      setBusy(false);
    }
  }

  async function saveTerminal(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await http.put('/api/v1/payment-integration/terminal', {
        displayLabel: termLabel.trim(),
        statementDescriptor: termDesc.trim(),
        mcc: termMcc.trim(),
        allowedCurrencies: data?.profile.allowedCurrencies ?? ['GBP', 'USD', 'EUR', 'INR'],
        allowedMethods: termMethods.length > 0 ? termMethods : ['card'],
        defaultCaptureMethod: termCapture,
        preferredConnectorId: termConnector,
        fallbackConnectorIds: termFallbacks.split(',').map(s => s.trim()).filter(Boolean),
        maxRetryAttempts: termRetries,
        liveEnabled: false,
        paymentsEnabled: false,
        status: 'ACTIVE',
      });
      setNotice('Merchant terminal & acquirer routing configuration saved (sandbox only).');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update terminal configuration.');
    } finally {
      setBusy(false);
    }
  }

  async function addWebhook(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await http.post<{ signingSecretOnce: string }>('/api/v1/payment-integration/webhooks', {
        url: hookUrl.trim(),
        description: hookDesc.trim() || 'Merchant webhook',
        events: [
          'checkout.session.completed',
          'checkout.session.expired',
          'payment.succeeded',
          'payment.failed',
          'payment.pending',
          'payment.refunded',
          'payment.canceled',
          'mandate.created',
          'mandate.revoked',
        ],
      });
      setWebhookSecretOnce(res.data.signingSecretOnce);
      setNotice('Webhook endpoint added. Copy the whsec_ signing secret now.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook registration failed.');
    } finally {
      setBusy(false);
    }
  }

  async function rotateWebhookSecret(id: string) {
    setBusy(true);
    setError('');
    try {
      const res = await http.post<{ signingSecretOnce: string }>(`/api/v1/payment-integration/webhooks/${id}/rotate-secret`, {});
      setWebhookSecretOnce(res.data.signingSecretOnce);
      setNotice('Webhook signing secret rotated. Previous secret remains valid for 24 hours during rotation.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook secret rotation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function retryDelivery(id: string) {
    setBusy(true);
    setError('');
    try {
      await http.post(`/api/v1/payment-integration/deliveries/${id}/retry`, {});
      setNotice('Webhook delivery retry queued.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 20 }}>
      <PageHead
        title="Payment Integration (Sandbox)"
        description="API keys, allowed website domains, hosted checkout sessions, transactions, webhooks, and SDK integration guides."
        actions={<button type="button" className="btn" disabled={busy} onClick={() => void load()}>Refresh</button>}
      />

      {error && <div className="banner" data-tone="strong" role="alert"><span>{error}</span></div>}
      {notice && <div className="banner" role="status" data-testid="integration-notice"><span>{notice}</span></div>}

      {data && (
        <>
          <Card title="Environment & KYC Readiness Status">
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <span className="badge" data-testid="mode-indicator">SANDBOX ACTIVE · liveEnabled=false</span>
              <span className="badge" data-testid="kyc-status-badge">KYC: {data.profile.kycStatus}</span>
              <span className="subtle">Merchant ID: <code className="mono">{data.profile.merchantId}</code></span>
            </div>
            <p className="subtle" style={{ marginTop: 8 }}>
              Live payments and live API keys remain blocked until KYC/KYB compliance approval and acquiring partner authorization are completed.
            </p>
          </Card>

          <Card title="API Keys (Sandbox & Live)">
            <div className="row" style={{ gap: 8, marginBottom: 12 }}>
              <input aria-label="Credential label" className="input" value={newKeyLabel} onChange={e => setNewKeyLabel(e.target.value)} />
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void createKey('SANDBOX')}>Create sandbox key</button>
              <button type="button" className="btn" disabled={busy} onClick={() => void createKey('LIVE')}>Request live key (Locked)</button>
            </div>

            {secretOnce && (
              <div className="banner" role="status" data-testid="secret-once-banner">
                <span>One-time secret key (copy now — never shown again): <code className="mono">{secretOnce}</code></span>
              </div>
            )}

            <table className="table">
              <thead>
                <tr><th>Label</th><th>Env</th><th>Publishable</th><th>Secret</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {data.credentials.map(k => (
                  <tr key={k.id}>
                    <td>{k.label}</td>
                    <td>{k.environment}</td>
                    <td className="mono">{k.publishableKey}</td>
                    <td className="mono">{k.secretMasked}</td>
                    <td>{k.status}</td>
                    <td className="row" style={{ gap: 6 }}>
                      {k.environment === 'SANDBOX' && k.status === 'ACTIVE' && (
                        <>
                          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void rotateKey(k.id)}>Rotate</button>
                          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void revokeKey(k.id)}>Revoke</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card title="Registered Domains & Allowed Return URLs">
            <form className="stack" style={{ gap: 10 }} onSubmit={e => void saveDomains(e)}>
              <label className="field">Allowed website domains (comma-separated)
                <input className="input" value={domainsText} onChange={e => setDomainsText(e.target.value)} />
              </label>
              <label className="field">Allowed redirect / return URLs (comma-separated HTTPS or sandbox localhost)
                <input className="input" value={returnUrlsText} onChange={e => setReturnUrlsText(e.target.value)} />
              </label>
              <button type="submit" className="btn btn-primary" disabled={busy}>Save domain allowlist</button>
            </form>
          </Card>

          <Card title="Merchant Terminal & Acquirer Routing (Sandbox)">
            <form className="stack" style={{ gap: 10 }} onSubmit={e => void saveTerminal(e)}>
              <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                <label className="field" style={{ flex: 1 }}>Terminal label
                  <input aria-label="Terminal label" className="input" value={termLabel} onChange={e => setTermLabel(e.target.value)} />
                </label>
                <label className="field" style={{ flex: 1 }}>Statement descriptor
                  <input aria-label="Statement descriptor" className="input mono" value={termDesc} onChange={e => setTermDesc(e.target.value)} />
                </label>
                <label className="field" style={{ width: 110 }}>MCC
                  <input aria-label="MCC" className="input mono" value={termMcc} onChange={e => setTermMcc(e.target.value)} />
                </label>
              </div>
              <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                <label className="field" style={{ flex: 1 }}>Default capture mode
                  <select aria-label="Default capture mode" className="input" value={termCapture} onChange={e => setTermCapture(e.target.value as 'AUTOMATIC' | 'MANUAL')}>
                    <option value="AUTOMATIC">AUTOMATIC</option>
                    <option value="MANUAL">MANUAL</option>
                  </select>
                </label>
                <label className="field" style={{ flex: 1 }}>Primary acquiring connector
                  <select aria-label="Primary acquiring connector" className="input" value={termConnector} onChange={e => setTermConnector(e.target.value)}>
                    <option value="mockpsp-sandbox">mockpsp-sandbox (Zoiko MockPSP)</option>
                    <option value="direct-bank-sim">direct-bank-sim (Direct Bank Simulator)</option>
                    <option value="domestic-rail-sim">domestic-rail-sim (UPI / Domestic Rail)</option>
                  </select>
                </label>
                <label className="field" style={{ width: 140 }}>Max retries
                  <input aria-label="Max retries" type="number" min={0} max={5} className="input mono" value={termRetries} onChange={e => setTermRetries(Number(e.target.value))} />
                </label>
              </div>
              <label className="field">Fallback acquiring connectors (comma-separated)
                <input aria-label="Fallback acquiring connectors" className="input mono" value={termFallbacks} onChange={e => setTermFallbacks(e.target.value)} />
              </label>
              <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
                <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Enabled payment methods &amp; digital wallets (Sandbox)</legend>
                <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                  {(['card', 'upi', 'bank_transfer', 'apple_pay', 'google_pay', 'wallet', 'subscription'] as const).map(m => (
                    <label key={m} className="row" style={{ gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={termMethods.includes(m)}
                        onChange={e => {
                          setTermMethods(prev => e.target.checked ? [...new Set([...prev, m])] : prev.filter(x => x !== m));
                        }}
                      />
                      <span className="mono" style={{ fontSize: 12 }}>{m}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <span className="subtle">Policy {data.terminal?.policyVersion ?? 'pol_sbx_v1'} · liveEnabled=false (locked)</span>
                <button type="submit" className="btn btn-primary" disabled={busy}>Save terminal configuration</button>
              </div>
            </form>
          </Card>

          <Card title="Merchant Webhooks & Secret Rotation">
            <form className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }} onSubmit={e => void addWebhook(e)}>
              <input aria-label="Webhook endpoint URL" className="input" value={hookUrl} onChange={e => setHookUrl(e.target.value)} style={{ flex: 2 }} />
              <input aria-label="Webhook description" className="input" value={hookDesc} onChange={e => setHookDesc(e.target.value)} style={{ flex: 1 }} />
              <button type="submit" className="btn btn-primary" disabled={busy}>Add webhook</button>
            </form>

            {webhookSecretOnce && (
              <div className="banner" role="status" data-testid="webhook-secret-once">
                <span>One-time webhook signing secret: <code className="mono">{webhookSecretOnce}</code></span>
              </div>
            )}

            <table className="table">
              <thead><tr><th>URL</th><th>Events</th><th>Secret</th><th>Status</th><th /></tr></thead>
              <tbody>
                {data.webhooks.map(w => (
                  <tr key={w.id}>
                    <td className="mono">{w.url}</td>
                    <td>{w.events.join(', ')}</td>
                    <td className="mono">{w.secretMasked}</td>
                    <td>{w.status}</td>
                    <td><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void rotateWebhookSecret(w.id)}>Rotate secret</button></td>
                  </tr>
                ))}
              </tbody>
            </table>

            <h4 style={{ marginTop: 16 }}>Webhook Delivery Logs</h4>
            <table className="table">
              <thead><tr><th>Event</th><th>Endpoint</th><th>Status</th><th>Attempts</th><th>Outcome</th><th /></tr></thead>
              <tbody>
                {data.deliveries.map(d => (
                  <tr key={d.id}>
                    <td className="mono">{d.eventType}</td>
                    <td className="mono">{d.url}</td>
                    <td>{d.status}</td>
                    <td>{d.attemptCount}</td>
                    <td>{d.lastOutcome}</td>
                    <td>{d.status !== 'DELIVERED' && <button type="button" className="btn btn-sm" onClick={() => void retryDelivery(d.id)}>Retry</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card title="Checkout Sessions & Simulated Transactions">
            <table className="table">
              <thead><tr><th>Session / Order</th><th>Amount</th><th>Status</th><th>Method / Reconciliation</th></tr></thead>
              <tbody>
                {data.sessions.map(s => (
                  <tr key={s.id}>
                    <td><span className="mono">{s.id}</span> · {s.orderId}</td>
                    <td>{formatMoney(String(s.totalAmountMinor), s.currency)}</td>
                    <td>{s.status} ({s.paymentStatus})</td>
                    <td><a href={s.checkoutUrl} target="_blank" rel="noreferrer">Open Hosted Checkout</a></td>
                  </tr>
                ))}
                {data.payments.map(p => (
                  <tr key={p.id}>
                    <td><span className="mono">{p.id}</span> · {p.orderId}</td>
                    <td>{formatMoney(String(p.amountMinor), p.currency)}</td>
                    <td>{p.status}</td>
                    <td>{p.method} · {p.reconciliation.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card title="Pay with Zoiko Pay — SDK & Integration Quickstart">
            <p className="subtle">Create checkout sessions only on your merchant backend using <code className="mono">POST /api/v1/checkout/sessions</code> with <code className="mono">Authorization: Bearer sk_test_...</code> and <code className="mono">Idempotency-Key</code>. Never expose secret keys in browser code.</p>
            <pre className="mono" style={{ fontSize: 12, overflowX: 'auto', padding: 12, background: 'var(--bg, #f8fafc)', borderRadius: 6 }}>{`<script src="/sdk/zoikopay-checkout.js"></script>
<div id="zoiko-pay-btn"></div>
<script>
  ZoikoPayCheckout.mountButton('#zoiko-pay-btn', {
    label: 'Pay with Zoiko Pay',
    createSession: () => fetch('/api/merchant/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId: 'ORD-1001' }) }).then(r => r.json())
  });
</script>`}</pre>
          </Card>
        </>
      )}
    </div>
  );
}
