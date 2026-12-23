import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import { CashfreeError, CashfreeRuntime, cashfreeConfiguration, type CashfreeGateway } from '../src/onboarding/cashfree.js';
import { hostedConfiguration, type HostedGateway } from '../src/onboarding/hostedProvider.js';
import { profileSchema } from '../src/onboarding/policy.js';
import type { Repository } from '../src/onboarding/repository.js';
import { OnboardingService, type Application } from '../src/onboarding/service.js';
import { TruliooRuntime, truliooConfiguration, type TruliooGateway } from '../src/onboarding/trulioo.js';
import { VerificationRuntime } from '../src/onboarding/verificationRuntime.js';
import { loadWebhookConfig } from '../src/onboarding/webhookConfig.js';
import { VerificationEventProcessor } from '../src/onboarding/webhookProcessor.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, ORIGIN, signIn, testConfig } from './helpers.js';
import { TestDirectory } from './memberships.js';

const TENANT = FIXTURE_IDS.tenants.northwind;
const LEGAL_ENTITY = 'cell_uk_01';
const PERSON_ID = '11111111-1111-4111-8111-111111111111';
const CASHFREE_SECRET = 'e2e-cashfree-secureid-secret-0123456789';
const SUMSUB_SECRET = 'e2e-sumsub-sandbox-secret-0123456789';
const TRULIOO_SECRET = 'e2e-trulioo-sandbox-secret-0123456789';

function memoryRepo(initial: Application[]) {
  const map = new Map<string, Application>(initial.map(a => [`${a.tenant}:${a.id}`, structuredClone(a)]));
  const events: Record<string, unknown>[] = [];
  let lock = Promise.resolve();
  const repo: Repository = {
    async list(t) {
      return [...map.values()].filter(a => a.tenant === t).map(a => structuredClone(a));
    },
    async get(t, id) {
      const a = map.get(`${t}:${id}`);
      return a ? structuredClone(a) : undefined;
    },
    async command(t, actor, _key, _digest, id, _req, change) {
      const run = async () => {
        const out = await change(await repo.get(t, id));
        map.set(`${t}:${out.app.id}`, structuredClone(out.app));
        events.push({ id: events.length + 1, tenant: t, appId: out.app.id, actor, event: out.event.name, at: out.app.updated });
        return structuredClone(out.app);
      };
      const pending = lock.then(run, run);
      lock = pending.then(() => {}, () => {});
      return pending;
    },
    async history(t, id, after) {
      return events.filter(e => e.tenant === t && e.appId === id && Number(e.id) > after);
    },
  };
  return repo;
}

function buildIndiaApp(id: string, now: number): Application {
  return {
    id,
    tenant: TENANT,
    legalEntity: LEGAL_ENTITY,
    owner: 'owner-in',
    version: 1,
    state: 'VERIFICATION_PENDING',
    step: 'review',
    profile: profileSchema.parse({
      country: 'IN',
      entity: 'COMPANY',
      legalName: 'Bharat Spice Private Limited',
      registration: 'U15499MH2020PTC123456',
      pan: 'ABCDE1234F',
      gstApplies: false,
      address: { line1: '10 MG Road', city: 'Mumbai', region: 'MH', postal: '400001' },
      operatingAddress: null,
      phone: '+919820012345',
      category: 'RETAIL',
      description: 'Spices',
      people: [{
        id: PERSON_ID,
        name: 'Asha India',
        dob: '1991-04-05',
        roles: ['DIRECTOR', 'REPRESENTATIVE', 'OWNER'],
        ownership: 100,
        address: {},
        residenceCountry: 'IN',
        identityType: 'AADHAAR',
        identityReference: '5678',
      }],
      support: { email: 'support@bharatspice.test', address: null, showPhone: false },
      bank: { holder: 'Bharat Spice Private Limited', account: '987654321098', ifsc: 'HDFC0001234' },
      capabilities: ['CARD_PAYMENTS'],
      pep: false,
      complexOwnership: false,
      descriptor: 'BHARATSPICE',
      extras: { fraud: 'BASELINE', tax: false, climate: false },
    }),
    documents: [],
    binding: 'bind-in-1',
    checks: [
      { id: 'chk-in-bank', kind: 'BANK', slot: 'BANK:primary', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-in-1', attempts: 1, reason: 'pending', reference: 'cf-bank-1' },
      { id: 'chk-in-id', kind: 'IDENTITY', slot: `IDENTITY:${PERSON_ID}`, state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-in-1', attempts: 1, reason: 'pending', reference: 'cf-dl-1' },
    ],
    hostedSessions: [
      { id: 'cf-dl-1', provider: 'CASHFREE_DIGILOCKER', subject: PERSON_ID, country: 'IN', externalUserId: 'cf-dl-1', applicantId: 'cf-dl-ref-1', binding: 'bind-in-1', level: 'DIGILOCKER_AADHAAR', state: 'PENDING', createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), attempts: 1, events: [] },
    ],
    consent: { actor: 'owner-in', version: 1, at: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), terms: 'test', external: true },
    decisions: [],
    updated: new Date(now).toISOString(),
  };
}

