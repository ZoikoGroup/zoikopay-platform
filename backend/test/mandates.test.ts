import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import type { MandateEngine } from '../src/payments/goEngine.js';
import { MockSandboxProcessor } from '../src/payments/processor.js';
import { AppError } from '../src/types/errors.js';
import { PaymentIntegrationService } from '../src/payments/store.js';
import { IsolatedLocalVaultStore } from '../src/payments/vaultClient.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, testConfig } from './helpers.js';
import { TestDirectory } from './memberships.js';

const HOST = 'shop.synthetic.example';
const ORIGIN = `https://${HOST}`;

async function setup(mandateEngine?: MandateEngine) {
  const vault = new IsolatedLocalVaultStore('/api/v1/checkout/hosted/vault/tokens');
  const paymentIntegration = new PaymentIntegrationService({
    publicOrigin: testConfig.publicOrigin, processor: new MockSandboxProcessor(), vault, allowLoopback: false,
    ...(mandateEngine ? { mandateEngine } : {}),
  });
  const { app } = createApp({
    config: testConfig, log: pino({ level: 'silent' }), idp: new FakeIdp(() => Date.now()), accounts: new FakeAccounts(),
    directory: new TestDirectory(), health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })), paymentIntegration,
  });
  const profile = await paymentIntegration.registerMerchant(FIXTURE_IDS.tenants.northwind, 'le_uk', 'op_1', {
    displayName: 'Synthetic Workforce', kycStatus: 'APPROVED', allowedDomains: [HOST],
    allowedReturnUrls: [`${ORIGIN}/done`, `${ORIGIN}/cancel`], allowedCurrencies: ['USD', 'GBP', 'INR'],
    allowedPaymentMethods: ['MOCK_CARD', 'MOCK_UPI', 'MOCK_WALLET'],
  });
  const sk = (await paymentIntegration.createCredential(profile.tenantId, profile.merchantId, 'op_1', 'default', 'SANDBOX')).secretOnce!;
  let n = 0;
  const api = (method: 'get' | 'post', path: string, body?: object, idem?: string) => {
    const r = request(app)[method](path).set('Authorization', `Bearer ${sk}`);
    if (idem) r.set('Idempotency-Key', idem);
    return body ? r.send(body) : r;
  };
  async function recurringSession(opts: { amountMinor?: number; maxAmountMinor?: number; customer?: string } = {}) {
    n++;
    const res = await api('post', '/api/v1/checkout/sessions', {
      orderId: `ord_${n}`, amountMinor: opts.amountMinor ?? 1600, currency: 'USD', productDescription: 'Workforce plan, 2 workers, monthly',
      customerReference: opts.customer ?? 'cust_syn_1', successUrl: `${ORIGIN}/done`, cancelUrl: `${ORIGIN}/cancel`,
      recurring: { description: 'Workforce plan (monthly)', interval: 'month', maxAmountMinor: opts.maxAmountMinor ?? 5000 },
    }, `idem-session-${n}-${Date.now()}`);
    expect(res.status).toBe(201);
    return res.body.data as { id: string; mandateTerms: { consentText: string } };
  }
  async function tokenize(sessionId: string, opts: { save?: boolean; consent?: string; number?: string } = {}) {
    const ts = await request(app).post(`/api/v1/checkout/hosted/${sessionId}/token-session`).set('Origin', ORIGIN).send({});
    expect(ts.status).toBe(201);
    const res = await request(app).post('/api/v1/checkout/hosted/vault/tokens').set('Origin', ORIGIN)
      .set('X-Zoiko-Token-Nonce', ts.body.data.csrfNonce).set('X-Zoiko-Tenant-Id', profile.tenantId)
      .send({
        token_session_id: ts.body.data.tokenSessionId, method_type: 'card',
        card: { number: opts.number ?? '5555555555554444', exp_month: 12, exp_year: 2031, cvc: '123', cardholder_name: 'Synthetic Buyer' },
        ...(opts.save ? { save_for_future: true, consent_purpose: opts.consent } : {}),
      });
    expect(res.status).toBe(201);
    return (res.body.payment_method_id ?? res.body.token_ref) as string;
  }
  const pay = (sessionId: string, instrumentToken: string, scenario = 'SUCCEEDED') =>
    request(app).post(`/api/v1/checkout/hosted/${sessionId}/pay`).send({ method: 'card', instrumentToken, scenario });

  async function activeMandate(number?: string) {
    const s = await recurringSession();
    const pm = await tokenize(s.id, { save: true, consent: s.mandateTerms.consentText, ...(number ? { number } : {}) });
    const paid = await pay(s.id, pm);
    expect(paid.status).toBe(200);
    return { session: s, pm, mandateId: paid.body.data.session.mandateId as string };
  }
  return { app, paymentIntegration, profile, api, recurringSession, tokenize, pay, activeMandate };
}

