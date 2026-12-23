import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import { AppError } from '../src/types/errors.js';
import { loadApplePayConfig, type ApplePayConfig } from '../src/payments/applepay/config.js';
import {
  deterministicUuid,
  type ApplePayExecution,
  type ExecutionIntentSnapshot,
  type ExecutionRefundSnapshot,
  type ExecutionScope,
} from '../src/payments/applepay/execution.js';
import { checkValidationUrl, requestMerchantSession, type MerchantSessionTransport } from '../src/payments/applepay/merchantSession.js';
import {
  APPLE_ROOT_CA_G3_PEM,
  APPLE_ROOT_CA_G3_SHA256,
  parseApplePayToken,
  verifyApplePayToken,
} from '../src/payments/applepay/token.js';
import { GoApplePayExecution, GoExecutionClient } from '../src/payments/goEngine.js';
import { MockSandboxProcessor } from '../src/payments/processor.js';
import { minorToDecimal, PaymentIntegrationService } from '../src/payments/store.js';
import { IsolatedLocalVaultStore } from '../src/payments/vaultClient.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, testConfig } from './helpers.js';
import { TestDirectory } from './memberships.js';

const FIX = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'applepay');
const readJson = <T>(f: string) => JSON.parse(readFileSync(path.join(FIX, f), 'utf8')) as T;
const TEST_ROOT = readFileSync(path.join(FIX, 'test-root.pem'), 'utf8');
const UNTRUSTED_ROOT = readFileSync(path.join(FIX, 'untrusted-root.pem'), 'utf8');
const SIGNED_AT = new Date(readJson<{ signingTime: string }>('meta.json').signingTime);
const NOW = new Date(SIGNED_AT.getTime() + 60_000);
const TOKENS = readJson<Array<Record<string, unknown>>>('tokens.json');
const CHECKOUT_HOST = 'checkout.alphashop.example';
const ORIGIN = `https://${CHECKOUT_HOST}`;
const ENGINE_ID = 'ZOIKO_GO_EXECUTION_APPLE_PAY';

const appleCfg: ApplePayConfig = {
  merchantIdentifier: 'merchant.com.zoikopay.test',
  displayName: 'Alpha Shop',
  domain: CHECKOUT_HOST,
  countryCode: 'GB',
  supportedNetworks: ['visa', 'masterCard'],
  merchantCapabilities: ['supports3DS'],
  identityCertPem: 'TEST-CERT',
  identityKeyPem: 'TEST-KEY',
};

/**
 * Stands in for the isolated Go vault (cmd/vault) in these BFF tests: same token verification, reported as the
 * remote D3 vault so Apple Pay readiness can be exercised. The real Go vault is covered by the Go integration tests.
 */
class GoVaultDouble extends IsolatedLocalVaultStore {
  override readonly kind = 'remote-go' as const;
}

type AuthOutcome = 'authorized' | 'declined' | 'unknown' | 'pending' | 'engine_down';

/**
 * Test double of the Go execution engine's contract (BC-03 + BC-04), NOT a payment simulator in the product: it
 * keeps BC-03's rules that matter to the BFF (idempotency keys, single-use token bound to one intent, refundable
 * cap) and records every call that would reach the processor. Outcomes the processor reports later through BC-04
 * webhooks are applied with settle()/settleRefund(). Real processor behaviour is covered by the Go tests
 * (adyen_test.go, applepay_integration_test.go).
 */
class EngineDouble implements ApplePayExecution {
  readonly id = ENGINE_ID;
  available = true;
  authOutcomes: AuthOutcome[] = [];
  captureOutcome: 'confirmed' | 'pending' | 'declined' = 'pending';
  cancelOutcome: 'confirmed' | 'pending' = 'pending';
  readonly processorCalls: Array<{ op: 'authorize' | 'capture' | 'cancel' | 'refund'; intentId: string; amountMinor?: number }> = [];
  private readonly keys = new Map<string, string>();
  private readonly keyBodies = new Map<string, string>();
  private readonly intents = new Map<string, ExecutionIntentSnapshot>();
  private readonly refunds = new Map<string, ExecutionRefundSnapshot & { intentId: string }>();
  private n = 0;

  constructor(private readonly vault: IsolatedLocalVaultStore) {}

  async applePayProcessorAvailable(): Promise<boolean> {
    return this.available;
  }

  async authorizeApplePay(scope: ExecutionScope, req: Parameters<ApplePayExecution['authorizeApplePay']>[1]) {
    const createKey = deterministicUuid(`${req.seed}:create`);
    const bodyDigest = JSON.stringify([req.tokenRef, req.amountMinor, req.currency, req.manualCapture]);
    // Like BC-03: the same key with a different request is an idempotency conflict, never a second intent.
    if (this.keyBodies.has(createKey) && this.keyBodies.get(createKey) !== bodyDigest) {
      throw new AppError(409, 'INVALID_STATE', 'Idempotency key reused with a different request.');
    }
    this.keyBodies.set(createKey, bodyDigest);
    let id = this.keys.get(createKey);
    if (!id) {
      id = `pi_test_${++this.n}`;
      // BC-03 consumes the single-use token for this intent only (a second intent is refused).
      await this.vault.verifyOrConsume(scope.tenantId, scope.merchantId, req.tokenRef, id);
      this.keys.set(createKey, id);
      this.intents.set(id, { intentId: id, status: 'requires_confirmation', operationResolution: null, amountMinor: req.amountMinor, amountCapturedMinor: 0, currency: req.currency });
    }
    const snap = this.intents.get(id)!;
    const confirmKey = deterministicUuid(`${req.seed}:confirm:${id}`);
    if (!this.keys.has(confirmKey)) {
      this.keys.set(confirmKey, id);
      const outcome = this.authOutcomes.shift() ?? 'authorized';
      this.processorCalls.push({ op: 'authorize', intentId: id, amountMinor: req.amountMinor });
      if (outcome === 'authorized') {
        Object.assign(snap, req.manualCapture
          ? { status: 'requires_capture', operationResolution: 'certain_positive' }
          : { status: 'succeeded', operationResolution: 'certain_positive', amountCapturedMinor: req.amountMinor });
      } else if (outcome === 'declined') {
        Object.assign(snap, { status: 'failed', operationResolution: 'certain_negative' });
      } else {
        Object.assign(snap, { status: 'processing', operationResolution: outcome === 'pending' ? 'pending' : 'unknown' });
      }
      if (outcome === 'engine_down') return { kind: 'UNKNOWN' as const, intentId: id, reason: 'The payment engine did not confirm the outcome.' };
    }
    return { kind: 'SNAPSHOT' as const, snapshot: structuredClone(snap) };
  }