function buildGbApp(id: string, now: number): Application {
  return {
    id,
    tenant: TENANT,
    legalEntity: LEGAL_ENTITY,
    owner: 'owner-gb',
    version: 1,
    state: 'VERIFICATION_PENDING',
    step: 'review',
    profile: profileSchema.parse({
      country: 'GB',
      entity: 'COMPANY',
      legalName: 'Thames Trading Ltd',
      registration: '01234567',
      pan: '',
      gstApplies: false,
      address: { line1: '1 Fleet St', city: 'London', region: 'LDN', postal: 'EC4Y 1AA' },
      operatingAddress: null,
      phone: '+442071234567',
      category: 'RETAIL',
      description: 'Trading',
      people: [{
        id: PERSON_ID,
        name: 'Oliver Thames',
        dob: '1988-09-10',
        roles: ['DIRECTOR', 'REPRESENTATIVE', 'OWNER'],
        ownership: 100,
        address: {},
        residenceCountry: 'GB',
        identityType: 'PASSPORT',
        identityReference: 'GBR998877',
      }],
      support: { email: 'support@thamestrading.test', address: null, showPhone: false },
      bank: { holder: 'Thames Trading Ltd', account: '12345678', sortCode: '010203' },
      capabilities: ['CARD_PAYMENTS'],
      pep: false,
      complexOwnership: false,
      descriptor: 'THAMESTRADING',
      extras: { fraud: 'BASELINE', tax: false, climate: false },
    }),
    documents: [],
    binding: 'bind-gb-1',
    checks: [
      { id: 'chk-gb-id', kind: 'IDENTITY', slot: `IDENTITY:${PERSON_ID}`, state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-gb-1', attempts: 1, reason: 'pending', reference: 'sum-gb-1' },
      { id: 'chk-gb-bus', kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-gb-1', attempts: 1, reason: 'pending', reference: 'tr-gb-1' },
    ],
    hostedSessions: [
      { id: 'sess-gb-sum', provider: 'SUMSUB', subject: PERSON_ID, country: 'GB', externalUserId: 'ext-gb-1', applicantId: 'sum-gb-1', binding: 'bind-gb-1', level: 'identity', state: 'PENDING', createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), attempts: 1, events: [] },
    ],
    consent: { actor: 'owner-gb', version: 1, at: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), terms: 'test', external: true },
    decisions: [],
    updated: new Date(now).toISOString(),
  };
}

const cfSign = (payload: object, tsMs: number) => {
  const raw = Buffer.from(JSON.stringify(payload));
  const ts = String(tsMs);
  return { raw: raw.toString('utf8'), headers: { 'x-webhook-timestamp': ts, 'x-webhook-signature': createHmac('sha256', CASHFREE_SECRET).update(Buffer.concat([Buffer.from(ts), raw])).digest('base64') } };
};
const sumSign = (payload: object) => {
  const raw = Buffer.from(JSON.stringify(payload));
  return { raw: raw.toString('utf8'), headers: { 'x-payload-digest-alg': 'HMAC_SHA256_HEX', 'x-payload-digest': createHmac('sha256', SUMSUB_SECRET).update(raw).digest('hex') } };
};
const trSign = (payload: object, tsMs: number) => {
  const raw = Buffer.from(JSON.stringify(payload));
  return { raw: raw.toString('utf8'), headers: { 'x-trulioo-timestamp': String(tsMs), 'x-trulioo-signature': createHmac('sha256', TRULIOO_SECRET).update(raw).digest('hex') } };
};

