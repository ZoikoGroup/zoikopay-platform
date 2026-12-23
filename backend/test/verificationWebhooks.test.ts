import { createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { Pool } from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadWebhookConfig } from '../src/onboarding/webhookConfig.js';
import {
  MemoryWebhookStore,
  PgWebhookStore,
  VerificationEventProcessor,
} from '../src/onboarding/webhookProcessor.js';
import { profileSchema } from '../src/onboarding/policy.js';
import type { Repository } from '../src/onboarding/repository.js';
import { PgRepository } from '../src/onboarding/repository.js';
import type { Application } from '../src/onboarding/service.js';
import { OnboardingService } from '../src/onboarding/service.js';
import { VerificationRuntime } from '../src/onboarding/verificationRuntime.js';
import { hostedConfiguration, type HostedGateway } from '../src/onboarding/hostedProvider.js';
import { TruliooRuntime, truliooConfiguration, type TruliooGateway } from '../src/onboarding/trulioo.js';
import { CashfreeRuntime, cashfreeConfiguration, type CashfreeGateway } from '../src/onboarding/cashfree.js';
import { FakeAccounts, FakeIdp, ORIGIN, signIn, testConfig } from './helpers.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import { TestDirectory } from './memberships.js';
import { createDisposableRuntimeRole } from './pgRoleHelper.js';
import { HealthMonitor } from '../src/services/health.js';
import { pino } from 'pino';

const SUMSUB_SECRET = 'sumsub-webhook-sandbox-secret-0123456789';
const TRULIOO_SECRET = 'trulioo-webhook-sandbox-secret-0123456789';
const CASHFREE_SECRET = 'cashfree-secureid-webhook-secret-0123456789';

function createMemoryRepo(initial: Application[] = []) {
  const apps = new Map<string, Application>(initial.map(a => [`${a.tenant}:${a.id}`, structuredClone(a)]));
  const events: { tenant: string; appId: string; name: string; detail: Record<string, unknown> }[] = [];
  const repo: Repository = {
    async list(tenant) {
      return [...apps.values()].filter(a => a.tenant === tenant).map(a => structuredClone(a));
    },
    async get(tenant, id) {
      const a = apps.get(`${tenant}:${id}`);
      return a ? structuredClone(a) : undefined;
    },
    async command(tenant, _actor, _key, _digest, id, _req, change) {
      const res = await change(await repo.get(tenant, id));
      apps.set(`${tenant}:${res.app.id}`, structuredClone(res.app));
      events.push({ tenant, appId: res.app.id, name: res.event.name, detail: res.event.detail });
      return structuredClone(res.app);
    },
    async history(tenant, id) {
      return events.filter(e => e.tenant === tenant && e.appId === id);
    },
  };
  return {
    repo,
    events,
    put(app: Application) {
      apps.set(`${app.tenant}:${app.id}`, structuredClone(app));
    },
  };
}

const PERSON_ID = '11111111-1111-4111-8111-111111111111';

function makeApp(opts: {
  id?: string;
  tenant?: string;
  legalEntity?: string;
  country?: string;
  state?: Application['state'];
  checks?: Application['checks'];
  hostedSessions?: Application['hostedSessions'];
  legalName?: string;
  registration?: string;
  pan?: string;
  bankAccount?: string;
  ifsc?: string;
  aadhaarLast4?: string;
  personName?: string;
  personDob?: string;
  now?: number;
}): Application {
  const now = opts.now ?? Date.now();
  const id = opts.id ?? randomUUID();
  const country = opts.country ?? 'GB';
  return {
    id,
    tenant: opts.tenant ?? 'ten_fictional',
    legalEntity: opts.legalEntity ?? 'mer_fictional_1',
    owner: 'owner-1',
    version: 1,
    state: opts.state ?? 'VERIFICATION_PENDING',
    step: 'review',
    profile: profileSchema.parse({
      country,
      entity: 'COMPANY',
      legalName: opts.legalName ?? 'Fictional Shoes Ltd',
      registration: opts.registration ?? 'REG-001234',
      pan: opts.pan ?? (country === 'IN' ? 'ABCDE1234F' : ''),
      gstApplies: false,
      address: {},
      operatingAddress: null,
      category: '',
      people: [
        {
          id: PERSON_ID,
          name: opts.personName ?? 'Asha Fictional',
          dob: opts.personDob ?? '1990-01-15',
          roles: ['DIRECTOR', 'REPRESENTATIVE', 'OWNER'],
          ownership: 100,
          address: {},
          residenceCountry: country,
          identityType: country === 'IN' ? 'AADHAAR' : 'PASSPORT',
          identityReference: opts.aadhaarLast4 ?? (country === 'IN' ? '1234' : 'PASS12345'),
        },
      ],
      support: { address: null, showPhone: false },
      bank: {
        holder: opts.legalName ?? 'Fictional Shoes Ltd',
        account: opts.bankAccount ?? '123456789012',
        ifsc: country === 'IN' ? (opts.ifsc ?? 'HDFC0001234') : '',
      },
      capabilities: [],
      pep: null,
      complexOwnership: null,
      extras: { fraud: 'BASELINE', tax: false, climate: false },
    }),
    documents: [],
    binding: 'bind-1',
    checks: opts.checks ?? [
      {
        id: 'chk-id-1',
        kind: 'IDENTITY',
        slot: `IDENTITY:${PERSON_ID}`,
        state: 'PENDING',
        source: 'PROVIDER_SANDBOX',
        binding: 'bind-1',
        attempts: 1,
        reason: 'sumsub_pending',
        reference: 'sumsub-app-1',
      },
    ],
    hostedSessions: opts.hostedSessions ?? [],
    consent: {
      actor: 'owner-1',
      version: 1,
      at: new Date(now).toISOString(),
      expiresAt: new Date(now + 86400000).toISOString(),
      terms: 'test',
      external: true,
    },
    decisions: [],
    updated: new Date(now).toISOString(),
  };
}

function signSumsub(body: object, secret = SUMSUB_SECRET, alg: 'HMAC_SHA256_HEX' | 'HMAC_SHA512_HEX' = 'HMAC_SHA256_HEX') {
  const raw = Buffer.from(JSON.stringify(body));
  const digest = createHmac(alg === 'HMAC_SHA512_HEX' ? 'sha512' : 'sha256', secret).update(raw).digest('hex');
  return { raw, headers: { 'x-payload-digest-alg': alg, 'x-payload-digest': digest } };
}