  async getIntent(_scope: ExecutionScope, intentId: string) {
    const snap = this.intents.get(intentId);
    if (!snap) throw new AppError(404, 'NOT_FOUND', 'No such payment intent.');
    return structuredClone(snap);
  }

  async captureIntent(_scope: ExecutionScope, intentId: string, amountMinor: number, seed: string) {
    const key = deterministicUuid(`${seed}:capture:${intentId}`);
    const snap = this.intents.get(intentId)!;
    if (!this.keys.has(key)) {
      if (snap.status !== 'requires_capture' || snap.operationResolution === 'pending') throw new AppError(409, 'INVALID_STATE', 'Intent cannot be captured.');
      this.keys.set(key, intentId);
      this.processorCalls.push({ op: 'capture', intentId, amountMinor });
      if (this.captureOutcome === 'confirmed') Object.assign(snap, { status: 'succeeded', operationResolution: 'certain_positive', amountCapturedMinor: amountMinor });
      else Object.assign(snap, { operationResolution: this.captureOutcome === 'pending' ? 'pending' : 'certain_negative' });
    }
    return structuredClone(snap);
  }

  async cancelIntent(_scope: ExecutionScope, intentId: string, seed: string) {
    const key = deterministicUuid(`${seed}:cancel:${intentId}`);
    const snap = this.intents.get(intentId)!;
    if (!this.keys.has(key)) {
      if (snap.status !== 'requires_capture') throw new AppError(409, 'INVALID_STATE', 'Intent cannot be canceled.');
      this.keys.set(key, intentId);
      this.processorCalls.push({ op: 'cancel', intentId });
      Object.assign(snap, this.cancelOutcome === 'confirmed' ? { status: 'canceled', operationResolution: 'certain_positive' } : { operationResolution: 'pending' });
    }
    return structuredClone(snap);
  }

  async refundIntent(_scope: ExecutionScope, intentId: string, amountMinor: number, _reason: string, seed: string) {
    const key = deterministicUuid(`${seed}:refund:${intentId}`);
    const existing = this.keys.get(key);
    if (existing) return structuredClone(this.refunds.get(existing)!);
    const snap = this.intents.get(intentId)!;
    const reserved = [...this.refunds.values()].filter(r => r.intentId === intentId && r.status !== 'failed').reduce((a, r) => a + r.amountMinor, 0);
    if (reserved + amountMinor > snap.amountCapturedMinor) throw new AppError(409, 'INVALID_STATE', 'Refund exceeds the refundable amount.');
    const id = `re_test_${++this.n}`;
    this.keys.set(key, id);
    this.refunds.set(id, { refundId: id, intentId, status: 'pending', amountMinor });
    this.processorCalls.push({ op: 'refund', intentId, amountMinor });
    return { refundId: id, status: 'pending', amountMinor };
  }

  async getRefund(_scope: ExecutionScope, refundId: string) {
    return structuredClone(this.refunds.get(refundId)!);
  }

  /** A processor webhook reached BC-04 and BC-03 applied it. */
  settle(intentId: string, patch: Partial<ExecutionIntentSnapshot>) {
    Object.assign(this.intents.get(intentId)!, patch);
  }

  settleRefund(refundId: string, status: 'succeeded' | 'failed') {
    this.refunds.get(refundId)!.status = status;
  }

  count(op: string) {
    return this.processorCalls.filter(c => c.op === op).length;
  }
}

async function setup(opts: { captureMethod?: 'AUTOMATIC' | 'MANUAL'; merchantSession?: MerchantSessionTransport; localVault?: boolean; noEngine?: boolean } = {}) {
  const vault = opts.localVault ? new IsolatedLocalVaultStore('/api/v1/checkout/hosted/vault/tokens') : new GoVaultDouble('/api/v1/checkout/hosted/vault/tokens');
  vault.setApplePayVerificationForTests({ trustedRootsPem: [TEST_ROOT], now: () => NOW.getTime() });
  const engine = new EngineDouble(vault);
  const paymentIntegration = new PaymentIntegrationService({
    publicOrigin: testConfig.publicOrigin,
    processor: new MockSandboxProcessor(),
    vault,
    allowLoopback: false,
    applePay: {
      config: appleCfg,
      ...(opts.noEngine ? {} : { execution: engine }),
      domainAssociation: 'TEST-DOMAIN-ASSOCIATION',
      missing: [],
      merchantSessionTransport: opts.merchantSession ?? (async () => ({ status: 200, body: JSON.stringify({ merchantSessionIdentifier: 'SSH_TEST', signature: 'sig' }) })),
    },
  });
  const { app } = createApp({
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
    allowedDomains: [CHECKOUT_HOST],
    allowedReturnUrls: [`${ORIGIN}/done`, `${ORIGIN}/cancel`],
    allowedCurrencies: ['GBP', 'INR', 'USD'],
    allowedPaymentMethods: ['MOCK_CARD', 'MOCK_WALLET'],
  });
  await paymentIntegration.updateTerminalConfig(profile.tenantId, profile.merchantId, 'op_1', {
    displayLabel: 'Alpha Apple Pay',
    statementDescriptor: 'ALPHASHOP',
    mcc: '5999',
    allowedCurrencies: ['GBP', 'USD', 'INR'],
    allowedMethods: ['card', 'apple_pay'],
    defaultCaptureMethod: opts.captureMethod ?? 'AUTOMATIC',
    preferredConnectorId: 'mockpsp-sandbox',
    fallbackConnectorIds: [],
    maxRetryAttempts: 2,
    liveEnabled: false,
    paymentsEnabled: false,
    status: 'ACTIVE',
  });
  const cred = await paymentIntegration.createCredential(profile.tenantId, profile.merchantId, 'op_1', 'default', 'SANDBOX');
  const sk = cred.secretOnce!;
  let order = 0;
  let tokenIdx = 0;

  async function newSession(amountMinor = 4200) {
    order++;
    const res = await request(app)
      .post('/api/v1/checkout/sessions')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', `idem-ap-${order}-${Math.random().toString(16).slice(2)}`)
      .send({
        orderId: `ord_ap_${order}`,
        amountMinor,
        currency: 'GBP',
        productDescription: 'Cloud Plan',
        customerReference: 'cust_ap',
        successUrl: `${ORIGIN}/done`,
        cancelUrl: `${ORIGIN}/cancel`,
      });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  }

  async function tokenize(sessionId: string, token = TOKENS[tokenIdx++]) {
    const ts = await request(app).post(`/api/v1/checkout/hosted/${sessionId}/token-session`).set('Origin', ORIGIN).send({});
    expect(ts.status).toBe(201);
    return request(app)
      .post('/api/v1/checkout/hosted/vault/tokens')
      .set('Origin', ORIGIN)
      .set('X-Zoiko-Token-Nonce', ts.body.data.csrfNonce)
      .set('X-Zoiko-Tenant-Id', profile.tenantId)
      .send({ token_session_id: ts.body.data.tokenSessionId, method_type: 'apple_pay', apple_pay: token });
  }

  async function payWithApplePay(sessionId: string, idem?: string) {
    const tok = await tokenize(sessionId);
    expect(tok.status).toBe(201);
    const req = request(app).post(`/api/v1/checkout/hosted/${sessionId}/pay`);
    if (idem) req.set('Idempotency-Key', idem);
    return req.send({ method: 'apple_pay', instrumentToken: tok.body.token_ref });
  }

  const payment = (id: string) => paymentIntegration.getMerchantPayment(profile.tenantId, profile.merchantId, id);
  return { app, paymentIntegration, vault, engine, profile, sk, newSession, tokenize, payWithApplePay, payment };
}

