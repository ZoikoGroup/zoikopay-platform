import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import { gstinCheckCharacter } from '../src/onboarding/indiaIdentifiers.js';
import { compareIdentifier, compareName } from '../src/onboarding/matching.js';
import type { OcrEngine } from '../src/onboarding/ocr.js';
import type { RegistryAdapter } from '../src/onboarding/officialRegistries.js';
import { profileSchema, TERMS, type Profile } from '../src/onboarding/policy.js';
import type { Repository } from '../src/onboarding/repository.js';
import { OnboardingService, type Application } from '../src/onboarding/service.js';
import {
  ConfigurableVerificationEngine,
  type SanctionsScreeningAdapter,
} from '../src/onboarding/verificationEngine.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, ORIGIN, signIn, testConfig } from './helpers.js';
import { TestDirectory } from './memberships.js';

const TENANT_A = FIXTURE_IDS.tenants.northwind;
const PERSON_ID = '11111111-1111-4111-8111-111111111111';
const FICTIONAL_GSTIN = '27AAACF1234A1Z' + (gstinCheckCharacter('27AAACF1234A1Z') ?? '5');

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
        events.push({ id: events.length + 1, tenant: t, appId: out.app.id, actor, event: out.event.name, detail: out.event.detail, at: out.app.updated });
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
  return { repo, events };
}

function syntheticOcrEngine(): OcrEngine {
  return {
    async extract(_mime, bytes) {
      const lines = bytes
        .toString('latin1')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
        .map(text => ({ text, confidence: 0.99 }));
      return { language: 'eng', pages: 1, lines };
    },
  };
}

function pdfWithLines(lines: string[]): string {
  return Buffer.from(`%PDF-1.4\n${lines.join('\n')}\n%%EOF`, 'utf8').toString('base64');
}

function buildFictionalIndiaProfile(): Profile {
  return profileSchema.parse({
    country: 'IN',
    entity: 'COMPANY',
    legalName: 'Fictional Narmada Traders Private Limited',
    publicName: 'Fictional Narmada Traders',
    pan: 'AAACF1234A',
    gstApplies: true,
    gstin: FICTIONAL_GSTIN,
    registration: 'U15499MH2020PTC123456',
    address: { line1: '24 Fictional Chamber', line2: '', city: 'Mumbai', region: 'Maharashtra', postal: '400001' },
    operatingAddress: null,
    phone: '+919820012345',
    website: 'https://fictional-narmada.example.test',
    category: 'RETAIL',
    description: 'Fictional wholesale merchandise for KYC workflow testing',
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
      address: { line1: '24 Fictional Chamber', line2: '', city: 'Mumbai', region: 'Maharashtra', postal: '400001' },
      residenceCountry: 'IN',
      identityType: 'PASSPORT',
      identityReference: 'F1234567',
      pan: 'ABCPF1234K',
    }],
    support: { email: 'support@fictional-narmada.example.test', phone: '+919820012345', website: '', address: null, showPhone: false },
    bank: { holder: 'Fictional Narmada Traders Private Limited', account: '9876543210', ifsc: 'HDFC0001234', name: 'Fictional Bank' },
    capabilities: ['CARD_PAYMENTS'],
    pep: false,
    complexOwnership: false,
    descriptor: 'FICTIONALNARMADA',
    shortDescriptor: 'NARMADA',
    extras: { fraud: 'BASELINE', tax: false, climate: false },
  });
}