describe('Recurring mandates (TEST): consent at checkout, merchant-initiated charges', () => {
  it('generates the authorization text on the server and shows it to the buyer', async () => {
    const t = await setup();
    const s = await t.recurringSession({ maxAmountMinor: 5000 });
    expect(s.mandateTerms.consentText).toBe(
      'I authorize Synthetic Workforce to save this card and charge it for "Workforce plan (monthly)" once per month, up to 50.00 USD per charge, '
      + 'until I cancel. I can cancel at any time with Synthetic Workforce or by removing the saved card.');
    const view = await request(t.app).get(`/api/v1/checkout/hosted/${s.id}`);
    expect(view.body.data.mandateTerms.consentText).toBe(s.mandateTerms.consentText);
    const caps = await request(t.app).get(`/api/v1/checkout/hosted/${s.id}/capabilities`);
    const nonCard = caps.body.data.availableMethods.filter((m: { canonicalMethod: string; enabled: boolean }) => m.canonicalMethod !== 'card' && m.enabled);
    expect(nonCard).toEqual([]);
  });

  it('refuses a recurring checkout paid without the recurring consent', async () => {
    const t = await setup();
    const s = await t.recurringSession();
    const single = await t.tokenize(s.id);
    expect((await t.pay(s.id, single)).status).toBe(400);
    const otherConsent = await t.tokenize(s.id, { save: true, consent: 'Save my card for faster checkout' });
    const res = await t.pay(s.id, otherConsent);
    expect(res.status).toBe(400);
    expect(res.body.title).toMatch(/recurring authorization/);
  });

  it('creates an active mandate after the consented first payment', async () => {
    const t = await setup();
    const { mandateId, pm, session } = await t.activeMandate();
    expect(mandateId).toMatch(/^mdt_sbx_[0-9a-f]{24}$/);
    const m = await t.api('get', `/api/v1/checkout/mandates/${mandateId}`);
    expect(m.body.data).toMatchObject({
      id: mandateId, status: 'active', paymentMethodId: pm, currency: 'USD', maxAmountMinor: 5000, interval: 'month',
      consentText: session.mandateTerms.consentText, sourceSessionId: session.id, livemode: false,
    });
    const list = await t.api('get', '/api/v1/checkout/mandates?customer_reference=cust_syn_1');
    expect(list.body.data.map((x: { id: string }) => x.id)).toEqual([mandateId]);
  });

  it('charges under the mandate once per Idempotency-Key, refuses concurrent and over-cap charges', async () => {
    const t = await setup();
    const { mandateId } = await t.activeMandate();
    const path = `/api/v1/checkout/mandates/${mandateId}/charges`;
    expect((await t.api('post', path, { amountMinor: 1600, orderId: 'renewal_1' })).status).toBe(400); // no key
    const first = await t.api('post', path, { amountMinor: 1600, orderId: 'renewal_1' }, 'idem-renewal-0001');
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ status: 'SUCCEEDED', initiator: 'merchant', mandateId, amountMinor: 1600, simulated: true });
    const replay = await t.api('post', path, { amountMinor: 1600, orderId: 'renewal_1' }, 'idem-renewal-0001');
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect((await t.api('post', path, { amountMinor: 1700, orderId: 'renewal_1' }, 'idem-renewal-0001')).status).toBe(409);
    expect((await t.api('post', path, { amountMinor: 5001, orderId: 'renewal_2' }, 'idem-renewal-0002')).status).toBe(400);

    const [a, b] = await Promise.all([
      t.api('post', path, { amountMinor: 1600, orderId: 'renewal_3' }, 'idem-renewal-0003'),
      t.api('post', path, { amountMinor: 1600, orderId: 'renewal_3' }, 'idem-renewal-0004'),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    // A failed attempt for an order may be retried with a new key; a successful one may not.
    const failed = await t.api('post', path, { amountMinor: 1600, orderId: 'renewal_4', scenario: 'FAILED' }, 'idem-renewal-0005');
    expect(failed.body.data.status).toBe('FAILED');
    expect((await t.api('post', path, { amountMinor: 1600, orderId: 'renewal_4' }, 'idem-renewal-0006')).status).toBe(201);
    expect((await t.api('post', path, { amountMinor: 1600, orderId: 'renewal_4' }, 'idem-renewal-0007')).status).toBe(409);

    // A merchant-initiated payment is refundable like any other payment.
    const refund = await t.api('post', `/api/v1/checkout/payments/${first.body.data.id}/refund`, { amountMinor: 1600 }, 'idem-refund-mit-1');
    expect(refund.status).toBe(200);
    expect(refund.body.data.status).toBe('REFUNDED');
  });

  it('records a simulated decline without retrying', async () => {
    const t = await setup();
    const { mandateId } = await t.activeMandate();
    const res = await t.api('post', `/api/v1/checkout/mandates/${mandateId}/charges`, { amountMinor: 1600, orderId: 'renewal_d', scenario: 'FAILED' }, 'idem-decline-01');
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('FAILED');
  });

  it('test card 4000 0000 0000 0341: the first payment succeeds, every renewal declines, and a retry declines again', async () => {
    const t = await setup();
    const { mandateId } = await t.activeMandate('4000000000000341');
    expect(mandateId).toMatch(/^mdt_sbx_/);
    const path = `/api/v1/checkout/mandates/${mandateId}/charges`;
    const first = await t.api('post', path, { amountMinor: 1600, orderId: 'renewal_r1' }, 'idem-renewal-r001');
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ status: 'FAILED', initiator: 'merchant' });
    const retry = await t.api('post', path, { amountMinor: 1600, orderId: 'renewal_r1' }, 'idem-renewal-r002');
    expect(retry.status).toBe(201);
    expect(retry.body.data.status).toBe('FAILED');
    const m = await t.api('get', `/api/v1/checkout/mandates/${mandateId}`);
    expect(m.body.data.status).toBe('active'); // a declined renewal does not end the mandate
  });

  it('stops charges after the merchant or the buyer revokes', async () => {
    const t = await setup();
    const one = await t.activeMandate();
    const rv = await t.api('post', `/api/v1/checkout/mandates/${one.mandateId}/revoke`);
    expect(rv.body.data.status).toBe('revoked');
    expect((await t.api('post', `/api/v1/checkout/mandates/${one.mandateId}/revoke`)).body.data.status).toBe('revoked');
    expect((await t.api('post', `/api/v1/checkout/mandates/${one.mandateId}/charges`, { amountMinor: 100, orderId: 'x' }, 'idem-after-revoke')).status).toBe(409);

    const two = await t.activeMandate();
    const buyer = await request(t.app).post(`/api/v1/checkout/hosted/${two.session.id}/saved-methods/${two.pm}/revoke`).send({});
    expect(buyer.status).toBeLessThan(300);
    expect((await t.api('get', `/api/v1/checkout/mandates/${two.mandateId}`)).body.data.status).toBe('revoked');
    expect((await t.api('post', `/api/v1/checkout/mandates/${two.mandateId}/charges`, { amountMinor: 100, orderId: 'y' }, 'idem-after-buyer')).status).toBe(409);
  });

  it('keeps mandates private to their merchant', async () => {
    const t = await setup();
    const { mandateId } = await t.activeMandate();
    const other = await t.paymentIntegration.registerMerchant(FIXTURE_IDS.tenants.northwind, 'le_uk', 'op_1', {
      displayName: 'Other Shop', kycStatus: 'APPROVED', allowedDomains: [HOST], allowedReturnUrls: [`${ORIGIN}/done`],
      allowedCurrencies: ['USD'], allowedPaymentMethods: ['MOCK_CARD'],
    });
    const sk2 = (await t.paymentIntegration.createCredential(other.tenantId, other.merchantId, 'op_1', 'k2', 'SANDBOX')).secretOnce!;
    const res = await request(t.app).get(`/api/v1/checkout/mandates/${mandateId}`).set('Authorization', `Bearer ${sk2}`);
    expect(res.status).toBe(404);
  });
});