describe('Apple Pay token verification (detached PKCS #7, Apple chain, signing time)', () => {
  const valid = () => parseApplePayToken(readJson('token.json'));

  it('pins Apple Root CA - G3 by its published SHA-256 fingerprint', () => {
    expect(new X509Certificate(APPLE_ROOT_CA_G3_PEM).fingerprint256).toBe(APPLE_ROOT_CA_G3_SHA256);
    expect(new X509Certificate(APPLE_ROOT_CA_G3_PEM).subject).toContain('CN=Apple Root CA - G3');
  });

  it('accepts a correctly signed token and reads only real card details', () => {
    const v = verifyApplePayToken(valid(), { trustedRootsPem: [TEST_ROOT], now: NOW });
    expect(v.last4).toBe('0224');
    expect(v.network).toBe('visa');
    expect(v.signingTime.toISOString()).toBe(SIGNED_AT.toISOString());
  });

  it('rejects tokens whose chain does not end at a trusted root (Apple root only by default)', () => {
    expect(() => verifyApplePayToken(valid(), { now: NOW })).toThrow(/trusted Apple Pay root/);
    expect(() => verifyApplePayToken(valid(), { trustedRootsPem: [UNTRUSTED_ROOT], now: NOW })).toThrow(/trusted Apple Pay root/);
  });

  it('rejects a leaf certificate without the Apple Pay marker OID', () => {
    expect(() => verifyApplePayToken(parseApplePayToken(readJson('token-no-leaf-marker.json')), { trustedRootsPem: [TEST_ROOT], now: NOW }))
      .toThrow(/marker OID/);
  });

  it('rejects tampered data, transaction ids and signatures', () => {
    for (const mutate of [
      (t: ReturnType<typeof valid>) => { t.paymentData.data = Buffer.from('x'.repeat(96)).toString('base64'); },
      (t: ReturnType<typeof valid>) => { t.paymentData.header.applicationData = 'ab'.repeat(32); },
      (t: ReturnType<typeof valid>) => { t.paymentData.header.ephemeralPublicKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64'); },
    ]) {
      const t = valid();
      mutate(t);
      expect(() => verifyApplePayToken(t, { trustedRootsPem: [TEST_ROOT], now: NOW })).toThrow(/does not match the signed digest/);
    }
    const t = valid();
    t.transactionIdentifier = 'AB'.repeat(32);
    expect(() => verifyApplePayToken(t, { trustedRootsPem: [TEST_ROOT], now: NOW })).toThrow(/transactionIdentifier/);
    const s = valid();
    const sig = Buffer.from(s.paymentData.signature, 'base64');
    sig[sig.length - 5] = (sig[sig.length - 5] ?? 0) ^ 0xff;
    s.paymentData.signature = sig.toString('base64');
    expect(() => verifyApplePayToken(s, { trustedRootsPem: [TEST_ROOT], now: NOW })).toThrow();
  });

  it('rejects tokens signed more than five minutes from now (replay)', () => {
    expect(() => verifyApplePayToken(valid(), { trustedRootsPem: [TEST_ROOT], now: new Date(SIGNED_AT.getTime() + 5 * 60_000 + 1000) }))
      .toThrow(/signing time/);
    expect(() => verifyApplePayToken(valid(), { trustedRootsPem: [TEST_ROOT], now: new Date(SIGNED_AT.getTime() - 6 * 60_000) }))
      .toThrow(/signing time/);
  });

  it('rejects malformed envelopes', () => {
    expect(() => parseApplePayToken({ paymentData: { version: 'EC_v2', header: {} } })).toThrow(/version/);
    const t = valid();
    t.paymentData.signature = 'not base64!';
    expect(() => verifyApplePayToken(t, { trustedRootsPem: [TEST_ROOT], now: NOW })).toThrow(/Base64/);
  });
});

describe('Apple Pay merchant validation', () => {
  it('accepts only Apple sandbox gateways in TEST and refuses production and foreign hosts', () => {
    expect(checkValidationUrl('https://apple-pay-gateway-cert.apple.com/paymentservices/startSession').hostname).toBe('apple-pay-gateway-cert.apple.com');
    expect(checkValidationUrl('https://cn-apple-pay-gateway-cert.apple.com/paymentservices/paymentSession').hostname).toBe('cn-apple-pay-gateway-cert.apple.com');
    expect(() => checkValidationUrl('https://apple-pay-gateway.apple.com/paymentservices/startSession')).toThrow(/Production/);
    expect(() => checkValidationUrl('https://evil.example/paymentservices/startSession')).toThrow(/not an Apple Pay gateway/);
    expect(() => checkValidationUrl('http://apple-pay-gateway-cert.apple.com/paymentservices/startSession')).toThrow(/HTTPS/);
    expect(() => checkValidationUrl('https://apple-pay-gateway-cert.apple.com.evil.example/paymentservices/x')).toThrow();
    expect(() => checkValidationUrl('https://apple-pay-gateway-cert.apple.com/other')).toThrow(/path/);
  });

  it('sends the documented request body and requires the configured domain as origin', async () => {
    let sent: { url: string; body: Record<string, unknown> } | undefined;
    const transport: MerchantSessionTransport = async (url, body) => {
      sent = { url: url.toString(), body: JSON.parse(body) as Record<string, unknown> };
      return { status: 200, body: '{"merchantSessionIdentifier":"SSH1"}' };
    };
    const out = await requestMerchantSession('https://apple-pay-gateway-cert.apple.com/paymentservices/startSession', ORIGIN, appleCfg, transport);
    expect(out).toEqual({ merchantSessionIdentifier: 'SSH1' });
    expect(sent?.body).toEqual({ merchantIdentifier: 'merchant.com.zoikopay.test', displayName: 'Alpha Shop', initiative: 'web', initiativeContext: CHECKOUT_HOST });
    await expect(requestMerchantSession('https://apple-pay-gateway-cert.apple.com/paymentservices/startSession', 'https://other.example', appleCfg, transport))
      .rejects.toThrow(/not enabled for this checkout domain/);
    await expect(requestMerchantSession('https://apple-pay-gateway-cert.apple.com/paymentservices/startSession', ORIGIN, appleCfg, async () => ({ status: 400, body: '{}' })))
      .rejects.toThrow(/refused by Apple/);
  });
});

describe('Apple Pay configuration stays disabled without real credentials', () => {
  it('lists what is missing and never enables in production', () => {
    const none = loadApplePayConfig({});
    expect(none.config).toBeUndefined();
    expect(none.missing.join(' ')).toMatch(/ZP_APPLE_PAY_MERCHANT_ID/);
    expect(none.missing.join(' ')).toMatch(/Merchant Identity certificate/);
    expect(loadApplePayConfig({}, true).missing[0]).toMatch(/LIVE is disabled/);
  });

  it('requires private key files and loads a complete configuration', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ap-cfg-'));
    const cert = path.join(dir, 'merchant_id.pem');
    const key = path.join(dir, 'merchant_id.key');
    writeFileSync(cert, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
    writeFileSync(key, '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n');
    chmodSync(key, 0o644);
    const env = {
      ZP_APPLE_PAY_MERCHANT_ID: 'merchant.com.zoikopay.test',
      ZP_APPLE_PAY_DISPLAY_NAME: 'Zoiko Pay TEST',
      ZP_APPLE_PAY_DOMAIN: CHECKOUT_HOST,
      ZP_APPLE_PAY_COUNTRY_CODE: 'gb',
      ZP_APPLE_PAY_MERCHANT_CERT_FILE: cert,
      ZP_APPLE_PAY_MERCHANT_KEY_FILE: key,
    };
    expect(loadApplePayConfig(env).missing.join(' ')).toMatch(/chmod 600/);
    chmodSync(key, 0o600);
    const ok = loadApplePayConfig(env);
    expect(ok.missing).toEqual([]);
    expect(ok.config).toMatchObject({ countryCode: 'GB', supportedNetworks: ['visa', 'masterCard', 'amex'], merchantCapabilities: ['supports3DS'] });
  });
});

describe('Apple Pay readiness: disabled until the Go engine, Go vault and a processor are all configured', () => {
  const applePayCap = async (t: Awaited<ReturnType<typeof setup>>, cs: string) => {
    const cap = await request(t.app).get(`/api/v1/checkout/hosted/${cs}/capabilities`);
    return cap.body.data.availableMethods.find((m: { canonicalMethod: string }) => m.canonicalMethod === 'apple_pay') as { enabled: boolean; reasonIfDisabled?: string };
  };

  it('stays disabled with the in-process vault (Apple Pay data must live in the isolated Go vault)', async () => {
    const t = await setup({ localVault: true });
    const cs = await t.newSession();
    const cap = await applePayCap(t, cs);
    expect(cap.enabled).toBe(false);
    expect(cap.reasonIfDisabled).toMatch(/isolated Go vault/);
    expect(t.paymentIntegration.applePayStatus()).toMatchObject({ ready: false });
  });

  it('stays disabled without the Go execution engine', async () => {
    const t = await setup({ noEngine: true });
    const cs = await t.newSession();
    const cap = await applePayCap(t, cs);
    expect(cap.enabled).toBe(false);
    expect(cap.reasonIfDisabled).toMatch(/Go execution engine/);
  });

  it('stays disabled while the engine has no Apple Pay processor registered, and refuses payment', async () => {
    const t = await setup();
    t.engine.available = false;
    const cs = await t.newSession();
    const cap = await applePayCap(t, cs);
    expect(cap.enabled).toBe(false);
    expect(cap.reasonIfDisabled).toMatch(/no Apple Pay payment processor registered/);
    const tok = await t.tokenize(cs);
    const pay = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'apple_pay', instrumentToken: tok.body.token_ref });
    expect(pay.status).toBe(403);
    expect(t.engine.processorCalls).toHaveLength(0);
  });
});