function signTrulioo(body: object | string, secret = TRULIOO_SECRET, tsMs?: number) {
  const raw = typeof body === 'string' ? Buffer.from(body) : Buffer.from(JSON.stringify(body));
  const sig = createHmac('sha256', secret).update(raw).digest('hex');
  return {
    raw,
    headers: {
      'x-trulioo-signature': sig,
      ...(tsMs !== undefined ? { 'x-trulioo-timestamp': String(tsMs) } : {}),
    },
  };
}

function signCashfree(body: object | string, tsMs: number, secret = CASHFREE_SECRET) {
  const raw = typeof body === 'string' ? Buffer.from(body) : Buffer.from(JSON.stringify(body));
  const ts = String(tsMs);
  const sig = createHmac('sha256', secret).update(Buffer.concat([Buffer.from(ts), raw])).digest('base64');
  return {
    raw,
    headers: {
      'x-webhook-timestamp': ts,
      'x-webhook-signature': sig,
    },
  };
}

function sandboxWebhookEnv(nowEnv: Record<string, string | undefined> = {}) {
  return loadWebhookConfig({
    NODE_ENV: 'test',
    ONBOARDING_WEBHOOK_ENV: 'sandbox',
    ONBOARDING_LIVE_VERIFICATION_AUTHORIZED: 'false',
    ONBOARDING_SUMSUB_WEBHOOK_SECRET: SUMSUB_SECRET,
    ONBOARDING_TRULIOO_WEBHOOK_SECRET: TRULIOO_SECRET,
    ONBOARDING_CASHFREE_WEBHOOK_SECRET: CASHFREE_SECRET,
    ...nowEnv,
  });
}

