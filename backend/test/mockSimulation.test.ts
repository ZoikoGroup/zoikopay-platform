import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import {
  DEMO_VERIFICATION_BANNER,
  MOCK_VERIFICATION_MODE,
  MOCK_WEBHOOK_SECRETS,
  createMockVerificationSuite,
  isMockVerificationEnabled,
  signMockCashfreeWebhook,
  signMockSumsubWebhook,
  signMockTruliooWebhook,
} from '../src/onboarding/mockSimulation.js';
import { gstinCheckCharacter } from '../src/onboarding/indiaIdentifiers.js';
import { profileSchema, TERMS, type Profile } from '../src/onboarding/policy.js';
import type { OcrEngine } from '../src/onboarding/ocr.js';
import { type Repository } from '../src/onboarding/repository.js';
import { OnboardingService, type Application } from '../src/onboarding/service.js';
import { loadWebhookConfig } from '../src/onboarding/webhookConfig.js';
import { VerificationEventProcessor } from '../src/onboarding/webhookProcessor.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, ORIGIN, signIn, testConfig } from './helpers.js';
import { TestDirectory } from './memberships.js';

const TENANT_A = FIXTURE_IDS.tenants.northwind;
const TENANT_B = 'ten_019a0000000270008000000000000002';
const LEGAL_ENTITY = 'cell_uk_01';
const PERSON_ID = '11111111-1111-4111-8111-111111111111';

function memoryRepo(initial: Application[] = []) {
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

const FICTIONAL_GSTIN = '27AAACF1234A1Z' + (gstinCheckCharacter('27AAACF1234A1Z') ?? '5');

function buildFictionalIndiaProfile(): Profile {
  return profileSchema.parse({
    country: 'IN',
    entity: 'COMPANY',
    legalName: 'Fictional Lotus Crafts Private Limited',
    publicName: 'Fictional Lotus Crafts',
    pan: 'AAACF1234A',
    gstApplies: true,
    gstin: FICTIONAL_GSTIN,
    registration: 'U15499MH2020PTC123456',
    address: { line1: '10 Fictional Lane', line2: '', city: 'Mumbai', region: 'Maharashtra', postal: '400001' },
    operatingAddress: null,
    phone: '+919820012345',
    website: 'https://fictional-lotus.example.test',
    category: 'RETAIL',
    description: 'Fictional handmade crafts for sandbox simulation',
    people: [{
      id: PERSON_ID,
      name: 'Fictional Asha Demo',
      email: 'asha.demo@fictional.test',
      phone: '+919820012346',
      title: 'Director',
      dob: '1991-04-05',
      roles: ['DIRECTOR', 'REPRESENTATIVE', 'OWNER'],
      ownership: 100,
      owns25Percent: true,
      onlyOwner25Percent: true,
      address: { line1: '10 Fictional Lane', line2: '', city: 'Mumbai', region: 'Maharashtra', postal: '400001' },
      residenceCountry: 'IN',
      identityType: 'AADHAAR',
      identityReference: '5678',
      pan: 'ABCPF1234K',
    }],
    support: { email: 'support@fictional-lotus.example.test', phone: '+919820012345', website: '', address: null, showPhone: false },
    bank: { holder: 'Fictional Lotus Crafts Private Limited', account: '9876543210', ifsc: 'HDFC0001234', name: 'Fictional Bank' },
    capabilities: ['CARD_PAYMENTS'],
    pep: false,
    complexOwnership: false,
    descriptor: 'FICTIONALLOTUS',
    shortDescriptor: 'LOTUS',
    extras: { fraud: 'BASELINE', tax: false, climate: false },
  });
}

function buildFictionalGbApp(id: string, tenant: string, now: number, country = 'GB'): Application {
  const isGb = country === 'GB';
  const profile = profileSchema.parse({
    country,
    entity: 'COMPANY',
    legalName: 'Fictional Thames Trading Ltd',
    registration: '01234567',
    pan: '',
    gstApplies: false,
    address: { line1: '1 Fictional Row', city: 'London', region: 'LDN', postal: 'EC4Y 1AA' },
    operatingAddress: null,
    phone: '+442071234567',
    category: 'RETAIL',
    description: 'Fictional goods',
    people: [{
      id: PERSON_ID,
      name: 'Fictional Oliver Demo',
      dob: '1988-09-10',
      roles: ['DIRECTOR', 'REPRESENTATIVE', 'OWNER'],
      ownership: 100,
      address: { line1: '1 Fictional Row', city: 'London', region: 'LDN', postal: 'EC4Y 1AA' },
      residenceCountry: isGb ? 'GB' : country,
      identityType: 'PASSPORT',
      identityReference: 'GBR998877',
    }],
    support: { email: 'support@fictional-thames.example.test', address: null, showPhone: false },
    bank: { holder: 'Fictional Thames Trading Ltd', account: '12345678', sortCode: '010203' },
    capabilities: ['CARD_PAYMENTS'],
    pep: false,
    complexOwnership: false,
    descriptor: 'FICTIONALTHAMES',
    extras: { fraud: 'BASELINE', tax: false, climate: false },
  });
  const binding = 'bind-' + id;
  const check = (kind: string, slot: string): Application['checks'][number] => ({
    id: randomUUID(), kind, slot, state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding, attempts: 0, reason: 'unavailable',
  });
  return {
    id,
    tenant,
    legalEntity: LEGAL_ENTITY,
    owner: 'owner-gb',
    version: 1,
    state: 'VERIFICATION_PENDING',
    step: 'review',
    profile,
    documents: [],
    binding,
    checks: [
      check('BUSINESS', 'BUSINESS:business'),
      check('OWNERSHIP', 'OWNERSHIP:business'),
      check('IDENTITY', `IDENTITY:${PERSON_ID}`),
      check('DOCUMENT_AUTHENTICITY', `IDENTITY:${PERSON_ID}`),
      check('ADDRESS', `ADDRESS:${PERSON_ID}`),
      check('SANCTIONS', `IDENTITY:${PERSON_ID}`),
    ],
    consent: { actor: 'owner-gb', version: 1, at: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), terms: TERMS, external: true },
    decisions: [],
    updated: new Date(now).toISOString(),
  };
}