describe('Apple Pay checkout through the Go execution engine (BFF never contacts a processor)', () => {
  it('advertises Apple Pay with a server-priced payment request and validates the merchant', async () => {
    const t = await setup();
    const cs = await t.newSession(4250);
    const cap = await request(t.app).get(`/api/v1/checkout/hosted/${cs}/capabilities`);
    expect(cap.body.data.availableMethods.find((m: { canonicalMethod: string }) => m.canonicalMethod === 'apple_pay').enabled).toBe(true);
    expect(cap.body.data.walletCapabilities.applePay).toMatchObject({
      available: true,
      paymentRequest: { countryCode: 'GB', currencyCode: 'GBP', supportedNetworks: ['visa', 'masterCard'], merchantCapabilities: ['supports3DS'], total: { label: 'Alpha Shop', amount: '42.50', type: 'final' } },
    });
    const ms = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/apple-pay/merchant-session`).set('Origin', ORIGIN)
      .send({ validationURL: 'https://apple-pay-gateway-cert.apple.com/paymentservices/startSession' });
    expect(ms.status).toBe(200);
    expect(ms.body.data.merchantSession).toEqual({ merchantSessionIdentifier: 'SSH_TEST', signature: 'sig' });
    const prod = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/apple-pay/merchant-session`).set('Origin', ORIGIN)
      .send({ validationURL: 'https://apple-pay-gateway.apple.com/paymentservices/startSession' });
    expect(prod.status).toBe(403);
    const wk = await request(t.app).get('/.well-known/apple-developer-merchantid-domain-association');
    expect(wk.status).toBe(200);
    expect(wk.text).toBe('TEST-DOMAIN-ASSOCIATION');
    expect(t.paymentIntegration.applePayStatus()).toMatchObject({ ready: true, execution: ENGINE_ID, liveCertificatesActive: false });
  });

  it('has no processor webhook route in the BFF (processor webhooks go to BC-04)', async () => {
    const t = await setup();
    const res = await request(t.app).post('/api/v1/payments/providers/adyen/webhook').send({ live: 'false', notificationItems: [] });
    expect([403, 404]).toContain(res.status);
    expect(res.text).not.toBe('[accepted]');
  });

  it('requires a verified Apple Pay vault token and refuses outcome simulation, forged, replayed and card tokens', async () => {
    const t = await setup();
    const cs = await t.newSession();
    const noToken = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'apple_pay' });
    expect(noToken.status).toBe(400);
    expect(noToken.body.title).toMatch(/verified Apple Pay token/);
    const simulated = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'apple_pay', scenario: 'SUCCEEDED' });
    expect(simulated.status).toBe(400);

    const forged = structuredClone(TOKENS[0]!) as { paymentData: { data: string } };
    forged.paymentData.data = Buffer.from('forged'.repeat(16)).toString('base64');
    expect((await t.tokenize(cs, forged)).status).toBe(422);

    const first = await t.tokenize(cs, TOKENS[1]);
    expect(first.status).toBe(201);
    expect(first.body.summary).toEqual({ methodType: 'apple_pay', brand: 'visa', last4: '0224', funding: 'debit', walletNetwork: 'visa' });
    expect((await t.tokenize(cs, TOKENS[1])).status).toBe(409);

    const ts = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/token-session`).set('Origin', ORIGIN).send({});
    const card = await request(t.app).post('/api/v1/checkout/hosted/vault/tokens').set('Origin', ORIGIN)
      .set('X-Zoiko-Token-Nonce', ts.body.data.csrfNonce).set('X-Zoiko-Tenant-Id', t.profile.tenantId)
      .send({ token_session_id: ts.body.data.tokenSessionId, method_type: 'card', card: { number: '4242424242424242', exp_month: 12, exp_year: 2030 } });
    const cardAsApple = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'apple_pay', instrumentToken: card.body.token_ref });
    expect(cardAsApple.status).toBe(400);
    expect(t.engine.processorCalls).toHaveLength(0);
  });

  it('pays with automatic capture, replays the same Idempotency-Key and never reuses a token', async () => {
    const t = await setup();
    const cs = await t.newSession(4200);
    const tok = await t.tokenize(cs);
    const body = { method: 'apple_pay', instrumentToken: tok.body.token_ref as string };
    const pay = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).set('Idempotency-Key', 'idem-pay-0001').send(body);
    expect(pay.status).toBe(200);
    const payment = pay.body.data.payment;
    expect(payment).toMatchObject({ status: 'SUCCEEDED', processorName: ENGINE_ID, simulated: false, captureMethod: 'AUTOMATIC', capturedAmountMinor: 4200 });
    expect(payment.processorReference).toMatch(/^pi_/);
    expect(payment.scenario).toBeUndefined();
    expect(payment.tokenSummary).toMatch(/visa ••••0224/);
    expect(pay.body.data.session.status).toBe('COMPLETE');
    // Executed by the TEST processor through the engine: not labelled as a sandbox simulation.
    expect(pay.body.data.session.simulated).toBe(false);
    expect((await request(t.app).get(`/api/v1/checkout/hosted/${cs}`)).body.data.simulated).toBe(false);

    const replay = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).set('Idempotency-Key', 'idem-pay-0001').send(body);
    expect(replay.status).toBe(200);
    expect(replay.body.data.payment.id).toBe(payment.id);
    const conflict = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).set('Idempotency-Key', 'idem-pay-0001')
      .send({ ...body, customerEmail: 'other@example.test' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(t.engine.count('authorize')).toBe(1);

    // The engine refuses the consumed single-use token on another checkout.
    const cs2 = await t.newSession(4200);
    const reuse = await request(t.app).post(`/api/v1/checkout/hosted/${cs2}/pay`).send(body);
    expect(reuse.status).toBe(409);
    expect(t.engine.count('authorize')).toBe(1);
  });

  it('blocks a concurrent second payment on the same checkout (one processor authorization)', async () => {
    const t = await setup();
    const cs = await t.newSession();
    const a = await t.tokenize(cs);
    const b = await t.tokenize(cs);
    const [p1, p2] = await Promise.all([
      request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'apple_pay', instrumentToken: a.body.token_ref }),
      request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'apple_pay', instrumentToken: b.body.token_ref }),
    ]);
    expect([p1.status, p2.status].sort()).toEqual([200, 409]);
    expect(t.engine.count('authorize')).toBe(1);
  });

  it('lets only one of two BFF instances charge the same checkout attempt (engine idempotency, shared state)', async () => {
    const t = await setup();
    const cs = await t.newSession(4200);
    const a = await t.tokenize(cs);
    const b = await t.tokenize(cs);
    // A second BFF instance: its own process state, same engine and vault (as in production).
    const other = new PaymentIntegrationService({
      publicOrigin: testConfig.publicOrigin,
      processor: new MockSandboxProcessor(),
      vault: t.vault,
      allowLoopback: false,
      applePay: { config: appleCfg, execution: t.engine, missing: [] },
    });
    const session = (t.paymentIntegration as unknown as { sessions: Map<string, unknown> }).sessions.get(cs);
    (other as unknown as { sessions: Map<string, unknown> }).sessions.set(cs, structuredClone(session));
    for (const k of ['profiles', 'terminals'] as const) {
      (other as unknown as Record<string, Map<string, unknown>>)[k] = (t.paymentIntegration as unknown as Record<string, Map<string, unknown>>)[k]!;
    }
    const results = await Promise.allSettled([
      t.paymentIntegration.payHostedSession(cs, { method: 'apple_pay', instrumentToken: a.body.token_ref }),
      other.payHostedSession(cs, { method: 'apple_pay', instrumentToken: b.body.token_ref }),
    ]);
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(t.engine.count('authorize')).toBe(1);
  });

  it('refunds once under concurrency, reserves pending refunds and settles from the engine', async () => {
    const t = await setup();
    const cs = await t.newSession(4200);
    const payment = (await t.payWithApplePay(cs)).body.data.payment;
    const [r1, r2] = await Promise.all([
      request(t.app).post(`/api/v1/checkout/payments/${payment.id}/refund`).set('Authorization', `Bearer ${t.sk}`).set('Idempotency-Key', 'idem-refund-01').send({ amountMinor: 4200 }),
      request(t.app).post(`/api/v1/checkout/payments/${payment.id}/refund`).set('Authorization', `Bearer ${t.sk}`).set('Idempotency-Key', 'idem-refund-02').send({ amountMinor: 4200 }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect(t.engine.count('refund')).toBe(1);
    const okRefund = r1.status === 200 ? r1 : r2;
    expect(okRefund.body.data.refunds[0]).toMatchObject({ status: 'PENDING', amountMinor: 4200, simulated: false });
    expect(okRefund.body.data.refunds[0].processorReference).toMatch(/^re_/);
    expect(okRefund.body.data.status).toBe('SUCCEEDED');

    const more = await request(t.app).post(`/api/v1/checkout/payments/${payment.id}/refund`).set('Authorization', `Bearer ${t.sk}`).send({ amountMinor: 1 });
    expect(more.status).toBe(409);
    const okKey = r1.status === 200 ? 'idem-refund-01' : 'idem-refund-02';
    const again = await request(t.app).post(`/api/v1/checkout/payments/${payment.id}/refund`).set('Authorization', `Bearer ${t.sk}`).set('Idempotency-Key', okKey).send({ amountMinor: 4200 });
    expect(again.status).toBe(200);
    expect(t.engine.count('refund')).toBe(1);

    // Nothing changes until the processor's REFUND webhook reaches BC-04.
    expect(await t.paymentIntegration.syncPendingApplePayPayments()).toBe(0);
    t.engine.settleRefund(okRefund.body.data.refunds[0].processorReference as string, 'succeeded');
    expect(await t.paymentIntegration.syncPendingApplePayPayments()).toBe(1);
    const after = t.payment(payment.id);
    expect(after).toMatchObject({ status: 'REFUNDED', refundedAmountMinor: 4200 });
    expect(after.refunds[0]).toMatchObject({ status: 'SUCCEEDED' });
  });

  it('records declines and lets the buyer retry with a new Apple Pay token (new engine intent)', async () => {
    const t = await setup();
    t.engine.authOutcomes = ['declined'];
    const cs = await t.newSession();
    const first = await t.payWithApplePay(cs);
    expect(first.body.data.payment).toMatchObject({ status: 'FAILED', failureCode: 'declined', simulated: false });
    expect(first.body.data.session.status).toBe('FAILED');
    const retry = await t.payWithApplePay(cs);
    expect(retry.body.data.payment).toMatchObject({ status: 'SUCCEEDED', retryCount: 1 });
    const intents = t.engine.processorCalls.filter(c => c.op === 'authorize').map(c => c.intentId);
    expect(new Set(intents).size).toBe(2);
  });

  it('treats an unanswered engine as unknown: no second charge, outcome taken from the engine later', async () => {
    const t = await setup();
    t.engine.authOutcomes = ['engine_down'];
    const cs = await t.newSession(4200);
    const pay = await t.payWithApplePay(cs);
    expect(pay.status).toBe(200);
    expect(pay.body.data.payment).toMatchObject({ status: 'TIMED_OUT', outcomeUnknown: true, simulated: false });
    expect(pay.body.data.session.status).toBe('PENDING');
    const again = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'apple_pay', instrumentToken: 'pmt_x' });
    expect(again.status).toBe(409);
    expect(t.engine.count('authorize')).toBe(1);

    const paymentId = pay.body.data.payment.id as string;
    expect(await t.paymentIntegration.syncPendingApplePayPayments()).toBe(0);
    t.engine.settle(pay.body.data.payment.processorReference as string, { status: 'succeeded', operationResolution: 'certain_positive', amountCapturedMinor: 4200 });
    expect(await t.paymentIntegration.syncPendingApplePayPayments()).toBe(1);
    const resolved = t.payment(paymentId);
    expect(resolved).toMatchObject({ status: 'SUCCEEDED', capturedAmountMinor: 4200 });
    expect(resolved.outcomeUnknown).toBeUndefined();
    const view = await request(t.app).get(`/api/v1/checkout/hosted/${cs}`);
    expect(view.body.data.status).toBe('COMPLETE');
  });

  it('keeps a processing intent pending, then applies a late decline', async () => {
    const t = await setup();
    t.engine.authOutcomes = ['pending'];
    const cs = await t.newSession(4200);
    const pay = await t.payWithApplePay(cs);
    expect(pay.body.data.payment).toMatchObject({ status: 'PENDING' });
    t.engine.settle(pay.body.data.payment.processorReference as string, { status: 'failed', operationResolution: 'certain_negative' });
    await t.paymentIntegration.syncPendingApplePayPayments();
    expect(t.payment(pay.body.data.payment.id as string)).toMatchObject({ status: 'FAILED', failureCode: 'declined' });
  });

  it('flags an engine amount that differs from the payment instead of trusting it', async () => {
    const t = await setup();
    t.engine.authOutcomes = ['unknown'];
    const cs = await t.newSession(4200);
    const pay = await t.payWithApplePay(cs);
    t.engine.settle(pay.body.data.payment.processorReference as string, { status: 'succeeded', amountMinor: 1, amountCapturedMinor: 1 });
    await t.paymentIntegration.syncPendingApplePayPayments();
    const p = t.payment(pay.body.data.payment.id as string);
    expect(p.status).toBe('TIMED_OUT');
    expect(p.reconciliation.status).toBe('EXCEPTION');
  });

  it('supports manual capture and cancel of authorizations, confirmed by the engine', async () => {
    const t = await setup({ captureMethod: 'MANUAL' });
    const cs = await t.newSession(4200);
    const p = (await t.payWithApplePay(cs)).body.data.payment;
    expect(p).toMatchObject({ status: 'AUTHORIZED', captureMethod: 'MANUAL', capturedAmountMinor: 0 });

    const refundEarly = await request(t.app).post(`/api/v1/checkout/payments/${p.id}/refund`).set('Authorization', `Bearer ${t.sk}`).send({});
    expect(refundEarly.status).toBe(409);
    const partial = await request(t.app).post(`/api/v1/checkout/payments/${p.id}/capture`).set('Authorization', `Bearer ${t.sk}`).send({ amountMinor: 100 });
    expect(partial.status).toBe(400);

    const cap = await request(t.app).post(`/api/v1/checkout/payments/${p.id}/capture`).set('Authorization', `Bearer ${t.sk}`).set('Idempotency-Key', 'idem-capture-1').send({});
    expect(cap.status).toBe(202);
    expect(cap.body.data.status).toBe('CAPTURE_PENDING');
    expect(t.engine.processorCalls.filter(c => c.op === 'capture')).toEqual([{ op: 'capture', intentId: p.processorReference, amountMinor: 4200 }]);
    const twice = await request(t.app).post(`/api/v1/checkout/payments/${p.id}/capture`).set('Authorization', `Bearer ${t.sk}`).send({});
    expect(twice.status).toBe(409);
    t.engine.settle(p.processorReference as string, { status: 'succeeded', operationResolution: 'certain_positive', amountCapturedMinor: 4200 });
    await t.paymentIntegration.syncPendingApplePayPayments();
    expect(t.payment(p.id as string)).toMatchObject({ status: 'SUCCEEDED', capturedAmountMinor: 4200 });

    const p2 = (await t.payWithApplePay(await t.newSession(1500))).body.data.payment;
    const cancel = await request(t.app).post(`/api/v1/checkout/payments/${p2.id}/cancel`).set('Authorization', `Bearer ${t.sk}`).send({});
    expect(cancel.body.data.status).toBe('CANCEL_PENDING');
    t.engine.settle(p2.processorReference as string, { status: 'canceled', operationResolution: 'certain_positive' });
    await t.paymentIntegration.syncPendingApplePayPayments();
    expect(t.payment(p2.id as string).status).toBe('CANCELED');
  });

  it('returns a refused capture to AUTHORIZED with the reason', async () => {
    const t = await setup({ captureMethod: 'MANUAL' });
    const p = (await t.payWithApplePay(await t.newSession(4200))).body.data.payment;
    t.engine.captureOutcome = 'declined';
    const cap = await request(t.app).post(`/api/v1/checkout/payments/${p.id}/capture`).set('Authorization', `Bearer ${t.sk}`).send({});
    expect(cap.status).toBe(202);
    expect(t.payment(p.id as string)).toMatchObject({ status: 'AUTHORIZED', failureCode: 'capture_failed' });
  });

  it('runs the background engine sync on an unref timer that can be stopped', () => {
    const svc = new PaymentIntegrationService({ publicOrigin: testConfig.publicOrigin, vault: new GoVaultDouble() });
    const stop = svc.startApplePayStatusSync(60_000);
    expect(typeof stop).toBe('function');
    stop();
  });

  it('formats amounts by ISO 4217 exponent', () => {
    expect(minorToDecimal(4250, 'GBP')).toBe('42.50');
    expect(minorToDecimal(5, 'USD')).toBe('0.05');
    expect(minorToDecimal(1500, 'JPY')).toBe('1500');
  });
});

describe('Go execution engine wire contract for Apple Pay (GoApplePayExecution over HTTP)', () => {
  type Seen = { method: string; path: string; key?: string; assertion?: string; body: Record<string, unknown> };
  async function engineServer(handler: (s: Seen, n: number) => { status: number; body: unknown }) {
    const seen: Seen[] = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c as Buffer));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const s: Seen = {
          method: req.method ?? '',
          path: req.url ?? '',
          ...(req.headers['idempotency-key'] ? { key: String(req.headers['idempotency-key']) } : {}),
          ...(req.headers['x-zoiko-service-assertion'] ? { assertion: String(req.headers['x-zoiko-service-assertion']) } : {}),
          body: raw ? JSON.parse(raw) as Record<string, unknown> : {},
        };
        seen.push(s);
        const out = handler(s, seen.length);
        res.writeHead(out.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out.body));
      });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const client = () => new GoApplePayExecution(new GoExecutionClient({ executionUrl: url, environment: 'TEST', privateKeyPem: key }));
    return { seen, client, close: () => new Promise<void>(r => server.close(() => r())) };
  }
  const intent = (status: string, resolution: string | null, captured = '0') =>
    ({ id: 'pi_wire_1', status, operation_resolution: resolution, amount_minor: '4200', amount_captured_minor: captured, currency: 'GBP' });
  const scope = { tenantId: 'ten_1', merchantId: 'mer_1' };
  const UUID_QUOTED = /^"[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"$/;

  it('sends only the opaque token, string amounts and quoted deterministic UUID keys; the same seed gives the same keys after a restart', async () => {
    const e = await engineServer(s => {
      if (s.method === 'POST' && s.path === '/v1/payment_intents') return { status: 201, body: intent('requires_confirmation', null) };
      if (s.path.endsWith('/confirm')) return { status: 202, body: intent('processing', 'pending') };
      if (s.path.endsWith('/refunds')) return { status: 201, body: { id: 're_wire_1', status: 'pending', amount_minor: '100' } };
      if (s.path.startsWith('/v1/refunds/')) return { status: 200, body: { id: 're_wire_1', status: 'succeeded', amount_minor: '100' } };
      return { status: 200, body: intent('requires_capture', 'certain_positive') };
    });
    try {
      const req = { tokenRef: 'pmt_abc', amountMinor: 4200, currency: 'GBP', manualCapture: true, merchantReference: 'ord_1', seed: 'apple_pay:t:m:cs_1:pmt_abc' };
      const out = await e.client().authorizeApplePay(scope, req);
      expect(out).toEqual({ kind: 'SNAPSHOT', snapshot: { intentId: 'pi_wire_1', status: 'requires_capture', operationResolution: 'certain_positive', amountMinor: 4200, amountCapturedMinor: 0, currency: 'GBP' } });
      expect(e.seen.map(s => `${s.method} ${s.path}`)).toEqual(['POST /v1/payment_intents', 'POST /v1/payment_intents/pi_wire_1/confirm', 'GET /v1/payment_intents/pi_wire_1']);
      expect(e.seen[0]!.body).toEqual({ amount_minor: '4200', currency: 'GBP', capture_method: 'manual', payment_method_token: 'pmt_abc', merchant_reference: 'ord_1' });
      expect(e.seen[0]!.key).toMatch(UUID_QUOTED);
      expect(e.seen[1]!.key).toMatch(UUID_QUOTED);
      expect(e.seen[0]!.key).not.toBe(e.seen[1]!.key);
      expect(e.seen.every(s => typeof s.assertion === 'string' && s.assertion.split('.').length === 3)).toBe(true);
      expect(JSON.stringify(e.seen.map(s => s.body))).not.toMatch(/paymentData|applePay/i);

      // A new client (BFF restart, or another instance) derives identical keys, so the engine replays.
      await e.client().authorizeApplePay(scope, req);
      expect(e.seen[3]!.key).toBe(e.seen[0]!.key);
      expect(e.seen[4]!.key).toBe(e.seen[1]!.key);

      const refund = await e.client().refundIntent(scope, 'pi_wire_1', 100, 'not-an-enum-reason', 'refund:pay_1:key:k1');
      expect(refund).toEqual({ refundId: 're_wire_1', status: 'pending', amountMinor: 100 });
      const refundCall = e.seen.find(s => s.path.endsWith('/refunds'))!;
      expect(refundCall.body).toEqual({ amount_minor: '100', reason: 'requested_by_customer' });
      expect(refundCall.key).toBe(`"${deterministicUuid('refund:pay_1:key:k1:refund:pi_wire_1')}"`);
      expect(await e.client().getRefund(scope, 're_wire_1')).toMatchObject({ status: 'succeeded' });

      await e.client().captureIntent(scope, 'pi_wire_1', 4200, 'capture:pay_1:auto');
      expect(e.seen.find(s => s.path.endsWith('/capture'))!.body).toEqual({ amount_minor: '4200' });
    } finally {
      await e.close();
    }
  });

  it('reports UNKNOWN (never a failure) when the engine does not answer the confirm', async () => {
    const e = await engineServer(s => (s.path === '/v1/payment_intents' ? { status: 201, body: intent('requires_confirmation', null) } : { status: 503, body: { title: 'down' } }));
    try {
      const out = await e.client().authorizeApplePay(scope, { tokenRef: 'pmt_x', amountMinor: 4200, currency: 'GBP', manualCapture: false, merchantReference: 'o', seed: 's' });
      expect(out).toMatchObject({ kind: 'UNKNOWN', intentId: 'pi_wire_1' });
    } finally {
      await e.close();
    }
  });

  it('treats Apple Pay as available only when a closed or half-open connector declares apple_pay', async () => {
    let connectors: unknown[] = [];
    const e = await engineServer(() => ({ status: 200, body: { connectors } }));
    try {
      expect(await e.client().applePayProcessorAvailable(scope)).toBe(false);
      connectors = [{ connector_id: 'mockpsp-sandbox', rail_type: 'x', state: 'closed', failures: 0, supported_methods: ['card', 'google_pay'] }];
      expect(await e.client().applePayProcessorAvailable(scope)).toBe(false);
      connectors = [{ connector_id: 'adyen-test', rail_type: 'DIRECT_ACQUIRER', state: 'open', failures: 5, supported_methods: ['apple_pay'] }];
      expect(await e.client().applePayProcessorAvailable(scope)).toBe(false);
      connectors = [{ connector_id: 'adyen-test', rail_type: 'DIRECT_ACQUIRER', state: 'closed', failures: 0, supported_methods: ['apple_pay'] }];
      expect(await e.client().applePayProcessorAvailable(scope)).toBe(true);
      expect(e.seen[0]!.path).toBe('/v1/connectors/health');
    } finally {
      await e.close();
    }
  });
});

describe('Duplicate-charge and over-refund guards for simulated sandbox methods', () => {
  it('refuses a second concurrent card payment and a concurrent second refund', async () => {
    const t = await setup();
    const cs = await t.newSession(3000);
    const [p1, p2] = await Promise.all([
      request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'MOCK_CARD' }),
      request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'MOCK_CARD' }),
    ]);
    expect([p1.status, p2.status].sort()).toEqual([200, 409]);
    const paymentId = (p1.status === 200 ? p1 : p2).body.data.payment.id as string;
    const [r1, r2] = await Promise.all([
      request(t.app).post(`/api/v1/checkout/payments/${paymentId}/refund`).set('Authorization', `Bearer ${t.sk}`).send({ amountMinor: 3000 }),
      request(t.app).post(`/api/v1/checkout/payments/${paymentId}/refund`).set('Authorization', `Bearer ${t.sk}`).send({ amountMinor: 3000 }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const p = t.paymentIntegration.getMerchantPayment(t.profile.tenantId, t.profile.merchantId, paymentId);
    expect(p.refundedAmountMinor).toBe(3000);
  });

  it('does not let a pending payment be paid again', async () => {
    const t = await setup();
    const cs = await t.newSession(3000);
    const pending = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'MOCK_CARD', scenario: 'PENDING' });
    expect(pending.body.data.session.status).toBe('PENDING');
    const again = await request(t.app).post(`/api/v1/checkout/hosted/${cs}/pay`).send({ method: 'MOCK_CARD', scenario: 'SUCCEEDED' });
    expect(again.status).toBe(409);
  });
});
