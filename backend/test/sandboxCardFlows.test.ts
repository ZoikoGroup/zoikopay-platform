/**
 * Sandbox card flows (TEST, simulated): test-card decline codes, simulated 3-D Secure, billing address checks,
 * saved-card expiry update, manual capture / partial capture / void, the derived sandbox balance, and the
 * card validation rules of the local vault. Synthetic cards only.
 */
import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import { MockSandboxProcessor } from '../src/payments/processor.js';
import { PaymentIntegrationService } from '../src/payments/store.js';
import { IsolatedLocalVaultStore, detectBrand } from '../src/payments/vaultClient.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, testConfig } from './helpers.js';
import { TestDirectory } from './memberships.js';

const HOST = 'shop.synthetic.example';
const ORIGIN = `https://${HOST}`;

async function setup() {
  const vault = new IsolatedLocalVaultStore('/api/v1/checkout/hosted/vault/tokens');
  const svc = new PaymentIntegrationService({ publicOrigin: testConfig.publicOrigin, processor: new MockSandboxProcessor(), vault, allowLoopback: false });
  const { app } = createApp({
    config: testConfig, log: pino({ level: 'silent' }), idp: new FakeIdp(() => Date.now()), accounts: new FakeAccounts(),
    directory: new TestDirectory(), health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })), paymentIntegration: svc,
  });
  const profile = await svc.registerMerchant(FIXTURE_IDS.tenants.northwind, 'le_uk', 'op_1', {
    displayName: 'Synthetic Workforce', kycStatus: 'APPROVED', allowedDomains: [HOST],
    allowedReturnUrls: [`${ORIGIN}/done`, `${ORIGIN}/cancel`], allowedCurrencies: ['USD', 'GBP', 'INR'],
    allowedPaymentMethods: ['MOCK_CARD', 'MOCK_UPI', 'MOCK_WALLET'],
  });
  const sk = (await svc.createCredential(profile.tenantId, profile.merchantId, 'op_1', 'default', 'SANDBOX')).secretOnce!;
  let n = 0;
  const api = (method: 'get' | 'post', path: string, body?: object, idem?: string) => {
    const r = request(app)[method](path).set('Authorization', `Bearer ${sk}`);
    if (idem) r.set('Idempotency-Key', idem);
    return body ? r.send(body) : r;
  };
  async function session(extra: Record<string, unknown> = {}) {
    n++;
    const res = await api('post', '/api/v1/checkout/sessions', {
      orderId: `ord_card_${n}`, amountMinor: 10_000, taxMinor: 2_000, currency: 'GBP', productDescription: 'Synthetic plan',
      customerReference: 'cust_syn_cards', successUrl: `${ORIGIN}/done`, cancelUrl: `${ORIGIN}/cancel`, ...extra,
    }, `idem-cards-${n}-${Date.now()}`);
    expect(res.status).toBe(201);
    return res.body.data as { id: string };
  }
  async function tokenize(sessionId: string, card: Record<string, unknown>, save = false) {
    const ts = await request(app).post(`/api/v1/checkout/hosted/${sessionId}/token-session`).set('Origin', ORIGIN).send({});
    expect(ts.status).toBe(201);
    return request(app).post('/api/v1/checkout/hosted/vault/tokens').set('Origin', ORIGIN)
      .set('X-Zoiko-Token-Nonce', ts.body.data.csrfNonce).set('X-Zoiko-Tenant-Id', profile.tenantId)
      .send({
        token_session_id: ts.body.data.tokenSessionId, method_type: 'card',
        card: { exp_month: 12, exp_year: 2031, cvc: '123', cardholder_name: 'Synthetic Buyer', ...card },
        ...(save ? { save_for_future: true, consent_purpose: 'Customer opted into saving payment method during checkout' } : {}),
      });
  }
  async function token(sessionId: string, number: string, save = false) {
    const res = await tokenize(sessionId, { number }, save);
    expect(res.status).toBe(201);
    return (res.body.payment_method_id ?? res.body.token_ref) as string;
  }
  const pay = (sessionId: string, body: Record<string, unknown>) => request(app).post(`/api/v1/checkout/hosted/${sessionId}/pay`).send({ method: 'card', ...body });
  return { app, svc, profile, api, session, tokenize, token, pay };
}

