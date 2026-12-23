import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import { gstinCheckCharacter } from '../src/onboarding/indiaIdentifiers.js';
import {
  INDIA_STATUS_CODES,
  PERMITTED_INDIA_OFFICIAL_SOURCES,
  indiaVerificationBreakdown,
  loadTrustedSigningIssuers,
  verifySignedIdentityEvidence,
  type TrustedSigningIssuer,
} from '../src/onboarding/indiaVerification.js';
import type { OcrEngine } from '../src/onboarding/ocr.js';
import { profileSchema, TERMS, type Profile } from '../src/onboarding/policy.js';
import type { Repository } from '../src/onboarding/repository.js';
import { OnboardingService, type Application } from '../src/onboarding/service.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, ORIGIN, signIn, testConfig } from './helpers.js';
import { TestDirectory } from './memberships.js';

const TENANT_A = FIXTURE_IDS.tenants.northwind;
const LEGAL_ENTITY = 'cell_uk_01';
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
    legalName: 'Fictional Kaveri Textiles Private Limited',
    publicName: 'Fictional Kaveri Textiles',
    pan: 'AAACF1234A',
    gstApplies: true,
    gstin: FICTIONAL_GSTIN,
    registration: 'U15499MH2020PTC123456',
    address: { line1: '42 Fictional Industrial Estate', line2: '', city: 'Mumbai', region: 'Maharashtra', postal: '400001' },
    operatingAddress: null,
    phone: '+919820012345',
    website: 'https://fictional-kaveri.example.test',
    category: 'RETAIL',
    description: 'Fictional textiles business for India KYC workflow tests',
    people: [{
      id: PERSON_ID,
      name: 'Fictional Rohan Demo',
      email: 'rohan.demo@fictional.test',
      phone: '+919820012346',
      title: 'Director',
      dob: '1990-06-15',
      roles: ['DIRECTOR', 'REPRESENTATIVE', 'OWNER'],
      ownership: 100,
      owns25Percent: true,
      onlyOwner25Percent: true,
      address: { line1: '42 Fictional Industrial Estate', line2: '', city: 'Mumbai', region: 'Maharashtra', postal: '400001' },
      residenceCountry: 'IN',
      identityType: 'PASSPORT',
      identityReference: 'F1234567',
      pan: 'ABCPF1234K',
    }],
    support: { email: 'support@fictional-kaveri.example.test', phone: '+919820012345', website: '', address: null, showPhone: false },
    bank: { holder: 'Fictional Kaveri Textiles Private Limited', account: '9876543210', ifsc: 'HDFC0001234', name: 'Fictional Bank' },
    capabilities: ['CARD_PAYMENTS'],
    pep: false,
    complexOwnership: false,
    descriptor: 'FICTIONALKAVERI',
    shortDescriptor: 'KAVERI',
    extras: { fraud: 'BASELINE', tax: false, climate: false },
  });
}