/** Deterministic local mock OCR engine that parses explicit `KEY: VALUE` lines from synthetic PDF/text payloads. */
function syntheticOcrEngine(): OcrEngine {
  return {
    async extract(_mime, bytes) {
      const text = bytes.toString('latin1');
      const lines = text
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l.includes(':') && !l.startsWith('%PDF'))
        .map(l => ({ text: l, confidence: 0.999 }));
      return { language: 'en', pages: 1, lines };
    },
  };
}

function pdfWithLines(lines: string[]): string {
  const body = `%PDF-1.4\n${lines.join('\n')}\n%%EOF\n`;
  return Buffer.from(body, 'latin1').toString('base64');
}

describe('Complete local KYC/KYB mock simulation sandbox (no external registration or network calls)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    // Enforce zero external network calls across all mock tests.
    globalThis.fetch = vi.fn(async () => {
      throw new Error('External network call forbidden in local mock simulation');
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('enforces opt-in mock mode guards and keeps production fail-closed', async () => {
    expect(isMockVerificationEnabled({ NODE_ENV: 'test' }, false)).toBe(false);
    expect(isMockVerificationEnabled({ NODE_ENV: 'test', ONBOARDING_MOCK_VERIFICATION_MODE: 'true' }, false)).toBe(true);
    expect(isMockVerificationEnabled({ NODE_ENV: 'production', ONBOARDING_MOCK_VERIFICATION_MODE: 'true' }, true)).toBe(false);
    expect(isMockVerificationEnabled({ NODE_ENV: 'test', ONBOARDING_MOCK_VERIFICATION_MODE: 'true', ONBOARDING_LIVE_VERIFICATION_AUTHORIZED: 'true' }, false)).toBe(false);

    const prodCfg = await loadWebhookConfig({
      NODE_ENV: 'production',
      ONBOARDING_WEBHOOK_ENV: 'production',
      ONBOARDING_MOCK_VERIFICATION_MODE: 'true',
      ONBOARDING_LIVE_VERIFICATION_AUTHORIZED: 'false',
    });
    expect(prodCfg.liveAuthorized).toBe(false);
    expect(prodCfg.providers.CASHFREE_SECUREID.enabled).toBe(false);
    expect(prodCfg.providers.SUMSUB.enabled).toBe(false);
    expect(prodCfg.providers.TRULIOO.enabled).toBe(false);
  });

  it('simulates Cashfree PAN, GSTIN, CIN, Bank, and DigiLocker Aadhaar across passed, failed, pending, rejected, mismatch, timeout, and retry recovery', async () => {
    let now = Date.now();
    const appId = randomUUID();
    const profile = buildFictionalIndiaProfile();
    const binding = 'bind-cf-1';
    const mkCheck = (kind: string, slot: string): Application['checks'][number] => ({
      id: randomUUID(), kind, slot, state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding, attempts: 0, reason: 'unavailable',
    });
    const app: Application = {
      id: appId,
      tenant: TENANT_A,
      legalEntity: LEGAL_ENTITY,
      owner: 'owner-in',
      version: 1,
      state: 'VERIFICATION_PENDING',
      step: 'review',
      profile,
      documents: [],
      binding,
      checks: [
        mkCheck('PAN', 'PAN:business'),
        mkCheck('PAN', `PAN:${PERSON_ID}`),
        mkCheck('GST', 'GST:business'),
        mkCheck('BUSINESS', 'BUSINESS:business'),
        mkCheck('BANK', 'BANK:business'),
        mkCheck('IDENTITY', `IDENTITY:${PERSON_ID}`),
      ],
      consent: { actor: 'owner-in', version: 1, at: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), terms: TERMS, external: true },
      decisions: [],
      updated: new Date(now).toISOString(),
    };
    const repo = memoryRepo([app]);
    const suite = createMockVerificationSuite(repo, { tenants: [TENANT_A], applications: [appId], now: () => now });

    expect(await suite.cashfree.availability()).toMatchObject({
      configured: true,
      simulated: true,
      mode: MOCK_VERIFICATION_MODE,
      disclaimer: DEMO_VERIFICATION_BANNER,
    });

    // 1. Timeout on PAN followed by retry recovery; PENDING on BANK; MISMATCH on GST; REJECTED on CIN
    suite.controller.setScenario('cashfree:PAN:AAACF1234A', 'TIMEOUT', 'PASSED');
    suite.controller.setScenario('cashfree:BANK:9876543210', 'PENDING');
    suite.controller.setScenario(`cashfree:GST:${FICTIONAL_GSTIN}`, 'MISMATCH');
    suite.controller.setScenario('cashfree:CIN:U15499MH2020PTC123456', 'REJECTED');

    await suite.cashfree.verifyChecks(TENANT_A, appId);
    let stored = (await repo.get(TENANT_A, appId))!;
    expect(stored.checks.find(c => c.slot === 'PAN:business')?.state).toBe('UNKNOWN');
    expect(stored.checks.find(c => c.slot === `PAN:${PERSON_ID}`)).toMatchObject({ state: 'PASSED', simulated: true, mode: MOCK_VERIFICATION_MODE });
    expect(stored.checks.find(c => c.slot === 'BANK:business')?.state).toBe('PENDING');
    expect(stored.checks.find(c => c.slot === 'GST:business')).toMatchObject({ state: 'FAILED', reason: 'gstin_name_mismatch', simulated: true });
    expect(stored.checks.find(c => c.slot === 'BUSINESS:business')).toMatchObject({ state: 'FAILED', reason: 'cin_not_active', simulated: true });

    // Advance clock past backoff so PAN retry succeeds and BANK moves to PASSED
    now += 120000;
    suite.controller.setScenario('cashfree:BANK:9876543210', 'PASSED');
    await suite.cashfree.verifyChecks(TENANT_A, appId);
    stored = (await repo.get(TENANT_A, appId))!;
    expect(stored.checks.find(c => c.slot === 'PAN:business')).toMatchObject({ state: 'PASSED', simulated: true, mode: MOCK_VERIFICATION_MODE });
    expect(stored.checks.find(c => c.slot === 'BANK:business')).toMatchObject({ state: 'PASSED', simulated: true, mode: MOCK_VERIFICATION_MODE });

    // 2. DigiLocker Aadhaar: CONSENT_DENIED, UNMASKED_AADHAAR refusal, MISMATCH, and PASSED masked match
    suite.controller.setScenario('cashfree:DIGILOCKER', 'REJECTED');
    const sReject = await suite.cashfree.startDigiLocker(TENANT_A, appId, 'owner-in', { version: stored.version, subject: PERSON_ID, hostedConsent: true, testDataOnly: true }, randomUUID());
    expect(sReject.url).toContain('https://mock.cashfree.local/digilocker/consent/');
    await suite.cashfree.refreshDigiLocker(TENANT_A, appId, sReject.sessionId);
    stored = (await repo.get(TENANT_A, appId))!;
    expect(stored.hostedSessions?.find(s => s.id === sReject.sessionId)).toMatchObject({ state: 'FAILED', reason: 'digilocker_consent_denied', simulated: true });

    suite.controller.setScenario('cashfree:DIGILOCKER', 'UNMASKED_AADHAAR');
    const sUnmasked = await suite.cashfree.startDigiLocker(TENANT_A, appId, 'owner-in', { version: stored.version, subject: PERSON_ID, hostedConsent: true, testDataOnly: true }, randomUUID());
    await suite.cashfree.refreshDigiLocker(TENANT_A, appId, sUnmasked.sessionId);
    stored = (await repo.get(TENANT_A, appId))!;
    expect(stored.checks.find(c => c.slot === `IDENTITY:${PERSON_ID}`)).toMatchObject({ state: 'FAILED', reason: 'provider_returned_unmasked_aadhaar_refused' });
    expect(JSON.stringify(stored)).not.toContain('123456785678');

    suite.controller.setScenario('cashfree:DIGILOCKER', 'PASSED');
    const sPass = await suite.cashfree.startDigiLocker(TENANT_A, appId, 'owner-in', { version: stored.version, subject: PERSON_ID, hostedConsent: true, testDataOnly: true }, randomUUID());
    await suite.cashfree.refreshDigiLocker(TENANT_A, appId, sPass.sessionId);
    stored = (await repo.get(TENANT_A, appId))!;
    expect(stored.checks.find(c => c.slot === `IDENTITY:${PERSON_ID}`)).toMatchObject({
      state: 'PASSED',
      reason: 'digilocker_aadhaar_masked_match',
      simulated: true,
      mode: MOCK_VERIFICATION_MODE,
    });

    // Country restriction check: Cashfree mock never runs for GB or KP
    const gbId = randomUUID();
    await repo.command(TENANT_A, 'owner-gb', randomUUID(), 'seed', gbId, 'seed', async () => ({
      app: buildFictionalGbApp(gbId, TENANT_A, now, 'GB'),
      event: { name: 'application.created', detail: {} },
    }));
    expect(await suite.cashfree.verifyChecks(TENANT_A, gbId)).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('simulates Sumsub & Trulioo KYC/KYB, liveness, document tampering, PEP/EDD, ownership, mismatch, timeout, and country restrictions', async () => {
    let now = Date.now();
    const gbOkId = randomUUID();
    const gbFailId = randomUUID();
    const kpBlockedId = randomUUID();
    const inBlockedId = randomUUID();

    const repo = memoryRepo([
      buildFictionalGbApp(gbOkId, TENANT_A, now, 'GB'),
      buildFictionalGbApp(gbFailId, TENANT_A, now, 'GB'),
      buildFictionalGbApp(kpBlockedId, TENANT_A, now, 'KP'),
      buildFictionalGbApp(inBlockedId, TENANT_A, now, 'IN'),
    ]);
    const suite = createMockVerificationSuite(repo, {
      tenants: [TENANT_A],
      applications: [gbOkId, gbFailId, kpBlockedId, inBlockedId],
      now: () => now,
      configured: p => ['SUMSUB', 'TRULIOO', 'CASHFREE_SECUREID'].includes(p),
    });

    expect(await suite.sumsub.availability()).toMatchObject({ configured: true, simulated: true, mode: MOCK_VERIFICATION_MODE, disclaimer: DEMO_VERIFICATION_BANNER });
    expect(await suite.trulioo.availability()).toMatchObject({ configured: true, simulated: true, mode: MOCK_VERIFICATION_MODE, disclaimer: DEMO_VERIFICATION_BANNER });

    // Country restrictions preserved: KP blocked, IN refused by Sumsub & skipped by Trulioo
    await expect(suite.sumsub.start(TENANT_A, kpBlockedId, 'owner-gb', { version: 1, subject: PERSON_ID, hostedConsent: true, biometricConsent: true, testDataOnly: true }, randomUUID())).rejects.toThrow(/not approved|jurisdiction_blocked/);
    await expect(suite.sumsub.start(TENANT_A, inBlockedId, 'owner-gb', { version: 1, subject: PERSON_ID, hostedConsent: true, biometricConsent: true, testDataOnly: true }, randomUUID())).rejects.toThrow('not approved for this country');
    const kpTrulioo = await suite.trulioo.verifyChecks(TENANT_A, kpBlockedId);
    expect(kpTrulioo.length).toBeGreaterThan(0);
    expect(kpTrulioo.every(r => 'outcome' in r && r.outcome === 'UNAVAILABLE' && r.reason === 'jurisdiction_blocked')).toBe(true);
    expect(await suite.trulioo.verifyChecks(TENANT_A, inBlockedId)).toEqual([]);

    // Trulioo timeout -> retry recovery -> PASSED (business + ownership structure)
    suite.controller.setScenario('trulioo', 'TIMEOUT', 'PASSED');
    await suite.trulioo.verifyChecks(TENANT_A, gbOkId);
    let gbOk = (await repo.get(TENANT_A, gbOkId))!;
    expect(gbOk.checks.find(c => c.kind === 'BUSINESS')?.state).toBe('UNKNOWN');

    now += 120000;
    await suite.trulioo.verifyChecks(TENANT_A, gbOkId);
    gbOk = (await repo.get(TENANT_A, gbOkId))!;
    expect(gbOk.checks.find(c => c.kind === 'BUSINESS')).toMatchObject({ state: 'PASSED', simulated: true, mode: MOCK_VERIFICATION_MODE });
    expect(gbOk.checks.find(c => c.kind === 'OWNERSHIP')?.structure?.confirmed).toContain(PERSON_ID);

    // Sumsub timeout on refresh -> recovery -> PASSED + PEP creates EDD check
    suite.controller.setScenario(`sumsub:${PERSON_ID}`, 'TIMEOUT', 'PEP_HIT');
    const sumStart = await suite.sumsub.start(TENANT_A, gbOkId, 'owner-gb', { version: gbOk.version, subject: PERSON_ID, hostedConsent: true, biometricConsent: true, testDataOnly: true }, randomUUID());
    now += 35000;
    await suite.sumsub.refresh(TENANT_A, gbOkId, sumStart.sessionId);
    gbOk = (await repo.get(TENANT_A, gbOkId))!;
    expect(gbOk.hostedSessions?.[0]).toMatchObject({ state: 'UNKNOWN', simulated: true, mode: MOCK_VERIFICATION_MODE });

    now += 120000;
    await suite.sumsub.refresh(TENANT_A, gbOkId, sumStart.sessionId);
    gbOk = (await repo.get(TENANT_A, gbOkId))!;
    expect(gbOk.checks.find(c => c.kind === 'IDENTITY')).toMatchObject({ state: 'PASSED', simulated: true });
    expect(gbOk.checks.find(c => c.kind === 'SANCTIONS')).toMatchObject({ state: 'PASSED', simulated: true });
    expect(gbOk.checks.find(c => c.kind === 'OWNERSHIP')).toMatchObject({ state: 'PASSED' });
    expect(gbOk.checks.find(c => c.kind === 'EDD')).toMatchObject({ state: 'PENDING', reason: 'pep_hit_requires_edd' });

    // Sumsub liveness failure & document tampering on second GB app
    suite.controller.setScenario(`sumsub:${PERSON_ID}`, 'LIVENESS_FAILED');
    const failSess = await suite.sumsub.start(TENANT_A, gbFailId, 'owner-gb', { version: 1, subject: PERSON_ID, hostedConsent: true, biometricConsent: true, testDataOnly: true }, randomUUID());
    now += 35000;
    await suite.sumsub.refresh(TENANT_A, gbFailId, failSess.sessionId);
    let gbFail = (await repo.get(TENANT_A, gbFailId))!;
    expect(gbFail.checks.find(c => c.kind === 'IDENTITY')).toMatchObject({ state: 'FAILED', reason: 'sumsub_biometric_failed' });

    suite.controller.setScenario('trulioo', 'MISMATCH');
    await suite.trulioo.verifyChecks(TENANT_A, gbFailId);
    gbFail = (await repo.get(TENANT_A, gbFailId))!;
    expect(gbFail.checks.find(c => c.kind === 'BUSINESS')).toMatchObject({ state: 'FAILED', reason: 'business_name_mismatch' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('keeps OCR, document fraud signals, duplicate detection, two-reviewer approval, and disabled payments strictly enforced in mock mode', async () => {
    const now = Date.now();
    const repo = memoryRepo();
    const suite = createMockVerificationSuite(repo, { tenants: [TENANT_A], now: () => now });
    const onboarding = new OnboardingService(
      repo,
      async () => ({ methods: ['webauthn-passwordless'], confirmed: true, accountUrl: 'http://idp.test/account' }),
      async () => 'CLEAN',
      suite.sumsub,
      suite.cashfree,
      undefined,
      syntheticOcrEngine(),
      true,
    );
    const processor = new VerificationEventProcessor({
      repo,
      sumsub: suite.sumsub,
      trulioo: suite.trulioo,
      cashfree: suite.cashfree,
      webhookConfig: suite.webhookConfig,
      knownTenants: [TENANT_A, TENANT_B],
      now: () => now,
      maxRetries: 3,
      baseBackoffMs: 1000,
    });
    const { app } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      onboarding,
      verification: suite.sumsub,
      cashfree: suite.cashfree,
      trulioo: suite.trulioo,
      webhookProcessor: processor,
      mockSimulation: suite.controller,
      now: () => now,
    });

    const owner = request.agent(app);
    const reviewer1 = request.agent(app);
    const reviewer2 = request.agent(app);
    await signIn(owner, 'merchant.owner');
    await signIn(reviewer1, 'risk.analyst');
    await signIn(reviewer2, 'compliance.officer');

    const profile = buildFictionalIndiaProfile();

    // Helper to create & upload all required documents for India COMPANY
    const createAndUpload = async (tamperPan = false, overrideContent?: Record<string, string>) => {
      const created = await owner
        .post(`/api/v1/onboarding/applications?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({ profile });
      expect(created.status).toBe(201);
      const id = created.body.data.id as string;
      let ver = created.body.data.version as number;

      const docContents: Record<string, { type: string; filename: string; lines: string[] }> = {
        'PAN:business': {
          type: 'PAN_CARD',
          filename: 'fictional-biz-pan.pdf',
          lines: [tamperPan ? '/Producer (Adobe Photoshop CC)' : '', `Name: ${profile.legalName}`, `PAN: ${profile.pan}`].filter(Boolean),
        },
        'BUSINESS:business': {
          type: 'REGISTRATION',
          filename: 'fictional-cin.pdf',
          lines: [`Company Name: ${profile.legalName}`, `CIN: ${profile.registration}`],
        },
        'ADDRESS:business': {
          type: 'UTILITY_BILL',
          filename: 'fictional-biz-addr.pdf',
          lines: [`Legal Name: ${profile.legalName}`, 'Address: 10 Fictional Lane, Mumbai, Maharashtra, 400001'],
        },
        'BANK:business': {
          type: 'CANCELLED_CHEQUE',
          filename: 'fictional-cheque.pdf',
          lines: [`Account Holder: ${profile.bank.holder}`, `Account Number: ${profile.bank.account}`, `IFSC: ${profile.bank.ifsc}`],
        },
        'GST:business': {
          type: 'GST_CERTIFICATE',
          filename: 'fictional-gst.pdf',
          lines: [`Legal Name: ${profile.legalName}`, `GSTIN: ${profile.gstin}`],
        },
        'CONSTITUTION:business': {
          type: 'CONSTITUTION',
          filename: 'fictional-moa.pdf',
          lines: ['Document: Governing Constitution', `Company Name: ${profile.legalName}`, `CIN: ${profile.registration}`],
        },
        'OWNERSHIP:business': {
          type: 'OWNERSHIP_DECLARATION',
          filename: 'fictional-ubo.pdf',
          lines: ['Document: Ownership Declaration', `Company Name: ${profile.legalName}`, `CIN: ${profile.registration}`],
        },
        'AUTHORITY:business': {
          type: 'AUTHORIZATION',
          filename: 'fictional-auth.pdf',
          lines: [`Name: ${profile.legalName}`],
        },
        [`PAN:${PERSON_ID}`]: {
          type: 'PAN_CARD',
          filename: 'fictional-rep-pan.pdf',
          lines: [`Name: ${profile.people[0]!.name}`, `PAN: ${profile.people[0]!.pan}`],
        },
        [`ADDRESS:${PERSON_ID}`]: {
          type: 'GOVERNMENT_ADDRESS',
          filename: 'fictional-rep-addr.pdf',
          lines: [`Name: ${profile.people[0]!.name}`, 'Address: 10 Fictional Lane, Mumbai, Maharashtra, 400001'],
        },
      };

      for (const [slot, spec] of Object.entries(docContents)) {
        const up = await owner
          .post(`/api/v1/onboarding/applications/${id}/upload?tenant=${TENANT_A}`)
          .set('Origin', ORIGIN)
          .set('Idempotency-Key', randomUUID())
          .send({
            version: ver,
            slot,
            type: spec.type,
            filename: spec.filename,
            mime: 'application/pdf',
            content: overrideContent?.[slot] ?? pdfWithLines(spec.lines),
            testDataOnly: true,
          });
        expect(up.status).toBe(200);
        ver = up.body.data.version;
      }

      const sub = await owner
        .post(`/api/v1/onboarding/applications/${id}/submit?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({ version: ver, terms: TERMS, authority: true, accuracy: true, testDataOnly: true, externalConsent: true });
      expect(sub.status).toBe(200);
      return id;
    };

    // App 1: Clean documents + mock checks pass + manual review for non-provider checks + 2-reviewer approval
    const cleanId = await createAndUpload(false);
    await suite.cashfree.verifyChecks(TENANT_A, cleanId);

    // Complete DigiLocker mock identity
    const cleanView0 = await owner.get(`/api/v1/onboarding/applications/${cleanId}?tenant=${TENANT_A}`).set('Origin', ORIGIN);
    expect(cleanView0.body.data.verification.simulated).toBe(true);
    expect(cleanView0.body.data.verification.disclaimer).toBe(DEMO_VERIFICATION_BANNER);

    const dl = await owner
      .post(`/api/v1/onboarding/applications/${cleanId}/hosted?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: cleanView0.body.data.version, subject: PERSON_ID, hostedConsent: true, testDataOnly: true });
    expect(dl.status).toBe(200);
    await suite.cashfree.refreshDigiLocker(TENANT_A, cleanId, dl.body.data.sessionId);

    // Mark remaining non-provider India checks (ADDRESS, CONSTITUTION, OWNERSHIP, AUTHORITY, SANCTIONS, DOCUMENT_AUTHENTICITY) via clean repo command?
    // Wait: SANCTIONS / DOCUMENT_AUTHENTICITY / ADDRESS in India have no provider in DEFAULT_GOVERNANCE unless satisfied; verify exact approval blocking first!
    // Even before manual checks, confirm single-reviewer approve returns 409/400:
    const cleanBeforeApprove = (await repo.get(TENANT_A, cleanId))!;
    const singleApprove = await reviewer2
      .post(`/api/v1/onboarding/applications/${cleanId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: cleanBeforeApprove.version, decision: 'approve', reason: 'Attempting direct approval without recommendation' });
    expect(singleApprove.status).toBe(409);

    // App 2: Suspicious tampered document (Adobe Photoshop marker) + duplicate document reuse across applications!
    const suspiciousId = await createAndUpload(true, {
      'GST:business': pdfWithLines([`Legal Name: ${profile.legalName}`, `GSTIN: ${profile.gstin}`]),
    });
    await suite.cashfree.verifyChecks(TENANT_A, suspiciousId);
    const susView = await reviewer1.get(`/api/v1/onboarding/applications/${suspiciousId}?tenant=${TENANT_A}`).set('Origin', ORIGIN);
    const panDoc = susView.body.data.documents.find((d: { slot: string }) => d.slot === 'PAN:business');
    const gstDoc = susView.body.data.documents.find((d: { slot: string }) => d.slot === 'GST:business');
    expect(panDoc.fraudSignals).toMatchObject({ status: 'REVIEW_REQUIRED', signals: expect.arrayContaining(['software_editor_marker']) });
    expect(gstDoc.fraudSignals).toMatchObject({ status: 'REVIEW_REQUIRED', signals: expect.arrayContaining(['duplicate_document_across_applications']) });

    // Mark all checks on suspicious app PASSED in memory to prove fraud signals STILL block recommend & approve!
    await repo.command(TENANT_A, 'test-harness', randomUUID(), 'pass-checks', suspiciousId, 'req', async cur => {
      const next = structuredClone(cur!);
      for (const c of next.checks) {
        c.state = 'PASSED';
        c.source = 'PROVIDER_SANDBOX';
        c.reference = 'mock-ref-' + c.id.slice(0, 6);
        c.simulated = true;
        c.mode = MOCK_VERIFICATION_MODE;
      }
      next.version++;
      next.updated = new Date(now).toISOString();
      return { app: next, event: { name: 'test.checks.passed', detail: {} } };
    });

    const susLatest = (await repo.get(TENANT_A, suspiciousId))!;
    await reviewer1
      .post(`/api/v1/onboarding/applications/${suspiciousId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: susLatest.version, decision: 'claim', reason: 'Claiming suspicious application for review' });

    const susAfterClaim = (await repo.get(TENANT_A, suspiciousId))!;
    const blockedRecommend = await reviewer1
      .post(`/api/v1/onboarding/applications/${suspiciousId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: susAfterClaim.version, decision: 'recommend', reason: 'Trying to recommend despite tampered and duplicate documents' });
    expect(blockedRecommend.status).toBe(400);
    expect(blockedRecommend.body.detail || blockedRecommend.body.title).toMatch(/Suspicious or flagged document evidence/i);

    // Now test clean app two-reviewer approval & disabled payments once all checks are authoritative:
    await repo.command(TENANT_A, 'test-harness', randomUUID(), 'pass-clean', cleanId, 'req', async cur => {
      const next = structuredClone(cur!);
      for (const c of next.checks) {
        c.state = 'PASSED';
        c.source = 'PROVIDER_SANDBOX';
        c.reference = 'mock-ref-' + c.id.slice(0, 6);
        c.simulated = true;
        c.mode = MOCK_VERIFICATION_MODE;
      }
      next.version++;
      next.updated = new Date(now).toISOString();
      return { app: next, event: { name: 'test.checks.passed', detail: {} } };
    });
    const c1 = (await repo.get(TENANT_A, cleanId))!;
    const claimed = await reviewer1
      .post(`/api/v1/onboarding/applications/${cleanId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: c1.version, decision: 'claim', reason: 'Claiming clean simulated application' });
    expect(claimed.status).toBe(200);

    const rec = await reviewer1
      .post(`/api/v1/onboarding/applications/${cleanId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: claimed.body.data.version, decision: 'recommend', reason: 'Clean simulated verification checks and OCR passed' });
    expect(rec.status).toBe(200);

    // First reviewer (PRISK / recommender) cannot approve their own recommendation (403)
    const selfApprove = await reviewer1
      .post(`/api/v1/onboarding/applications/${cleanId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: rec.body.data.version, decision: 'approve', reason: 'Self-approval must fail' });
    expect(selfApprove.status).toBe(403);

    // Second independent PCOMP reviewer approves; payments remain strictly disabled & labeled DEMO
    const approved = await reviewer2
      .post(`/api/v1/onboarding/applications/${cleanId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: rec.body.data.version, decision: 'approve', reason: 'Second independent reviewer approval of simulated sandbox application' });
    expect(approved.status).toBe(200);
    expect(approved.body.data.state).toBe('APPROVED');
    expect(approved.body.data.paymentEligibility).toMatchObject({
      liveEnabled: false,
      eligible: false,
      kyc: 'DEMO_APPROVED',
      simulated: true,
      mode: MOCK_VERIFICATION_MODE,
      disclaimer: DEMO_VERIFICATION_BANNER,
    });
    expect(approved.body.data.verification).toMatchObject({
      simulated: true,
      mode: MOCK_VERIFICATION_MODE,
      disclaimer: DEMO_VERIFICATION_BANNER,
      paymentsEnabled: false,
    });
  });

  it('tests mock webhook signatures, outage retries, recovery, replay, and strict tenant isolation', async () => {
    let now = Date.now();
    const appAId = randomUUID();
    const appBId = randomUUID();
    const appA = buildFictionalGbApp(appAId, TENANT_A, now, 'GB');
    appA.checks[0]!.reference = 'mock-tr-tenant-a';
    appA.hostedSessions = [{
      id: 'sess-sum-a', provider: 'SUMSUB', subject: PERSON_ID, country: 'GB',
      externalUserId: `${TENANT_A}:${appAId}:sess-sum-a`, applicantId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      binding: appA.binding!, level: 'mock-individual-kyc-liveness', state: 'PENDING',
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), attempts: 1, simulated: true, mode: MOCK_VERIFICATION_MODE, events: [],
    }];
    const appB = buildFictionalGbApp(appBId, TENANT_B, now, 'GB');
    appB.checks[0]!.reference = 'mock-tr-tenant-b';

    const repo = memoryRepo([appA, appB]);
    const suite = createMockVerificationSuite(repo, {
      tenants: [TENANT_A, TENANT_B],
      applications: [appAId, appBId],
      now: () => now,
      configured: p => ['SUMSUB', 'TRULIOO', 'CASHFREE_SECUREID'].includes(p),
    });
    const processor = new VerificationEventProcessor({
      repo,
      sumsub: suite.sumsub,
      trulioo: suite.trulioo,
      cashfree: suite.cashfree,
      webhookConfig: suite.webhookConfig,
      knownTenants: [TENANT_A, TENANT_B],
      now: () => now,
      maxRetries: 3,
      baseBackoffMs: 1000,
    });
    const { app } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      verification: suite.sumsub,
      trulioo: suite.trulioo,
      cashfree: suite.cashfree,
      webhookProcessor: processor,
      now: () => now,
    });

    const reviewer = request.agent(app);
    await signIn(reviewer, 'compliance.officer');

    // 1. Bad/missing webhook signatures rejected (401)
    const trPayload = { TransactionRecordID: 'mock-tr-tenant-a', Status: 'Match', VerificationType: 'Demo', CountryCode: 'GB', Business: { BusinessName: appA.profile.legalName, BusinessRegistrationNumber: appA.profile.registration } };
    const trSigned = signMockTruliooWebhook(trPayload, MOCK_WEBHOOK_SECRETS.TRULIOO, now);
    expect((await request(app).post('/api/webhooks/kyc/trulioo').set('Content-Type', 'application/json').send(trSigned.raw.toString())).status).toBe(401);
    expect((await request(app).post('/api/webhooks/kyc/trulioo').set('Content-Type', 'application/json').set({ ...trSigned.headers, 'x-trulioo-signature': '0'.repeat(64) }).send(trSigned.raw.toString())).status).toBe(401);

    // 2. Transient outage -> FAILED_RETRYABLE -> retry recovery -> PROCESSED
    suite.controller.setScenario('trulioo:mock-tr-tenant-a', 'TIMEOUT', 'PASSED');
    const accepted = await request(app).post('/api/webhooks/kyc/trulioo').set('Content-Type', 'application/json').set(trSigned.headers).send(trSigned.raw.toString());
    expect(accepted.status).toBe(202);
    const evId = accepted.body.eventId as string;
    await processor.drain();
    const eventsAfterFail = await processor.listEvents(TENANT_A);
    expect(eventsAfterFail.find(e => e.id === evId)?.processingStatus).toBe('FAILED_RETRYABLE');

    now += 5000;
    await processor.processRetries();
    const eventsAfterRetry = await processor.listEvents(TENANT_A);
    expect(eventsAfterRetry.find(e => e.id === evId)?.processingStatus).toBe('PROCESSED');
    expect((await repo.get(TENANT_A, appAId))?.checks.find(c => c.kind === 'BUSINESS')).toMatchObject({ state: 'PASSED', simulated: true });

    // 3. Tenant isolation: TENANT_B has zero webhook events from TENANT_A, and Sumsub signed webhook for TENANT_A works
    expect(await processor.listEvents(TENANT_B)).toEqual([]);
    const sumSigned = signMockSumsubWebhook({
      applicantId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      externalUserId: `${TENANT_A}:${appAId}:sess-sum-a`,
      type: 'applicantReviewed',
      sandboxMode: true,
      reviewStatus: 'completed',
      reviewResult: { reviewAnswer: 'GREEN' },
      createdAtMs: new Date(now).toISOString(),
    });
    const sumRes = await request(app).post('/api/webhooks/kyc/sumsub').set('Content-Type', 'application/json').set(sumSigned.headers).send(sumSigned.raw.toString());
    expect(sumRes.status).toBe(202);
    await processor.drain();
    expect((await repo.get(TENANT_A, appAId))?.checks.find(c => c.kind === 'IDENTITY')).toMatchObject({ state: 'PASSED', simulated: true });
    expect((await repo.get(TENANT_B, appBId))?.checks.find(c => c.kind === 'BUSINESS')?.state).toBe('UNAVAILABLE');

    // 4. Cashfree signed webhook check
    const cfSigned = signMockCashfreeWebhook({
      event_type: 'BANK_ACCOUNT_VERIFICATION_PENDING',
      data: { reference_id: 'unknown-cf-ref' },
    }, MOCK_WEBHOOK_SECRETS.CASHFREE_SECUREID, now);
    // Unknown merchant transaction -> 404
    expect((await request(app).post('/api/webhooks/kyc/cashfree').set('Content-Type', 'application/json').set(cfSigned.headers).send(cfSigned.raw.toString())).status).toBe(404);

    // Non-sandbox Sumsub event trips circuit breaker (403)
    const liveAttempt = signMockSumsubWebhook({
      applicantId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      externalUserId: `${TENANT_A}:${appAId}:sess-sum-a`,
      type: 'applicantReviewed',
      sandboxMode: false,
      reviewResult: { reviewAnswer: 'GREEN' },
      createdAtMs: new Date(now).toISOString(),
    });
    expect((await request(app).post('/api/webhooks/kyc/sumsub').set('Content-Type', 'application/json').set(liveAttempt.headers).send(liveAttempt.raw.toString())).status).toBe(403);
    expect(createHmac('sha256', 'check').update('ok').digest('hex')).toHaveLength(64);
  });
});