describe('Configurable verification engine and compliance KYC/KYB workflows', () => {
  it('marks unavailable live verification PENDING/NOT_VERIFIED, keeps non-IN countries draft-only, and serves country readiness report', async () => {
    const now = Date.now();
    const { repo } = memoryRepo();
    const defaultEngine = new ConfigurableVerificationEngine();
    const onboarding = new OnboardingService(
      repo,
      async () => ({ methods: ['webauthn-passwordless'], confirmed: true, accountUrl: 'https://idp.test/account' }),
      async () => 'CLEAN',
      undefined,
      undefined,
      undefined,
      syntheticOcrEngine(),
      false,
      new Map(),
      defaultEngine,
    );
    const { app } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      onboarding,
      verificationEngine: defaultEngine,
      now: () => now,
    });

    const owner = request.agent(app);
    const reviewer1 = request.agent(app);
    await signIn(owner, 'merchant.owner');
    await signIn(reviewer1, 'risk.analyst');

    // 1. Country-by-country readiness report shows IN approved (sandbox), US/GB/CA draft-only, KP/IR blocked, zero credentials claimed
    const readinessRes = await reviewer1.get('/api/v1/onboarding/countries/readiness').set('Origin', ORIGIN);
    expect(readinessRes.status).toBe(200);
    const readiness = readinessRes.body.data;
    expect(readiness.submissionEnabledCountries).toEqual(['IN']);
    expect(readiness.blockedJurisdictions).toEqual(expect.arrayContaining(['KP', 'IR']));
    expect(readiness.draftOnlyCountriesCount).toBeGreaterThan(200);

    const usEntry = readiness.countries.find((c: { country: string }) => c.country === 'US');
    const kpEntry = readiness.countries.find((c: { country: string }) => c.country === 'KP');
    expect(usEntry).toMatchObject({
      draftOnly: true,
      submissionAllowed: false,
      configuredProviders: [],
      sanctionsAdapterConfigured: false,
    });
    expect(kpEntry).toMatchObject({
      restrictionLevel: 'BLOCK_VERIFICATION',
      draftOnly: true,
      submissionAllowed: false,
    });

    // Even if someone passes an override trying to enable a blocked jurisdiction KP, engine refuses fail-closed!
    const guardedEngine = new ConfigurableVerificationEngine({
      countryOverrides: { KP: { submissionApproved: true } },
    });
    expect(guardedEngine.isSubmissionAllowed('KP')).toBe(false);

    // 2. Unsupported country (GB) stays draft-only and cannot submit
    const gbProfile = profileSchema.parse({
      country: 'GB',
      entity: 'COMPANY',
      legalName: 'Fictional Albion Imports Ltd',
      registration: '12345678',
      pan: '',
      gstApplies: false,
      address: { line1: '10 Fictional Square', city: 'London', region: 'LDN', postal: 'EC2A 1AA' },
      operatingAddress: null,
      phone: '+442071234567',
      category: 'RETAIL',
      description: 'Draft only GB business',
      people: [{
        id: PERSON_ID,
        name: 'Fictional Arthur Demo',
        dob: '1989-02-02',
        roles: ['DIRECTOR', 'REPRESENTATIVE', 'OWNER'],
        ownership: 100,
        address: { line1: '10 Fictional Square', city: 'London', region: 'LDN', postal: 'EC2A 1AA' },
        residenceCountry: 'GB',
        identityType: 'PASSPORT',
        identityReference: 'GBR112233',
      }],
      support: { email: 'support@fictional-albion.example.test', address: null, showPhone: false },
      bank: { holder: 'Fictional Albion Imports Ltd', account: '12345678', sortCode: '123456' },
      capabilities: ['CARD_PAYMENTS'],
      pep: false,
      complexOwnership: false,
      descriptor: 'FICTIONALALBION',
      extras: { fraud: 'BASELINE', tax: false, climate: false },
    });
    const gbCreated = await owner
      .post(`/api/v1/onboarding/applications?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ profile: gbProfile });
    expect(gbCreated.status).toBe(201);
    const gbSubmit = await owner
      .post(`/api/v1/onboarding/applications/${gbCreated.body.data.id}/submit?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: gbCreated.body.data.version, terms: TERMS, authority: true, accuracy: true, testDataOnly: true, externalConsent: true });
    expect(gbSubmit.status).toBe(400);

    // 3. Submitted IN app with unconfigured external providers strictly reports NOT_VERIFIED / PENDING (never VERIFIED)
    const inProfile = buildFictionalIndiaProfile();
    const inCreated = await owner
      .post(`/api/v1/onboarding/applications?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ profile: inProfile });
    const appId = inCreated.body.data.id as string;
    let ver = inCreated.body.data.version as number;

    const docs: Record<string, { type: string; filename: string; expiry?: string; lines: string[] }> = {
      'PAN:business': { type: 'PAN_CARD', filename: 'pan.pdf', lines: [`Name: ${inProfile.legalName}`, `PAN: ${inProfile.pan}`] },
      'BUSINESS:business': { type: 'REGISTRATION', filename: 'cin.pdf', lines: [`Company Name: ${inProfile.legalName}`, `CIN: ${inProfile.registration}`] },
      'ADDRESS:business': { type: 'UTILITY_BILL', filename: 'addr.pdf', lines: [`Legal Name: ${inProfile.legalName}`, 'Address: 24 Fictional Chamber, Mumbai, Maharashtra, 400001'] },
      'BANK:business': { type: 'CANCELLED_CHEQUE', filename: 'cheque.pdf', lines: [`Account Holder: ${inProfile.bank.holder}`, `Account Number: ${inProfile.bank.account}`, `IFSC: ${inProfile.bank.ifsc}`] },
      'GST:business': { type: 'GST_CERTIFICATE', filename: 'gst.pdf', lines: [`Legal Name: ${inProfile.legalName}`, `GSTIN: ${inProfile.gstin}`] },
      'CONSTITUTION:business': { type: 'CONSTITUTION', filename: 'moa.pdf', lines: ['Document: Governing Constitution', `Company Name: ${inProfile.legalName}`, `CIN: ${inProfile.registration}`] },
      'OWNERSHIP:business': { type: 'OWNERSHIP_DECLARATION', filename: 'ubo.pdf', lines: ['Document: Ownership Declaration', `Company Name: ${inProfile.legalName}`, `CIN: ${inProfile.registration}`] },
      'AUTHORITY:business': { type: 'AUTHORIZATION', filename: 'auth.pdf', lines: [`Name: ${inProfile.legalName}`] },
      [`PAN:${PERSON_ID}`]: { type: 'PAN_CARD', filename: 'p-pan.pdf', lines: [`Name: ${inProfile.people[0]!.name}`, `PAN: ${inProfile.people[0]!.pan}`] },
      [`IDENTITY:${PERSON_ID}`]: { type: 'PASSPORT', filename: 'p-id.pdf', expiry: '2030-12-31', lines: [`Name: ${inProfile.people[0]!.name}`, `DOB: ${inProfile.people[0]!.dob}`, 'Expiry Date: 2030-12-31', `Document Number: ${inProfile.people[0]!.identityReference}`] },
      [`ADDRESS:${PERSON_ID}`]: { type: 'GOVERNMENT_ADDRESS', filename: 'p-addr.pdf', lines: [`Name: ${inProfile.people[0]!.name}`, 'Address: 24 Fictional Chamber, Mumbai, Maharashtra, 400001'] },
    };

    for (const [slot, spec] of Object.entries(docs)) {
      const up = await owner
        .post(`/api/v1/onboarding/applications/${appId}/upload?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({ version: ver, slot, type: spec.type, filename: spec.filename, mime: 'application/pdf', content: pdfWithLines(spec.lines), ...(spec.expiry ? { expiry: spec.expiry } : {}), testDataOnly: true });
      expect(up.status).toBe(200);
      ver = up.body.data.version;
    }

    const submitted = await owner
      .post(`/api/v1/onboarding/applications/${appId}/submit?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver, terms: TERMS, authority: true, accuracy: true, testDataOnly: true, externalConsent: true });
    expect(submitted.status).toBe(200);
    ver = submitted.body.data.version;

    expect(submitted.body.data.verification.engine).toMatchObject({
      country: 'IN',
      draftOnly: false,
      overallStatus: 'NOT_VERIFIED',
      officialRegistryConfigured: false,
      sanctionsScreeningConfigured: false,
    });
    expect(submitted.body.data.verification.engine.checks.every((c: { status: string }) => c.status !== 'VERIFIED')).toBe(true);
    expect(submitted.body.data.verification.consents.allRequiredActive).toBe(true);
    expect(submitted.body.data.verification.beneficialOwnership).toMatchObject({
      status: 'NOT_VERIFIED',
      satisfied: false,
      totalDeclaredOwnership: 100,
    });
    expect(submitted.body.data.verification.sanctions).toMatchObject({
      status: 'NOT_VERIFIED',
      neverManual: true,
    });
    expect(submitted.body.data.verification.documentEvidence.cleanCount).toBe(11);

    // Running unconfigured sanctions & unconfigured official registry stays NOT_VERIFIED / UNAVAILABLE, never VERIFIED
    const noAdapterSanctions = await reviewer1
      .post(`/api/v1/onboarding/applications/${appId}/sanctions/screen?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver });
    expect(noAdapterSanctions.status).toBe(200);
    ver = noAdapterSanctions.body.data.version;
    expect(noAdapterSanctions.body.data.verification.sanctions.status).toBe('NOT_VERIFIED');
    const unconfiguredRecordId = noAdapterSanctions.body.data.sanctionsScreenings[0].id as string;

    // Cannot manually dismiss an unconfigured sanctions record (NEVER_MANUAL!)
    const manualBypassAttempt = await reviewer1
      .post(`/api/v1/onboarding/applications/${appId}/sanctions/${unconfiguredRecordId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver, decision: 'DISMISS_FALSE_POSITIVE', reason: 'Attempting manual override without provider' });
    expect(manualBypassAttempt.status).toBe(403);
  });

  it('executes configured registry & sanctions adapters, consent revocation, UBO attestation, and dual-reviewer hit dismissal', async () => {
    const now = Date.now();
    const { repo, events } = memoryRepo();
    let hitOutcome: 'POTENTIAL_MATCH' | 'CLEAR' = 'POTENTIAL_MATCH';

    const sanctionsAdapter: SanctionsScreeningAdapter = {
      id: 'SANCTIONS_SANDBOX',
      environment: 'sandbox',
      async screen(input) {
        if (input.subjectType === 'INDIVIDUAL' && hitOutcome === 'POTENTIAL_MATCH') {
          return {
            outcome: 'POTENTIAL_MATCH',
            provider: 'SANCTIONS_SANDBOX',
            reference: 'san-ref-hit-1',
            checkedAt: new Date(now).toISOString(),
            binding: input.binding,
            reason: 'pep_hit_requires_edd',
            hits: [{ id: 'hit-1', list: 'PEP', score: 0.78, entityType: 'INDIVIDUAL', reason: 'Possible name similarity' }],
          };
        }
        return {
          outcome: 'CLEAR',
          provider: 'SANCTIONS_SANDBOX',
          reference: 'san-ref-clr-1',
          checkedAt: new Date(now).toISOString(),
          binding: input.binding,
          reason: 'sanctions_clear',
        };
      },
    };

    const inRegistryAdapter: RegistryAdapter = {
      country: 'IN',
      environment: 'sandbox',
      async lookup(input) {
        const name = compareName(input.name, 'Fictional Narmada Traders Private Limited');
        const registration = compareIdentifier('CIN', input.registration, 'U15499MH2020PTC123456', 'registration');
        return {
          outcome: name.status === 'MATCH' && registration.status === 'MATCH' ? 'PASSED' : 'FAILED',
          reason: 'registry_fields_matched',
          reference: 'mca-reg-ref-1',
          companyStatus: 'active',
          fields: { name, registration },
        };
      },
    };

    const engine = new ConfigurableVerificationEngine({
      registryAdapters: new Map([['IN', inRegistryAdapter]]),
      sanctionsAdapters: new Map([['SANCTIONS_SANDBOX', sanctionsAdapter]]),
    });

    const onboarding = new OnboardingService(
      repo,
      async () => ({ methods: ['webauthn-passwordless'], confirmed: true, accountUrl: 'https://idp.test/account' }),
      async () => 'CLEAN',
      undefined,
      undefined,
      undefined,
      syntheticOcrEngine(),
      false,
      new Map(),
      engine,
    );

    const { app } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => now),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      onboarding,
      verificationEngine: engine,
      now: () => now,
    });

    const owner = request.agent(app);
    const reviewer1 = request.agent(app);
    const reviewer2 = request.agent(app);
    await signIn(owner, 'merchant.owner');
    await signIn(reviewer1, 'risk.analyst');
    await signIn(reviewer2, 'compliance.officer');

    const profile = buildFictionalIndiaProfile();
    const created = await owner
      .post(`/api/v1/onboarding/applications?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ profile });
    const appId = created.body.data.id as string;
    let ver = created.body.data.version as number;

    const docs: Record<string, { type: string; filename: string; expiry?: string; lines: string[] }> = {
      'PAN:business': { type: 'PAN_CARD', filename: 'pan.pdf', lines: [`Name: ${profile.legalName}`, `PAN: ${profile.pan}`] },
      'BUSINESS:business': { type: 'REGISTRATION', filename: 'cin.pdf', lines: [`Company Name: ${profile.legalName}`, `CIN: ${profile.registration}`] },
      'ADDRESS:business': { type: 'UTILITY_BILL', filename: 'addr.pdf', lines: [`Legal Name: ${profile.legalName}`, 'Address: 24 Fictional Chamber, Mumbai, Maharashtra, 400001'] },
      'BANK:business': { type: 'CANCELLED_CHEQUE', filename: 'cheque.pdf', lines: [`Account Holder: ${profile.bank.holder}`, `Account Number: ${profile.bank.account}`, `IFSC: ${profile.bank.ifsc}`] },
      'GST:business': { type: 'GST_CERTIFICATE', filename: 'gst.pdf', lines: [`Legal Name: ${profile.legalName}`, `GSTIN: ${profile.gstin}`] },
      'CONSTITUTION:business': { type: 'CONSTITUTION', filename: 'moa.pdf', lines: ['Document: Governing Constitution', `Company Name: ${profile.legalName}`, `CIN: ${profile.registration}`] },
      'OWNERSHIP:business': { type: 'OWNERSHIP_DECLARATION', filename: 'ubo.pdf', lines: ['Document: Ownership Declaration', `Company Name: ${profile.legalName}`, `CIN: ${profile.registration}`] },
      'AUTHORITY:business': { type: 'AUTHORIZATION', filename: 'auth.pdf', lines: [`Name: ${profile.legalName}`] },
      [`PAN:${PERSON_ID}`]: { type: 'PAN_CARD', filename: 'p-pan.pdf', lines: [`Name: ${profile.people[0]!.name}`, `PAN: ${profile.people[0]!.pan}`] },
      [`IDENTITY:${PERSON_ID}`]: { type: 'PASSPORT', filename: 'p-id.pdf', expiry: '2030-12-31', lines: [`Name: ${profile.people[0]!.name}`, `DOB: ${profile.people[0]!.dob}`, 'Expiry Date: 2030-12-31', `Document Number: ${profile.people[0]!.identityReference}`] },
      [`ADDRESS:${PERSON_ID}`]: { type: 'GOVERNMENT_ADDRESS', filename: 'p-addr.pdf', lines: [`Name: ${profile.people[0]!.name}`, 'Address: 24 Fictional Chamber, Mumbai, Maharashtra, 400001'] },
    };

    for (const [slot, spec] of Object.entries(docs)) {
      const up = await owner
        .post(`/api/v1/onboarding/applications/${appId}/upload?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({ version: ver, slot, type: spec.type, filename: spec.filename, mime: 'application/pdf', content: pdfWithLines(spec.lines), ...(spec.expiry ? { expiry: spec.expiry } : {}), testDataOnly: true });
      ver = up.body.data.version;
    }

    const sub = await owner
      .post(`/api/v1/onboarding/applications/${appId}/submit?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver, terms: TERMS, authority: true, accuracy: true, testDataOnly: true, externalConsent: true });
    ver = sub.body.data.version;

    // 1. Run configured official registry adapter -> BUSINESS becomes PASSED / engine VERIFIED for that check
    const regRes = await reviewer1
      .post(`/api/v1/onboarding/applications/${appId}/registry-check?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver });
    expect(regRes.status).toBe(200);
    ver = regRes.body.data.version;
    expect(regRes.body.data.verification.engine.checks.find((c: { slot: string }) => c.slot === 'BUSINESS:business')).toMatchObject({
      status: 'VERIFIED',
      liveVerificationAvailable: true,
    });

    // 2. Screen sanctions -> individual has POTENTIAL_MATCH (PEP), sets PENDING & pendingReviewHits: 1
    const screenRes = await reviewer1
      .post(`/api/v1/onboarding/applications/${appId}/sanctions/screen?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver });
    expect(screenRes.status).toBe(200);
    ver = screenRes.body.data.version;
    expect(screenRes.body.data.verification.sanctions).toMatchObject({
      status: 'PENDING',
      pendingReviewHits: 1,
    });
    const personSanctionId = screenRes.body.data.sanctionsScreenings.find((r: { subject: string }) => r.subject === PERSON_ID).id as string;

    // 3. Reviewer 1 reviews POTENTIAL_MATCH as false positive; cannot self-confirm; independent PCOMP Reviewer 2 confirms
    const r1Dismiss = await reviewer1
      .post(`/api/v1/onboarding/applications/${appId}/sanctions/${personSanctionId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver, decision: 'DISMISS_FALSE_POSITIVE', reason: 'Verified middle name and year of birth mismatch' });
    expect(r1Dismiss.status).toBe(200);
    ver = r1Dismiss.body.data.version;

    const r1SelfConfirm = await reviewer1
      .post(`/api/v1/onboarding/applications/${appId}/sanctions/${personSanctionId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver, decision: 'DISMISS_FALSE_POSITIVE', reason: 'Self confirmation must be forbidden' });
    expect(r1SelfConfirm.status).toBe(403);

    const r2Confirm = await reviewer2
      .post(`/api/v1/onboarding/applications/${appId}/sanctions/${personSanctionId}/review?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver, decision: 'DISMISS_FALSE_POSITIVE', reason: 'Second PCOMP officer confirms false positive clearing' });
    expect(r2Confirm.status).toBe(200);
    ver = r2Confirm.body.data.version;
    expect(r2Confirm.body.data.verification.sanctions).toMatchObject({
      status: 'VERIFIED',
      pendingReviewHits: 0,
    });

    // 4. Dual-reviewer Beneficial Ownership attestation preserves proofOfRegistryUboApi: false
    const ubo1 = await reviewer1
      .post(`/api/v1/onboarding/applications/${appId}/ownership-attest?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver, notes: 'Reviewed UBO declaration for sole director holding 100 percent shares.' });
    expect(ubo1.status).toBe(200);
    ver = ubo1.body.data.version;

    const ubo2 = await reviewer2
      .post(`/api/v1/onboarding/applications/${appId}/ownership-attest?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver, notes: 'Independent PCOMP confirmation of UBO declaration review.' });
    expect(ubo2.status).toBe(200);
    ver = ubo2.body.data.version;
    expect(ubo2.body.data.verification.beneficialOwnership.attestation).toMatchObject({
      proofOfRegistryUboApi: false,
    });
    expect(ubo2.body.data.verification.beneficialOwnership.status).toBe('NOT_VERIFIED');

    // 5. Consent revocation blocks downstream sanctions screening until explicitly re-granted
    const revokeRes = await owner
      .post(`/api/v1/onboarding/applications/${appId}/consent/revoke?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver, purposes: ['SANCTIONS_SCREENING'], reason: 'Temporary applicant withdrawal of screening consent' });
    expect(revokeRes.status).toBe(200);
    ver = revokeRes.body.data.version;
    expect(revokeRes.body.data.verification.consents.allRequiredActive).toBe(false);

    const blockedScreen = await reviewer1
      .post(`/api/v1/onboarding/applications/${appId}/sanctions/screen?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver });
    expect(blockedScreen.status).toBe(409);

    hitOutcome = 'CLEAR';
    const regrantRes = await owner
      .post(`/api/v1/onboarding/applications/${appId}/consent/grant?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver, purposes: ['SANCTIONS_SCREENING'], terms: TERMS, expiresAt: new Date(now + 86400000).toISOString() });
    expect(regrantRes.status).toBe(200);
    ver = regrantRes.body.data.version;

    const okScreen = await reviewer1
      .post(`/api/v1/onboarding/applications/${appId}/sanctions/screen?tenant=${TENANT_A}`)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ version: ver });
    expect(okScreen.status).toBe(200);
    expect(okScreen.body.data.verification.paymentsEnabled).toBe(false);
    expect(okScreen.body.data.paymentEligibility.liveEnabled).toBe(false);

    expect(events.map(e => e.event)).toEqual(expect.arrayContaining([
      'official_registry.checked',
      'sanctions.screening.completed',
      'sanctions.hit.reviewed',
      'beneficial_ownership.attested',
      'beneficial_ownership.confirmed',
      'consent.revoked',
      'consent.granted',
    ]));
  });
});