function buildFictionalGbSubmittedApp(id: string): Application {
  return {
    id,
    tenant: TENANT_A,
    legalEntity: LEGAL_ENTITY,
    owner: 'merchant.owner',
    version: 1,
    state: 'VERIFICATION_PENDING',
    step: 'review',
    profile: profileSchema.parse({
      country: 'GB',
      entity: 'COMPANY',
      legalName: 'Fictional Thames Trading Ltd',
      registration: '01234567',
      pan: '',
      gstApplies: false,
      address: { line1: '1 Fictional Row', city: 'London', region: 'LDN', postal: 'EC4Y 1AA' },
      operatingAddress: null,
      phone: '+442071234567',
      category: 'RETAIL',
      description: 'Fictional GB entity',
      people: [{
        id: PERSON_ID,
        name: 'Fictional Oliver Demo',
        dob: '1988-09-10',
        roles: ['DIRECTOR', 'REPRESENTATIVE', 'OWNER'],
        ownership: 100,
        address: { line1: '1 Fictional Row', city: 'London', region: 'LDN', postal: 'EC4Y 1AA' },
        residenceCountry: 'GB',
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
    }),
    documents: [],
    binding: 'bind-gb-' + id,
    checks: [],
    consent: {
      actor: 'merchant.owner',
      version: 1,
      at: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      terms: TERMS,
      external: true,
    },
    decisions: [],
    updated: new Date().toISOString(),
  };
}

function signPayload(payload: string, privateKeyPem: string, alg: 'RSA-SHA256' | 'ECDSA-SHA256'): string {
  const s = createSign(alg === 'RSA-SHA256' ? 'RSA-SHA256' : 'SHA256');
  s.update(payload, 'utf8');
  s.end();
  return s.sign(privateKeyPem).toString('base64');
}

describe('Cashfree-independent India KYC/KYB verification workflow', () => {
  it('supports manual official-source PAN/GSTIN/CIN checks, signed identity evidence, separated statuses, and pending bank ownership', async () => {
    const now = Date.now();
    const rsaKeys = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    const ecKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1', publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

    const dir = mkdtempSync(join(tmpdir(), 'zoiko-trusted-keys-'));
    const keyFile = join(dir, 'issuers.json');
    try {
      writeFileSync(keyFile, JSON.stringify([
        { keyId: 'dl-rsa-test-1', issuer: 'DIGILOCKER_ISSUER', publicKeyPem: rsaKeys.publicKey, allowedDocumentTypes: ['AADHAAR_SIGNED_XML', 'PASSPORT'] },
        { keyId: 'parivahan-ec-test-1', issuer: 'PARIVAHAN', publicKeyPem: ecKeys.publicKey, allowedDocumentTypes: ['DRIVING_LICENSE'] },
      ]));
      const trustedIssuers: ReadonlyMap<string, TrustedSigningIssuer> = loadTrustedSigningIssuers(keyFile);
      expect(trustedIssuers.size).toBe(2);

      const gbId = randomUUID();
      const { repo, events } = memoryRepo([buildFictionalGbSubmittedApp(gbId)]);
      const onboarding = new OnboardingService(
        repo,
        async sub => ({ methods: sub ? ['webauthn-passwordless'] : [], confirmed: true, accountUrl: 'https://idp.test/account' }),
        async () => 'CLEAN',
        undefined, // Sumsub unconfigured
        undefined, // Cashfree removed / unconfigured
        undefined,
        syntheticOcrEngine(),
        false,
        trustedIssuers,
      );

      const { app } = createApp({
        config: testConfig,
        log: pino({ level: 'silent' }),
        idp: new FakeIdp(() => now),
        accounts: new FakeAccounts(),
        directory: new TestDirectory(),
        health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
        onboarding,
        trustedSigningIssuers: trustedIssuers,
        now: () => now,
      });

      const owner = request.agent(app);
      const reviewer1 = request.agent(app);
      const reviewer2 = request.agent(app);
      await signIn(owner, 'merchant.owner');
      await signIn(reviewer1, 'risk.analyst');
      await signIn(reviewer2, 'compliance.officer');

      // 1. Official-source metadata strictly forbids scraping, CAPTCHA bypass, and OTP automation
      const metaRes = await reviewer1.get('/api/v1/onboarding/official-sources').set('Origin', ORIGIN);
      expect(metaRes.status).toBe(200);
      expect(metaRes.body.data.sources).toEqual(PERMITTED_INDIA_OFFICIAL_SOURCES);
      expect(metaRes.body.data.sources.PAN).toMatchObject({
        sourceId: 'INCOME_TAX_EPAN_PORTAL',
        automatedScrapingAllowed: false,
        captchaBypassAllowed: false,
        otpAutomationAllowed: false,
      });

      // 2. Create Indian COMPANY application, upload OCR-matched clean documents (including non-Verhoeff bank account), submit
      const profile = buildFictionalIndiaProfile();
      const created = await owner
        .post(`/api/v1/onboarding/applications?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({ profile });
      expect(created.status).toBe(201);
      const appId = created.body.data.id as string;
      let ver = created.body.data.version as number;

      const docContents: Record<string, { type: string; filename: string; expiry?: string; lines: string[] }> = {
        'PAN:business': { type: 'PAN_CARD', filename: 'biz-pan.pdf', lines: [`Name: ${profile.legalName}`, `PAN: ${profile.pan}`] },
        'BUSINESS:business': { type: 'REGISTRATION', filename: 'cin.pdf', lines: [`Company Name: ${profile.legalName}`, `CIN: ${profile.registration}`] },
        'ADDRESS:business': { type: 'UTILITY_BILL', filename: 'biz-addr.pdf', lines: [`Legal Name: ${profile.legalName}`, 'Address: 42 Fictional Industrial Estate, Mumbai, Maharashtra, 400001'] },
        'BANK:business': { type: 'CANCELLED_CHEQUE', filename: 'cheque.pdf', lines: [`Account Holder: ${profile.bank.holder}`, `Account Number: ${profile.bank.account}`, `IFSC: ${profile.bank.ifsc}`] },
        'GST:business': { type: 'GST_CERTIFICATE', filename: 'gst.pdf', lines: [`Legal Name: ${profile.legalName}`, `GSTIN: ${profile.gstin}`] },
        'CONSTITUTION:business': { type: 'CONSTITUTION', filename: 'moa.pdf', lines: ['Document: Governing Constitution', `Company Name: ${profile.legalName}`, `CIN: ${profile.registration}`] },
        'OWNERSHIP:business': { type: 'OWNERSHIP_DECLARATION', filename: 'ubo.pdf', lines: ['Document: Ownership Declaration', `Company Name: ${profile.legalName}`, `CIN: ${profile.registration}`] },
        'AUTHORITY:business': { type: 'AUTHORIZATION', filename: 'auth.pdf', lines: [`Name: ${profile.legalName}`] },
        [`PAN:${PERSON_ID}`]: { type: 'PAN_CARD', filename: 'rep-pan.pdf', lines: [`Name: ${profile.people[0]!.name}`, `PAN: ${profile.people[0]!.pan}`] },
        [`IDENTITY:${PERSON_ID}`]: { type: 'PASSPORT', filename: 'rep-passport.pdf', expiry: '2030-12-31', lines: [`Name: ${profile.people[0]!.name}`, `Document Number: ${profile.people[0]!.identityReference}`, 'Expiry: 2030-12-31'] },
        [`ADDRESS:${PERSON_ID}`]: { type: 'GOVERNMENT_ADDRESS', filename: 'rep-addr.pdf', lines: [`Name: ${profile.people[0]!.name}`, 'Address: 42 Fictional Industrial Estate, Mumbai, Maharashtra, 400001'] },
      };

      for (const [slot, spec] of Object.entries(docContents)) {
        const up = await owner
          .post(`/api/v1/onboarding/applications/${appId}/upload?tenant=${TENANT_A}`)
          .set('Origin', ORIGIN)
          .set('Idempotency-Key', randomUUID())
          .send({
            version: ver,
            slot,
            type: spec.type,
            filename: spec.filename,
            mime: 'application/pdf',
            content: pdfWithLines(spec.lines),
            ...(spec.expiry ? { expiry: spec.expiry } : {}),
            testDataOnly: true,
          });
        expect(up.status, `${slot}: ${JSON.stringify(up.body)}`).toBe(200);
        ver = up.body.data.version;
      }

      const sub = await owner
        .post(`/api/v1/onboarding/applications/${appId}/submit?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({ version: ver, terms: TERMS, authority: true, accuracy: true, testDataOnly: true, externalConsent: true });
      expect(sub.status, JSON.stringify(sub.body)).toBe(200);
      ver = sub.body.data.version;

      // 3. OCR and uploads MUST NOT count as DOCUMENT_AUTHENTICATED, REGISTRY_VERIFIED, or BANK_VERIFIED
      expect(INDIA_STATUS_CODES).toEqual([
        'FORMAT_VALID',
        'DOCUMENT_AUTHENTICATED',
        'REGISTRY_VERIFIED',
        'BANK_VERIFIED',
        'NOT_VERIFIED',
      ]);
      const initialIndia = sub.body.data.verification.indiaStatuses;
      expect(initialIndia.categories.pan).toMatchObject({
        status: 'FORMAT_VALID',
        formatValid: true,
        documentAuthenticated: false,
        registryVerified: false,
        ocrMatched: true,
      });
      expect(initialIndia.categories.gstin).toMatchObject({
        status: 'FORMAT_VALID',
        formatValid: true,
        registryVerified: false,
        ocrMatched: true,
      });
      expect(initialIndia.categories.cin).toMatchObject({
        status: 'FORMAT_VALID',
        formatValid: true,
        registryVerified: false,
        ocrMatched: true,
      });
      expect(initialIndia.categories.identity).toMatchObject({
        status: 'NOT_VERIFIED',
        documentAuthenticated: false,
        registryVerified: false,
      });
      expect(initialIndia.categories.bank).toMatchObject({
        status: 'FORMAT_VALID',
        bankVerified: false,
        ocrMatched: true,
        requiresAuthorizedExternalAccess: true,
      });

      // 4. Safeguards on manual official-source workflow
      // 4a. Merchant owner cannot record manual official-source checks (403)
      const ownerAttempt = await owner
        .post(`/api/v1/onboarding/applications/${appId}/official-source?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: ver,
          kind: 'PAN',
          slot: 'PAN:business',
          source: 'INCOME_TAX_EPAN_PORTAL',
          outcome: 'MATCH',
          officialStatus: 'ACTIVE',
          identifierMatched: true,
          nameMatched: true,
          statusActive: true,
          manualPortalConfirmed: true,
          notes: 'Checked PAN status manually on Income Tax e-Filing portal.',
        });
      expect(ownerAttempt.status).toBe(403);

      // 4b. Unpermitted source or mismatched portal or raw PAN in notes or HTML fails validation (400)
      const badPortal = await reviewer1
        .post(`/api/v1/onboarding/applications/${appId}/official-source?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: ver,
          kind: 'PAN',
          slot: 'PAN:business',
          source: 'GST_PORTAL',
          outcome: 'MATCH',
          officialStatus: 'ACTIVE',
          identifierMatched: true,
          nameMatched: true,
          statusActive: true,
          manualPortalConfirmed: true,
          notes: 'Wrong portal used for PAN lookup check.',
        });
      expect(badPortal.status).toBe(400);

      const piiNotes = await reviewer1
        .post(`/api/v1/onboarding/applications/${appId}/official-source?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: ver,
          kind: 'PAN',
          slot: 'PAN:business',
          source: 'INCOME_TAX_EPAN_PORTAL',
          outcome: 'MATCH',
          officialStatus: 'ACTIVE',
          identifierMatched: true,
          nameMatched: true,
          statusActive: true,
          manualPortalConfirmed: true,
          notes: 'Matched AAACF1234A manually in portal.',
        });
      expect(piiNotes.status).toBe(400);

      // 5. Record legitimate manual official-source lookups for PAN, GSTIN, and CIN
      const panCheck = await reviewer1
        .post(`/api/v1/onboarding/applications/${appId}/official-source?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: ver,
          kind: 'PAN',
          slot: 'PAN:business',
          source: 'INCOME_TAX_EPAN_PORTAL',
          outcome: 'MATCH',
          officialStatus: 'ACTIVE',
          reference: 'ep-chk-001',
          identifierMatched: true,
          nameMatched: true,
          statusActive: true,
          manualPortalConfirmed: true,
          notes: 'Verified entity PAN status active via official e-Filing Verify Your PAN service.',
        });
      expect(panCheck.status).toBe(200);
      ver = panCheck.body.data.version;
      const panRecord = panCheck.body.data.officialSourceChecks[0];
      expect(panRecord).toMatchObject({
        kind: 'PAN',
        source: 'INCOME_TAX_EPAN_PORTAL',
        outcome: 'MATCH',
        officialStatus: 'ACTIVE',
        proofOfGovernmentVerification: false,
      });
      expect(panRecord.reviewer).toBeTruthy();
      expect(panRecord.reviewer).not.toBe(panCheck.body.data.owner);
      // Manual official-source check NEVER elevates status to REGISTRY_VERIFIED!
      expect(panCheck.body.data.verification.indiaStatuses.categories.pan).toMatchObject({
        status: 'FORMAT_VALID',
        registryVerified: false,
        manualOfficialSourceRecorded: true,
      });

      const gstCheck = await reviewer1
        .post(`/api/v1/onboarding/applications/${appId}/official-source?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: ver,
          kind: 'GST',
          slot: 'GST:business',
          source: 'GST_PORTAL',
          outcome: 'MATCH',
          officialStatus: 'ACTIVE',
          identifierMatched: true,
          nameMatched: true,
          statusActive: true,
          manualPortalConfirmed: true,
          notes: 'Verified GSTIN active taxpayer registration on services.gst.gov.in manually.',
        });
      expect(gstCheck.status).toBe(200);
      ver = gstCheck.body.data.version;

      const cinCheck = await reviewer1
        .post(`/api/v1/onboarding/applications/${appId}/official-source?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: ver,
          kind: 'BUSINESS',
          slot: 'BUSINESS:business',
          source: 'MCA_PORTAL',
          outcome: 'MATCH',
          officialStatus: 'ACTIVE',
          identifierMatched: true,
          nameMatched: true,
          statusActive: true,
          manualPortalConfirmed: true,
          notes: 'Verified active company status via official MCA master data lookup.',
        });
      expect(cinCheck.status).toBe(200);
      ver = cinCheck.body.data.version;

      // Same reviewer cannot confirm own check; independent PCOMP reviewer confirms PAN check
      const selfConfirm = await reviewer1
        .post(`/api/v1/onboarding/applications/${appId}/official-source/${panRecord.id}/confirm?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({ version: ver });
      expect(selfConfirm.status).toBe(403);

      const pcompConfirm = await reviewer2
        .post(`/api/v1/onboarding/applications/${appId}/official-source/${panRecord.id}/confirm?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({ version: ver });
      expect(pcompConfirm.status).toBe(200);
      ver = pcompConfirm.body.data.version;
      const manualPan = pcompConfirm.body.data.verification.indiaStatuses.categories.pan.manualOfficialSource;
      expect(manualPan).toMatchObject({
        proofOfGovernmentVerification: false,
      });
      expect(manualPan.confirmedBy).toBeTruthy();
      expect(manualPan.confirmedBy).not.toBe(panRecord.reviewer);
      expect(manualPan.confirmedBy).not.toBe(pcompConfirm.body.data.owner);

      // 6. Consent-based, digitally signed identity evidence
      const validSignedPayload = JSON.stringify({
        issuer: 'DIGILOCKER_ISSUER',
        subjectName: 'Fictional Rohan Demo',
        dob: '1990-06-15',
        documentNumber: 'F1234567',
        expiresAt: new Date(now + 86400000).toISOString(),
      });

      // 6a. Tampered signature rejected (400)
      const badSig = await owner
        .post(`/api/v1/onboarding/applications/${appId}/signed-identity?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: ver,
          subject: PERSON_ID,
          issuer: 'DIGILOCKER_ISSUER',
          keyId: 'dl-rsa-test-1',
          documentType: 'PASSPORT',
          algorithm: 'RSA-SHA256',
          signedPayload: validSignedPayload,
          signature: Buffer.from('forged-signature-bytes').toString('base64'),
          consentGiven: true,
          consentPurpose: 'Applicant consent for cryptographically signed passport KYC verification',
          consentExpiresAt: new Date(now + 86400000).toISOString(),
        });
      expect(badSig.status).toBe(400);

      // 6b. Unmasked 12-digit Aadhaar rejected even if cryptographically signed!
      const unmaskedPayload = JSON.stringify({
        issuer: 'DIGILOCKER_ISSUER',
        subjectName: 'Fictional Rohan Demo',
        dob: '1990-06-15',
        uid: '234567895678',
      });
      const unmaskedRes = await owner
        .post(`/api/v1/onboarding/applications/${appId}/signed-identity?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: ver,
          subject: PERSON_ID,
          issuer: 'DIGILOCKER_ISSUER',
          keyId: 'dl-rsa-test-1',
          documentType: 'AADHAAR_SIGNED_XML',
          algorithm: 'RSA-SHA256',
          signedPayload: unmaskedPayload,
          signature: signPayload(unmaskedPayload, rsaKeys.privateKey, 'RSA-SHA256'),
          consentGiven: true,
          consentPurpose: 'Applicant consent for signed Aadhaar XML verification',
          consentExpiresAt: new Date(now + 86400000).toISOString(),
        });
      expect(unmaskedRes.status).toBe(400);

      // 6c. Valid RSA-SHA256 signed PASSPORT sets DOCUMENT_AUTHENTICATED (not REGISTRY_VERIFIED!)
      const signedOk = await owner
        .post(`/api/v1/onboarding/applications/${appId}/signed-identity?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: ver,
          subject: PERSON_ID,
          issuer: 'DIGILOCKER_ISSUER',
          keyId: 'dl-rsa-test-1',
          documentType: 'PASSPORT',
          algorithm: 'RSA-SHA256',
          signedPayload: validSignedPayload,
          signature: signPayload(validSignedPayload, rsaKeys.privateKey, 'RSA-SHA256'),
          consentGiven: true,
          consentPurpose: 'Applicant explicit consent for digitally signed Passport check',
          consentExpiresAt: new Date(now + 86400000).toISOString(),
        });
      expect(signedOk.status).toBe(200);
      ver = signedOk.body.data.version;
      expect(signedOk.body.data.verification.indiaStatuses.categories.identity).toMatchObject({
        status: 'DOCUMENT_AUTHENTICATED',
        documentAuthenticated: true,
        registryVerified: false,
      });
      expect(signedOk.body.data.signedIdentityEvidence[0]).toMatchObject({
        issuer: 'DIGILOCKER_ISSUER',
        algorithm: 'RSA-SHA256',
        consentGiven: true,
        status: 'DOCUMENT_AUTHENTICATED',
        proofOfGovernmentRegistryApi: false,
      });

      // 6c-bis. Masked AADHAAR_SIGNED_XML cryptographic verification works on masked last-4 only
      const storedApp = (await repo.get(TENANT_A, appId))!;
      const aadhaarApp: Application = {
        ...storedApp,
        profile: {
          ...storedApp.profile,
          people: [{ ...storedApp.profile.people[0]!, identityType: 'AADHAAR', identityReference: '5678' }],
        },
      };
      const maskedXmlPayload = JSON.stringify({
        issuer: 'DIGILOCKER_ISSUER',
        subjectName: 'Fictional Rohan Demo',
        dob: '1990-06-15',
        uid: 'XXXXXXXX5678',
      });
      const maskedXmlResult = verifySignedIdentityEvidence(
        aadhaarApp,
        {
          version: aadhaarApp.version,
          subject: PERSON_ID,
          issuer: 'DIGILOCKER_ISSUER',
          keyId: 'dl-rsa-test-1',
          documentType: 'AADHAAR_SIGNED_XML',
          algorithm: 'RSA-SHA256',
          signedPayload: maskedXmlPayload,
          signature: signPayload(maskedXmlPayload, rsaKeys.privateKey, 'RSA-SHA256'),
          consentGiven: true,
          consentPurpose: 'Consent-based masked Aadhaar XML offline verification',
          consentExpiresAt: new Date(now + 86400000).toISOString(),
        },
        trustedIssuers,
        now,
      );
      expect(maskedXmlResult).toMatchObject({
        documentType: 'AADHAAR_SIGNED_XML',
        status: 'DOCUMENT_AUTHENTICATED',
        proofOfGovernmentRegistryApi: false,
      });

      // 6d. ECDSA-SHA256 mismatched subject stays MISMATCH
      const mismatchPayload = JSON.stringify({
        issuer: 'PARIVAHAN',
        subjectName: 'Someone Else Entirely',
        dob: '1990-06-15',
        documentNumber: '5678',
      });
      const signedMismatch = await owner
        .post(`/api/v1/onboarding/applications/${appId}/signed-identity?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: ver,
          subject: PERSON_ID,
          issuer: 'PARIVAHAN',
          keyId: 'parivahan-ec-test-1',
          documentType: 'DRIVING_LICENSE',
          algorithm: 'ECDSA-SHA256',
          signedPayload: mismatchPayload,
          signature: signPayload(mismatchPayload, ecKeys.privateKey, 'ECDSA-SHA256'),
          consentGiven: true,
          consentPurpose: 'Applicant consent for signed driving licence identity verification',
          consentExpiresAt: new Date(now + 86400000).toISOString(),
        });
      expect(signedMismatch.status).toBe(200);
      ver = signedMismatch.body.data.version;
      expect(signedMismatch.body.data.signedIdentityEvidence.at(-1).status).toBe('MISMATCH');

      // 7. Preserved fraud detection (Photoshop marker) + two-reviewer approval & payments blocked
      const suspiciousAppRes = await owner
        .post(`/api/v1/onboarding/applications?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({ profile });
      expect(suspiciousAppRes.status).toBe(201);
      const suspiciousId = suspiciousAppRes.body.data.id as string;
      const suspiciousUp = await owner
        .post(`/api/v1/onboarding/applications/${suspiciousId}/upload?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: suspiciousAppRes.body.data.version,
          slot: 'PAN:business',
          type: 'PAN_CARD',
          filename: 'tampered-pan.pdf',
          mime: 'application/pdf',
          content: pdfWithLines(['/Producer (Adobe Photoshop CC)', `Name: ${profile.legalName}`, `PAN: ${profile.pan}`]),
          testDataOnly: true,
        });
      expect(suspiciousUp.status).toBe(200);
      expect(suspiciousUp.body.data.documents[0].fraudSignals.status).toBe('REVIEW_REQUIRED');

      const blockedApprove = await reviewer2
        .post(`/api/v1/onboarding/applications/${appId}/review?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({ version: ver, decision: 'approve', reason: 'Manual official-source checks alone cannot approve merchant' });
      expect(blockedApprove.status).toBe(409);
      expect(signedMismatch.body.data.verification.paymentsEnabled).toBe(false);
      expect(signedMismatch.body.data.paymentEligibility.liveEnabled).toBe(false);

      // Verify BANK_VERIFIED / REGISTRY_VERIFIED only appear when a non-simulated authorized PROVIDER_SANDBOX pass exists
      const bankVerifiedApp: Application = {
        ...storedApp,
        checks: [
          { id: randomUUID(), kind: 'BANK', slot: 'BANK:business', state: 'PASSED', source: 'PROVIDER_SANDBOX', binding: storedApp.binding!, attempts: 1, reason: 'bank_penny_drop_ok', reference: 'bank-api-ref-1' },
          { id: randomUUID(), kind: 'PAN', slot: 'PAN:business', state: 'PASSED', source: 'PROVIDER_SANDBOX', binding: storedApp.binding!, attempts: 1, reason: 'pan_api_ok', reference: 'pan-api-ref-1' },
        ],
      };
      const withAuthorizedApi = indiaVerificationBreakdown(bankVerifiedApp)!;
      expect(withAuthorizedApi.categories.bank).toMatchObject({ status: 'BANK_VERIFIED', bankVerified: true, requiresAuthorizedExternalAccess: false });
      expect(withAuthorizedApi.categories.pan).toMatchObject({ status: 'REGISTRY_VERIFIED', registryVerified: true, requiresAuthorizedExternalAccess: false });

      // 8. India-only restriction: non-IN application is rejected on both endpoints
      const nonInOfficial = await reviewer1
        .post(`/api/v1/onboarding/applications/${gbId}/official-source?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: 1,
          kind: 'PAN',
          slot: 'PAN:business',
          source: 'INCOME_TAX_EPAN_PORTAL',
          outcome: 'MATCH',
          officialStatus: 'ACTIVE',
          identifierMatched: true,
          nameMatched: true,
          statusActive: true,
          manualPortalConfirmed: true,
          notes: 'Should be rejected for non-IN application.',
        });
      expect(nonInOfficial.status).toBe(409);

      const gbOwnedId = randomUUID();
      await repo.command(TENANT_A, created.body.data.owner, randomUUID(), 'seed-gb', gbOwnedId, 'seed-gb', async () => ({
        app: { ...buildFictionalGbSubmittedApp(gbOwnedId), owner: created.body.data.owner },
        event: { name: 'application.created', detail: {} },
      }));
      const nonInSigned = await owner
        .post(`/api/v1/onboarding/applications/${gbOwnedId}/signed-identity?tenant=${TENANT_A}`)
        .set('Origin', ORIGIN)
        .set('Idempotency-Key', randomUUID())
        .send({
          version: 1,
          subject: PERSON_ID,
          issuer: 'DIGILOCKER_ISSUER',
          keyId: 'dl-rsa-test-1',
          documentType: 'PASSPORT',
          algorithm: 'RSA-SHA256',
          signedPayload: validSignedPayload,
          signature: signPayload(validSignedPayload, rsaKeys.privateKey, 'RSA-SHA256'),
          consentGiven: true,
          consentPurpose: 'Non-India application rejection test',
          consentExpiresAt: new Date(now + 86400000).toISOString(),
        });
      expect(nonInSigned.status).toBe(409);

      // Audit events recorded for manual lookups, confirmations, and signed evidence
      expect(events.map(e => e.event)).toEqual(expect.arrayContaining([
        'india.official_source.recorded',
        'india.official_source.confirmed',
        'india.signed_identity.submitted',
      ]));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