describe('Sandbox card validation and network detection', () => {
  it('detects card networks from IIN ranges', () => {
    expect(detectBrand('4242424242424242')).toBe('visa');
    expect(detectBrand('5555555555554444')).toBe('mastercard');
    expect(detectBrand('2223000048400011')).toBe('mastercard');
    expect(detectBrand('378282246310005')).toBe('amex');
    expect(detectBrand('6011111111111117')).toBe('discover');
    expect(detectBrand('3530111333300000')).toBe('jcb');
  });

  it('checks number, expiry, CVC length per network and cardholder name; never stores the CVC', async () => {
    const t = await setup();
    const s = await t.session();
    expect((await t.tokenize(s.id, { number: '4242424242424241' })).status).toBe(422); // Luhn
    expect((await t.tokenize(s.id, { number: '4987654321098769' })).body.title).toMatch(/synthetic test card/); // not a test card
    expect((await t.tokenize(s.id, { number: '4242424242424242', exp_month: 1, exp_year: 2020 })).status).toBe(422);
    expect((await t.tokenize(s.id, { number: '378282246310005', cvc: '123' })).body.title).toMatch(/4 digits/);
    expect((await t.tokenize(s.id, { number: '4242424242424242', cvc: '1234' })).body.title).toMatch(/3 digits/);
    expect((await t.tokenize(s.id, { number: '4242424242424242', cardholder_name: '<script>' })).body.title).toMatch(/cardholder/);
    const ok = await t.tokenize(s.id, { number: '378282246310005', cvc: '1234' });
    expect(ok.status).toBe(201);
    expect(ok.body.summary).toMatchObject({ brand: 'amex', last4: '0005' });
    expect(JSON.stringify(ok.body)).not.toMatch(/1234|378282246310005/);
  });
});

describe('Sandbox test-card outcomes', () => {
  it.each([
    ['4000000000000002', 'sandbox_declined'],
    ['4000000000009995', 'insufficient_funds'],
    ['4000000000000069', 'expired_card'],
  ])('test card %s declines with %s even when success is selected; retry with another card succeeds', async (number, code) => {
    const t = await setup();
    const s = await t.session();
    const declined = await t.pay(s.id, { instrumentToken: await t.token(s.id, number), scenario: 'SUCCEEDED' });
    expect(declined.status).toBe(200);
    expect(declined.body.data.payment).toMatchObject({ status: 'FAILED', failureCode: code, simulated: true });
    expect(declined.body.data.session.paymentFailureCode).toBe(code);
    const retry = await t.pay(s.id, { instrumentToken: await t.token(s.id, '4242424242424242') });
    expect(retry.body.data.payment).toMatchObject({ status: 'SUCCEEDED', retryCount: 1 });
  });

  it('selector decline codes work for ordinary test cards', async () => {
    const t = await setup();
    const s = await t.session();
    const r = await t.pay(s.id, { instrumentToken: await t.token(s.id, '5555555555554444'), scenario: 'INSUFFICIENT_FUNDS' });
    expect(r.body.data.payment.failureReason).toMatch(/insufficient funds/i);
  });
});

