import request from 'supertest';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import { MockSandboxProcessor } from '../src/payments/processor.js';
import { PaymentIntegrationService } from '../src/payments/store.js';
import { IsolatedLocalVaultStore } from '../src/payments/vaultClient.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, testConfig } from './helpers.js';
import { TestDirectory } from './memberships.js';

describe('Phase 2: Isolated Vault, Hosted Fields, Wallets & Capability-Driven Checkout', () => {
  async function setupMerchant() {
    const vault = new IsolatedLocalVaultStore('/api/v1/checkout/hosted/vault/tokens');
    const paymentIntegration = new PaymentIntegrationService({
      publicOrigin: testConfig.publicOrigin,
      processor: new MockSandboxProcessor(),
      vault,
      allowLoopback: false,
    });
    const appDeps = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => Date.now()),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      paymentIntegration,
    });
    const profile = await paymentIntegration.registerMerchant(FIXTURE_IDS.tenants.northwind, 'le_uk', 'op_1', {
      displayName: 'Alpha Shop',
      kycStatus: 'APPROVED',
      allowedDomains: ['checkout.alphashop.example'],
      allowedReturnUrls: ['https://checkout.alphashop.example/done', 'https://checkout.alphashop.example/cancel'],
      allowedCurrencies: ['GBP', 'INR', 'USD'],
      allowedPaymentMethods: ['MOCK_CARD', 'MOCK_UPI', 'MOCK_NETBANKING', 'MOCK_WALLET'],
    });
    const credRes = await paymentIntegration.createCredential(profile.tenantId, profile.merchantId, 'op_1', 'default', 'SANDBOX');
    return { app: appDeps.app, paymentIntegration, vault, profile, sk: credRes.secretOnce! };
  }

  it('enforces domain verification, origin-pinned Hosted Fields, zero PAN/CVV persistence, and single-use replay prevention', async () => {
    const { app, paymentIntegration, profile, sk } = await setupMerchant();

    const s1 = await request(app)
      .post('/api/v1/checkout/sessions')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-p2-card-1')
      .send({
        orderId: 'ord_card_1',
        amountMinor: 4200,
        currency: 'GBP',
        productDescription: 'Cloud Plan',
        customerReference: 'cust_ada',
        successUrl: 'https://checkout.alphashop.example/done',
        cancelUrl: 'https://checkout.alphashop.example/cancel',
      });
    expect(s1.status).toBe(201);
    const cs1 = s1.body.data.id as string;

    // 1. Disallowed third-party domain blocked on token-session mint.
    const badDom = await request(app)
      .post(`/api/v1/checkout/hosted/${cs1}/token-session`)
      .set('Origin', 'https://evil.phishing.example')
      .send({});
    expect(badDom.status).toBe(403);

    // 2. Allowed merchant domain gets tks_ + nonce.
    const tokSess = await request(app)
      .post(`/api/v1/checkout/hosted/${cs1}/token-session`)
      .set('Origin', 'https://checkout.alphashop.example')
      .send({});
    expect(tokSess.status).toBe(201);
    const { tokenSessionId, csrfNonce } = tokSess.body.data as { tokenSessionId: string; csrfNonce: string };
    expect(tokenSessionId).toMatch(/^tks_/);

    // 3. CSP headers restrict frame-ancestors on /embed/hosted-fields.
    const cspCheck = await request(app).get('/embed/hosted-fields?origin=https://checkout.alphashop.example');
    expect(cspCheck.headers['content-security-policy']).toContain("frame-ancestors 'self' https://checkout.alphashop.example");

    // 4. Non-synthetic real-looking Luhn PAN rejected in TEST mode.
    const realPanTry = await request(app)
      .post('/api/v1/checkout/hosted/vault/tokens')
      .set('Origin', 'https://checkout.alphashop.example')
      .set('X-Zoiko-Token-Nonce', csrfNonce)
      .set('X-Zoiko-Tenant-Id', profile.tenantId)
      .send({
        token_session_id: tokenSessionId,
        method_type: 'card',
        card: { number: '4532015112830366', exp_month: 12, exp_year: 2028, cvc: '123' },
      });
    expect(realPanTry.status).toBe(422);

    // 5. Origin spoofing on vault token intake fails closed.
    const spoofTry = await request(app)
      .post('/api/v1/checkout/hosted/vault/tokens')
      .set('Origin', 'https://attacker.example')
      .set('X-Zoiko-Token-Nonce', csrfNonce)
      .set('X-Zoiko-Tenant-Id', profile.tenantId)
      .send({
        token_session_id: tokenSessionId,
        method_type: 'card',
        card: { number: '4242424242424242', exp_month: 12, exp_year: 2028, cvc: '424' },
      });
    expect(spoofTry.status).toBe(403);

    // 6. Synthetic test card tokenizes into pmt_ single-use token without storing PAN/CVC in payment/audit records.
    const okTok = await request(app)
      .post('/api/v1/checkout/hosted/vault/tokens')
      .set('Origin', 'https://checkout.alphashop.example')
      .set('X-Zoiko-Token-Nonce', csrfNonce)
      .set('X-Zoiko-Tenant-Id', profile.tenantId)
      .send({
        token_session_id: tokenSessionId,
        method_type: 'card',
        card: { number: '4242424242424242', exp_month: 12, exp_year: 2028, cvc: '424' },
      });
    expect(okTok.status).toBe(201);
    const pmtRef = okTok.body.token_ref as string;
    expect(pmtRef).toMatch(/^pmt_/);
    expect(okTok.body.summary.last4).toBe('4242');

    // Direct raw PAN on /pay must always be blocked.
    const rawPay = await request(app)
      .post(`/api/v1/checkout/hosted/${cs1}/pay`)
      .send({ method: 'MOCK_CARD', instrumentToken: '4242424242424242', scenario: 'SUCCEEDED' });
    expect(rawPay.status).toBe(400);

    // Valid payment using pmt_ succeeds.
    const pay1 = await request(app)
      .post(`/api/v1/checkout/hosted/${cs1}/pay`)
      .send({ method: 'MOCK_CARD', instrumentToken: pmtRef, scenario: 'SUCCEEDED' });
    expect(pay1.status).toBe(200);
    expect(pay1.body.data.payment.status).toBe('SUCCEEDED');

    // Verify no PAN/CVC appears in payment or audit records.
    const logs = JSON.stringify(paymentIntegration.listAuditLogs(profile.tenantId, s1.body.data.merchantId));
    expect(logs).not.toContain('4242424242424242');
    expect(pay1.body.data.payment.tokenSummary).not.toContain('4242424242424242');

    // 7. Single-use token replay on second checkout session fails closed!
    const s2 = await request(app)
      .post('/api/v1/checkout/sessions')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-p2-card-2')
      .send({
        orderId: 'ord_card_2',
        amountMinor: 1500,
        currency: 'GBP',
        productDescription: 'Replay Test',
        customerReference: 'cust_ada',
        successUrl: 'https://checkout.alphashop.example/done',
        cancelUrl: 'https://checkout.alphashop.example/cancel',
      });
    const replayPay = await request(app)
      .post(`/api/v1/checkout/hosted/${s2.body.data.id}/pay`)
      .send({ method: 'MOCK_CARD', instrumentToken: pmtRef, scenario: 'SUCCEEDED' });
    expect(replayPay.status).toBe(409);
  });

  it('supports capability-driven eligibility (UPI only INR, terminal wallet gating) and saved pm_ rotation & revocation', async () => {
    const { app, paymentIntegration, vault, profile, sk } = await setupMerchant();

    // Terminal initially excludes apple_pay & google_pay; USD session excludes UPI.
    const sUsd = await request(app)
      .post('/api/v1/checkout/sessions')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-p2-usd')
      .send({
        orderId: 'ord_usd_1',
        amountMinor: 2000,
        currency: 'USD',
        productDescription: 'USD Plan',
        customerReference: 'cust_bob',
        successUrl: 'https://checkout.alphashop.example/done',
        cancelUrl: 'https://checkout.alphashop.example/cancel',
      });
    const csUsd = sUsd.body.data.id as string;
    const capUsd = await request(app).get(`/api/v1/checkout/hosted/${csUsd}/capabilities`);
    const upiCapUsd = (capUsd.body.data.availableMethods as Array<{ canonicalMethod: string; enabled: boolean }>)
      .find(m => m.canonicalMethod === 'upi');
    const apCapUsd = (capUsd.body.data.availableMethods as Array<{ canonicalMethod: string; enabled: boolean }>)
      .find(m => m.canonicalMethod === 'apple_pay');
    expect(upiCapUsd?.enabled).toBe(false);
    expect(apCapUsd?.enabled).toBe(false);

    // Paying with canonical upi on USD session fails closed with 403.
    const badUpi = await request(app)
      .post(`/api/v1/checkout/hosted/${csUsd}/pay`)
      .send({ method: 'upi', scenario: 'SUCCEEDED' });
    expect(badUpi.status).toBe(403);

    // Enable apple_pay and google_pay on terminal, create INR session -> both UPI and Apple Pay become enabled.
    await paymentIntegration.updateTerminalConfig(profile.tenantId, profile.merchantId, 'op_1', {
      displayLabel: 'Updated P2',
      statementDescriptor: 'ALPHASHOP',
      mcc: '5999',
      allowedCurrencies: ['GBP', 'USD', 'INR'],
      allowedMethods: ['card', 'upi', 'bank_transfer', 'apple_pay', 'google_pay'],
      defaultCaptureMethod: 'AUTOMATIC',
      preferredConnectorId: 'mockpsp-sandbox',
      fallbackConnectorIds: ['direct-bank-sim', 'domestic-rail-sim'],
      maxRetryAttempts: 2,
      liveEnabled: false,
      paymentsEnabled: false,
      status: 'ACTIVE',
    });

    const sInr = await request(app)
      .post('/api/v1/checkout/sessions')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-p2-inr')
      .send({
        orderId: 'ord_inr_1',
        amountMinor: 50000,
        currency: 'INR',
        productDescription: 'India Plan',
        customerReference: 'cust_bob',
        successUrl: 'https://checkout.alphashop.example/done',
        cancelUrl: 'https://checkout.alphashop.example/cancel',
      });
    const csInr = sInr.body.data.id as string;
    const capInr = await request(app).get(`/api/v1/checkout/hosted/${csInr}/capabilities`);
    const methodsInr = capInr.body.data.availableMethods as Array<{ canonicalMethod: string; enabled: boolean }>;
    expect(methodsInr.find(m => m.canonicalMethod === 'upi')?.enabled).toBe(true);
    // Terminal allows Apple Pay, but without the Apple Pay merchant certificate and processor credentials it stays
    // disabled with a stated reason (full Apple Pay flows: test/applePay.test.ts).
    const apInr = methodsInr.find(m => m.canonicalMethod === 'apple_pay') as { enabled: boolean; reasonIfDisabled?: string };
    expect(apInr.enabled).toBe(false);
    expect(apInr.reasonIfDisabled).toMatch(/merchant certificate and payment processor credentials/);
    expect(capInr.body.data.walletCapabilities.applePay).toMatchObject({ available: false });

    const tokSess = await request(app)
      .post(`/api/v1/checkout/hosted/${csInr}/token-session`)
      .set('Origin', 'https://checkout.alphashop.example')
      .send({});
    const { tokenSessionId, csrfNonce } = tokSess.body.data as { tokenSessionId: string; csrfNonce: string };

    const apCipher = Buffer.from('apple-pay-sandbox-cipher-bytes-0123');

    // Apple Pay is not an enabled method for this token session, and a forged envelope is never accepted.
    const badWallet = await request(app)
      .post('/api/v1/checkout/hosted/vault/tokens')
      .set('Origin', 'https://checkout.alphashop.example')
      .set('X-Zoiko-Token-Nonce', csrfNonce)
      .set('X-Zoiko-Tenant-Id', profile.tenantId)
      .send({
        token_session_id: tokenSessionId,
        method_type: 'apple_pay',
        apple_pay: {
          transactionIdentifier: 'tx_ap_sbx',
          paymentMethod: { displayName: 'Visa 4242', network: 'Visa', type: 'credit' },
          paymentData: {
            version: 'EC_v1',
            data: apCipher.toString('base64'),
            signature: Buffer.from('tampered').toString('base64'),
            header: { ephemeralPublicKey: 'ephem_k', publicKeyHash: 'pkh', transactionId: 'tx_ap_sbx' },
          },
        },
      });
    expect(badWallet.status).toBe(400);

    // Save reusable card method (pm_), rotate KEK, pay once, revoke, then verify next attempt fails closed.
    const saveTok = await request(app)
      .post('/api/v1/checkout/hosted/vault/tokens')
      .set('Origin', 'https://checkout.alphashop.example')
      .set('X-Zoiko-Token-Nonce', csrfNonce)
      .set('X-Zoiko-Tenant-Id', profile.tenantId)
      .send({
        token_session_id: tokenSessionId,
        method_type: 'card',
        save_for_future: true,
        consent_purpose: 'Customer checkout save-card preference',
        card: { number: '5555555555554444', exp_month: 12, exp_year: 2028, cvc: '555' },
      });
    expect(saveTok.status).toBe(201);
    const pmId = saveTok.body.payment_method_id as string;
    expect(pmId).toMatch(/^pm_/);

    const rotated = await vault.rotateActiveKek();
    expect(rotated.rewrappedCount).toBeGreaterThanOrEqual(1);

    const paySaved = await request(app)
      .post(`/api/v1/checkout/hosted/${csInr}/pay`)
      .send({ method: 'MOCK_CARD', instrumentToken: pmId, scenario: 'SUCCEEDED' });
    expect(paySaved.status).toBe(200);

    // Revoke pm_ on checkout and verify next session using same pm_ is denied.
    const revRes = await request(app).post(`/api/v1/checkout/hosted/${csInr}/saved-methods/${pmId}/revoke`).send({});
    expect(revRes.status).toBe(200);
    const payAfterRevoke = await request(app)
      .post(`/api/v1/checkout/hosted/${csUsd}/pay`)
      .send({ method: 'MOCK_CARD', instrumentToken: pmId, scenario: 'SUCCEEDED' });
    expect(payAfterRevoke.status).toBe(409);

    // Tampered Google Pay expired intermediate key also fails closed.
    const tokSess2 = await request(app)
      .post(`/api/v1/checkout/hosted/${csUsd}/token-session`)
      .set('Origin', 'https://checkout.alphashop.example')
      .send({});
    const gpExpired = await request(app)
      .post('/api/v1/checkout/hosted/vault/tokens')
      .set('Origin', 'https://checkout.alphashop.example')
      .set('X-Zoiko-Token-Nonce', tokSess2.body.data.csrfNonce)
      .set('X-Zoiko-Tenant-Id', profile.tenantId)
      .send({
        token_session_id: tokSess2.body.data.tokenSessionId,
        method_type: 'google_pay',
        google_pay: {
          protocolVersion: 'ECv2',
          signature: 'sig',
          signedMessage: '{"encryptedMessage":"a","ephemeralPublicKey":"b","tag":"c"}',
          intermediateSigningKey: {
            signedKey: JSON.stringify({ keyValue: 'k', keyExpiration: String(Date.now() - 60_000) }),
            signatures: ['s1'],
          },
        },
      });
    expect(gpExpired.status).toBe(422);
  });
});