/**
 * Double of Go BC-03 behind cmd/execution, following execution.v1.yaml: mandates keyed by Idempotency-Key, the per-charge
 * cap, currency and payment method enforced at intent creation, and confirm refused with 409 once the mandate is revoked.
 */
class FakeGoMandates implements MandateEngine {
  readonly mandates = new Map<string, { id: string; status: 'active' | 'revoked'; pm: string; currency: string; max: number }>();
  readonly intents = new Map<string, { id: string; status: string }>();
  readonly keys = new Map<string, string>();
  readonly calls: string[] = [];
  failNextCreate = false;
  down = false;
  private n = 0;
  private check() { if (this.down) throw new AppError(503, 'INTERNAL', 'Go execution engine unavailable'); }
  async createMandate(_scope: { tenantId: string; merchantId: string }, req: Parameters<MandateEngine['createMandate']>[1], key: string) {
    this.calls.push('createMandate'); this.check();
    if (this.failNextCreate) { this.failNextCreate = false; throw new AppError(503, 'INTERNAL', 'Go execution engine unavailable'); }
    const prior = this.keys.get(key);
    if (prior) return { id: prior, status: this.mandates.get(prior)!.status };
    const id = `mdt_${(++this.n).toString(16).padStart(32, '0')}`;
    this.mandates.set(id, { id, status: 'active', pm: req.paymentMethodId, currency: req.currency, max: req.maxAmountMinor });
    this.keys.set(key, id);
    return { id, status: 'active' as const };
  }
  async revokeMandate(_scope: { tenantId: string; merchantId: string }, id: string) {
    this.calls.push('revokeMandate'); this.check();
    const m = this.mandates.get(id)!;
    m.status = 'revoked';
    return { id, status: m.status };
  }
  async chargeUnderMandate(_scope: { tenantId: string; merchantId: string }, req: Parameters<MandateEngine['chargeUnderMandate']>[1], key: string) {
    this.calls.push('chargeUnderMandate'); this.check();
    const prior = this.keys.get(key);
    if (prior) return { intentId: prior, status: 'SUCCEEDED' as const };
    const m = this.mandates.get(req.engineMandateId);
    if (!m) throw new AppError(404, 'NOT_FOUND', 'Mandate not found');
    if (req.paymentMethodId !== m.pm || req.currency !== m.currency || req.amountMinor > m.max) throw new AppError(422, 'VALIDATION_FAILED', 'Mandate terms not met');
    if (m.status !== 'active') throw new AppError(409, 'INVALID_STATE', 'mandate revoked');
    const id = `pi_${(++this.n).toString(16).padStart(32, '0')}`;
    this.intents.set(id, { id, status: 'succeeded' });
    this.keys.set(key, id);
    return { intentId: id, status: 'SUCCEEDED' as const };
  }
}