describe('Simulated 3-D Secure', () => {
  it('challenge card pauses the payment; authenticated completes it once; double completion is refused', async () => {
    const t = await setup();
    const s = await t.session();
    const tok = await t.token(s.id, '4000000000003220');
    const started = await t.pay(s.id, { instrumentToken: tok });
    expect(started.status).toBe(200);
    const ch = started.body.data.session.threeDsChallenge;
    expect(ch).toMatchObject({ simulated: true, instrumentLabel: 'visa ••••3220' });
    expect(started.body.data.payment).toBeUndefined();
    expect(started.body.data.session.status).toBe('OPEN');
    const [a, b] = await Promise.all([
      request(t.app).post(`/api/v1/checkout/hosted/${s.id}/3ds/${ch.id}`).send({ result: 'authenticated' }),
      request(t.app).post(`/api/v1/checkout/hosted/${s.id}/3ds/${ch.id}`).send({ result: 'authenticated' }),
    ]);
    const ok = [a, b].find(r => r.status === 200)!;
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(ok.body.data.payment).toMatchObject({ status: 'SUCCEEDED', authentication: { method: '3ds_sandbox', result: 'authenticated', simulated: true } });
    expect(ok.body.data.session.status).toBe('COMPLETE');
  });

  it('failed authentication records a decline without using the card; recovery by retry; abandon charges nothing', async () => {
    const t = await setup();
    const s = await t.session();
    const tok = await t.token(s.id, '5555555555554444');
    const started = await t.pay(s.id, { instrumentToken: tok, authentication: 'challenge' });
    const failed = await request(t.app).post(`/api/v1/checkout/hosted/${s.id}/3ds/${started.body.data.session.threeDsChallenge.id}`).send({ result: 'failed' });
    expect(failed.body.data.payment).toMatchObject({ status: 'FAILED', failureCode: 'authentication_failed' });
    // The single-use token was never consumed: the buyer can try again with it.
    const again = await t.pay(s.id, { instrumentToken: tok, authentication: 'challenge' });
    const abandon = await request(t.app).post(`/api/v1/checkout/hosted/${s.id}/3ds/${again.body.data.session.threeDsChallenge.id}`).send({ result: 'abandoned' });
    expect(abandon.body.data.session.status).toBe('FAILED');
    expect(abandon.body.data.session.threeDsChallenge).toBeUndefined();
    const third = await t.pay(s.id, { instrumentToken: tok, authentication: 'challenge' });
    const done = await request(t.app).post(`/api/v1/checkout/hosted/${s.id}/3ds/${third.body.data.session.threeDsChallenge.id}`).send({ result: 'authenticated' });
    expect(done.body.data.payment).toMatchObject({ status: 'SUCCEEDED', retryCount: 1 });
    expect((await t.pay(s.id, { instrumentToken: tok, authentication: 'challenge' })).status).toBe(409);
    const s2 = await t.session({ currency: 'INR' });
    expect((await request(t.app).post(`/api/v1/checkout/hosted/${s2.id}/pay`).send({ method: 'upi', authentication: 'challenge' })).status).toBe(400);
  });
});

describe('Billing address and saved cards', () => {
  it('enforces country-specific billing fields when required', async () => {
    const t = await setup();
    const s = await t.session({ billingAddressCollection: 'required' });
    const tok = await t.token(s.id, '4242424242424242');
    expect((await t.pay(s.id, { instrumentToken: tok })).body.title).toMatch(/billing address/);
    const bad = await t.pay(s.id, { instrumentToken: tok, billingAddress: { country: 'US', line1: '1 Synthetic Ave', city: 'Testville', postalCode: 'SW1A 1AA' } });
    expect(bad.body.title).toMatch(/postal code, state/);
    const ok = await t.pay(s.id, { instrumentToken: tok, billingAddress: { country: 'gb', line1: '1 Synthetic Street', city: 'London', postalCode: 'SW1A 1AA' } });
    expect(ok.body.data.payment).toMatchObject({ status: 'SUCCEEDED', billingAddress: { country: 'GB', postalCode: 'SW1A 1AA' } });
  });

  it('updates a saved card expiry, refuses past dates and other customers, and removes it', async () => {
    const t = await setup();
    const s = await t.session();
    const pm = await t.token(s.id, '5555555555554444', true);
    expect(pm).toMatch(/^pm_/);
    const upd = await request(t.app).post(`/api/v1/checkout/hosted/${s.id}/saved-methods/${pm}/update`).send({ exp_month: 6, exp_year: 2033 });
    expect(upd.status).toBe(200);
    expect(upd.body.data.summary).toMatchObject({ expMonth: 6, expYear: 2033, last4: '4444' });
    expect((await request(t.app).post(`/api/v1/checkout/hosted/${s.id}/saved-methods/${pm}/update`).send({ exp_month: 1, exp_year: 2020 })).status).toBe(422);
    const other = await t.session({ customerReference: 'cust_other' });
    expect((await request(t.app).post(`/api/v1/checkout/hosted/${other.id}/saved-methods/${pm}/update`).send({ exp_month: 6, exp_year: 2033 })).status).toBe(404);
    expect((await request(t.app).post(`/api/v1/checkout/hosted/${s.id}/saved-methods/${pm}/revoke`).send({})).status).toBe(200);
    expect((await t.pay(s.id, { instrumentToken: pm })).status).toBe(409);
  });
});

