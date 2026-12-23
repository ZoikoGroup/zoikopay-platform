import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  classifyProviderFraudLabels,
  combineOcrAndProvider,
  evaluateAiScoreAdvisory,
  inspectDocumentForensics,
} from '../src/onboarding/documentFraud.js';
import type { OcrAssessment } from '../src/onboarding/ocr.js';
import { profileSchema, TERMS } from '../src/onboarding/policy.js';
import type { ProviderResult } from '../src/onboarding/providers.js';
import { OnboardingService, activationReadiness, approvalIssues, type Application } from '../src/onboarding/service.js';
import { hash, type Repository } from '../src/onboarding/repository.js';
import { VerificationRuntime } from '../src/onboarding/verificationRuntime.js';
import { hostedConfiguration, type HostedGateway } from '../src/onboarding/hostedProvider.js';
import { loadWebhookConfig } from '../src/onboarding/webhookConfig.js';
import { VerificationEventProcessor } from '../src/onboarding/webhookProcessor.js';
import { FIXTURE_IDS } from '../src/database/fixtures.js';
import type { Principal } from '../src/authorization/principal.js';

function cleanPngBuffer(): Buffer {
  // Minimal valid PNG header + >128 bytes padding + IEND chunk
  const header = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const body = Buffer.alloc(160, 0x41);
  const iend = Buffer.from('00000000IENDae426082', 'latin1');
  return Buffer.concat([header, body, iend]);
}