describe('KYC/KYB provider webhook integrations (Sumsub, Trulioo, Cashfree Secure ID)', () => {
  it('enforces environment separation and keeps production fail-closed unless authorized', async () => {
    const sbx = await sandboxWebhookEnv();
    expect(sbx.environment).toBe('sandbox');
    expect(sbx.liveAuthorized).toBe(false);
    expect(sbx.providers.SUMSUB.configured).toBe(true);
    expect(sbx.providers.TRULIOO.configured).toBe(true);
    expect(sbx.providers.CASHFREE_SECUREID.configured).toBe(true);

    const prod = await loadWebhookConfig({
      NODE_ENV: 'production',
      ONBOARDING_LIVE_VERIFICATION_AUTHORIZED: 'false',
      ONBOARDING_SUMSUB_WEBHOOK_SECRET: SUMSUB_SECRET,
    });
    expect(prod.environment).toBe('production');
    expect(prod.liveAuthorized).toBe(false);
    expect(prod.providers.SUMSUB.enabled).toBe(false);
    expect(prod.providers.TRULIOO.enabled).toBe(false);
    expect(prod.providers.CASHFREE_SECUREID.enabled).toBe(false);
    expect(prod.providers.SUMSUB.reason).toContain('BLOCKED');
  });

  it('validates HTTP endpoints for valid, invalid, missing signatures, malformed JSON, unknown merchant/tx, and duplicate events', async () => {
    const now = Date.now();
    const tenant = FIXTURE_IDS.tenants.northwind;
    const appId = randomUUID();
    const truliooApp = makeApp({
      id: appId,
      tenant,
      legalEntity: 'cell_uk_01',
      country: 'GB',
      legalName: 'Fictional Shoes Ltd',
      registration: 'REG-001234',
      checks: [
        {
          id: 'chk-bus-1',
          kind: 'BUSINESS',
          slot: 'BUSINESS:business',
          state: 'PENDING',
          source: 'PROVIDER_SANDBOX',
          binding: 'bind-1',
          attempts: 1,
          reason: 'trulioo_pending',
          reference: 'tx-trulioo-1',
        },
      ],
      now,
    });
    const { repo } = createMemoryRepo([truliooApp]);
    const truliooGw: TruliooGateway = {
      config: truliooConfiguration.parse({
        environment: 'sandbox',
        sandboxConfirmation: { confirmedBy: 'test', confirmedAt: '2026-12-16' },
        region: 'eu',
        clientIdFile: '/tmp/id',
        clientSecretFile: '/tmp/secret',
        packageId: randomUUID(),
        verificationType: 'Demo',
        countries: ['GB'],
        ownershipCountries: [],
        tenants: [tenant],
        approvedFictionalApplications: [appId],
        policyApprovalReference: 'POLICY-APPROVAL-001',
        fieldApprovals: [],
      }),
      webhookSecret: TRULIOO_SECRET,
      request: async () => ({
        TransactionID: 'tx-1',
        TransactionRecordID: 'tx-trulioo-1',
        Record: {
          TransactionRecordID: 'tx-trulioo-1',
          RecordStatus: 'match',
          DatasourceResults: [
            {
              DatasourceName: 'UK Registry',
              DatasourceFields: [
                { FieldName: 'BusinessName', Status: 'match' },
                { FieldName: 'BusinessRegistrationNumber', Status: 'match' },
              ],
              AppendedFields: [
                { FieldName: 'BusinessName', Data: 'Fictional Shoes Ltd' },
                { FieldName: 'BusinessRegistrationNumber', Data: 'REG-001234' },
                { FieldName: 'BusinessStatus', Data: 'Active' },
              ],
            },
          ],
        },
      }),
    };
    const truliooRuntime = new TruliooRuntime(repo, undefined, truliooGw, () => now);
    const processor = new VerificationEventProcessor({
      repo,
      trulioo: truliooRuntime,
      webhookConfig: await sandboxWebhookEnv(),
      knownTenants: [tenant],
      now: () => now,
    });

    const idp = new FakeIdp(() => now);
    const directory = new TestDirectory();
    const accounts = new FakeAccounts();
    const onboarding = new OnboardingService(repo, async () => ({ methods: ['passkey'], confirmed: true, accountUrl: 'http://idp.test/account' }));
    const { app } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp,
      accounts,
      directory,
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      onboarding,
      trulioo: truliooRuntime,
      webhookProcessor: processor,
      now: () => now,
    });

    // Missing signature -> 401
    const missing = await request(app)
      .post('/api/webhooks/kyc/trulioo')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ TransactionRecordID: 'tx-trulioo-1', VerificationType: 'Demo' }));
    expect(missing.status).toBe(401);

    // Invalid signature -> 401
    const badSig = await request(app)
      .post('/api/webhooks/kyc/trulioo')
      .set('Content-Type', 'application/json')
      .set('x-trulioo-signature', '0'.repeat(64))
      .send(JSON.stringify({ TransactionRecordID: 'tx-trulioo-1', VerificationType: 'Demo' }));
    expect(badSig.status).toBe(401);

    // Valid signature on malformed JSON -> 400
    const malformedBody = '{not-json';
    const malformedSig = signTrulioo(malformedBody, TRULIOO_SECRET, now);
    const malformed = await request(app)
      .post('/api/webhooks/kyc/trulioo')
      .set('Content-Type', 'application/json')
      .set(malformedSig.headers)
      .send(malformedBody);
    expect(malformed.status).toBe(400);

    // Valid signature on unknown transaction / merchant -> 404
    const unknownSig = signTrulioo({ TransactionRecordID: 'tx-does-not-exist', VerificationType: 'Demo', Status: 'Completed' }, TRULIOO_SECRET, now);
    const unknown = await request(app)
      .post('/api/webhooks/kyc/trulioo')
      .set('Content-Type', 'application/json')
      .set(unknownSig.headers)
      .send(unknownSig.raw.toString('utf8'));
    expect(unknown.status).toBe(404);

    // Valid signature matching check -> 202 accepted + processed to PASSED (without auto-approving account)
    const validPayload = {
      TransactionRecordID: 'tx-trulioo-1',
      CustomerReferenceID: `${appId}:chk-bus-1`,
      CountryCode: 'GB',
      Status: 'Completed',
      VerificationType: 'Demo',
      Record: { TransactionRecordID: 'tx-trulioo-1', RecordStatus: 'match' },
    };
    const valid = signTrulioo(validPayload, TRULIOO_SECRET, now);
    const ok = await request(app)
      .post('/api/webhooks/kyc/trulioo')
      .set('Content-Type', 'application/json')
      .set(valid.headers)
      .send(valid.raw.toString('utf8'));
    expect(ok.status).toBe(202);
    expect(ok.body.accepted).toBe(true);
    await processor.drain();

    const updated = await repo.get(tenant, appId);
    expect(updated?.checks[0]?.state).toBe('PASSED');
    expect(updated?.state).toBe('UNDER_REVIEW'); // Still requires two-person review, never APPROVED!

    // Duplicate delivery -> 202 IGNORED_DUPLICATE
    const dup = await request(app)
      .post('/api/webhooks/kyc/trulioo')
      .set('Content-Type', 'application/json')
      .set(valid.headers)
      .send(valid.raw.toString('utf8'));
    expect(dup.status).toBe(202);
    expect(dup.body.duplicate).toBe(true);

    // Reviewer-only webhook event inspection & unauthorized replay check
    const merchantAgent = request.agent(app);
    await signIn(merchantAgent, 'merchant.owner');
    const forbiddenMetrics = await merchantAgent.get(`/api/v1/onboarding/webhooks/metrics?tenant=${tenant}`).set('Origin', ORIGIN);
    expect(forbiddenMetrics.status).toBe(403);

    const reviewerAgent = request.agent(app);
    await signIn(reviewerAgent, 'compliance.officer');
    const appViewRes = await reviewerAgent.get(`/api/v1/onboarding/applications/${appId}?tenant=${tenant}`).set('Origin', ORIGIN);
    expect(appViewRes.status).toBe(200);
    expect(appViewRes.body.data.paymentEligibility.liveEnabled).toBe(false);
    expect(appViewRes.body.data.verification.dashboard.status).toBe('Additional review required');
    expect(appViewRes.body.data.verification.dashboard.providerName).toBe('Trulioo');
    const metricsRes = await reviewerAgent.get(`/api/v1/onboarding/webhooks/metrics?tenant=${tenant}`).set('Origin', ORIGIN);
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.body.data.processed).toBe(1);
    expect(metricsRes.body.data.duplicates).toBe(1);
    expect(metricsRes.body.data.signatureFailures).toBe(2);

    const unauthReplay = await merchantAgent
      .post(`/api/v1/onboarding/webhooks/events/${ok.body.eventId}/replay?tenant=${tenant}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID());
    expect(unauthReplay.status).toBe(403);

    const authReplay = await reviewerAgent
      .post(`/api/v1/onboarding/webhooks/events/${ok.body.eventId}/replay?tenant=${tenant}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID());
    expect(authReplay.status).toBe(200);
  });

  it('handles Sumsub lifecycle events, resubmission, out-of-order stale events, and post-approval adverse changes', async () => {
    let now = Date.now();
    const appId = randomUUID();
    const sumsubApp = makeApp({
      id: appId,
      tenant: 'ten_fictional',
      country: 'GB',
      legalName: 'Fictional Shoes Ltd',
      hostedSessions: [
        {
          id: 'sess-sumsub-1',
          provider: 'SUMSUB',
          subject: PERSON_ID,
          country: 'GB',
          externalUserId: 'ext-user-1',
          applicantId: 'sumsub-app-1',
          binding: 'bind-1',
          level: 'identity',
          state: 'PENDING',
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 3600000).toISOString(),
          attempts: 1,
          events: [],
        },
      ],
      now,
    });
    const { repo } = createMemoryRepo([sumsubApp]);

    const reviewState: { answer: 'GREEN' | 'RED'; rejectType?: 'RETRY' | 'FINAL'; firstName: string } = {
      answer: 'GREEN',
      firstName: 'Asha',
    };
    const sumsubGw: HostedGateway = {
      config: hostedConfiguration.parse({
        environment: 'sandbox',
        tokenFile: '/tmp/tok',
        secretFile: '/tmp/sec',
        webhookSecretFile: '/tmp/wh',
        tenants: ['ten_fictional'],
        approvedFictionalApplications: [appId],
        individualLevel: 'identity',
        businessLevel: 'business',
        coverage: { identity: ['IDENTITY'] },
        policyApprovalReference: 'POLICY-APPROVAL-SUMSUB',
        hostedOrigins: ['https://in.sumsub.com'],
        biometricCapture: true,
        countries: ['GB'],
        sandboxConfirmation: { method: 'DASHBOARD_SANDBOX_MODE', confirmedBy: 'ops', confirmedAt: '2026-12-16' },
      }),
      webhookSecret: SUMSUB_SECRET,
      create: async () => 'https://in.sumsub.com/websdk/1',
      refresh: async () => ({
        applicantId: 'sumsub-app-1',
        reviewId: 'rev-1',
        attempt: 'att-1',
        state: reviewState.answer === 'GREEN' ? 'COMPLETED' : 'FAILED',
        reviewAnswer: reviewState.answer,
        ...(reviewState.rejectType ? { rejectType: reviewState.rejectType } : {}),
        coverage: ['IDENTITY'],
        identity: { name: `${reviewState.firstName} Fictional`, dob: '1990-01-15', documentNumber: 'PASS12345' },
      }),
      linkBeneficiary: async () => {},
    };

    const sumsubRuntime = new VerificationRuntime(repo, undefined, sumsubGw, () => now);
    const processor = new VerificationEventProcessor({
      repo,
      sumsub: sumsubRuntime,
      webhookConfig: await sandboxWebhookEnv(),
      knownTenants: ['ten_fictional'],
      now: () => now,
    });

    // 1. Resubmission requested (applicantReset)
    const resetSig = signSumsub({
      applicantId: 'sumsub-app-1',
      externalUserId: 'ext-user-1',
      type: 'applicantReset',
      sandboxMode: true,
      createdAtMs: new Date(now).toISOString(),
    });
    const resetRes = await processor.receive('SUMSUB', resetSig.raw, resetSig.headers, { syncForTest: true });
    expect(resetRes.accepted).toBe(true);
    let current = await repo.get('ten_fictional', appId);
    expect(current?.checks[0]?.state).toBe('FAILED');
    expect(current?.checks[0]?.reason).toBe('resubmission_requested');

    // 2. Successful review -> check PASSED, app UNDER_REVIEW (never APPROVED)
    now += 10000;
    const greenSig = signSumsub({
      applicantId: 'sumsub-app-1',
      externalUserId: 'ext-user-1',
      type: 'applicantReviewed',
      sandboxMode: true,
      reviewResult: { reviewAnswer: 'GREEN' },
      createdAtMs: new Date(now).toISOString(),
    });
    await processor.receive('SUMSUB', greenSig.raw, greenSig.headers, { syncForTest: true });
    current = await repo.get('ten_fictional', appId);
    expect(current?.checks[0]?.state).toBe('PASSED');
    expect(current?.state).toBe('UNDER_REVIEW');

    // 3. Out-of-order delayed event from earlier timestamp -> STALE, must not regress PASSED check
    const staleSig = signSumsub({
      applicantId: 'sumsub-app-1',
      externalUserId: 'ext-user-1',
      type: 'applicantPending',
      sandboxMode: true,
      createdAtMs: new Date(now - 5000).toISOString(),
    });
    const staleRes = await processor.receive('SUMSUB', staleSig.raw, staleSig.headers, { syncForTest: true });
    expect(staleRes.stale).toBe(true);
    expect(staleRes.status).toBe('STALE');
    current = await repo.get('ten_fictional', appId);
    expect(current?.checks[0]?.state).toBe('PASSED');

    // 4. Previously APPROVED merchant receiving a later adverse RED FINAL event -> regresses APPROVED -> SUSPENDED
    await repo.command('ten_fictional', 'reviewer-1', randomUUID(), 'd1', appId, 'approve', async app => ({
      app: { ...app!, state: 'APPROVED', recommendation: { actor: 'reviewer-1', binding: app!.binding ?? 'bind-1' }, version: app!.version + 1 },
      event: { name: 'onboarding.approved', detail: {} },
    }));
    now += 10000;
    reviewState.answer = 'RED';
    reviewState.rejectType = 'FINAL';
    const adverseSig = signSumsub({
      applicantId: 'sumsub-app-1',
      externalUserId: 'ext-user-1',
      type: 'applicantReviewed',
      sandboxMode: true,
      reviewResult: { reviewAnswer: 'RED', reviewRejectType: 'FINAL', rejectLabels: ['FORGERY'] },
      createdAtMs: new Date(now).toISOString(),
    });
    await processor.receive('SUMSUB', adverseSig.raw, adverseSig.headers, { syncForTest: true });
    current = await repo.get('ten_fictional', appId);
    expect(current?.state).toBe('SUSPENDED');
    expect(current?.recommendation).toBeUndefined();
    expect(current?.checks[0]?.state).toBe('FAILED');
  });

  it('rejects single-character mismatches, isolates cross-merchant events, rejects Cashfree PG events, and recovers outages via retry & reconciliation', async () => {
    let now = Date.now();
    const inAppId = randomUUID();
    const otherAppId = randomUUID();
    const appIN = makeApp({
      id: inAppId,
      tenant: 'ten_in_1',
      legalEntity: 'mer_in_1',
      country: 'IN',
      legalName: 'Bharat Craft Private Limited',
      pan: 'ABCDE1234F',
      bankAccount: '987654321098',
      ifsc: 'HDFC0001234',
      aadhaarLast4: '5678',
      personName: 'Asha India',
      personDob: '1991-04-05',
      checks: [
        { id: 'chk-cf-bank', kind: 'BANK', slot: 'BANK:primary', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-1', attempts: 1, reason: 'pending', reference: 'cf-ref-bank-1' },
        { id: 'chk-cf-dl', kind: 'IDENTITY', slot: `IDENTITY:${PERSON_ID}`, state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-1', attempts: 1, reason: 'pending', reference: 'cf-dl-sess-1' },
      ],
      hostedSessions: [
        { id: 'cf-dl-sess-1', provider: 'CASHFREE_DIGILOCKER', subject: PERSON_ID, country: 'IN', externalUserId: 'cf-dl-sess-1', applicantId: 'cf-ref-dl-1', binding: 'bind-1', level: 'DIGILOCKER_AADHAAR', state: 'PENDING', createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), attempts: 1, events: [] },
      ],
      now,
    });
    const appOther = makeApp({
      id: otherAppId,
      tenant: 'ten_other',
      legalEntity: 'mer_other',
      country: 'GB',
      checks: [
        { id: 'chk-other', kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-1', attempts: 1, reason: 'pending', reference: 'tx-other-1' },
      ],
      now,
    });
    const { repo } = createMemoryRepo([appIN, appOther]);

    let digilockerFailCount = 0;
    const cashfreeGw: CashfreeGateway = {
      config: cashfreeConfiguration.parse({
        environment: 'sandbox',
        apiVersion: '2024-12-01',
        clientIdFile: '/tmp/cf-id',
        clientSecretFile: '/tmp/cf-sec',
        tenants: ['ten_in_1'],
        approvedFictionalApplications: [inAppId],
        checks: ['PAN', 'GST', 'BUSINESS', 'BANK', 'IDENTITY'],
        policyApprovalReference: 'POLICY-APPROVAL-CF',
        ipAllowlistConfirmed: { confirmedBy: 'ops', confirmedAt: '2026-12-16' },
        digilocker: {
          redirectUrl: 'https://console.example.test/dl',
          hostedOrigins: ['https://sandbox.cashfree.com'],
          purpose: 'Merchant onboarding identity check',
          userFlow: 'signin',
        },
      }),
      webhookSecret: CASHFREE_SECRET,
      request: async (_method, reqPath) => {
        if (digilockerFailCount > 0) {
          digilockerFailCount--;
          throw new Error('503 provider temporarily unavailable');
        }
        if (reqPath.includes('/digilocker?')) {
          return { status: 'AUTHENTICATED', reference_id: 'cf-ref-dl-1' };
        }
        if (reqPath.includes('/digilocker/document/AADHAAR')) {
          return { status: 'SUCCESS', uid: 'xxxxxxxx5678', name: 'Asha India', dob: '05-04-1991' };
        }
        return {};
      },
    };
    const cashfreeRuntime = new CashfreeRuntime(repo, undefined, cashfreeGw, () => now);
    const processor = new VerificationEventProcessor({
      repo,
      cashfree: cashfreeRuntime,
      webhookConfig: await sandboxWebhookEnv(),
      knownTenants: ['ten_in_1', 'ten_other'],
      now: () => now,
      maxRetries: 3,
      baseBackoffMs: 1000,
    });

    // Reject Cashfree Payment Gateway event schema on Secure ID endpoint
    const pgBody = { type: 'PAYMENT_SUCCESS_WEBHOOK', data: { reference_id: 'cf-ref-bank-1', order: { order_id: 'ord_1' } } };
    const pgSigned = signCashfree(pgBody, now);
    await expect(processor.receive('CASHFREE_SECUREID', pgSigned.raw, pgSigned.headers)).rejects.toThrow(/payment gateway/i);

    // Cross-merchant / country routing isolation: Cashfree cannot verify GB merchant even if queried across tenants
    const crossMerchantBody = { event_type: 'BANK_ACCOUNT_VERIFICATION_SUCCESS', data: { reference_id: 'tx-other-1', bank_account: '123456789012', ifsc: '010203' } };
    const crossSigned = signCashfree(crossMerchantBody, now);
    await processor.receive('CASHFREE_SECUREID', crossSigned.raw, crossSigned.headers, { syncForTest: true });
    const otherAfter = await repo.get('ten_other', otherAppId);
    expect(otherAfter?.checks[0]?.state).toBe('PENDING'); // Country routing gate kept GB isolated from Cashfree

    // Single-character mismatch in bank account number -> FAILED (must not match or approve)
    const mismatchBank = {
      event_type: 'BANK_ACCOUNT_VERIFICATION_SUCCESS',
      data: {
        reference_id: 'cf-ref-bank-1',
        bank_account: '987654321099', // differs in last digit '9' vs '8'
        ifsc: 'HDFC0001234',
        name_at_bank: 'Bharat Craft Private Limited',
      },
    };
    const mismatchSigned = signCashfree(mismatchBank, now);
    await processor.receive('CASHFREE_SECUREID', mismatchSigned.raw, mismatchSigned.headers, { syncForTest: true });
    const inAfterMismatch = await repo.get('ten_in_1', inAppId);
    expect(inAfterMismatch?.checks[0]?.state).toBe('FAILED');
    expect(inAfterMismatch?.checks[0]?.reason).toContain('mismatch');

    // Outage recovery via retry backoff (simulated transient DigiLocker outage -> FAILED_RETRYABLE -> retry succeeds)
    now += 5000;
    const dlBody = {
      event_type: 'DIGILOCKER_VERIFICATION_SUCCESS',
      data: { verification_id: 'cf-dl-sess-1', reference_id: 'cf-ref-dl-1' },
    };
    const dlSigned = signCashfree(dlBody, now);
    digilockerFailCount = 1;
    await processor.receive('CASHFREE_SECUREID', dlSigned.raw, dlSigned.headers, { syncForTest: true });
    let inAfterOutage = await repo.get('ten_in_1', inAppId);
    expect(inAfterOutage?.hostedSessions?.[0]?.state).toBe('UNKNOWN');

    now += 60000;
    const rec = await processor.reconcileMissed('ten_in_1', inAppId);
    expect(rec.reconciled).toBeGreaterThanOrEqual(1);
    inAfterOutage = await repo.get('ten_in_1', inAppId);
    expect(inAfterOutage?.checks[1]?.state).toBe('PASSED');
    expect(inAfterOutage?.checks[1]?.reason).toBe('digilocker_aadhaar_masked_match');
  });

  it('handles provider outages through exponential backoff retries into dead-letter and authorized replay, plus Trulioo single-character mismatch & circuit breaker', async () => {
    let now = Date.now();
    const appId = randomUUID();
    const app = makeApp({
      id: appId,
      tenant: 'ten_fictional',
      country: 'GB',
      legalName: 'Fictional Shoes Ltd',
      registration: 'REG-001234',
      checks: [
        { id: 'chk-bus', kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-1', attempts: 1, reason: 'pending', reference: 'tx-outage-1' },
      ],
      now,
    });
    const { repo } = createMemoryRepo([app]);
    let mode: 'outage' | 'mismatch' | 'healthy' = 'outage';
    const truliooGw: TruliooGateway = {
      config: truliooConfiguration.parse({
        environment: 'sandbox',
        sandboxConfirmation: { confirmedBy: 'test', confirmedAt: '2026-12-16' },
        region: 'eu',
        clientIdFile: '/tmp/id',
        clientSecretFile: '/tmp/sec',
        packageId: randomUUID(),
        verificationType: 'Demo',
        countries: ['GB'],
        ownershipCountries: [],
        tenants: ['ten_fictional'],
        approvedFictionalApplications: [appId],
        policyApprovalReference: 'POLICY-APPROVAL-001',
        fieldApprovals: [],
      }),
      webhookSecret: TRULIOO_SECRET,
      request: async () => {
        if (mode === 'outage') throw new Error('503 provider temporarily unavailable');
        return {
          TransactionID: 'tx-outage-http-1',
          TransactionRecordID: 'tx-outage-1',
          Record: {
            TransactionRecordID: 'tx-outage-1',
            RecordStatus: 'match',
            DatasourceResults: [
              {
                DatasourceName: 'UK Registry',
                DatasourceFields: [
                  { FieldName: 'BusinessName', Status: 'match' },
                  { FieldName: 'BusinessRegistrationNumber', Status: 'match' },
                ],
                AppendedFields: [
                  { FieldName: 'BusinessName', Data: mode === 'mismatch' ? 'Fictional Shoe Ltd' : 'Fictional Shoes Ltd' },
                  { FieldName: 'BusinessRegistrationNumber', Data: 'REG-001234' },
                  { FieldName: 'BusinessStatus', Data: 'Active' },
                ],
              },
            ],
          },
        };
      },
    };
    const runtime = new TruliooRuntime(repo, undefined, truliooGw, () => now);
    const store = new MemoryWebhookStore();
    const processor = new VerificationEventProcessor({
      repo,
      store,
      trulioo: runtime,
      webhookConfig: await sandboxWebhookEnv(),
      knownTenants: ['ten_fictional'],
      now: () => now,
      maxRetries: 2,
      baseBackoffMs: 1000,
    });

    const signed = signTrulioo({
      TransactionRecordID: 'tx-outage-1',
      CustomerReferenceID: `${appId}:chk-bus`,
      CountryCode: 'GB',
      Status: 'Completed',
      VerificationType: 'Demo',
      Record: { TransactionRecordID: 'tx-outage-1', RecordStatus: 'match' },
    }, TRULIOO_SECRET, now);

    // Attempt 1 -> FAILED_RETRYABLE
    const r1 = await processor.receive('TRULIOO', signed.raw, signed.headers, { syncForTest: true });
    let ev = await store.get('ten_fictional', r1.eventId);
    expect(ev?.processingStatus).toBe('FAILED_RETRYABLE');

    // Attempt 2 after backoff -> DEAD_LETTER + outage alert + UNAVAILABLE check
    now += 2000;
    await processor.processRetries();
    ev = await store.get('ten_fictional', r1.eventId);
    expect(ev?.processingStatus).toBe('DEAD_LETTER');
    expect((await processor.metrics('ten_fictional')).providerOutageAlerts).toBeGreaterThanOrEqual(1);
    let updated = await repo.get('ten_fictional', appId);
    expect(updated?.checks[0]?.state).toBe('UNAVAILABLE');

    // Replay when provider recovers with single-character mismatch -> FAILED (never approved)
    mode = 'mismatch';
    await processor.replay('ten_fictional', 'reviewer-1', r1.eventId, randomUUID());
    updated = await repo.get('ten_fictional', appId);
    expect(updated?.checks[0]?.state).toBe('FAILED');
    expect(updated?.checks[0]?.reason).toContain('mismatch');

    // Non-sandbox Trulioo event trips circuit breaker (403)
    const liveSigned = signTrulioo({
      TransactionRecordID: 'tx-outage-1',
      VerificationType: 'Live',
      Status: 'Completed',
    }, TRULIOO_SECRET, now);
    await expect(processor.receive('TRULIOO', liveSigned.raw, liveSigned.headers)).rejects.toThrow(/Non-sandbox/i);
  });

  it('supports opt-in startRecovery/stopRecovery, prevents duplicate or overlapping sweeps, and shuts down gracefully', async () => {
    let now = Date.now();
    const appId = randomUUID();
    const app = makeApp({
      id: appId,
      tenant: 'ten_fictional',
      country: 'GB',
      legalName: 'Fictional Shoes Ltd',
      registration: 'REG-001234',
      checks: [
        { id: 'chk-bus-auto', kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-1', attempts: 1, reason: 'pending', reference: 'tx-auto-1' },
      ],
      now,
    });
    const { repo } = createMemoryRepo([app]);
    let calls = 0;
    let mode: 'outage' | 'slow_healthy' = 'outage';
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>(resolve => { releaseSlow = resolve; });

    const truliooGw: TruliooGateway = {
      config: truliooConfiguration.parse({
        environment: 'sandbox',
        sandboxConfirmation: { confirmedBy: 'test', confirmedAt: '2026-12-16' },
        region: 'eu',
        clientIdFile: '/tmp/id',
        clientSecretFile: '/tmp/sec',
        packageId: randomUUID(),
        verificationType: 'Demo',
        countries: ['GB'],
        ownershipCountries: [],
        tenants: ['ten_fictional'],
        approvedFictionalApplications: [appId],
        policyApprovalReference: 'POLICY-APPROVAL-AUTO',
        fieldApprovals: [],
      }),
      webhookSecret: TRULIOO_SECRET,
      request: async () => {
        calls++;
        if (mode === 'outage') throw new Error('503 provider temporarily unavailable');
        await slowGate;
        return {
          TransactionID: 'tx-auto-http-1',
          TransactionRecordID: 'tx-auto-1',
          Record: {
            TransactionRecordID: 'tx-auto-1',
            RecordStatus: 'match',
            DatasourceResults: [
              {
                DatasourceName: 'UK Registry',
                DatasourceFields: [
                  { FieldName: 'BusinessName', Status: 'match' },
                  { FieldName: 'BusinessRegistrationNumber', Status: 'match' },
                ],
                AppendedFields: [
                  { FieldName: 'BusinessName', Data: 'Fictional Shoes Ltd' },
                  { FieldName: 'BusinessRegistrationNumber', Data: 'REG-001234' },
                  { FieldName: 'BusinessStatus', Data: 'Active' },
                ],
              },
            ],
          },
        };
      },
    };
    const runtime = new TruliooRuntime(repo, undefined, truliooGw, () => now);
    const store = new MemoryWebhookStore();
    const processor = new VerificationEventProcessor({
      repo,
      store,
      trulioo: runtime,
      webhookConfig: await sandboxWebhookEnv(),
      knownTenants: ['ten_fictional'],
      now: () => now,
      maxRetries: 4,
      baseBackoffMs: 1000,
    });

    // Opt-in only: not running initially.
    expect(processor.isRecoveryRunning()).toBe(false);

    const signed = signTrulioo({
      TransactionRecordID: 'tx-auto-1',
      CustomerReferenceID: `${appId}:chk-bus-auto`,
      CountryCode: 'GB',
      Status: 'Completed',
      VerificationType: 'Demo',
      Record: { TransactionRecordID: 'tx-auto-1', RecordStatus: 'match' },
    }, TRULIOO_SECRET, now);

    const r1 = await processor.receive('TRULIOO', signed.raw, signed.headers, { syncForTest: true });
    expect((await store.get('ten_fictional', r1.eventId))?.processingStatus).toBe('FAILED_RETRYABLE');
    expect(calls).toBe(1);

    // Backoff hasn't elapsed yet -> processRetries does nothing before nextRetryAt.
    expect(await processor.processRetries()).toBe(0);
    expect(calls).toBe(1);

    // Advance past backoff and start recovery idempotently (calling startRecovery twice must not spawn duplicate timers).
    now += 2000;
    mode = 'slow_healthy';
    processor.startRecovery(15);
    processor.startRecovery(15);
    expect(processor.isRecoveryRunning()).toBe(true);

    // Wait for first slow sweep to enter Trulioo gateway.
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(calls).toBe(2);

    // Overlapping manual call while active sweep is awaiting slowGate must return 0 and not invoke gateway a 3rd time.
    expect(await processor.processRetries()).toBe(0);
    expect(calls).toBe(2);

    // Graceful shutdown: stopRecovery stops future ticks, release in-flight sweep, and close()/drain() completes cleanly.
    const closePromise = processor.close();
    expect(processor.isRecoveryRunning()).toBe(false);
    releaseSlow();
    await closePromise;

    expect((await store.get('ten_fictional', r1.eventId))?.processingStatus).toBe('PROCESSED');
    expect((await repo.get('ten_fictional', appId))?.checks[0]?.state).toBe('PASSED');
    // Confirm no overlapping sweep ran beyond the single recovery call.
    expect(calls).toBe(2);
  });

  const pgUrl = process.env.ONBOARDING_WEBHOOK_TEST_DATABASE_URL ?? process.env.ONBOARDING_EVIDENCE_TEST_DATABASE_URL;
  it.skipIf(!pgUrl)('persists idempotent tenant-isolated webhook records in PostgreSQL with least-privilege RLS and immutability (0003_provider_webhooks.sql)', async () => {
    const admin = new Pool({ connectionString: pgUrl });
    const runtimeName = 'webhook_runtime_' + randomUUID().replaceAll('-', '');
    let repo: PgRepository | undefined;
    let runtimePool: Pool | undefined;
    try {
      const hasSchema = Boolean((await admin.query("SELECT to_regnamespace('onboarding') AS n")).rows[0]?.n);
      if (!hasSchema) {
        for (const file of ['0001_onboarding_sandbox.sql', '0002_verification_attempts.sql']) {
          const sql = (await fs.readFile(new URL(`../sql/sandbox/${file}`, import.meta.url), 'utf8')).split('-- +goose Down')[0]!;
          await admin.query(sql);
        }
      }
      const hasWebhookTable = Boolean((await admin.query("SELECT to_regclass('onboarding.provider_webhook_events') AS t")).rows[0]?.t);
      if (!hasWebhookTable) {
        const sql = (await fs.readFile(new URL('../sql/sandbox/0003_provider_webhooks.sql', import.meta.url), 'utf8')).split('-- +goose Down')[0]!;
        await admin.query(sql);
      }
      const runtimeUrl = await createDisposableRuntimeRole(admin, runtimeName, pgUrl!);
      await admin.query(`GRANT USAGE ON SCHEMA onboarding TO ${runtimeName}`);
      await admin.query(`GRANT SELECT, INSERT, UPDATE ON onboarding.applications TO ${runtimeName}`);
      await admin.query(`GRANT SELECT, INSERT ON onboarding.commands, onboarding.audit, onboarding.verification_attempts TO ${runtimeName}`);
      await admin.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA onboarding TO ${runtimeName}`);
      await admin.query(`GRANT SELECT, INSERT, UPDATE (application_id, merchant_id, verification_request_id, provider_reference, verification_status, processing_status, processed_at, retry_count, next_retry_at, error_category, audit_metadata) ON onboarding.provider_webhook_events TO ${runtimeName}`);

      repo = new PgRepository(runtimeUrl, 'a'.repeat(64));
      runtimePool = new Pool({ connectionString: runtimeUrl });
      const appId = randomUUID();
      const tenantId = 'ten_pg_test';
      const seeded = makeApp({ id: appId, tenant: tenantId, legalEntity: 'mer_pg_1' });
      await repo.command(tenantId, seeded.owner, randomUUID(), 'seed-pg-app', appId, 'seed', async () => ({
        app: seeded,
        event: { name: 'application.created', detail: {} },
      }));

      const store = new PgWebhookStore(runtimePool);
      const id = randomUUID();
      const baseEvent = {
        id,
        provider: 'SUMSUB' as const,
        tenantId,
        applicationId: appId,
        merchantId: 'mer_pg_1',
        verificationRequestId: 'sess-1',
        providerReference: 'app-1',
        dedupFingerprint: 'a'.repeat(64),
        eventType: 'applicantReviewed',
        verificationStatus: 'VERIFIED' as const,
        signatureOutcome: 'VALID' as const,
        processingStatus: 'RECEIVED' as const,
        receivedAt: new Date().toISOString(),
        retryCount: 0,
        auditMetadata: { country: 'GB' },
        environment: 'TEST' as const,
      };
      const first = await store.insert(baseEvent);
      expect(first.inserted).toBe(true);
      const dup = await store.insert({ ...baseEvent, id: randomUUID() });
      expect(dup.inserted).toBe(false);

      await store.update({ ...baseEvent, processingStatus: 'PROCESSED', processedAt: new Date().toISOString(), auditMetadata: { country: 'GB', status: 'ok' } });
      expect((await store.get(tenantId, id))?.processingStatus).toBe('PROCESSED');
      expect(await store.list('other-tenant')).toEqual([]);

      // Verify runtime role RBAC, RLS, and admin-level immutability triggers + metadata checks.
      const rlsClient = await runtimePool.connect();
      try {
        await rlsClient.query("SELECT set_config('app.tenant_id', $1, false)", [tenantId]);
        await expect(rlsClient.query('DELETE FROM onboarding.provider_webhook_events WHERE id = $1', [id])).rejects.toThrow(/permission denied|Append-only/i);
        await expect(rlsClient.query("UPDATE onboarding.provider_webhook_events SET provider = 'TRULIOO' WHERE id = $1", [id])).rejects.toThrow(/permission denied|immutable/i);
        await rlsClient.query("SELECT set_config('app.tenant_id', 'other-tenant', false)");
        await expect(rlsClient.query(
          `INSERT INTO onboarding.provider_webhook_events (id, provider, tenant_id, dedup_fingerprint, event_type, verification_status, signature_outcome, processing_status)
           VALUES ($1, 'SUMSUB', $2, $3, 'applicantReviewed', 'VERIFIED', 'VALID', 'RECEIVED')`,
          [randomUUID(), tenantId, 'b'.repeat(64)],
        )).rejects.toThrow(/row-level security/);
      } finally {
        rlsClient.release();
      }
      await expect(admin.query('DELETE FROM onboarding.provider_webhook_events WHERE id = $1', [id])).rejects.toThrow(/Append-only/i);
      await expect(admin.query("UPDATE onboarding.provider_webhook_events SET provider = 'TRULIOO' WHERE id = $1", [id])).rejects.toThrow(/immutable/i);
      for (const bad of [{ secret: 'x' }, { nested: { country: 'GB' } }, { rawBody: 'payload' }]) {
        expect((await admin.query('SELECT onboarding.valid_webhook_metadata($1::jsonb) AS valid', [JSON.stringify(bad)])).rows[0]?.valid).toBe(false);
      }

      // Verify restart-safe retry recovery & persisted stale-timestamp tracking with PgWebhookStore + TruliooGateway.
      let pgNow = Date.now();
      const restartAppId = randomUUID();
      const restartApp = makeApp({
        id: restartAppId,
        tenant: tenantId,
        legalEntity: 'mer_pg_2',
        country: 'GB',
        legalName: 'Fictional Shoes Ltd',
        registration: 'REG-001234',
        checks: [
          { id: 'chk-pg-bus', kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-1', attempts: 1, reason: 'pending', reference: 'tx-pg-restart-1' },
        ],
        now: pgNow,
      });
      await repo.command(tenantId, restartApp.owner, randomUUID(), 'seed-restart-app', restartAppId, 'seed', async () => ({
        app: restartApp,
        event: { name: 'application.created', detail: {} },
      }));

      let pgMode: 'outage' | 'healthy' = 'outage';
      const restartGw: TruliooGateway = {
        config: truliooConfiguration.parse({
          environment: 'sandbox',
          sandboxConfirmation: { confirmedBy: 'test', confirmedAt: '2026-12-16' },
          region: 'eu',
          clientIdFile: '/tmp/id',
          clientSecretFile: '/tmp/sec',
          packageId: randomUUID(),
          verificationType: 'Demo',
          countries: ['GB'],
          ownershipCountries: [],
          tenants: [tenantId],
          approvedFictionalApplications: [restartAppId],
          policyApprovalReference: 'POLICY-APPROVAL-PG',
          fieldApprovals: [],
        }),
        webhookSecret: TRULIOO_SECRET,
        request: async () => {
          if (pgMode === 'outage') throw new Error('503 provider temporarily unavailable');
          return {
            TransactionID: 'tx-pg-1',
            TransactionRecordID: 'tx-pg-restart-1',
            Record: {
              TransactionRecordID: 'tx-pg-restart-1',
              RecordStatus: 'match',
              DatasourceResults: [
                {
                  DatasourceName: 'UK Registry',
                  DatasourceFields: [
                    { FieldName: 'BusinessName', Status: 'match' },
                    { FieldName: 'BusinessRegistrationNumber', Status: 'match' },
                  ],
                  AppendedFields: [
                    { FieldName: 'BusinessName', Data: 'Fictional Shoes Ltd' },
                    { FieldName: 'BusinessRegistrationNumber', Data: 'REG-001234' },
                    { FieldName: 'BusinessStatus', Data: 'Active' },
                  ],
                },
              ],
            },
          };
        },
      };

      const trulioo1 = new TruliooRuntime(repo, undefined, restartGw, () => pgNow);
      const store1 = new PgWebhookStore(runtimePool);
      const proc1 = new VerificationEventProcessor({
        repo,
        store: store1,
        trulioo: trulioo1,
        webhookConfig: await sandboxWebhookEnv(),
        knownTenants: [tenantId],
        now: () => pgNow,
        maxRetries: 3,
        baseBackoffMs: 1000,
      });

      const signedPg = signTrulioo({
        TransactionRecordID: 'tx-pg-restart-1',
        CustomerReferenceID: `${restartAppId}:chk-pg-bus`,
        CountryCode: 'GB',
        Status: 'Completed',
        VerificationType: 'Demo',
        Record: { TransactionRecordID: 'tx-pg-restart-1', RecordStatus: 'match' },
      }, TRULIOO_SECRET, pgNow);
      const rPg = await proc1.receive('TRULIOO', signedPg.raw, signedPg.headers, { syncForTest: true });
      expect((await store1.get(tenantId, rPg.eventId))?.processingStatus).toBe('FAILED_RETRYABLE');

      // Simulate full backend restart: brand-new PgWebhookStore, TruliooRuntime, and VerificationEventProcessor.
      pgMode = 'healthy';
      pgNow += 5000;
      const store2 = new PgWebhookStore(runtimePool);
      const trulioo2 = new TruliooRuntime(repo, undefined, restartGw, () => pgNow);
      const proc2 = new VerificationEventProcessor({
        repo,
        store: store2,
        trulioo: trulioo2,
        webhookConfig: await sandboxWebhookEnv(),
        knownTenants: [tenantId],
        now: () => pgNow,
        maxRetries: 3,
        baseBackoffMs: 1000,
      });
      expect(await proc2.processRetries()).toBe(1);
      expect((await store2.get(tenantId, rPg.eventId))?.processingStatus).toBe('PROCESSED');
      expect((await repo.get(tenantId, restartAppId))?.checks[0]?.state).toBe('PASSED');

      // Out-of-order event after backend restart must still be rejected as STALE via Postgres timestamp query.
      const staleAfterRestart = signTrulioo({
        TransactionRecordID: 'tx-pg-restart-1',
        CustomerReferenceID: `${restartAppId}:chk-pg-bus`,
        CountryCode: 'GB',
        Status: 'Pending',
        VerificationType: 'Demo',
        Record: { TransactionRecordID: 'tx-pg-restart-1', RecordStatus: 'nomatch' },
      }, TRULIOO_SECRET, pgNow - 10000);
      const staleAfterRestartRes = await proc2.receive('TRULIOO', staleAfterRestart.raw, staleAfterRestart.headers, { syncForTest: true });
      expect(staleAfterRestartRes.stale).toBe(true);
      expect((await repo.get(tenantId, restartAppId))?.checks[0]?.state).toBe('PASSED');
    } finally {
      await runtimePool?.end();
      await repo?.close();
      await admin.end();
    }
  }, 15000);
});