describe('Sandbox authorization and capture, balance', () => {
  it('manual capture: authorize, partial capture, refund within the captured amount; void; balance lines', async () => {
    const t = await setup();
    const s = await t.session({ captureMethod: 'manual' });
    const paid = await t.pay(s.id, { instrumentToken: await t.token(s.id, '4242424242424242') });
    const p = paid.body.data.payment;
    expect(p).toMatchObject({ status: 'AUTHORIZED', captureMethod: 'MANUAL', capturedAmountMinor: 0, amountMinor: 12_000 });
    expect((await t.api('post', `/api/v1/checkout/payments/${p.id}/refund`, { amountMinor: 100 })).status).toBe(409);
    expect((await t.api('post', `/api/v1/checkout/payments/${p.id}/capture`, { amountMinor: 12_001 })).status).toBe(400);
    const [c1, c2] = await Promise.all([
      t.api('post', `/api/v1/checkout/payments/${p.id}/capture`, { amountMinor: 9_000 }),
      t.api('post', `/api/v1/checkout/payments/${p.id}/capture`, { amountMinor: 9_000 }),
    ]);
    expect([c1.status, c2.status].sort()).toEqual([200, 409]);
    const cap = (c1.status === 200 ? c1 : c2).body.data;
    expect(cap).toMatchObject({ status: 'SUCCEEDED', amountMinor: 9_000, authorizedAmountMinor: 12_000, capturedAmountMinor: 9_000 });
    expect((await t.api('post', `/api/v1/checkout/payments/${p.id}/refund`, { amountMinor: 9_001 })).status).toBe(400);
    expect((await t.api('post', `/api/v1/checkout/payments/${p.id}/refund`, { amountMinor: 1_000 }, 'refund-key-0001')).status).toBe(200);

    const s2 = await t.session({ captureMethod: 'manual' });
    const p2 = (await t.pay(s2.id, { instrumentToken: await t.token(s2.id, '4242424242424242') })).body.data.payment;
    const voided = await t.api('post', `/api/v1/checkout/payments/${p2.id}/cancel`);
    expect(voided.body.data.status).toBe('CANCELED');
    expect((await t.api('post', `/api/v1/checkout/payments/${p2.id}/capture`, {})).status).toBe(409);

    const s3 = await t.session({ captureMethod: 'manual' });
    await t.pay(s3.id, { instrumentToken: await t.token(s3.id, '4242424242424242') });

    const bal = (await t.api('get', '/api/v1/checkout/balance')).body.data;
    expect(bal).toMatchObject({ simulated: true, authoritative: false, livemode: false });
    expect(bal.balances).toEqual([{ currency: 'GBP', availableMinor: 8_000, pendingMinor: 12_000, capturedMinor: 9_000, refundedMinor: 1_000 }]);
    const sum = (dir: string) => bal.ledgerLines.filter((l: { direction: string }) => l.direction === dir).reduce((a: number, l: { amountMinor: number }) => a + l.amountMinor, 0);
    expect(sum('debit')).toBe(sum('credit'));
    expect(bal.ledgerLines).toHaveLength(4);
  });
});

