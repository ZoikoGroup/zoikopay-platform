import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import {
  MerchantWebhookDispatcher,
  verifyMerchantWebhook,
  WebhookReplayGuard,
  signWebhookPayload,
} from '../src/payments/merchantWebhooks.js';
import { PaymentIntegrationService } from '../src/payments/store.js';
import { createClumsyDemoApp } from '../src/payments/clumsyDemo.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, ORIGIN, signIn, testConfig } from './helpers.js';
import { TestDirectory } from './memberships.js';

const TENANT_A = FIXTURE_IDS.tenants.northwind;
const TENANT_B = 'ten_019a0000000270008000000000000002';

describe('Merchant Website Payment Integration (Sandbox Only)', () => {
  it('enforces API key hashing, show-once secrets, rotation, revocation, KYC live lock, and tenant/merchant isolation', async () => {
    const now = Date.now();
    const { app, paymentIntegration } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      now: () => now,
    });

    const dev = request.agent(app);
    await signIn(dev, 'merchant.dev');

    // Unapproved user / unauthenticated access denied
    expect((await request(app).get('/api/v1/payment-integration/overview')).status).toBe(401);
    const riskUser = request.agent(app);
    await signIn(riskUser, 'risk.analyst');
    expect((await riskUser.get('/api/v1/payment-integration/overview')).status).toBe(403);

    // Register Merchant A via dashboard
    const regRes = await dev
      .post('/api/v1/payment-integration/merchants/register')
      .set('Origin', ORIGIN)
      .send({
        merchantId: FIXTURE_IDS.merchants.northwindUk,
        displayName: 'Northwind Craft Ltd',
        kycStatus: 'PENDING_KYC',
        allowedDomains: ['northwind.example.test'],
        allowedReturnUrls: ['https://northwind.example.test/return', 'https://northwind.example.test/cancel'],
      });
    expect(regRes.status).toBe(201);
    expect(regRes.body.data).toMatchObject({ liveEnabled: false, paymentsEnabled: false, kycStatus: 'PENDING_KYC' });

    // Create SANDBOX credential: secret shown once only
    const keyRes = await dev
      .post('/api/v1/payment-integration/keys')
      .set('Origin', ORIGIN)
      .send({ label: 'Northwind Storefront', environment: 'SANDBOX' });
    expect(keyRes.status).toBe(201);
    const keyId = keyRes.body.data.credential.id as string;
    const secret1 = keyRes.body.data.secretOnce as string;
    expect(secret1).toMatch(/^sk_test_/);

    // Request LIVE credential: locked & inactive without secret
    const liveRes = await dev
      .post('/api/v1/payment-integration/keys')
      .set('Origin', ORIGIN)
      .send({ label: 'LiveAttempt', environment: 'LIVE' });
    expect(liveRes.status).toBe(201);
    expect(liveRes.body.data.secretOnce).toBeUndefined();
    expect(liveRes.body.data.credential.status).toBe('INACTIVE_UNAPPROVED');

    // Overview lists masked secret only
    const ov = await dev.get('/api/v1/payment-integration/overview').set('Origin', ORIGIN);
    expect(JSON.stringify(ov.body.data.credentials)).not.toContain(secret1);

    // Rejects pk_test_ and sk_live_ on Checkout Sessions API
    expect((await request(app).post('/api/v1/checkout/sessions').set('Authorization', `Bearer ${keyRes.body.data.credential.publishableKey}`)).status).toBe(401);
    expect((await request(app).post('/api/v1/checkout/sessions').set('Authorization', 'Bearer sk_live_1234567890abcdef')).status).toBe(403);

    // Create session via secret1, verify idempotency & conflict, open redirect, and price lock
    const basePayload = {
      orderId: 'NW-101',
      amountMinor: 2500,
      taxMinor: 500,
      currency: 'GBP',
      productDescription: 'Fictional Brass Compass',
      customerReference: 'cust_nw_1',
      successUrl: 'https://northwind.example.test/return',
      cancelUrl: 'https://northwind.example.test/cancel',
    };

    const badRedirect = await request(app)
      .post('/api/v1/checkout/sessions')
      .set('Authorization', `Bearer ${secret1}`)
      .set('Idempotency-Key', 'idem-redirect-1')
      .send({ ...basePayload, successUrl: 'https://attacker.evil/phish' });
    expect(badRedirect.status).toBe(400);
    expect(badRedirect.body.code).toBe('VALIDATION_FAILED');
    expect(badRedirect.body.title).toMatch(/registered allowed domains/i);

    const created = await request(app)
      .post('/api/v1/checkout/sessions')
      .set('Authorization', `Bearer ${secret1}`)
      .set('Idempotency-Key', 'idem-nw-order-101')
      .send(basePayload);
    expect(created.status).toBe(201);
    const sessionId = created.body.data.id as string;
    expect(created.body.data.totalAmountMinor).toBe(3000);

    // Same Idempotency-Key + same body -> 200 replay
    const replay = await request(app)
      .post('/api/v1/checkout/sessions')
      .set('Authorization', `Bearer ${secret1}`)
      .set('Idempotency-Key', 'idem-nw-order-101')
      .send(basePayload);
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(sessionId);

    // Same Idempotency-Key + tampered price -> 409 conflict
    const tamperedIdem = await request(app)
      .post('/api/v1/checkout/sessions')
      .set('Authorization', `Bearer ${secret1}`)
      .set('Idempotency-Key', 'idem-nw-order-101')
      .send({ ...basePayload, amountMinor: 100 });
    expect(tamperedIdem.status).toBe(409);

    // Buyer hosted endpoint blocks real PAN data & rejects extra price tamper fields
    const realCardAttempt = await request(app)
      .post(`/api/v1/checkout/hosted/${sessionId}/pay`)
      .send({ method: 'MOCK_CARD', scenario: 'SUCCEEDED', instrumentToken: '4242 4242 4242 4242' });
    expect(realCardAttempt.status).toBe(400);
    expect(realCardAttempt.body.code).toBe('VALIDATION_FAILED');
    expect(realCardAttempt.body.title).toMatch(/Real card numbers/i);

    const priceTamper = await request(app)
      .post(`/api/v1/checkout/hosted/${sessionId}/pay`)
      .send({ method: 'MOCK_CARD', scenario: 'SUCCEEDED', totalAmountMinor: 1 });
    expect(priceTamper.status).toBe(400);

    // Tenant/merchant isolation: Tenant B key cannot read Tenant A session
    paymentIntegration.ensureDefaultProfile({ tenantId: TENANT_B, merchantId: 'mer_other_b', legalEntityId: 'cell_uk_01', displayName: 'Other Merchant B' });
    const credB = await paymentIntegration.createCredential(TENANT_B, 'mer_other_b', 'owner-b', 'Key B', 'SANDBOX');
    const crossRead = await request(app)
      .get(`/api/v1/checkout/sessions/${sessionId}`)
      .set('Authorization', `Bearer ${credB.secretOnce}`);
    expect(crossRead.status).toBe(404);

    // Rotate key -> old secret fails immediately, new works; revoke -> revoked fails
    const rotated = await dev
      .post(`/api/v1/payment-integration/keys/${keyId}/rotate`)
      .set('Origin', ORIGIN)
      .send({});
    expect(rotated.status).toBe(200);
    const secret2 = rotated.body.data.secretOnce as string;
    expect(secret2).not.toBe(secret1);

    expect((await request(app).get(`/api/v1/checkout/sessions/${sessionId}`).set('Authorization', `Bearer ${secret1}`)).status).toBe(401);
    expect((await request(app).get(`/api/v1/checkout/sessions/${sessionId}`).set('Authorization', `Bearer ${secret2}`)).status).toBe(200);

    await dev.post(`/api/v1/payment-integration/keys/${keyId}/revoke`).set('Origin', ORIGIN).send({});
    expect((await request(app).get(`/api/v1/checkout/sessions/${sessionId}`).set('Authorization', `Bearer ${secret2}`)).status).toBe(401);
  });

  it('handles processor states (SUCCEEDED, FAILED, PENDING, CANCELED, TIMED_OUT), retries, refunds, expiry, and production disable', async () => {
    let now = Date.parse('2026-12-18T12:00:00Z');
    const { app, paymentIntegration } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      now: () => now,
    });

    const profile = await paymentIntegration.registerMerchant(TENANT_A, 'cell_uk_01', 'dev-1', {
      merchantId: 'mer_test_states',
      displayName: 'State Test Merchant',
      kycStatus: 'APPROVED',
      allowedDomains: ['shop.example.test'],
      allowedReturnUrls: ['https://shop.example.test/ok', 'https://shop.example.test/cancel', 'https://shop.example.test/pending'],
    });
    const { secretOnce: secret } = await paymentIntegration.createCredential(TENANT_A, profile.merchantId, 'dev-1', 'Sbx');
    const auth = { Authorization: `Bearer ${secret}` };

    // 1. FAILED -> TIMED_OUT -> Retry SUCCEEDED -> Duplicate charge blocked -> Partial Refund
    const s1 = (await request(app).post('/api/v1/checkout/sessions').set(auth).set('Idempotency-Key', 'idem-state-1').send({
      orderId: 'ORD-S1', amountMinor: 5000, taxMinor: 500, currency: 'GBP', productDescription: 'Item A', customerReference: 'c1',
      successUrl: 'https://shop.example.test/ok', cancelUrl: 'https://shop.example.test/cancel',
    })).body.data.id as string;

    const failPay = await request(app).post(`/api/v1/checkout/hosted/${s1}/pay`).send({ method: 'MOCK_UPI', scenario: 'FAILED' });
    expect(failPay.status).toBe(200);
    expect(failPay.body.data.payment.status).toBe('FAILED');

    const timeoutPay = await request(app).post(`/api/v1/checkout/hosted/${s1}/pay`).send({ method: 'MOCK_UPI', scenario: 'TIMED_OUT' });
    expect(timeoutPay.body.data.payment.status).toBe('TIMED_OUT');
    expect(timeoutPay.body.data.payment.reconciliation.status).toBe('EXCEPTION');

    const okPay = await request(app).post(`/api/v1/checkout/hosted/${s1}/pay`).send({ method: 'MOCK_CARD', scenario: 'SUCCEEDED' });
    expect(okPay.body.data.session.status).toBe('COMPLETE');
    expect(okPay.body.data.payment).toMatchObject({ status: 'SUCCEEDED', retryCount: 2, amountMinor: 5500 });
    expect(okPay.body.data.payment.reconciliation.status).toBe('MATCHED');

    // Duplicate payment refused (409)
    expect((await request(app).post(`/api/v1/checkout/hosted/${s1}/pay`).send({ method: 'MOCK_CARD', scenario: 'SUCCEEDED' })).status).toBe(409);

    // Partial refund + authoritative GET payment
    const paymentId = okPay.body.data.payment.id as string;
    const refRes = await request(app).post(`/api/v1/checkout/payments/${paymentId}/refund`).set(auth).send({ amountMinor: 2000, reason: 'partial_return' });
    expect(refRes.status).toBe(200);
    expect(refRes.body.data).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedAmountMinor: 2000 });
    expect((await request(app).get(`/api/v1/checkout/payments/${paymentId}`).set(auth)).body.data.status).toBe('PARTIALLY_REFUNDED');

    // 2. PENDING + opaque pending redirect URL
    const sPending = (await request(app).post('/api/v1/checkout/sessions').set(auth).set('Idempotency-Key', 'idem-state-2').send({
      orderId: 'ORD-S2', amountMinor: 1200, currency: 'GBP', productDescription: 'Item B', customerReference: 'c2',
      successUrl: 'https://shop.example.test/ok', cancelUrl: 'https://shop.example.test/cancel', pendingUrl: 'https://shop.example.test/pending',
    })).body.data.id as string;
    const pRes = await request(app).post(`/api/v1/checkout/hosted/${sPending}/pay`).send({ method: 'MOCK_NETBANKING', scenario: 'PENDING' });
    expect(pRes.body.data.session.status).toBe('PENDING');
    expect(pRes.body.data.session.redirectUrl).toBe(`https://shop.example.test/pending?session_id=${sPending}&order_ref=ORD-S2&status=pending`);

    // 3. CANCELED
    const sCancel = (await request(app).post('/api/v1/checkout/sessions').set(auth).set('Idempotency-Key', 'idem-state-3').send({
      orderId: 'ORD-S3', amountMinor: 1000, currency: 'GBP', productDescription: 'Item C', customerReference: 'c3',
      successUrl: 'https://shop.example.test/ok', cancelUrl: 'https://shop.example.test/cancel',
    })).body.data.id as string;
    const cRes = await request(app).post(`/api/v1/checkout/hosted/${sCancel}/cancel`).send({});
    expect(cRes.body.data.status).toBe('CANCELED');

    // 4. EXPIRED past TTL
    const sExp = (await request(app).post('/api/v1/checkout/sessions').set(auth).set('Idempotency-Key', 'idem-state-4').send({
      orderId: 'ORD-S4', amountMinor: 1000, currency: 'GBP', productDescription: 'Item D', customerReference: 'c4',
      successUrl: 'https://shop.example.test/ok', cancelUrl: 'https://shop.example.test/cancel', expiresInSeconds: 120,
    })).body.data.id as string;
    now += 121_000;
    expect((await request(app).get(`/api/v1/checkout/hosted/${sExp}`)).body.data.status).toBe('EXPIRED');
    expect((await request(app).post(`/api/v1/checkout/hosted/${sExp}/pay`).send({ method: 'MOCK_CARD', scenario: 'SUCCEEDED' })).status).toBe(409);

    // 5. Production disables sandbox checkout API
    const { app: prodApp } = createApp({
      config: { ...testConfig, production: true },
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
    });
    expect((await request(prodApp).get(`/api/v1/checkout/hosted/${sExp}`)).status).toBe(404);
  });

  it('executes complete Clumsy end-to-end flow: register -> API keys -> SDK session -> hosted pay -> signed webhook w/ retries & replay guard -> return confirmation', async () => {
    const now = Date.parse('2026-12-18T12:30:00Z');
    let webhookAttempt = 0;

    const clumsyRef: { demo?: ReturnType<typeof createClumsyDemoApp> } = {};
    let activeWebhookSecrets: string[] = [];

    const transport = async (_url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => {
      webhookAttempt++;
      // Simulate transient 500 failure on first delivery attempt so backoff retry is proven!
      if (webhookAttempt === 1) return { status: 500 };
      const r = await request(clumsyRef.demo!.app)
        .post('/clumsy/webhooks/zoikopay')
        .set(init.headers)
        .set('Content-Type', 'application/json')
        .send(init.body);
      return { status: r.status };
    };

    const paymentIntegration = new PaymentIntegrationService({
      publicOrigin: 'https://pay.zoikopay.example.test',
      dispatcher: new MerchantWebhookDispatcher({ retryDelaysMs: [0, 10, 20], transport, now: () => now }),
      now: () => now,
    });

    const zoiko = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      paymentIntegration,
      now: () => now,
    });

    // 1. Clumsy registers as a test merchant in Zoiko Pay and obtains sandbox API credentials & webhook secret
    const clumsyProfile = await paymentIntegration.registerMerchant(TENANT_A, 'cell_uk_01', 'clumsy-owner', {
      merchantId: 'mer_clumsy_demo',
      displayName: 'Clumsy Apparel',
      brandColor: '#1d4ed8',
      kycStatus: 'APPROVED',
      allowedDomains: ['clumsy.example.test'],
      allowedReturnUrls: ['https://clumsy.example.test/clumsy/orders'],
    });
    const { secretOnce: clumsySecret } = await paymentIntegration.createCredential(TENANT_A, clumsyProfile.merchantId, 'clumsy-owner', 'Clumsy Backend', 'SANDBOX');
    const hookCreated = await paymentIntegration.addWebhookEndpoint(TENANT_A, clumsyProfile.merchantId, 'clumsy-owner', {
      url: 'https://clumsy.example.test/clumsy/webhooks/zoikopay',
      description: 'Clumsy order fulfillment listener',
      events: ['checkout.session.completed', 'payment.succeeded', 'payment.failed', 'payment.pending', 'payment.refunded', 'checkout.session.expired'],
    });
    activeWebhookSecrets = [hookCreated.signingSecretOnce];

    // Wire Clumsy's server fetch adapter directly to Zoiko Pay Express app (zero external network calls)
    const zoikoFetch: typeof fetch = async (input, init) => {
      const u = new URL(String(input));
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const reqAgent = method === 'POST'
        ? request(zoiko.app).post(u.pathname).set(headers).send(init?.body as string)
        : request(zoiko.app).get(u.pathname).set(headers);
      const res = await reqAgent;
      return new Response(JSON.stringify(res.body), { status: res.status, headers: { 'Content-Type': 'application/json' } });
    };

    const clumsyExpress = createClumsyDemoApp({
      zoikoApiBaseUrl: 'https://pay.zoikopay.example.test',
      secretKey: clumsySecret!,
      webhookSecrets: () => activeWebhookSecrets,
      clumsyOrigin: 'https://clumsy.example.test',
      now: () => now,
      fetchImpl: zoikoFetch,
    });
    clumsyRef.demo = clumsyExpress;

    // Rejects invalid webhook URLs (metadata IPs / non-https external)
    await expect(paymentIntegration.addWebhookEndpoint(TENANT_A, clumsyProfile.merchantId, 'clumsy-owner', {
      url: 'https://169.254.169.254/latest/meta-data',
      description: 'SSRF test',
      events: ['payment.succeeded'],
    })).rejects.toThrow();

    // 2. Clumsy creates order CLUMSY-1001 & clicks Pay with Zoiko Pay -> backend creates Checkout Session
    const orderRes = await request(clumsyExpress.app).post('/clumsy/orders').send({
      orderId: 'CLUMSY-1001',
      productDescription: 'Clumsy Canvas Backpack',
      amountMinor: 4900,
      taxMinor: 980,
      currency: 'GBP',
    });
    expect(orderRes.status).toBe(201);

    const startPay = await request(clumsyExpress.app).post('/clumsy/orders/CLUMSY-1001/pay').send({});
    expect(startPay.status).toBe(200);
    const { sessionId, checkoutUrl } = startPay.body as { sessionId: string; checkoutUrl: string };
    expect(checkoutUrl).toBe(`https://pay.zoikopay.example.test/pay/${sessionId}`);

    // 3. Customer completes simulated payment on Zoiko Pay Hosted Checkout
    const hostedInfo = await request(zoiko.app).get(`/api/v1/checkout/hosted/${sessionId}`);
    expect(hostedInfo.status).toBe(200);
    expect(hostedInfo.body.data).toMatchObject({
      merchantName: 'Clumsy Apparel',
      totalAmountMinor: 5880,
      currency: 'GBP',
    });

    const paid = await request(zoiko.app).post(`/api/v1/checkout/hosted/${sessionId}/pay`).send({
      method: 'MOCK_CARD',
      scenario: 'SUCCEEDED',
      customerEmail: 'buyer@clumsy.example.test',
    });
    expect(paid.status).toBe(200);
    expect(paid.body.data.session.status).toBe('COMPLETE');
    // Redirect carries only opaque session & order reference (no secrets or PII!)
    const redirectUrl = paid.body.data.session.redirectUrl as string;
    expect(redirectUrl).toBe(`https://clumsy.example.test/clumsy/orders/CLUMSY-1001/return?session_id=${sessionId}&order_ref=CLUMSY-1001&status=succeeded`);
    expect(redirectUrl).not.toContain(clumsySecret);

    // 4. Flush outgoing webhook deliveries -> verify Clumsy retried after transient 500, verified HMAC, and updated order to PAID!
    await paymentIntegration.flushWebhooks();
    expect(clumsyExpress.webhookEventsReceived).toEqual(expect.arrayContaining(['payment.succeeded', 'checkout.session.completed']));
    const clumsyOrder = (await request(clumsyExpress.app).get('/clumsy/orders/CLUMSY-1001')).body.order;
    expect(clumsyOrder.status).toBe('PAID');

    // 5. Return endpoint verifies authoritative status via GET /api/v1/checkout/sessions/:id
    const returnRes = await request(clumsyExpress.app).get(`/clumsy/orders/CLUMSY-1001/return?session_id=${sessionId}&order_ref=CLUMSY-1001&status=succeeded`);
    expect(returnRes.status).toBe(200);
    expect(returnRes.body.order.status).toBe('PAID');

    // 6. Webhook replay protection + secret rotation + old signature timestamp rejection
    const sampleBody = JSON.stringify({ id: 'evt_replay_1', type: 'payment.succeeded', data: { order_id: 'CLUMSY-1001' } });
    const goodSig = signWebhookPayload(hookCreated.signingSecretOnce, sampleBody, Math.floor(now / 1000));
    const replayGuard = new WebhookReplayGuard();
    expect(verifyMerchantWebhook({
      signatureHeader: goodSig, rawBody: sampleBody, secrets: activeWebhookSecrets, nowSeconds: Math.floor(now / 1000), replayGuard,
    }).valid).toBe(true);
    expect(verifyMerchantWebhook({
      signatureHeader: goodSig, rawBody: sampleBody, secrets: activeWebhookSecrets, nowSeconds: Math.floor(now / 1000), replayGuard,
    })).toEqual({ valid: false, reason: 'replayed_or_missing_event_id' });

    const rotatedHook = await paymentIntegration.rotateWebhookSecret(TENANT_A, clumsyProfile.merchantId, hookCreated.endpoint.id, 'clumsy-owner');
    activeWebhookSecrets = [rotatedHook.signingSecretOnce, hookCreated.signingSecretOnce];
    expect(verifyMerchantWebhook({
      signatureHeader: goodSig, rawBody: sampleBody, secrets: activeWebhookSecrets, nowSeconds: Math.floor(now / 1000),
    }).valid).toBe(true);
    expect(verifyMerchantWebhook({
      signatureHeader: goodSig, rawBody: sampleBody, secrets: activeWebhookSecrets, nowSeconds: Math.floor(now / 1000) + 601,
    })).toEqual({ valid: false, reason: 'timestamp_outside_tolerance' });

    // 7. Merchant inspects transaction, delivery logs (including retry count > 1 on first delivery), and audit entries in Zoiko Pay
    const deliveries = paymentIntegration.listDeliveries(TENANT_A, clumsyProfile.merchantId);
    expect(deliveries.some(d => d.status === 'DELIVERED' && d.eventType === 'payment.succeeded' && d.attemptCount === 2)).toBe(true);
    expect(paymentIntegration.listAuditLogs(TENANT_A, clumsyProfile.merchantId).some(a => a.action === 'payment.succeeded')).toBe(true);
    expect(paymentIntegration.listPayments(TENANT_A, clumsyProfile.merchantId)[0]?.id).toBeTruthy();

    // Ensure no random uuid unused warning
    expect(randomUUID()).toBeTruthy();
  });
});