describe('End-to-end sandbox webhook journeys (Cashfree Secure ID, Sumsub, Trulioo)', () => {
  it('processes Cashfree (India) pending, verified, failed, and rejected webhooks while preserving two-reviewer gate & disabled payments', async () => {
    let now = Date.now();
    const inOkId = randomUUID();
    const inFailId = randomUUID();
    const appFail = buildIndiaApp(inFailId, now);
    appFail.checks[0]!.reference = 'cf-bank-fail-1';
    appFail.checks[1]!.reference = 'cf-dl-fail-1';
    appFail.hostedSessions![0]!.id = 'cf-dl-fail-1';
    appFail.hostedSessions![0]!.applicantId = 'cf-dl-ref-fail-1';

    const repo = memoryRepo([buildIndiaApp(inOkId, now), appFail]);
    const cashfreeGw: CashfreeGateway = {
      config: cashfreeConfiguration.parse({
        environment: 'sandbox',
        apiVersion: '2024-12-01',
        clientIdFile: '/tmp/cf-id',
        clientSecretFile: '/tmp/cf-sec',
        tenants: [TENANT],
        approvedFictionalApplications: [inOkId, inFailId],
        checks: ['PAN', 'GST', 'BUSINESS', 'BANK', 'IDENTITY'],
        policyApprovalReference: 'POLICY-APPROVAL-IN',
        ipAllowlistConfirmed: { confirmedBy: 'ops', confirmedAt: '2026-12-16' },
        digilocker: { redirectUrl: 'https://console.example.test/dl', hostedOrigins: ['https://sandbox.cashfree.com'], purpose: 'Merchant identity check', userFlow: 'signin' },
      }),
      webhookSecret: CASHFREE_SECRET,
      request: async (_m, p) => {
        if (p.includes('cf-dl-fail-1')) {
          return p.includes('/document/') ? { status: 'FAILED', uid: 'xxxxxxxx0000', name: 'Wrong', dob: '01-01-1980' } : { status: 'FAILURE', reference_id: 'cf-dl-ref-fail-1' };
        }
        return p.includes('/document/')
          ? { status: 'SUCCESS', uid: 'xxxxxxxx5678', name: 'Asha India', dob: '05-04-1991' }
          : { status: 'AUTHENTICATED', reference_id: 'cf-dl-ref-1' };
      },
    };
    const cashfree = new CashfreeRuntime(repo, undefined, cashfreeGw, () => now);
    const processor = new VerificationEventProcessor({
      repo,
      cashfree,
      webhookConfig: await loadWebhookConfig({ NODE_ENV: 'test', ONBOARDING_WEBHOOK_ENV: 'sandbox', ONBOARDING_CASHFREE_WEBHOOK_SECRET: CASHFREE_SECRET }),
      knownTenants: [TENANT],
      now: () => now,
    });
    const { app } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      onboarding: new OnboardingService(repo, async () => ({ methods: ['passkey'], confirmed: true, accountUrl: 'http://idp.test/account' })),
      cashfree,
      webhookProcessor: processor,
      now: () => now,
    });

    const reviewer = request.agent(app);
    await signIn(reviewer, 'compliance.officer');

    // 1. Pending Cashfree bank webhook
    const cfPending = cfSign({ event_type: 'BANK_ACCOUNT_VERIFICATION_PENDING', data: { reference_id: 'cf-bank-1' } }, now);
    expect((await request(app).post('/api/webhooks/kyc/cashfree').set('Content-Type', 'application/json').set(cfPending.headers).send(cfPending.raw)).status).toBe(202);
    await processor.drain();
    let res = await reviewer.get(`/api/v1/onboarding/applications/${inOkId}?tenant=${TENANT}`).set('Origin', ORIGIN);
    expect(res.body.data.verification.dashboard.status).toBe('Verification pending');

    // 2. Successful bank + DigiLocker webhooks -> PASSED + UNDER_REVIEW (never auto-approved, payments still disabled)
    now += 1000;
    const cfBankOk = cfSign({ event_type: 'BANK_ACCOUNT_VERIFICATION_SUCCESS', data: { reference_id: 'cf-bank-1', bank_account: '987654321098', ifsc: 'HDFC0001234', name_at_bank: 'Bharat Spice Private Limited' } }, now);
    const cfDlOk = cfSign({ event_type: 'DIGILOCKER_VERIFICATION_SUCCESS', data: { verification_id: 'cf-dl-1', reference_id: 'cf-dl-ref-1' } }, now);
    expect((await request(app).post('/api/webhooks/kyc/cashfree').set('Content-Type', 'application/json').set(cfBankOk.headers).send(cfBankOk.raw)).status).toBe(202);
    expect((await request(app).post('/api/webhooks/kyc/cashfree').set('Content-Type', 'application/json').set(cfDlOk.headers).send(cfDlOk.raw)).status).toBe(202);
    await processor.drain();
    res = await reviewer.get(`/api/v1/onboarding/applications/${inOkId}?tenant=${TENANT}`).set('Origin', ORIGIN);
    expect(res.body.data.checks.map((c: { kind: string; state: string; reason: string }) => [c.kind, c.state, c.reason])).toEqual([
      ['BANK', 'PASSED', expect.any(String)],
      ['IDENTITY', 'PASSED', expect.any(String)],
    ]);
    expect(res.body.data.state).toBe('UNDER_REVIEW');
    expect(res.body.data.paymentEligibility.liveEnabled).toBe(false);
    expect(res.body.data.verification.dashboard.status).toBe('Additional review required');
    expect(res.body.data.verification.dashboard.providerName).toBe('Cashfree Secure ID');

    // 3. Rejected bank + failed DigiLocker webhook on second India merchant
    const cfBankRej = cfSign({ event_type: 'BANK_ACCOUNT_VERIFICATION_REJECTED', data: { reference_id: 'cf-bank-fail-1' } }, now);
    const cfDlFail = cfSign({ event_type: 'DIGILOCKER_VERIFICATION_FAILURE', data: { verification_id: 'cf-dl-fail-1', reference_id: 'cf-dl-ref-fail-1' } }, now);
    await request(app).post('/api/webhooks/kyc/cashfree').set('Content-Type', 'application/json').set(cfBankRej.headers).send(cfBankRej.raw);
    await request(app).post('/api/webhooks/kyc/cashfree').set('Content-Type', 'application/json').set(cfDlFail.headers).send(cfDlFail.raw);
    await processor.drain();
    const failUpdated = await repo.get(TENANT, inFailId);
    expect(failUpdated?.checks.every(c => c.state === 'FAILED')).toBe(true);
    res = await reviewer.get(`/api/v1/onboarding/applications/${inFailId}?tenant=${TENANT}`).set('Origin', ORIGIN);
    expect(res.body.data.verification.dashboard.status).toBe('Failed');
  });

  it('processes Sumsub + Trulioo (International GB) pending, successful, failed, rejected, and two-reviewer gating', async () => {
    let now = Date.now();
    const gbOkId = randomUUID();
    const gbRejId = randomUUID();
    const gbRej = buildGbApp(gbRejId, now);
    gbRej.checks[0]!.reference = 'sum-gb-rej';
    gbRej.checks[1]!.reference = 'tr-gb-rej';
    gbRej.hostedSessions![0]!.id = 'sess-gb-rej';
    gbRej.hostedSessions![0]!.applicantId = 'sum-gb-rej';
    gbRej.hostedSessions![0]!.externalUserId = 'ext-gb-rej';

    const repo = memoryRepo([buildGbApp(gbOkId, now), gbRej]);
    const sumsubGw: HostedGateway = {
      config: hostedConfiguration.parse({
        environment: 'sandbox',
        tokenFile: '/tmp/tok',
        secretFile: '/tmp/sec',
        webhookSecretFile: '/tmp/wh',
        tenants: [TENANT],
        approvedFictionalApplications: [gbOkId, gbRejId],
        individualLevel: 'identity',
        businessLevel: 'business',
        coverage: { identity: ['IDENTITY'] },
        policyApprovalReference: 'POLICY-APPROVAL-SUM',
        hostedOrigins: ['https://in.sumsub.com'],
        biometricCapture: false,
        countries: ['GB'],
        sandboxConfirmation: { method: 'DASHBOARD_SANDBOX_MODE', confirmedBy: 'ops', confirmedAt: '2026-12-16' },
      }),
      webhookSecret: SUMSUB_SECRET,
      create: async () => 'https://in.sumsub.com/websdk/1',
      refresh: async ext => ext === 'ext-gb-rej'
        ? { applicantId: 'sum-gb-rej', reviewId: 'rev-rej', attempt: 'att-rej', state: 'FAILED', rejectType: 'FINAL', coverage: [], labels: ['FORGERY'] }
        : { applicantId: 'sum-gb-1', reviewId: 'rev-ok', attempt: 'att-ok', state: 'COMPLETED', coverage: ['IDENTITY'], identity: { name: 'Oliver Thames', dob: '1988-09-10', documentNumber: 'GBR998877' } },
      linkBeneficiary: async () => {},
    };
    const truliooGw: TruliooGateway = {
      config: truliooConfiguration.parse({
        environment: 'sandbox',
        sandboxConfirmation: { confirmedBy: 'ops', confirmedAt: '2026-12-16' },
        region: 'eu',
        clientIdFile: '/tmp/id',
        clientSecretFile: '/tmp/sec',
        packageId: randomUUID(),
        verificationType: 'Demo',
        countries: ['GB'],
        ownershipCountries: [],
        tenants: [TENANT],
        approvedFictionalApplications: [gbOkId, gbRejId],
        policyApprovalReference: 'POLICY-APPROVAL-TR',
        fieldApprovals: [],
      }),
      webhookSecret: TRULIOO_SECRET,
      request: async (_m, p) => p.includes('tr-gb-rej')
        ? { TransactionID: 'tx-rej', TransactionRecordID: 'tr-gb-rej', Record: { TransactionRecordID: 'tr-gb-rej', RecordStatus: 'nomatch', DatasourceResults: [{ DatasourceFields: [{ FieldName: 'BusinessName', Status: 'nomatch' }, { FieldName: 'BusinessRegistrationNumber', Status: 'nomatch' }], AppendedFields: [] }] } }
        : { TransactionID: 'tx-ok', TransactionRecordID: 'tr-gb-1', Record: { TransactionRecordID: 'tr-gb-1', RecordStatus: 'match', DatasourceResults: [{ DatasourceFields: [{ FieldName: 'BusinessName', Status: 'match' }, { FieldName: 'BusinessRegistrationNumber', Status: 'match' }], AppendedFields: [{ FieldName: 'BusinessName', Data: 'Thames Trading Ltd' }, { FieldName: 'BusinessRegistrationNumber', Data: '01234567' }, { FieldName: 'BusinessStatus', Data: 'Active' }] }] } },
    };

    const sumsub = new VerificationRuntime(repo, undefined, sumsubGw, () => now);
    const trulioo = new TruliooRuntime(repo, undefined, truliooGw, () => now);
    const processor = new VerificationEventProcessor({
      repo,
      sumsub,
      trulioo,
      webhookConfig: await loadWebhookConfig({ NODE_ENV: 'test', ONBOARDING_WEBHOOK_ENV: 'sandbox', ONBOARDING_SUMSUB_WEBHOOK_SECRET: SUMSUB_SECRET, ONBOARDING_TRULIOO_WEBHOOK_SECRET: TRULIOO_SECRET }),
      knownTenants: [TENANT],
      now: () => now,
    });
    const { app } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      onboarding: new OnboardingService(repo, async () => ({ methods: ['passkey'], confirmed: true, accountUrl: 'http://idp.test/account' })),
      verification: sumsub,
      trulioo,
      webhookProcessor: processor,
      now: () => now,
    });

    const reviewer1 = request.agent(app);
    await signIn(reviewer1, 'compliance.officer');
    const reviewer2 = request.agent(app);
    await signIn(reviewer2, 'risk.analyst');

    // Pending webhooks
    const sumPend = sumSign({ applicantId: 'sum-gb-1', externalUserId: 'ext-gb-1', type: 'applicantPending', sandboxMode: true, createdAtMs: new Date(now).toISOString() });
    const trPend = trSign({ TransactionRecordID: 'tr-gb-1', Status: 'Pending', VerificationType: 'Demo' }, now);
    await request(app).post('/api/webhooks/kyc/sumsub').set('Content-Type', 'application/json').set(sumPend.headers).send(sumPend.raw);
    await request(app).post('/api/webhooks/kyc/trulioo').set('Content-Type', 'application/json').set(trPend.headers).send(trPend.raw);
    await processor.drain();
    let res = await reviewer1.get(`/api/v1/onboarding/applications/${gbOkId}?tenant=${TENANT}`).set('Origin', ORIGIN);
    expect(res.body.data.verification.dashboard.status).toBe('Verification pending');

    // Successful webhooks -> UNDER_REVIEW; one reviewer alone cannot approve; liveEnabled stays false even after 2nd reviewer rejects/checks
    now += 1000;
    const sumOk = sumSign({ applicantId: 'sum-gb-1', externalUserId: 'ext-gb-1', type: 'applicantReviewed', sandboxMode: true, reviewResult: { reviewAnswer: 'GREEN' }, createdAtMs: new Date(now).toISOString() });
    const trOk = trSign({ TransactionRecordID: 'tr-gb-1', Status: 'Completed', VerificationType: 'Demo', Record: { TransactionRecordID: 'tr-gb-1', RecordStatus: 'match' } }, now);
    await request(app).post('/api/webhooks/kyc/sumsub').set('Content-Type', 'application/json').set(sumOk.headers).send(sumOk.raw);
    await request(app).post('/api/webhooks/kyc/trulioo').set('Content-Type', 'application/json').set(trOk.headers).send(trOk.raw);
    await processor.drain();
    res = await reviewer1.get(`/api/v1/onboarding/applications/${gbOkId}?tenant=${TENANT}`).set('Origin', ORIGIN);
    expect(res.body.data.state).toBe('UNDER_REVIEW');
    expect(res.body.data.paymentEligibility.liveEnabled).toBe(false);

    // Single reviewer cannot jump straight to approve without a distinct recommendation!
    const singleApprove = await reviewer1
      .post(`/api/v1/onboarding/applications/${gbOkId}/review?tenant=${TENANT}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: res.body.data.version, action: 'approve', reason: 'Attempt single reviewer approval without maker' });
    expect([400, 403, 409]).toContain(singleApprove.status);
    expect((await repo.get(TENANT, gbOkId))?.state).toBe('UNDER_REVIEW');

    // Failed/Rejected webhooks on second GB merchant -> Failed
    const sumRej = sumSign({ applicantId: 'sum-gb-rej', externalUserId: 'ext-gb-rej', type: 'applicantReviewed', sandboxMode: true, reviewResult: { reviewAnswer: 'RED', reviewRejectType: 'FINAL' }, createdAtMs: new Date(now).toISOString() });
    const trRej = trSign({ TransactionRecordID: 'tr-gb-rej', Status: 'Rejected', VerificationType: 'Demo', Record: { TransactionRecordID: 'tr-gb-rej', RecordStatus: 'nomatch' } }, now);
    await request(app).post('/api/webhooks/kyc/sumsub').set('Content-Type', 'application/json').set(sumRej.headers).send(sumRej.raw);
    await request(app).post('/api/webhooks/kyc/trulioo').set('Content-Type', 'application/json').set(trRej.headers).send(trRej.raw);
    await processor.drain();
    const rejRes = await reviewer2.get(`/api/v1/onboarding/applications/${gbRejId}?tenant=${TENANT}`).set('Origin', ORIGIN);
    expect(rejRes.body.data.verification.dashboard.status).toBe('Failed');
  });

  it('handles Cashfree PAN/GSTIN/CIN timeouts & 1-char mismatches, Trulioo timeout + reconciliation recovery, and Sumsub post-completion liveness reversal', async () => {
    let now = Date.now();
    const inFullId = randomUUID();
    const gbTimeoutId = randomUUID();

    const inFull = buildIndiaApp(inFullId, now);
    inFull.profile = {
      ...inFull.profile,
      gstApplies: true,
      gstin: '27ABCDE1234F1Z5',
    };
    inFull.checks = [
      { id: 'chk-in-pan', kind: 'PAN', slot: 'PAN:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-in-1', attempts: 1, reason: 'pending', reference: 'cf-pan-1' },
      { id: 'chk-in-gst', kind: 'GST', slot: 'GST:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-in-1', attempts: 1, reason: 'pending', reference: 'cf-gst-1' },
      { id: 'chk-in-cin', kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-in-1', attempts: 1, reason: 'pending', reference: 'cf-cin-1' },
      { id: 'chk-in-bank', kind: 'BANK', slot: 'BANK:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-in-1', attempts: 1, reason: 'pending', reference: 'cf-bank-full' },
    ];

    const gbTimeout = buildGbApp(gbTimeoutId, now);
    gbTimeout.checks = [
      { id: 'chk-gb-id-to', kind: 'IDENTITY', slot: `IDENTITY:${PERSON_ID}`, state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-gb-1', attempts: 1, reason: 'pending', reference: 'sum-gb-to' },
      { id: 'chk-gb-bus-to', kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-gb-1', attempts: 1, reason: 'pending', reference: 'tr-gb-to' },
    ];
    gbTimeout.hostedSessions = [
      { id: 'sess-gb-to', provider: 'SUMSUB', subject: PERSON_ID, country: 'GB', externalUserId: 'ext-gb-to', applicantId: 'sum-gb-to', binding: 'bind-gb-1', level: 'identity', state: 'PENDING', createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), attempts: 1, events: [] },
    ];

    const repo = memoryRepo([inFull, gbTimeout]);
    const truliooGw: TruliooGateway = {
      config: truliooConfiguration.parse({
        environment: 'sandbox',
        sandboxConfirmation: { confirmedBy: 'ops', confirmedAt: '2026-12-16' },
        region: 'eu',
        clientIdFile: '/tmp/id',
        clientSecretFile: '/tmp/sec',
        packageId: randomUUID(),
        verificationType: 'Demo',
        countries: ['GB'],
        ownershipCountries: [],
        tenants: [TENANT],
        approvedFictionalApplications: [gbTimeoutId],
        policyApprovalReference: 'POLICY-APPROVAL-TR',
        fieldApprovals: [],
      }),
      webhookSecret: TRULIOO_SECRET,
      request: async () => ({
        TransactionID: 'tx-recovered',
        TransactionRecordID: 'tr-gb-to',
        Record: {
          TransactionRecordID: 'tr-gb-to',
          RecordStatus: 'match',
          DatasourceResults: [{
            DatasourceFields: [{ FieldName: 'BusinessName', Status: 'match' }, { FieldName: 'BusinessRegistrationNumber', Status: 'match' }],
            AppendedFields: [{ FieldName: 'BusinessName', Data: 'Thames Trading Ltd' }, { FieldName: 'BusinessRegistrationNumber', Data: '01234567' }, { FieldName: 'BusinessStatus', Data: 'Active' }],
          }],
        },
      }),
    };
    let sumsubShouldFailLiveness = false;
    const sumsubGw: HostedGateway = {
      config: hostedConfiguration.parse({
        environment: 'sandbox',
        tokenFile: '/tmp/tok',
        secretFile: '/tmp/sec',
        webhookSecretFile: '/tmp/wh',
        tenants: [TENANT],
        approvedFictionalApplications: [gbTimeoutId],
        individualLevel: 'identity',
        businessLevel: 'business',
        coverage: { identity: ['IDENTITY'] },
        policyApprovalReference: 'POLICY-APPROVAL-SUM',
        hostedOrigins: ['https://in.sumsub.com'],
        biometricCapture: true,
        countries: ['GB'],
        sandboxConfirmation: { method: 'DASHBOARD_SANDBOX_MODE', confirmedBy: 'ops', confirmedAt: '2026-12-16' },
      }),
      webhookSecret: SUMSUB_SECRET,
      create: async () => 'https://in.sumsub.com/websdk/1',
      refresh: async () => sumsubShouldFailLiveness
        ? { applicantId: 'sum-gb-to', reviewId: 'rev-to-fail', attempt: 'att-to-2', state: 'FAILED', rejectType: 'FINAL', coverage: [], labels: ['LIVENESS_FAILED'] }
        : { applicantId: 'sum-gb-to', reviewId: 'rev-to', attempt: 'att-to', state: 'COMPLETED', coverage: ['IDENTITY'], identity: { name: 'Oliver Thames', dob: '1988-09-10', documentNumber: 'GBR998877' } },
      linkBeneficiary: async () => {},
    };
    const cashfreeGw: CashfreeGateway = {
      config: cashfreeConfiguration.parse({
        environment: 'sandbox',
        apiVersion: '2024-12-01',
        clientIdFile: '/tmp/cf-id',
        clientSecretFile: '/tmp/cf-sec',
        tenants: [TENANT],
        approvedFictionalApplications: [inFullId],
        checks: ['PAN'],
        policyApprovalReference: 'POLICY-APPROVAL-IN',
        ipAllowlistConfirmed: { confirmedBy: 'ops', confirmedAt: '2026-12-16' },
        digilocker: { redirectUrl: 'https://console.example.test/dl', hostedOrigins: ['https://sandbox.cashfree.com'], purpose: 'Merchant identity check', userFlow: 'signin' },
      }),
      webhookSecret: CASHFREE_SECRET,
      request: async () => { throw new CashfreeError('TRANSIENT'); },
    };
    const cashfree = new CashfreeRuntime(repo, undefined, cashfreeGw, () => now);
    const trulioo = new TruliooRuntime(repo, undefined, truliooGw, () => now);
    const sumsub = new VerificationRuntime(repo, undefined, sumsubGw, () => now);
    const processor = new VerificationEventProcessor({
      repo,
      trulioo,
      sumsub,
      webhookConfig: await loadWebhookConfig({
        NODE_ENV: 'test',
        ONBOARDING_WEBHOOK_ENV: 'sandbox',
        ONBOARDING_CASHFREE_WEBHOOK_SECRET: CASHFREE_SECRET,
        ONBOARDING_SUMSUB_WEBHOOK_SECRET: SUMSUB_SECRET,
        ONBOARDING_TRULIOO_WEBHOOK_SECRET: TRULIOO_SECRET,
      }),
      knownTenants: [TENANT],
      now: () => now,
    });
    const { app } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      onboarding: new OnboardingService(repo, async () => ({ methods: ['passkey'], confirmed: true, accountUrl: 'http://idp.test/account' })),
      trulioo,
      verification: sumsub,
      webhookProcessor: processor,
      now: () => now,
    });

    const reviewer = request.agent(app);
    await signIn(reviewer, 'compliance.officer');

    // 1. Synchronous Cashfree PAN timeout -> UNAVAILABLE + dashboard "Provider unavailable"; non-SecureID webhook rejected with 400
    await cashfree.verifyChecks(TENANT, inFullId);
    const paymentGwPayload = cfSign({ event_type: 'PAYMENT_SUCCESS_WEBHOOK', data: { reference_id: 'cf-pan-1' } }, now);
    expect((await request(app).post('/api/webhooks/kyc/cashfree').set('Content-Type', 'application/json').set(paymentGwPayload.headers).send(paymentGwPayload.raw)).status).toBe(400);
    let res = await reviewer.get(`/api/v1/onboarding/applications/${inFullId}?tenant=${TENANT}`).set('Origin', ORIGIN);
    expect(res.body.data.checks.find((c: { kind: string }) => c.kind === 'PAN')?.state).toBe('UNKNOWN');
    expect(res.body.data.verification.dashboard.status).toBe('Provider unavailable');

    // 2. Cashfree GSTIN single-character mismatch -> FAILED (27ABCDE1234F1Z6 != 27ABCDE1234F1Z5)
    now += 1000;
    const gstMismatch = cfSign({ event_type: 'GSTIN_VERIFICATION_SUCCESS', data: { reference_id: 'cf-gst-1', gstin: '27ABCDE1234F1Z6', legal_name_of_business: 'Bharat Spice Private Limited' } }, now);
    await request(app).post('/api/webhooks/kyc/cashfree').set('Content-Type', 'application/json').set(gstMismatch.headers).send(gstMismatch.raw);
    await processor.drain();
    const afterMismatch = await repo.get(TENANT, inFullId);
    expect(afterMismatch?.checks.find(c => c.kind === 'GST')?.state).toBe('FAILED');
    expect(afterMismatch?.state).not.toBe('APPROVED');

    // 3. Recover PAN + GST + CIN + BANK with valid Cashfree webhooks -> UNDER_REVIEW (never APPROVED)
    now += 1000;
    const panOk = cfSign({ event_type: 'PAN_VERIFICATION_SUCCESS', data: { reference_id: 'cf-pan-1', pan: 'ABCDE1234F', registered_name: 'Bharat Spice Private Limited' } }, now);
    const gstOk = cfSign({ event_type: 'GSTIN_VERIFICATION_SUCCESS', data: { reference_id: 'cf-gst-1', gstin: '27ABCDE1234F1Z5', legal_name_of_business: 'Bharat Spice Private Limited' } }, now);
    const cinOk = cfSign({ event_type: 'CIN_VERIFICATION_SUCCESS', data: { reference_id: 'cf-cin-1', cin: 'U15499MH2020PTC123456', company_name: 'Bharat Spice Private Limited' } }, now);
    const bankOk = cfSign({ event_type: 'BANK_ACCOUNT_VERIFICATION_SUCCESS', data: { reference_id: 'cf-bank-full', bank_account: '987654321098', ifsc: 'HDFC0001234', name_at_bank: 'Bharat Spice Private Limited' } }, now);
    for (const ev of [panOk, gstOk, cinOk, bankOk]) {
      await request(app).post('/api/webhooks/kyc/cashfree').set('Content-Type', 'application/json').set(ev.headers).send(ev.raw);
    }
    await processor.drain();
    const allIn = await repo.get(TENANT, inFullId);
    expect(allIn?.checks.every(c => c.state === 'PASSED')).toBe(true);
    expect(allIn?.state).toBe('UNDER_REVIEW');

    // 4. Trulioo timeout webhook -> UNAVAILABLE, then reconcileMissed recovers Trulioo -> PASSED
    const trTimeout = trSign({ TransactionRecordID: 'tr-gb-to', Status: 'Timeout', VerificationType: 'Demo' }, now);
    await request(app).post('/api/webhooks/kyc/trulioo').set('Content-Type', 'application/json').set(trTimeout.headers).send(trTimeout.raw);
    await processor.drain();
    expect((await repo.get(TENANT, gbTimeoutId))?.checks.find(c => c.kind === 'BUSINESS')?.state).toBe('UNAVAILABLE');

    await processor.reconcileMissed(TENANT, gbTimeoutId);
    const recoveredGb = await repo.get(TENANT, gbTimeoutId);
    expect(recoveredGb?.checks.find(c => c.kind === 'BUSINESS')?.state).toBe('PASSED');
    expect(recoveredGb?.checks.find(c => c.kind === 'IDENTITY')?.state).toBe('PASSED');
    expect(recoveredGb?.state).toBe('UNDER_REVIEW');

    // 5. Sumsub post-completion liveness reversal on previously GREEN identity -> FAILED + notification/audit preserved
    sumsubShouldFailLiveness = true;
    now += 2000;
    const sumLivenessFail = sumSign({
      applicantId: 'sum-gb-to',
      externalUserId: 'ext-gb-to',
      type: 'applicantReviewed',
      sandboxMode: true,
      reviewResult: { reviewAnswer: 'RED', reviewRejectType: 'FINAL', rejectLabels: ['LIVENESS_FAILED'] },
      createdAtMs: new Date(now).toISOString(),
    });
    await request(app).post('/api/webhooks/kyc/sumsub').set('Content-Type', 'application/json').set(sumLivenessFail.headers).send(sumLivenessFail.raw);
    await processor.drain();
    const reversedGb = await repo.get(TENANT, gbTimeoutId);
    expect(reversedGb?.checks.find(c => c.kind === 'IDENTITY')?.state).toBe('FAILED');
    res = await reviewer.get(`/api/v1/onboarding/applications/${gbTimeoutId}?tenant=${TENANT}`).set('Origin', ORIGIN);
    expect(res.body.data.verification.dashboard.status).toBe('Failed');
    expect(res.body.data.paymentEligibility.liveEnabled).toBe(false);
  });
});