describe('Wallet simulators (Apple Pay SIMULATOR, Google Pay SIMULATOR)', () => {
  it('are offered separately from genuine Apple Pay, labelled as simulators, and pay with a synthetic wallet card', async () => {
    const t = await setup();
    const s = await t.session();
    const view = (await request(t.app).get(`/api/v1/checkout/hosted/${s.id}`)).body.data;
    const caps = Object.fromEntries(view.availableMethods.map((m: { canonicalMethod: string; label: string; enabled: boolean }) => [m.canonicalMethod, m]));
    expect(caps.apple_pay_simulator).toMatchObject({ enabled: true, label: 'Apple Pay SIMULATOR (sandbox, not Apple Pay)' });
    expect(caps.google_pay).toMatchObject({ enabled: true, label: 'Google Pay SIMULATOR (sandbox, not Google Pay)' });
    // Genuine Apple Pay stays disabled without credentials and a TEST processor.
    expect(caps.apple_pay.enabled).toBe(false);
    expect(view.walletCapabilities.googlePay).toMatchObject({ simulator: true, sandboxOnly: true });

    for (const [method, provider] of [['google_pay', 'google_pay'], ['apple_pay_simulator', 'apple_pay']] as const) {
      const sx = await t.session();
      const r = await t.pay(sx.id, { method, walletSimulation: { card: 'mastercard_4444' } });
      expect(r.status).toBe(200);
      expect(r.body.data.payment).toMatchObject({ status: 'SUCCEEDED', simulated: true, method: 'MOCK_WALLET', walletSimulator: { provider, brand: 'mastercard', last4: '4444', simulated: true } });
      expect(r.body.data.payment.tokenSummary).toMatch(/_SIMULATOR \(mastercard ••••4444\)/);
    }
  });

  it('refuse tokens, 3-D Secure, unknown cards and missing selection; simulated decline then retry', async () => {
    const t = await setup();
    const s = await t.session();
    const tok = await t.token(s.id, '4242424242424242');
    expect((await t.pay(s.id, { method: 'google_pay' })).status).toBe(400);
    expect((await t.pay(s.id, { method: 'google_pay', walletSimulation: { card: 'visa_4242' }, instrumentToken: tok })).status).toBe(400);
    expect((await t.pay(s.id, { method: 'apple_pay_simulator', walletSimulation: { card: 'visa_4242' }, authentication: 'challenge' })).status).toBe(400);
    expect((await t.pay(s.id, { method: 'google_pay', walletSimulation: { card: 'visa_9999' } })).status).toBe(400);
    expect((await t.pay(s.id, { method: 'card', instrumentToken: tok, walletSimulation: { card: 'visa_4242' } })).status).toBe(400);
    // Raw card data anywhere in the body is refused.
    expect((await t.pay(s.id, { method: 'google_pay', walletSimulation: { card: 'visa_4242' }, note: '4242424242424242' })).status).toBe(400);
    // Genuine Apple Pay is never satisfied by the simulator payload.
    expect((await t.pay(s.id, { method: 'apple_pay', walletSimulation: { card: 'visa_4242' } })).status).toBe(400);
    const declined = await t.pay(s.id, { method: 'google_pay', walletSimulation: { card: 'visa_4242' }, scenario: 'FAILED' });
    expect(declined.body.data.payment.status).toBe('FAILED');
    const [a, b] = await Promise.all([
      t.pay(s.id, { method: 'google_pay', walletSimulation: { card: 'visa_4242' } }),
      t.pay(s.id, { method: 'google_pay', walletSimulation: { card: 'visa_4242' } }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const ok = a.status === 200 ? a : b;
    expect(ok.body.data.payment).toMatchObject({ status: 'SUCCEEDED', retryCount: 1 });
  });

  it('are disabled for recurring checkouts (card with consent only)', async () => {
    const t = await setup();
    const s = await t.session({ recurring: { description: 'Plan', interval: 'month', maxAmountMinor: 12_000 } });
    const view = (await request(t.app).get(`/api/v1/checkout/hosted/${s.id}`)).body.data;
    const sims = view.availableMethods.filter((m: { canonicalMethod: string }) => ['google_pay', 'apple_pay_simulator'].includes(m.canonicalMethod));
    expect(sims.every((m: { enabled: boolean }) => !m.enabled)).toBe(true);
    expect((await t.pay(s.id, { method: 'google_pay', walletSimulation: { card: 'visa_4242' } })).status).toBe(403);
  });
});