function minimalPdf(content = 'clean synthetic test pdf'): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Title (${content}) >>\nendobj\n%%EOF\n`, 'latin1');
}

describe('Phase 4: AI-generated, tampered, duplicate document, biometric and OCR consistency detection', () => {
  it('flags tampered PDFs, synthetic/AI metadata, editing software markers, and truncated images as REVIEW_REQUIRED without asserting confirmed fraud', () => {
    const clean = inspectDocumentForensics('application/pdf', minimalPdf());
    expect(clean.status).toBe('CLEAN');
    expect(clean.signals).toEqual([]);

    const aiPng = inspectDocumentForensics(
      'image/png',
      Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('tEXtSoftware\0Midjourney C2PA', 'latin1'), Buffer.alloc(140, 1), Buffer.from('IEND')]),
    );
    expect(aiPng.status).toBe('REVIEW_REQUIRED');
    expect(aiPng.signals).toContain('ai_metadata_marker');

    const photoshopPdf = inspectDocumentForensics('application/pdf', Buffer.from('%PDF-1.4\n/Producer (Adobe Photoshop CC)\n%%EOF', 'latin1'));
    expect(photoshopPdf.status).toBe('REVIEW_REQUIRED');
    expect(photoshopPdf.signals).toContain('software_editor_marker');

    const signedTamperPdf = inspectDocumentForensics(
      'application/pdf',
      Buffer.from('%PDF-1.4\n/ByteRange [0 100 200 300]\n%%EOF\n99 0 obj\n<<>>\n%%EOF\n', 'latin1'),
    );
    expect(signedTamperPdf.status).toBe('REVIEW_REQUIRED');
    expect(signedTamperPdf.signals).toContain('pdf_incremental_tamper_marker');

    const truncJpeg = inspectDocumentForensics('image/jpeg', Buffer.concat([Buffer.from([255, 216, 255]), Buffer.alloc(200, 0x22)]));
    expect(truncJpeg.status).toBe('REVIEW_REQUIRED');
    expect(truncJpeg.signals).toContain('truncated_image_structure');
  });

  it('never treats an AI-image detector score alone as proof of fraud or authenticity', () => {
    const highOnly = evaluateAiScoreAdvisory(0.99, []);
    expect(highOnly.decision).toBe('REVIEW_REQUIRED');
    expect(highOnly.proofOfFraud).toBe(false);
    expect(highOnly.proofOfAuthenticity).toBe(false);

    const lowOnly = evaluateAiScoreAdvisory(0.01, []);
    expect(lowOnly.decision).toBe('REVIEW_REQUIRED');
    expect(lowOnly.proofOfFraud).toBe(false);
    expect(lowOnly.proofOfAuthenticity).toBe(false);

    const corroborated = evaluateAiScoreAdvisory(0.95, ['sumsub_document_tampering']);
    expect(corroborated.decision).toBe('CORROBORATED_FRAUD');
    expect(corroborated.proofOfFraud).toBe(true);
    expect(corroborated.proofOfAuthenticity).toBe(false);
  });

  it('classifies provider forgery, biometric/liveness failure, and resubmission labels and integrates with Sumsub webhooks', async () => {
    expect(classifyProviderFraudLabels(['FORGERY', 'AI_GENERATED'], 'FINAL')).toMatchObject({
      tamperingDetected: true,
      resubmissionRequested: false,
      reason: 'sumsub_document_tampering',
    });
    expect(classifyProviderFraudLabels(['FACE_MISMATCH', 'LIVENESS_FAILED'], 'FINAL')).toMatchObject({
      biometricFailed: true,
      resubmissionRequested: false,
      reason: 'sumsub_biometric_failed',
    });
    expect(classifyProviderFraudLabels(['PHOTOCOPY'], 'RETRY')).toMatchObject({
      resubmissionRequested: true,
      reason: 'resubmission_requested',
    });

    const now = Date.now();
    const appId = randomUUID();
    const secret = 'sumsub-fraud-webhook-secret-0123456789';
    const personId = '11111111-1111-4111-8111-111111111111';
    const app: Application = {
      id: appId,
      tenant: 'ten_fictional',
      legalEntity: 'mer_fictional',
      owner: 'owner-1',
      version: 1,
      state: 'VERIFICATION_PENDING',
      step: 'review',
      profile: profileSchema.parse({
        country: 'GB',
        entity: 'COMPANY',
        legalName: 'Fraud Check Ltd',
        registration: '01234567',
        gstApplies: false,
        address: {},
        operatingAddress: null,
        category: '',
        people: [{ id: personId, name: 'Test Person', dob: '1990-01-01', roles: ['DIRECTOR', 'REPRESENTATIVE'], ownership: 100, address: {}, identityType: 'PASSPORT', identityReference: 'P123456' }],
        support: { address: null, showPhone: false },
        bank: {},
        capabilities: [],
        pep: null,
        complexOwnership: null,
        extras: { fraud: 'BASELINE', tax: false, climate: false },
      }),
      documents: [],
      binding: 'bind-1',
      checks: [{ id: 'chk-1', kind: 'IDENTITY', slot: `IDENTITY:${personId}`, state: 'PENDING', source: 'PROVIDER_SANDBOX', binding: 'bind-1', attempts: 1, reason: 'pending', reference: 'sum-f-1' }],
      hostedSessions: [{ id: 'sess-f-1', provider: 'SUMSUB', subject: personId, country: 'GB', externalUserId: 'ext-f-1', applicantId: 'sum-f-1', binding: 'bind-1', level: 'identity', state: 'PENDING', createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), attempts: 1, events: [] }],
      consent: { actor: 'owner-1', version: 1, at: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), terms: TERMS, external: true },
      decisions: [],
      updated: new Date(now).toISOString(),
    };
    const apps = new Map<string, Application>([[appId, structuredClone(app)]]);
    const repo: Repository = {
      list: async () => [...apps.values()].map(a => structuredClone(a)),
      get: async (_t, id) => apps.get(id) ? structuredClone(apps.get(id)!) : undefined,
      command: async (_t, _a, _k, _d, id, _r, change) => {
        const res = await change(apps.get(id));
        apps.set(res.app.id, structuredClone(res.app));
        return structuredClone(res.app);
      },
      history: async () => [],
    };
    const gw: HostedGateway = {
      config: hostedConfiguration.parse({
        environment: 'sandbox',
        tokenFile: '/tmp/t',
        secretFile: '/tmp/s',
        webhookSecretFile: '/tmp/w',
        tenants: ['ten_fictional'],
        approvedFictionalApplications: [appId],
        individualLevel: 'identity',
        businessLevel: 'business',
        coverage: { identity: ['IDENTITY'] },
        policyApprovalReference: 'POLICY-APPROVAL-FRAUD',
        hostedOrigins: ['https://in.sumsub.com'],
        biometricCapture: true,
        countries: ['GB'],
        sandboxConfirmation: { method: 'DASHBOARD_SANDBOX_MODE', confirmedBy: 'ops', confirmedAt: '2026-12-16' },
      }),
      webhookSecret: secret,
      create: async () => 'https://in.sumsub.com/websdk/1',
      refresh: async () => ({ applicantId: 'sum-f-1', reviewId: 'rev-f-1', state: 'FAILED', rejectType: 'FINAL', coverage: [], labels: ['AI_GENERATED', 'FACE_MISMATCH'] }),
      linkBeneficiary: async () => {},
    };
    const runtime = new VerificationRuntime(repo, undefined, gw, () => now);
    const proc = new VerificationEventProcessor({
      repo,
      sumsub: runtime,
      webhookConfig: await loadWebhookConfig({ NODE_ENV: 'test', ONBOARDING_WEBHOOK_ENV: 'sandbox', ONBOARDING_SUMSUB_WEBHOOK_SECRET: secret }),
      knownTenants: ['ten_fictional'],
      now: () => now,
    });
    const raw = Buffer.from(JSON.stringify({
      applicantId: 'sum-f-1',
      externalUserId: 'ext-f-1',
      type: 'applicantReviewed',
      sandboxMode: true,
      reviewResult: { reviewAnswer: 'RED', reviewRejectType: 'FINAL', rejectLabels: ['AI_GENERATED', 'FACE_MISMATCH'] },
      createdAtMs: new Date(now).toISOString(),
    }));
    const sig = createHmac('sha256', secret).update(raw).digest('hex');
    await proc.receive('SUMSUB', raw, { 'x-payload-digest-alg': 'HMAC_SHA256_HEX', 'x-payload-digest': sig }, { syncForTest: true });
    const updated = await repo.get('ten_fictional', appId);
    expect(updated?.checks[0]?.state).toBe('FAILED');
    expect(updated?.state).not.toBe('APPROVED');
  });

  it('combines OCR, provider result, biometric consent/liveness, and cross-application duplicate document detection', async () => {
    const baseProvider: ProviderResult = { outcome: 'PASSED', provider: 'SUMSUB', reference: 'ref-1', reason: 'matched', source: 'PROVIDER_SANDBOX', binding: 'b1', checkedAt: new Date().toISOString() };
    const mismatchOcr: OcrAssessment = { version: 'ZOIKO_OCR_1', binding: 'b1', status: 'MISMATCH', reason: 'field_mismatch', authenticity: 'NOT_ASSESSED', fields: [{ field: 'name', status: 'MISMATCH', reason: 'name_mismatch' }] };
    const matchOcr: OcrAssessment = { version: 'ZOIKO_OCR_1', binding: 'b1', status: 'MATCH', reason: 'all_matched', authenticity: 'NOT_ASSESSED', fields: [{ field: 'name', status: 'MATCH', reason: 'name_matched' }] };
    const privacyOcr: OcrAssessment = { version: 'ZOIKO_OCR_1', binding: 'b1', status: 'PRIVACY_BLOCK', reason: 'unmasked_aadhaar_detected', authenticity: 'NOT_ASSESSED', fields: [] };

    expect(combineOcrAndProvider({ ocr: mismatchOcr, providerResult: baseProvider }).decision).toBe('REVIEW_REQUIRED');
    expect(combineOcrAndProvider({ ocr: privacyOcr, providerResult: baseProvider }).decision).toBe('BLOCKED');
    expect(combineOcrAndProvider({ ocr: matchOcr, providerResult: baseProvider, biometricAuthorized: false, livenessOutcome: 'PASSED' })).toMatchObject({ decision: 'UNAVAILABLE', reason: 'biometric_consent_required' });
    expect(combineOcrAndProvider({ ocr: matchOcr, providerResult: baseProvider, biometricAuthorized: true, livenessOutcome: 'FAILED' })).toMatchObject({ decision: 'FAILED', reason: 'biometric_liveness_failed' });
    expect(combineOcrAndProvider({ ocr: matchOcr, providerResult: baseProvider, biometricAuthorized: true, livenessOutcome: 'PASSED', fraudSignals: { status: 'CLEAN', signals: [], aiScoreAdvisoryOnly: true } }).decision).toBe('VERIFIED');

    // Cross-application duplicate upload detection via OnboardingService
    const apps = new Map<string, Application>();
    const repo: Repository = {
      list: async t => [...apps.values()].filter(a => a.tenant === t).map(a => structuredClone(a)),
      get: async (t, id) => {
        const a = apps.get(`${t}:${id}`);
        return a ? structuredClone(a) : undefined;
      },
      command: async (t, _actor, _k, _d, _id, _req, change) => {
        const current = _id ? await repo.get(t, _id) : undefined;
        const out = await change(current);
        apps.set(`${t}:${out.app.id}`, structuredClone(out.app));
        return structuredClone(out.app);
      },
      history: async () => [],
    };
    const svc = new OnboardingService(
      repo,
      async () => ({ methods: ['passkey'], confirmed: true, accountUrl: 'http://idp.test' }),
      async () => 'CLEAN',
      undefined,
      undefined,
      undefined,
      { extract: async () => ({ language: 'en', pages: 1, lines: [{ text: 'Legal Name: Duplicate Test', confidence: 0.99 }] }) },
    );

    const pngB64 = cleanPngBuffer().toString('base64');
    const tenant = FIXTURE_IDS.tenants.northwind;
    const owner: Principal = {
      sub: 'owner-dup-1',
      username: 'merchant.owner',
      displayName: 'Owner',
      personas: ['MOWN'],
      permissions: new Set(['area.merchants']),
      scope: { kind: 'merchant', tenantIds: [tenant], legalEntityIds: ['cell_uk_01'], merchantIds: '*', environments: ['TEST'] },
      environment: 'TEST',
    };

    const app1 = await svc.command(owner, tenant, undefined, 'create', { profile: { ...profileSchema.parse({ country: 'IN', entity: 'COMPANY', legalName: 'Bharat Spice Private Limited', registration: 'U15499MH2020PTC123456', pan: 'ABCDE1234F', gstApplies: false, address: { line1: '10 MG Road', city: 'Mumbai', region: 'MH', postal: '400001' }, operatingAddress: null, phone: '+919820012345', category: 'RETAIL', description: 'Spices', people: [{ id: randomUUID(), name: 'Asha India', dob: '1991-04-05', pan: 'ABCDE1234G', roles: ['DIRECTOR', 'REPRESENTATIVE', 'OWNER'], ownership: 100, address: { line1: '10 MG Road', city: 'Mumbai', region: 'MH', postal: '400001' }, phone: '+919820012345', email: 'asha@test.in', identityType: 'PASSPORT', identityReference: 'A1234567' }], support: { email: 'support@bharat.test', address: null, showPhone: false }, bank: { holder: 'Bharat Spice Private Limited', account: '987654321098', ifsc: 'HDFC0001234' }, capabilities: ['CARD_PAYMENTS'], pep: false, complexOwnership: false, descriptor: 'BHARATSPICE', extras: { fraud: 'BASELINE', tax: false, climate: false } }) } }, randomUUID(), 'r1');
    const app2 = await svc.command(owner, tenant, undefined, 'create', { profile: { ...app1.profile, legalName: 'Second Merchant Private Limited' } }, randomUUID(), 'r2');

    await svc.command(owner, tenant, app1.id, 'upload', { version: 1, slot: 'BANK:business', type: 'BANK_STATEMENT', filename: 'bank.png', mime: 'image/png', content: pngB64, testDataOnly: true }, randomUUID(), 'u1');
    await svc.command(owner, tenant, app2.id, 'upload', { version: 1, slot: 'BANK:business', type: 'BANK_STATEMENT', filename: 'bank.png', mime: 'image/png', content: pngB64, testDataOnly: true }, randomUUID(), 'u2');

    const storedApp2 = await repo.get(tenant, app2.id);
    expect(storedApp2?.documents[0]?.fraudSignals?.status).toBe('REVIEW_REQUIRED');
    expect(storedApp2?.documents[0]?.fraudSignals?.signals).toContain('duplicate_document_across_applications');
    expect(approvalIssues(storedApp2!)).toBe(true);
  });

  it('evaluates synthetic AI-generated document corpus with explicit true positives, false positives, and false negatives', async () => {
    const validJpegEnd = Buffer.from([0xff, 0xd9]);
    const validJpegStart = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

    const corpus = [
      {
        caseId: 'TP_AI_METADATA_MIDJOURNEY',
        expectedCategory: 'TRUE_POSITIVE',
        mime: 'image/png',
        bytes: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('tEXtParameters\0Midjourney v6 C2PA', 'latin1'), Buffer.alloc(140, 0x33), Buffer.from('IEND')]),
        expectStatus: 'REVIEW_REQUIRED',
        expectSignal: 'ai_metadata_marker',
      },
      {
        caseId: 'TP_AI_METADATA_COMFYUI_PDF',
        expectedCategory: 'TRUE_POSITIVE',
        mime: 'application/pdf',
        bytes: Buffer.from('%PDF-1.4\n/Creator (ComfyUI Stable Diffusion Export)\n%%EOF\n', 'latin1'),
        expectStatus: 'REVIEW_REQUIRED',
        expectSignal: 'ai_metadata_marker',
      },
      {
        caseId: 'TP_TAMPERED_INCREMENTAL_PDF',
        expectedCategory: 'TRUE_POSITIVE',
        mime: 'application/pdf',
        bytes: Buffer.from('%PDF-1.4\n/ByteRange [0 120 240 400]\n%%EOF\n10 0 obj\n<< /ModDate (D:20261218) >>\n%%EOF\n', 'latin1'),
        expectStatus: 'REVIEW_REQUIRED',
        expectSignal: 'pdf_incremental_tamper_marker',
      },
      {
        caseId: 'TP_TRUNCATED_JPEG_TRAILER',
        expectedCategory: 'TRUE_POSITIVE',
        mime: 'image/jpeg',
        bytes: Buffer.concat([validJpegStart, Buffer.alloc(160, 0x11)]),
        expectStatus: 'REVIEW_REQUIRED',
        expectSignal: 'truncated_image_structure',
      },
      {
        caseId: 'FP_AUTHENTIC_DOC_EXPORTED_VIA_CANVA',
        expectedCategory: 'FALSE_POSITIVE',
        mime: 'application/pdf',
        bytes: Buffer.from('%PDF-1.4\n/Producer (Canva Genuine Export)\n%%EOF\n', 'latin1'),
        expectStatus: 'REVIEW_REQUIRED',
        expectSignal: 'software_editor_marker',
      },
      {
        caseId: 'FP_AUTHENTIC_DOC_HIGH_ADVISORY_AI_SCORE_ONLY',
        expectedCategory: 'FALSE_POSITIVE',
        mime: 'application/pdf',
        bytes: minimalPdf('Authentic bank letter with uncorroborated advisory score'),
        advisoryAiScore: 0.91,
        expectStatus: 'UNCERTAIN',
        expectSignal: 'advisory_ai_score_present',
      },
      {
        caseId: 'FN_STRIPPED_METADATA_AI_GENERATED_PNG',
        expectedCategory: 'FALSE_NEGATIVE',
        mime: 'image/png',
        bytes: cleanPngBuffer(),
        expectStatus: 'CLEAN',
        expectSignal: undefined,
      },
      {
        caseId: 'FN_STRIPPED_METADATA_AI_GENERATED_JPEG',
        expectedCategory: 'FALSE_NEGATIVE',
        mime: 'image/jpeg',
        bytes: Buffer.concat([validJpegStart, Buffer.alloc(160, 0x42), validJpegEnd]),
        expectStatus: 'CLEAN',
        expectSignal: undefined,
      },
    ] as const;

    const observed = corpus.map(c => {
      const res = inspectDocumentForensics(c.mime, c.bytes, {
        advisoryAiScore: 'advisoryAiScore' in c ? c.advisoryAiScore : undefined,
      });
      expect(res.status).toBe(c.expectStatus);
      if (c.expectSignal) {
        expect(res.signals).toContain(c.expectSignal);
      } else {
        expect(res.signals).toEqual([]);
      }
      return { caseId: c.caseId, category: c.expectedCategory, status: res.status, signals: res.signals };
    });

    expect(observed.filter(o => o.category === 'TRUE_POSITIVE').every(o => o.status === 'REVIEW_REQUIRED')).toBe(true);
    expect(observed.filter(o => o.category === 'FALSE_POSITIVE').every(o => o.status !== 'CLEAN')).toBe(true);
    expect(observed.filter(o => o.category === 'FALSE_NEGATIVE').every(o => o.status === 'CLEAN')).toBe(true);

    // Even when stripped AI metadata yields a local byte false negative (CLEAN), a 1-char OCR mismatch still blocks verification.
    const strippedAiBytes = observed.find(o => o.caseId === 'FN_STRIPPED_METADATA_AI_GENERATED_PNG')!;
    expect(strippedAiBytes.status).toBe('CLEAN');
    const providerPassed: ProviderResult = { outcome: 'PASSED', provider: 'SUMSUB', reference: 'ref-fn-1', reason: 'matched', source: 'PROVIDER_SANDBOX', binding: 'b-fn', checkedAt: new Date().toISOString() };
    const oneCharMismatchOcr: OcrAssessment = {
      version: 'ZOIKO_OCR_1',
      binding: 'b-fn',
      status: 'MISMATCH',
      reason: 'field_mismatch',
      authenticity: 'NOT_ASSESSED',
      fields: [{ field: 'registration', status: 'MISMATCH', reason: 'single_char_mismatch' }],
    };
    expect(combineOcrAndProvider({
      ocr: oneCharMismatchOcr,
      providerResult: providerPassed,
      fraudSignals: { status: 'CLEAN', signals: [], aiScoreAdvisoryOnly: true },
    })).toMatchObject({ decision: 'REVIEW_REQUIRED', reason: 'ocr_provider_inconsistency' });
  });

  it('prevents automatic or reviewer approval when any active document is suspicious or uncertain even if provider checks passed', async () => {
    const apps = new Map<string, Application>();
    const repo: Repository = {
      list: async t => [...apps.values()].filter(a => a.tenant === t).map(a => structuredClone(a)),
      get: async (t, id) => {
        const a = apps.get(`${t}:${id}`);
        return a ? structuredClone(a) : undefined;
      },
      command: async (t, _actor, _k, _d, _id, _req, change) => {
        const current = _id ? await repo.get(t, _id) : undefined;
        const out = await change(current);
        apps.set(`${t}:${out.app.id}`, structuredClone(out.app));
        return structuredClone(out.app);
      },
      history: async () => [],
    };
    const svc = new OnboardingService(
      repo,
      async () => ({ methods: ['passkey'], confirmed: true, accountUrl: 'http://idp.test' }),
      async () => 'CLEAN',
      undefined,
      undefined,
      undefined,
      {
        extract: async (_mime, bytes) => {
          const text = bytes.toString('latin1');
          const legalName = text.includes('SINGLE_CHAR_TYPO') ? 'Asha Indib' : 'Asha India';
          return {
            language: 'en',
            pages: 1,
            lines: [
              { text: `Name: ${legalName}`, confidence: 0.99 },
              { text: 'PAN: ABCPP1234F', confidence: 0.99 },
              { text: 'Account Number: 987654321098', confidence: 0.99 },
              { text: 'IFSC: HDFC0001234', confidence: 0.99 },
              { text: 'Document Number: A1234567', confidence: 0.99 },
              { text: 'Date of Birth: 1991-04-05', confidence: 0.99 },
              { text: 'Address: 10 MG Road, Mumbai, MH, 400001', confidence: 0.99 },
              { text: 'Expiry Date: 2032-01-01', confidence: 0.99 },
              { text: 'Issue Date: 2026-12-01', confidence: 0.99 },
            ],
          };
        },
      },
    );

    const tenant = FIXTURE_IDS.tenants.northwind;
    const owner: Principal = {
      sub: 'owner-guard-1',
      username: 'merchant.owner',
      displayName: 'Owner',
      personas: ['MOWN'],
      permissions: new Set(['area.merchants']),
      scope: { kind: 'merchant', tenantIds: [tenant], legalEntityIds: ['cell_uk_01'], merchantIds: '*', environments: ['TEST'] },
      environment: 'TEST',
    };
    const riskReviewer: Principal = {
      sub: 'risk-rev-1',
      username: 'risk.reviewer',
      displayName: 'Risk Reviewer',
      personas: ['PRISK'],
      permissions: new Set(['area.merchants']),
      scope: { kind: 'internal', tenantIds: [tenant], legalEntityIds: ['cell_uk_01'], merchantIds: '*', environments: ['TEST'] },
      environment: 'TEST',
    };
    const compOfficer: Principal = {
      sub: 'comp-off-1',
      username: 'comp.officer',
      displayName: 'Compliance Officer',
      personas: ['PCOMP'],
      permissions: new Set(['area.merchants']),
      scope: { kind: 'internal', tenantIds: [tenant], legalEntityIds: ['cell_uk_01'], merchantIds: '*', environments: ['TEST'] },
      environment: 'TEST',
    };

    const repId = randomUUID();
    const created = await svc.command(owner, tenant, undefined, 'create', {
      profile: profileSchema.parse({
        country: 'IN',
        entity: 'INDIVIDUAL',
        legalName: 'Asha India',
        pan: 'ABCPP1234F',
        gstApplies: false,
        address: { line1: '10 MG Road', city: 'Mumbai', region: 'MH', postal: '400001' },
        operatingAddress: null,
        phone: '+919820012345',
        category: 'RETAIL',
        description: 'Spices',
        people: [{ id: repId, name: 'Asha India', dob: '1991-04-05', pan: 'ABCPP1234F', roles: ['REPRESENTATIVE', 'OWNER'], ownership: 100, address: { line1: '10 MG Road', city: 'Mumbai', region: 'MH', postal: '400001' }, phone: '+919820012345', email: 'rep@bharat.test', identityType: 'PASSPORT', identityReference: 'A1234567' }],
        support: { email: 'support@bharat.test', address: null, showPhone: false },
        bank: { holder: 'Asha India', account: '987654321098', ifsc: 'HDFC0001234' },
        capabilities: ['CARD_PAYMENTS'],
        pep: false,
        complexOwnership: false,
        descriptor: 'BHARATSPICE',
        extras: { fraud: 'BASELINE', tax: false, climate: false },
      }),
    }, randomUUID(), 'create-guard');

    const uniquePngB64 = (fill: number) => Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.alloc(160, fill),
      Buffer.from('00000000IENDae426082', 'latin1'),
    ]).toString('base64');
    const suspiciousAiPngB64 = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.from('tEXtSoftware\0Adobe Firefly AI_GENERATED', 'latin1'),
      Buffer.alloc(140, 0x41),
      Buffer.from('IEND'),
    ]).toString('base64');

    // Aadhaar upload remains blocked even under fraud testing.
    await expect(svc.command(owner, tenant, created.id, 'upload', {
      version: 1, slot: `IDENTITY:${repId}`, type: 'AADHAAR', filename: 'aadhaar.png', mime: 'image/png', content: uniquePngB64(0x10), testDataOnly: true,
    }, randomUUID(), 'aadhaar-block')).rejects.toThrow(/Aadhaar/i);

    await svc.command(owner, tenant, created.id, 'upload', { version: 1, slot: 'PAN:business', type: 'PAN_CARD', filename: 'pan-ai.png', mime: 'image/png', content: suspiciousAiPngB64, testDataOnly: true }, randomUUID(), 'u-pan');
    await svc.command(owner, tenant, created.id, 'upload', { version: 2, slot: 'ADDRESS:business', type: 'UTILITY_BILL', filename: 'addr-biz.png', mime: 'image/png', content: uniquePngB64(0x21), issued: '2026-12-01', testDataOnly: true }, randomUUID(), 'u-addr-biz');
    await svc.command(owner, tenant, created.id, 'upload', { version: 3, slot: 'BANK:business', type: 'BANK_STATEMENT', filename: 'bank.png', mime: 'image/png', content: uniquePngB64(0x22), testDataOnly: true }, randomUUID(), 'u-bank');
    await svc.command(owner, tenant, created.id, 'upload', { version: 4, slot: `IDENTITY:${repId}`, type: 'PASSPORT', filename: 'passport.png', mime: 'image/png', content: uniquePngB64(0x23), expiry: '2032-01-01', testDataOnly: true }, randomUUID(), 'u-id');
    await svc.command(owner, tenant, created.id, 'upload', { version: 5, slot: `PAN:${repId}`, type: 'PAN_CARD', filename: 'pan-rep.png', mime: 'image/png', content: uniquePngB64(0x24), testDataOnly: true }, randomUUID(), 'u-pan-rep');
    await svc.command(owner, tenant, created.id, 'upload', { version: 6, slot: `ADDRESS:${repId}`, type: 'UTILITY_BILL', filename: 'bill.png', mime: 'image/png', content: uniquePngB64(0x25), issued: '2026-12-01', testDataOnly: true }, randomUUID(), 'u-addr-rep');

    const submitted = await svc.command(owner, tenant, created.id, 'submit', { version: 7, terms: TERMS, authority: true, accuracy: true, externalConsent: true, testDataOnly: true }, randomUUID(), 'submit-guard');
    expect(submitted.state).toBe('VERIFICATION_PENDING');

    // Simulate all provider checks passing despite the suspicious AI metadata on pan-ai.png
    const rawApp = (await repo.get(tenant, created.id))!;
    rawApp.checks = rawApp.checks.map(c => ({ ...c, state: 'PASSED', source: 'PROVIDER_SANDBOX', reference: `ref-${c.id}` }));
    apps.set(`${tenant}:${created.id}`, rawApp);

    expect(approvalIssues((await repo.get(tenant, created.id))!)).toBe(true);

    await svc.command(riskReviewer, tenant, created.id, 'review', { version: 8, decision: 'claim', reason: 'Claiming application for fraud check review.' }, randomUUID(), 'claim-1');
    await expect(svc.command(riskReviewer, tenant, created.id, 'review', { version: 9, decision: 'recommend', reason: 'Attempting recommendation despite suspicious document.' }, randomUUID(), 'rec-fail')).rejects.toThrow(/Suspicious or flagged document evidence/i);

    // Even UNCERTAIN status (advisory AI score without corroboration) must block automatic/reviewer approval.
    const withUncertain = structuredClone((await repo.get(tenant, created.id))!);
    withUncertain.documents[0]!.fraudSignals = { status: 'UNCERTAIN', signals: ['advisory_ai_score_present'], aiScoreAdvisoryOnly: true };
    withUncertain.binding = hash([withUncertain.profile, withUncertain.documents.filter(d => d.active).map(d => [d.id, d.hash]), withUncertain.consent]);
    withUncertain.checks = withUncertain.checks.map(c => ({ ...c, binding: withUncertain.binding! }));
    withUncertain.reviewAssignment!.binding = withUncertain.binding!;
    apps.set(`${tenant}:${created.id}`, withUncertain);
    expect(approvalIssues(withUncertain)).toBe(true);

    // Compliance reviewer requests replacement of the flagged PAN card; merchant replaces with clean document; independent two-reviewer approval succeeds with payments disabled.
    await svc.command(riskReviewer, tenant, created.id, 'review', { version: 9, decision: 'request_information', documents: [rawApp.documents[0]!.id], reason: 'Upload unaltered PAN card free of AI editor markers.' }, randomUUID(), 'req-info');
    await svc.command(owner, tenant, created.id, 'upload', { version: 10, slot: 'PAN:business', type: 'PAN_CARD', filename: 'pan-clean.png', mime: 'image/png', content: uniquePngB64(0x26), testDataOnly: true }, randomUUID(), 'u-pan-clean');
    await svc.command(owner, tenant, created.id, 'submit', { version: 11, terms: TERMS, authority: true, accuracy: true, externalConsent: true, testDataOnly: true }, randomUUID(), 'resubmit-clean');

    const readyApp = (await repo.get(tenant, created.id))!;
    readyApp.checks = readyApp.checks.map(c => ({ ...c, state: 'PASSED', source: 'PROVIDER_SANDBOX', reference: `ref2-${c.id}` }));
    apps.set(`${tenant}:${created.id}`, readyApp);

    await svc.command(riskReviewer, tenant, created.id, 'review', { version: 12, decision: 'claim', reason: 'Claiming clean resubmitted application.' }, randomUUID(), 'claim-2');
    const recommended = await svc.command(riskReviewer, tenant, created.id, 'review', { version: 13, decision: 'recommend', reason: 'All clean checks and consistent OCR verified.' }, randomUUID(), 'rec-ok');
    expect(recommended.state).toBe('UNDER_REVIEW');

    // Same reviewer cannot self-approve (two-reviewer requirement enforced).
    await expect(svc.command(riskReviewer, tenant, created.id, 'review', { version: 14, decision: 'approve', reason: 'Attempting invalid self-approval.' }, randomUUID(), 'self-approve-fail')).rejects.toThrow();

    const approved = await svc.command(compOfficer, tenant, created.id, 'review', { version: 14, decision: 'approve', reason: 'Independent second compliance approval granted.' }, randomUUID(), 'comp-approve');
    expect(approved.state).toBe('APPROVED');
    expect(activationReadiness((await repo.get(tenant, created.id))!).liveEnabled).toBe(false);
    expect(activationReadiness((await repo.get(tenant, created.id))!).eligible).toBe(false);
  });
});