describe('Recurring mandates through the Go engine (BC-03 double, TEST)', () => {
  it('registers the mandate in the engine at checkout and charges through it exactly once per key', async () => {
    const go = new FakeGoMandates();
    const t = await setup(go);
    const { mandateId, pm } = await t.activeMandate();
    const [engineMandate] = [...go.mandates.values()];
    expect(engineMandate).toMatchObject({ status: 'active', pm, currency: 'USD', max: 5000 });
    const path = `/api/v1/checkout/mandates/${mandateId}/charges`;
    const first = await t.api('post', path, { amountMinor: 1600, orderId: 'go_renewal_1' }, 'idem-go-0001');
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ status: 'SUCCEEDED', initiator: 'merchant', processorName: 'ZOIKO_GO_EXECUTION_ENGINE', simulated: true });
    expect(first.body.data.processorReference).toMatch(/^pi_/);
    const replay = await t.api('post', path, { amountMinor: 1600, orderId: 'go_renewal_1' }, 'idem-go-0001');
    expect(replay.status).toBe(200);
    expect(go.intents.size).toBe(1);
    // Concurrent charges on one mandate: one goes through, the other is refused before reaching the engine.
    const [a, b] = await Promise.all([
      t.api('post', path, { amountMinor: 1600, orderId: 'go_renewal_2' }, 'idem-go-0002'),
      t.api('post', path, { amountMinor: 1600, orderId: 'go_renewal_2' }, 'idem-go-0003'),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(go.intents.size).toBe(2);
  });

  it('revokes in the engine first, and a revoke the engine cannot record changes nothing', async () => {
    const go = new FakeGoMandates();
    const t = await setup(go);
    const { mandateId } = await t.activeMandate();
    go.down = true;
    expect((await t.api('post', `/api/v1/checkout/mandates/${mandateId}/revoke`)).status).toBe(503);
    expect((await t.api('get', `/api/v1/checkout/mandates/${mandateId}`)).body.data.status).toBe('active');
    go.down = false;
    expect((await t.api('post', `/api/v1/checkout/mandates/${mandateId}/revoke`)).body.data.status).toBe('revoked');
    expect([...go.mandates.values()][0]!.status).toBe('revoked');
    const charge = await t.api('post', `/api/v1/checkout/mandates/${mandateId}/charges`, { amountMinor: 100, orderId: 'go_after_revoke' }, 'idem-go-0010');
    expect(charge.status).toBe(409);
    expect(go.calls.filter(c => c === 'chargeUnderMandate')).toEqual([]);
  });

  it('ends the BFF mandate when the engine refuses a revoked mandate at confirm', async () => {
    const go = new FakeGoMandates();
    const t = await setup(go);
    const { mandateId } = await t.activeMandate();
    [...go.mandates.values()][0]!.status = 'revoked'; // revoked directly through the gateway's /v1/mandates/{id}/revoke
    const res = await t.api('post', `/api/v1/checkout/mandates/${mandateId}/charges`, { amountMinor: 100, orderId: 'go_gw_revoked' }, 'idem-go-0020');
    expect(res.status).toBe(409);
    expect((await t.api('get', `/api/v1/checkout/mandates/${mandateId}`)).body.data.status).toBe('revoked');
  });

  it('keeps the checkout paid when the engine is briefly down, and registers the mandate on the first charge', async () => {
    const go = new FakeGoMandates();
    go.failNextCreate = true;
    const t = await setup(go);
    const { mandateId } = await t.activeMandate();
    expect(go.mandates.size).toBe(0);
    go.down = true;
    const down = await t.api('post', `/api/v1/checkout/mandates/${mandateId}/charges`, { amountMinor: 100, orderId: 'go_late' }, 'idem-go-0030');
    expect(down.status).toBe(503);
    expect(go.intents.size).toBe(0);
    go.down = false;
    const ok = await t.api('post', `/api/v1/checkout/mandates/${mandateId}/charges`, { amountMinor: 100, orderId: 'go_late' }, 'idem-go-0030');
    expect(ok.status).toBe(201);
    expect(go.mandates.size).toBe(1);
  });

  it('charges over the cap are refused by the BFF before the engine sees them', async () => {
    const go = new FakeGoMandates();
    const t = await setup(go);
    const { mandateId } = await t.activeMandate();
    expect((await t.api('post', `/api/v1/checkout/mandates/${mandateId}/charges`, { amountMinor: 5001, orderId: 'go_cap' }, 'idem-go-0040')).status).toBe(400);
    expect(go.calls.filter(c => c === 'chargeUnderMandate')).toEqual([]);
  });

  it('refuses a requested sandbox decline instead of charging, because the engine decides from the card', async () => {
    const go = new FakeGoMandates();
    const t = await setup(go);
    const { mandateId } = await t.activeMandate();
    const path = `/api/v1/checkout/mandates/${mandateId}/charges`;
    const refused = await t.api('post', path, { amountMinor: 100, orderId: 'go_sel', scenario: 'FAILED' }, 'idem-go-0050');
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('4000 0000 0000 0341');
    expect(go.calls.filter(c => c === 'chargeUnderMandate')).toEqual([]);
    expect((await t.api('post', path, { amountMinor: 100, orderId: 'go_sel', scenario: 'SUCCEEDED' }, 'idem-go-0051')).status).toBe(201);
  });
});
