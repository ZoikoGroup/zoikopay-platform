import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { fixture } from './verificationFixture.js';
import { countries } from '../src/onboarding/countries.js';
import { profileSchema } from '../src/onboarding/policy.js';
import type { Application } from '../src/onboarding/service.js';
import { OnboardingService, activationReadiness } from '../src/onboarding/service.js';
import type { HostedSession } from '../src/onboarding/hostedProvider.js';
import { NO_FALLBACK_KINDS, PROVIDERS_3, nextProvider, providerCoverage3, routePlan, type ProviderId3 } from '../src/onboarding/verificationCoverage3.js';
import type { CheckKind } from '../src/onboarding/verificationCoverage.js';
import { TruliooAdapter, TruliooRuntime, mapTruliooBusiness, truliooConfiguration, truliooInputs, type TruliooGateway } from '../src/onboarding/trulioo.js';
import { VeriffRuntime, authenticateVeriffCallback, mapVeriffDecision, parseDecision, veriffConfiguration, veriffSignature, type VeriffDecision, type VeriffGateway } from '../src/onboarding/veriff.js';
import { identityProviderFor, VerificationOrchestrator } from '../src/onboarding/verificationOrchestrator.js';
import { applicationLifecycle, statusOf, verificationMetrics, VERIFICATION_STATUSES } from '../src/onboarding/verificationStatus.js';
import { automatedApprovalEligible, automatedApprovalPolicyFor, DEFAULT_GOVERNANCE } from '../src/onboarding/verificationGate.js';

/** Contract doubles only. Nothing here is genuine verification evidence; the application never simulates success. */
const only = (...ids: ProviderId3[]) => (p: ProviderId3) => ids.includes(p);
const today = new Date().toISOString().slice(0, 10);
const nextYear = String(Number(today.slice(0, 4)) + 1) + today.slice(4);

describe('registry v3 coverage for every country', () => {
    it('plans all 249 countries; India never uses Trulioo or Veriff; KP and IR stay blocked', () => {
        expect(countries).toHaveLength(249);
        for (const { code } of countries) {
            const c = providerCoverage3(code);
            expect(c.registryVersion).toBe('PROVIDER_COVERAGE_3');
            expect(c.verificationAvailable).toBe(false);
            const used = c.plans.flatMap(p => p.providers.map(x => x.provider));
            if (code === 'IN') expect(used.filter(p => p === 'TRULIOO' || p === 'VERIFF')).toEqual([]);
            if (code === 'KP' || code === 'IR') expect(c.restriction?.level).toBe('BLOCK_VERIFICATION');
            if (code === 'KP' || code === 'IR') expect(used.filter(p => p === 'TRULIOO' || p === 'VERIFF')).toEqual([]);
            // Screening and EDD never have a fallback provider.
            for (const p of c.plans.filter(x => NO_FALLBACK_KINDS.includes(x.kind))) expect(p.providers.filter(x => x.role === 'FALLBACK')).toEqual([]);
        }
    });
    it('every v3 provider is unconfigured by default and excludes India where the owner decided so', () => {
        for (const p of Object.values(PROVIDERS_3)) expect(['NOT_CONFIGURED', 'DEFERRED']).toContain(p.status);
        expect(PROVIDERS_3.TRULIOO.excluded.IN).toBeTruthy();
        expect(PROVIDERS_3.VERIFF.excluded.IN).toBeTruthy();
    });
    it('puts Trulioo first for business outside India and Veriff after Sumsub for identity', () => {
        const business = routePlan('GB', 'BUSINESS')!;
        expect(business.providers.map(p => [p.provider, p.role])).toEqual([['TRULIOO', 'PRIMARY'], ['SUMSUB', 'FALLBACK']]);
        const identity = routePlan('GB', 'IDENTITY')!;
        expect(identity.providers.map(p => [p.provider, p.role])).toEqual([['SUMSUB', 'PRIMARY'], ['VERIFF', 'FALLBACK']]);
        expect(routePlan('IN', 'BUSINESS')!.providers.map(p => p.provider)).not.toContain('TRULIOO');
    });
});

describe('fallback rules', () => {
    const identity = routePlan('GB', 'IDENTITY')!;
    const all = only('SUMSUB', 'VERIFF');
    it('starts with the primary provider', () => {
        expect(nextProvider(identity, [], all)).toEqual({ allowed: true, provider: 'SUMSUB' });
    });
    it('falls back only after a technical or coverage outcome', () => {
        expect(nextProvider(identity, [{ provider: 'SUMSUB', outcome: 'UNAVAILABLE', reason: 'provider_timeout' }], all)).toEqual({ allowed: true, provider: 'VERIFF' });
        expect(nextProvider(identity, [{ provider: 'SUMSUB', outcome: 'UNKNOWN' }, { provider: 'SUMSUB', outcome: 'UNKNOWN' }], all)).toEqual({ allowed: true, provider: 'VERIFF' });
        expect(nextProvider(identity, [{ provider: 'SUMSUB', outcome: 'UNKNOWN' }], all)).toEqual({ allowed: true, provider: 'SUMSUB' });
    });
    it('never bypasses a mismatch, rejection or fraud finding by switching provider', () => {
        for (const reason of ['identity_document_number_mismatch', 'document_tampering_suspected', 'face_mismatch'])
            expect(nextProvider(identity, [{ provider: 'SUMSUB', outcome: 'FAILED', reason }], all)).toEqual({ allowed: false, reason: 'decision_recorded' });
        expect(nextProvider(identity, [{ provider: 'SUMSUB', outcome: 'PASSED' }], all)).toEqual({ allowed: false, reason: 'decision_recorded' });
    });
    it('never races a provider that is still processing', () => {
        expect(nextProvider(identity, [{ provider: 'SUMSUB', outcome: 'PENDING' }], all)).toEqual({ allowed: false, reason: 'provider_still_processing' });
    });
    it('never falls back for a merchant-side reason', () => {
        expect(nextProvider(identity, [{ provider: 'SUMSUB', outcome: 'UNAVAILABLE', reason: 'verification_input_missing' }], all)).toEqual({ allowed: false, reason: 'fallback_reason_not_technical' });
    });
    it('never switches provider for sanctions screening', () => {
        const sanctions = { ...routePlan('GB', 'SANCTIONS')!, providers: [{ provider: 'SUMSUB' as const, role: 'PRIMARY' as const, basis: 'AUTOMATED' as const, note: '' }, { provider: 'VERIFF' as const, role: 'FALLBACK' as const, basis: 'ENTITLEMENT_REQUIRED' as const, note: '' }] };
        expect(nextProvider(sanctions, [{ provider: 'SUMSUB', outcome: 'UNAVAILABLE', reason: 'provider_timeout' }], all)).toEqual({ allowed: false, reason: 'fallback_not_permitted_for_check' });
    });
    it('reports NOT_CONFIGURED rather than guessing when nothing is configured', () => {
        expect(nextProvider(identity, [], only())).toEqual({ allowed: false, reason: 'not_configured' });
        expect(nextProvider(identity, [{ provider: 'SUMSUB', outcome: 'UNAVAILABLE', reason: 'provider_timeout' }], only('SUMSUB'))).toEqual({ allowed: false, reason: 'all_providers_exhausted' });
    });
});

// ---------- Trulioo ----------
const truliooConfig = (id: string, countries = ['GB']) => truliooConfiguration.parse({ environment: 'sandbox', sandboxConfirmation: { confirmedBy: 'fictional operator', confirmedAt: '2026-12-16' }, region: 'eu', clientIdFile: '/fictional/id', clientSecretFile: '/fictional/secret', packageId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', verificationType: 'Demo', countries, tenants: ['fictional'], approvedFictionalApplications: [id], policyApprovalReference: 'FICTIONAL-POLICY-0001' });
const record = (fields: { name?: string; reg?: string; appended?: Record<string, string>; status?: string }) => ({
    TransactionID: 'tx-1', Record: { TransactionRecordID: 'rec-1', RecordStatus: fields.status ?? 'match', DatasourceResults: [{ DatasourceFields: [{ FieldName: 'BusinessName', Status: fields.name ?? 'match' }, { FieldName: 'BusinessRegistrationNumber', Status: fields.reg ?? 'match' }], AppendedFields: Object.entries({ BusinessName: 'Fictional Shoes', BusinessRegistrationNumber: 'FICTIONAL-REG', BusinessStatus: 'Active', ...fields.appended }).map(([FieldName, Data]) => ({ FieldName, Data })) }] },
});
const input = { country: 'GB', name: 'Fictional Shoes', registration: 'FICTIONAL-REG' };

describe('Trulioo business verification mapping', () => {
    it('passes only when name and registration number match and the company is active', () => {
        expect(mapTruliooBusiness(record({ appended: { BusinessStatus: 'Active', BusinessRegistrationNumber: 'FICTIONAL-REG' } }), input)).toMatchObject({ outcome: 'PASSED', reason: 'business_registry_matched' });
    });
    it('fails a one-character registration number difference even if the provider says match', () => {
        expect(mapTruliooBusiness(record({ appended: { BusinessRegistrationNumber: 'FICTIONAL-REH' } }), input)).toMatchObject({ outcome: 'FAILED', reason: 'business_registration_number_mismatch' });
        expect(mapTruliooBusiness(record({ appended: { BusinessName: 'Fictional Shoe' } }), input)).toMatchObject({ outcome: 'FAILED', reason: 'business_name_mismatch' });
        expect(mapTruliooBusiness(record({ reg: 'nomatch' }), input)).toMatchObject({ outcome: 'FAILED', reason: 'business_registration_number_mismatch' });
    });
    it('treats missing or censored data as inconclusive, never as a pass', () => {
        expect(mapTruliooBusiness(record({ name: 'missing' }), input)).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'inconclusive_no_record_source' });
        expect(mapTruliooBusiness(record({ status: 'nomatch', name: 'censored' }), input)).toMatchObject({ outcome: 'UNAVAILABLE' });
    });
    it('sends dissolved or inactive companies to review', () => {
        expect(mapTruliooBusiness(record({ appended: { BusinessStatus: 'Dissolved' } }), input)).toMatchObject({ outcome: 'PENDING', reason: 'business_status_requires_review' });
    });
    it('treats documented transient error codes as retryable and a malformed reply as unknown', () => {
        expect(() => mapTruliooBusiness({ Errors: [{ Code: '1002' }] }, input)).toThrow('transient');
        expect(mapTruliooBusiness({}, input)).toMatchObject({ outcome: 'UNKNOWN', reason: 'provider_response_invalid' });
    });
    it('refuses India and unknown configuration fields', () => {
        expect(truliooConfiguration.safeParse({ ...truliooConfig(randomUUID()), countries: ['IN'] }).success).toBe(false);
        expect(truliooConfiguration.safeParse({ ...truliooConfig(randomUUID()), apiKey: 'x' }).success).toBe(false);
    });
});

describe('Trulioo adapter and runtime', () => {
    const consented = { testDataOnly: true as const, consent: { version: 1, expiresAt: new Date(Date.now() + 86400000).toISOString() } };
    const gateway = (id: string, reply: unknown, sent: unknown[] = []): TruliooGateway => ({ config: truliooConfig(id, ['GB', 'US']), request: async (_m, _p, body) => { sent.push(body); return reply; } });
    it('sends only the business name, registration number and internal reference', async () => {
        const sent: Record<string, unknown>[] = [];
        const adapter = new TruliooAdapter(gateway(randomUUID(), record({}), sent));
        await adapter.verify({ ...consented, input, reference: 'ref-1', binding: 'bound', check: 'BUSINESS', subject: 'business' });
        expect(sent[0]).toMatchObject({ CountryCode: 'GB', CustomerReferenceID: 'ref-1', BusinessDataFields: { BusinessName: 'Fictional Shoes', BusinessRegistrationNumber: 'FICTIONAL-REG' } });
        expect(Object.keys((sent[0] as { BusinessDataFields: object }).BusinessDataFields)).toEqual(['BusinessName', 'BusinessRegistrationNumber']);
    });
    it('does not call the provider where the jurisdiction format is unconfirmed or the country is not entitled', async () => {
        const sent: unknown[] = [];
        const adapter = new TruliooAdapter(gateway(randomUUID(), record({}), sent));
        const base = { ...consented, reference: 'r', binding: 'bound', check: 'BUSINESS', subject: 'business' };
        expect(await adapter.verify({ ...base, input: { ...input, country: 'US' } })).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'registration_type_not_supported' });
        expect(await adapter.verify({ ...base, input: { ...input, country: 'FR' } })).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'country_not_entitled' });
        expect(sent).toEqual([]);
    });
    it('builds no input for India or for checks other than the business record', () => {
        const s = fixture('IN'); expect(truliooInputs(s.get(), s.get().checks[0]!)).toBeUndefined();
        const g = fixture('GB'); expect(truliooInputs(g.get(), g.get().checks[1]!)).toBeUndefined();
        expect(truliooInputs(g.get(), g.get().checks[0]!)).toEqual(input);
    });
    it('records an exact registry match through the worker, and never re-runs a decided check', async () => {
        const s = fixture('GB'); let calls = 0;
        const g: TruliooGateway = { config: truliooConfig(s.id), request: async () => { calls++; return record({ appended: { BusinessStatus: 'Active' } }); } };
        const runtime = new TruliooRuntime(s.repo, undefined, g, () => Date.now());
        await runtime.verifyChecks('fictional', s.id);
        expect(s.get().checks[0]).toMatchObject({ kind: 'BUSINESS', state: 'PASSED', source: 'PROVIDER_SANDBOX', reason: 'business_registry_matched' });
        await runtime.verifyChecks('fictional', s.id);
        expect(calls).toBe(1);
    });
    it('records a mismatch as FAILED and keeps the application pending for correction or review', async () => {
        const s = fixture('GB');
        const g: TruliooGateway = { config: truliooConfig(s.id), request: async () => record({ appended: { BusinessRegistrationNumber: 'FICTIONAL-REG1' } }) };
        await new TruliooRuntime(s.repo, undefined, g, () => Date.now()).verifyChecks('fictional', s.id);
        expect(s.get().checks[0]).toMatchObject({ state: 'FAILED', reason: 'business_registration_number_mismatch' });
        expect(s.get().state).toBe('VERIFICATION_PENDING');
    });
    it('does not run when the orchestrator does not select Trulioo', async () => {
        const s = fixture('GB'); let calls = 0;
        const g: TruliooGateway = { config: truliooConfig(s.id), request: async () => { calls++; return record({}); } };
        await new TruliooRuntime(s.repo, undefined, g, () => Date.now(), undefined, only('SUMSUB')).verifyChecks('fictional', s.id);
        expect(calls).toBe(0);
        expect(s.get().checks[0]!.state).toBe('UNAVAILABLE');
    });
    it('is NOT_CONFIGURED without a private configuration file', async () => {
        expect(await new TruliooRuntime(fixture().repo).availability()).toMatchObject({ configured: false, provider: 'TRULIOO' });
    });
});

// ---------- Veriff ----------
const personId = randomUUID();
const person = profileSchema.parse({ ...fixture().get().profile, people: [{ id: personId, name: 'Fictional Director', dob: '1980-01-01', identityType: 'PASSPORT', identityReference: 'P1234567', ownership: 40, roles: ['DIRECTOR'], address: {} }] }).people[0]!;
const approved = (over: Partial<VeriffDecision> = {}): VeriffDecision => ({ status: 'approved', id: randomUUID(), person: { firstName: 'Fictional', lastName: 'Director', dateOfBirth: '1980-01-01' }, document: { number: 'P1234567', type: 'PASSPORT', country: 'GB', validUntil: nextYear }, ...over });

describe('Veriff decision mapping (strict)', () => {
    it('passes approved only when name, date of birth, document type and number match exactly and the document is valid', () => {
        expect(mapVeriffDecision(approved(), person, today)).toMatchObject({ identity: 'PASSED', authenticity: 'PASSED', session: 'COMPLETED' });
    });
    it('fails any one-character difference without correcting it', () => {
        expect(mapVeriffDecision(approved({ document: { number: 'P1234568', type: 'PASSPORT', validUntil: nextYear } }), person, today)).toMatchObject({ identity: 'FAILED', reason: 'identity_document_number_mismatch' });
        expect(mapVeriffDecision(approved({ document: { number: 'P123456', type: 'PASSPORT', validUntil: nextYear } }), person, today)).toMatchObject({ identity: 'FAILED' });
        expect(mapVeriffDecision(approved({ person: { fullName: 'Fictional Directr', dateOfBirth: '1980-01-01' } }), person, today)).toMatchObject({ identity: 'FAILED', reason: 'identity_name_mismatch' });
        expect(mapVeriffDecision(approved({ person: { fullName: 'Fictional Director', dateOfBirth: '1980-01-02' } }), person, today)).toMatchObject({ identity: 'FAILED', reason: 'identity_date_of_birth_mismatch' });
        expect(mapVeriffDecision(approved({ document: { number: 'P1234567', type: 'ID_CARD', validUntil: nextYear } }), person, today)).toMatchObject({ identity: 'FAILED', reason: 'identity_document_type_mismatch' });
    });
    it('fails an expired or undated document', () => {
        expect(mapVeriffDecision(approved({ document: { number: 'P1234567', type: 'PASSPORT', validUntil: '2020-01-01' } }), person, today)).toMatchObject({ identity: 'FAILED', authenticity: 'FAILED', reason: 'document_expired' });
        expect(mapVeriffDecision(approved({ document: { number: 'P1234567', type: 'PASSPORT' } }), person, today)).toMatchObject({ identity: 'FAILED', reason: 'document_expired' });
    });
    it('maps declines to tampering, face mismatch and liveness without passing', () => {
        expect(mapVeriffDecision({ status: 'declined', reasonCode: 505 }, person, today)).toMatchObject({ identity: 'FAILED', reason: 'document_tampering_suspected' });
        expect(mapVeriffDecision({ status: 'declined', reasonCode: 509 }, person, today)).toMatchObject({ reason: 'face_mismatch' });
        expect(mapVeriffDecision({ status: 'declined', reasonCode: 515 }, person, today)).toMatchObject({ reason: 'liveness_failed' });
        expect(mapVeriffDecision({ status: 'resubmission_requested' }, person, today)).toMatchObject({ identity: 'FAILED', reason: 'resubmission_requested' });
        expect(mapVeriffDecision({ status: 'review' }, person, today)).toMatchObject({ identity: 'PENDING' });
        expect(mapVeriffDecision({ status: 'expired' }, person, today)).toMatchObject({ identity: 'UNAVAILABLE', reason: 'session_expired' });
    });
    it('never treats an unknown status as a decision', () => {
        expect(parseDecision({ status: 'success', verification: { id: randomUUID(), status: 'mystery' } }).status).toBe('review');
        expect(() => parseDecision({ verification: 'x' })).toThrow();
    });
    it('refuses India and non-HTTPS callbacks in configuration', () => {
        const base = { environment: 'sandbox', testIntegrationConfirmation: { confirmedBy: 'fictional operator', confirmedAt: '2026-12-16' }, apiHost: 'api-eu.veriff.com', hostedOrigins: ['https://alchemy.veriff.com'], apiKeyFile: '/fictional/key', secretFile: '/fictional/secret', callbackUrl: 'https://example.invalid/cb', countries: ['GB'], tenants: ['fictional'], approvedFictionalApplications: [randomUUID()], policyApprovalReference: 'FICTIONAL-POLICY-0001' };
        expect(veriffConfiguration.safeParse(base).success).toBe(true);
        expect(veriffConfiguration.safeParse({ ...base, countries: ['IN'] }).success).toBe(false);
        expect(veriffConfiguration.safeParse({ ...base, callbackUrl: 'http://example.invalid/cb' }).success).toBe(false);
        expect(veriffConfiguration.safeParse({ ...base, apiHost: 'evil.example' }).success).toBe(false);
    });
});

describe('Veriff webhook authentication', () => {
    const secret = 'fictional-shared-secret';
    const body = (vendorData = 'fictional:' + randomUUID() + ':' + randomUUID()) => Buffer.from(JSON.stringify({ status: 'success', verification: { id: randomUUID(), vendorData, status: 'approved' } }));
    it('accepts only an HMAC over the exact raw bytes', () => {
        const raw = body();
        expect(authenticateVeriffCallback(raw, { 'x-hmac-signature': veriffSignature(secret, raw) }, secret).vendorData).toMatch(/^fictional:/);
        const tampered = Buffer.from(raw.toString().replace('approved', 'declined'));
        expect(() => authenticateVeriffCallback(tampered, { 'x-hmac-signature': veriffSignature(secret, raw) }, secret)).toThrow('Invalid provider callback');
        expect(() => authenticateVeriffCallback(raw, { 'x-hmac-signature': veriffSignature('other', raw) }, secret)).toThrow('Invalid provider callback');
        expect(() => authenticateVeriffCallback(raw, {}, secret)).toThrow('Invalid provider callback');
    });
});

function veriffSetup(configured: (p: ProviderId3) => boolean, sessions: Partial<HostedSession>[] = []) {
    const s = fixture('GB'); let now = Date.now();
    const app = structuredClone(s.get());
    app.profile = profileSchema.parse({ ...app.profile, people: [{ ...person }] });
    const check = (kind: string): Application['checks'][number] => ({ id: randomUUID(), kind, slot: 'IDENTITY:' + personId, state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding: 'bound', attempts: 0, reason: 'unavailable' });
    app.checks = [...app.checks, check('IDENTITY'), check('DOCUMENT_AUTHENTICITY')];
    app.hostedSessions = sessions.map(x => ({ id: randomUUID(), provider: 'SUMSUB', subject: personId, externalUserId: 'x', binding: 'bound', level: 'identity', state: 'EXHAUSTED', createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), attempts: 20, events: [], ...x }) as HostedSession);
    s.set(app);
    const secret = 'fictional-shared-secret'; let creates = 0; let decision: VeriffDecision = approved();
    const gateway: VeriffGateway = {
        config: veriffConfiguration.parse({ environment: 'sandbox', testIntegrationConfirmation: { confirmedBy: 'fictional operator', confirmedAt: '2026-12-16' }, apiHost: 'api-eu.veriff.com', hostedOrigins: ['https://alchemy.veriff.com'], apiKeyFile: '/fictional/key', secretFile: '/fictional/secret', callbackUrl: 'https://example.invalid/cb', countries: ['GB'], tenants: ['fictional'], approvedFictionalApplications: [s.id], policyApprovalReference: 'FICTIONAL-POLICY-0001' }),
        secret,
        create: async () => { creates++; return { id: randomUUID(), url: 'https://alchemy.veriff.com/v/fictional' }; },
        decision: async () => decision,
    };
    const runtime = new VeriffRuntime(s.repo, undefined, gateway, () => now, undefined, async () => configured);
    const body = () => ({ version: s.get().version, subject: personId, testDataOnly: true, hostedConsent: true, biometricConsent: true });
    return { s, runtime, secret, body, creates: () => creates, setDecision: (d: VeriffDecision) => { decision = d; }, advance: () => { now += 120000; } };
}

describe('Veriff runtime: controlled fallback', () => {
    it('refuses to start while Sumsub is configured and has not been tried', async () => {
        const v = veriffSetup(only('SUMSUB', 'VERIFF'));
        await expect(v.runtime.start('fictional', v.s.id, 'owner', v.body(), randomUUID())).rejects.toThrow('primary_provider_selected');
        expect(v.creates()).toBe(0);
    });
    it('refuses to start after Sumsub recorded a decision (no bypass of a rejection)', async () => {
        const v = veriffSetup(only('SUMSUB', 'VERIFF'), [{ state: 'FAILED', reason: 'identity_document_number_mismatch' }]);
        await expect(v.runtime.start('fictional', v.s.id, 'owner', v.body(), randomUUID())).rejects.toThrow('decision_recorded');
        expect(v.creates()).toBe(0);
    });
    it('starts after a Sumsub timeout, then applies an exact-match approval to identity and authenticity', async () => {
        const v = veriffSetup(only('SUMSUB', 'VERIFF'), [{ state: 'EXHAUSTED', reason: 'provider_timeout' }]);
        const started = await v.runtime.start('fictional', v.s.id, 'owner', v.body(), randomUUID());
        expect(started).toMatchObject({ state: 'CAPTURE_REQUIRED', url: 'https://alchemy.veriff.com/v/fictional' });
        const session = v.s.get().hostedSessions!.find(x => x.provider === 'VERIFF')!;
        expect(session.externalUserId).toBe('fictional:' + v.s.id + ':' + session.id);
        expect(JSON.stringify(session)).not.toMatch(/Fictional Director|P1234567|1980-01-01/);
        v.advance(); await v.runtime.refresh('fictional', v.s.id, session.id);
        const checks = v.s.get().checks.filter(c => c.slot === 'IDENTITY:' + personId);
        expect(checks.map(c => [c.kind, c.state, c.reason])).toEqual([['IDENTITY', 'PASSED', 'veriff_approved_fields_matched'], ['DOCUMENT_AUTHENTICITY', 'PASSED', 'veriff_approved_fields_matched']]);
    });
    it('records a one-character document mismatch as FAILED', async () => {
        const v = veriffSetup(only('VERIFF'));
        await v.runtime.start('fictional', v.s.id, 'owner', v.body(), randomUUID());
        v.setDecision(approved({ document: { number: 'P1234561', type: 'PASSPORT', validUntil: nextYear } }));
        const session = v.s.get().hostedSessions!.find(x => x.provider === 'VERIFF')!;
        v.advance(); await v.runtime.refresh('fictional', v.s.id, session.id);
        expect(v.s.get().checks.find(c => c.kind === 'IDENTITY')).toMatchObject({ state: 'FAILED', reason: 'identity_document_number_mismatch' });
    });
    it('requires separate biometric consent', async () => {
        const v = veriffSetup(only('VERIFF'));
        await expect(v.runtime.start('fictional', v.s.id, 'owner', { ...v.body(), biometricConsent: false }, randomUUID())).rejects.toThrow('biometric');
    });
    it('rejects forged callbacks and records a duplicate signed callback once', async () => {
        const v = veriffSetup(only('VERIFF'));
        await v.runtime.start('fictional', v.s.id, 'owner', v.body(), randomUUID());
        const session = v.s.get().hostedSessions!.find(x => x.provider === 'VERIFF')!;
        const raw = Buffer.from(JSON.stringify({ status: 'success', verification: { id: session.applicantId, vendorData: session.externalUserId, status: 'approved' } }));
        await expect(v.runtime.callback(raw, { 'x-hmac-signature': veriffSignature('forged', raw) })).rejects.toThrow('Invalid provider callback');
        await v.runtime.callback(raw, { 'x-hmac-signature': veriffSignature(v.secret, raw) });
        await v.runtime.callback(raw, { 'x-hmac-signature': veriffSignature(v.secret, raw) });
        const after = v.s.get().hostedSessions!.find(x => x.id === session.id)!;
        expect(after.events).toHaveLength(1);
        // A callback never sets an outcome.
        expect(v.s.get().checks.find(c => c.kind === 'IDENTITY')!.state).toBe('UNAVAILABLE');
    });
    it('is NOT_CONFIGURED without a private configuration file', async () => {
        expect(await new VeriffRuntime(fixture().repo).availability()).toMatchObject({ configured: false, provider: 'VERIFF' });
    });
});

describe('orchestrator', () => {
    it('reports only what each runtime says about its own configuration', async () => {
        const o = new VerificationOrchestrator({ SUMSUB: { availability: async () => ({ configured: true }) }, VERIFF: { availability: async () => { throw Error('down'); } }, TRULIOO: undefined });
        expect(await o.status()).toEqual([{ provider: 'SUMSUB', configured: true }, { provider: 'VERIFF', configured: false }, { provider: 'TRULIOO', configured: false }]);
    });
    it('lets an expired capture restart with the same provider, never another', () => {
        const v = veriffSetup(only('SUMSUB', 'VERIFF'), [{ state: 'CAPTURE_REQUIRED', expiresAt: new Date(Date.now() - 1000).toISOString(), reason: 'complete_provider_hosted_capture' }]);
        expect(identityProviderFor(v.s.get(), personId, only('SUMSUB', 'VERIFF'))).toEqual({ allowed: true, provider: 'SUMSUB' });
    });
});

// ---------- statuses, decisions and metrics ----------
describe('verification status, decisions and metrics', () => {
    const base = fixture('GB').get();
    const check = (over: Partial<Application['checks'][number]>): Application['checks'][number] => ({ id: randomUUID(), kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding: 'bound', attempts: 0, reason: 'unavailable', ...over });
    it('derives clear application-level lifecycle states without authorizing approval or payments', () => {
        const draft = { ...structuredClone(base), state: 'DRAFT' as const };
        expect(applicationLifecycle(draft, only(), 0).phase).toBe('DRAFT');

        const unavailable = { ...structuredClone(base), state: 'VERIFICATION_PENDING' as const, consent: { actor: 'owner', version: 1, terms: 'sandbox', at: '2026-12-17T00:00:00Z', external: true, expiresAt: '2027-12-17T00:00:00Z' }, checks: [check({ state: 'UNAVAILABLE', reason: 'Authorised provider access is not configured.' })] };
        expect(applicationLifecycle(unavailable, only(), Date.parse('2026-12-17T00:00:00Z')).phase).toBe('PROVIDER_UNAVAILABLE');

        const exhausted = { ...unavailable, checks: [check({ state: 'UNKNOWN', recovery: { attempts: [], exhausted: true }, reason: 'retry_exhausted' })] };
        expect(applicationLifecycle(exhausted, only(), Date.parse('2026-12-17T00:00:00Z')).phase).toBe('ESCALATED');

        const failed = { ...unavailable, checks: [check({ state: 'FAILED', reason: 'business_name_mismatch' })] };
        expect(applicationLifecycle(failed, only(), Date.parse('2026-12-17T00:00:00Z')).phase).toBe('RESTRICTED');

        const expired = { ...unavailable, consent: { ...unavailable.consent, expiresAt: '2026-12-16T00:00:00Z' } };
        expect(applicationLifecycle(expired, only(), Date.parse('2026-12-17T00:00:00Z')).phase).toBe('EXPIRED');

        const waiting = { ...unavailable, state: 'UNDER_REVIEW' as const, checks: [check({ state: 'PASSED', source: 'PROVIDER_SANDBOX', reference: 'r' })] };
        expect(applicationLifecycle(waiting, only('TRULIOO'), Date.parse('2026-12-17T00:00:00Z')).phase).toBe('WAITING_INDEPENDENT_REVIEW');
    });
    it('covers resubmission, manual review, approval, rejection, suspension and restricted states', () => {
        const now = Date.parse('2026-12-17T00:00:00Z');
        const consent = { actor: 'owner', version: 1, terms: 'sandbox', at: '2026-12-17T00:00:00Z', external: true, expiresAt: '2027-12-17T00:00:00Z' };
        const active = { ...structuredClone(base), state: 'VERIFICATION_PENDING' as const, consent };
        expect(applicationLifecycle({ ...active, state: 'INFORMATION_REQUIRED' as const, information: 'Provide clearer evidence' }, only(), now).phase).toBe('NEEDS_RESUBMISSION');
        expect(applicationLifecycle({ ...active, checks: [check({ state: 'FAILED', reason: 'capture_expired', recovery: { attempts: [], nextAttemptAt: '2026-12-18T00:00:00Z' } })] }, only(), now).phase).toBe('NEEDS_RESUBMISSION');
        expect(applicationLifecycle({ ...active, checks: [check({ state: 'PENDING', source: 'MANUAL_REVIEW', reason: 'manual_review_awaiting_independent_confirmation' })] }, only(), now).phase).toBe('MANUAL_REVIEW_REQUIRED');
        expect(applicationLifecycle({ ...active, state: 'APPROVED' as const, checks: [check({ state: 'PASSED', source: 'PROVIDER_SANDBOX', reference: 'r' })] }, only('TRULIOO'), now).phase).toBe('APPROVED');
        expect(applicationLifecycle({ ...active, state: 'REJECTED' as const }, only(), now).phase).toBe('REJECTED');
        expect(applicationLifecycle({ ...active, state: 'SUSPENDED' as const }, only(), now).phase).toBe('SUSPENDED');
        expect(applicationLifecycle({ ...active, consent: { ...consent, external: false } }, only(), now).phase).toBe('RESTRICTED');
    });
    it('keeps automated approval disabled until an explicit country/entity policy exists', () => {
        expect(automatedApprovalPolicyFor('GB', 'COMPANY', DEFAULT_GOVERNANCE)).toEqual({ reason: 'automated_approval_policy_not_authorized' });
        const approved = {
            ...DEFAULT_GOVERNANCE,
            automatedApprovalPolicies: [{
                id: 'GB_COMPANY_AUTO',
                status: 'APPROVED' as const,
                countries: ['GB'],
                entityTypes: ['COMPANY'],
                mandatoryKinds: ['IDENTITY', 'DOCUMENT_AUTHENTICITY', 'BUSINESS', 'SANCTIONS'] as CheckKind[],
                approvalReference: 'FICTIONAL-COMPLIANCE-AUTO-001',
                approvedBy: 'Fictional Compliance',
                approvedAt: '2026-12-17',
            }],
        };
        expect(automatedApprovalPolicyFor('GB', 'COMPANY', approved)).toHaveProperty('policy');
        expect(automatedApprovalPolicyFor('KP', 'COMPANY', approved)).toEqual({ reason: 'jurisdiction_blocked' });
        expect(automatedApprovalPolicyFor('GB', 'LLP', approved)).toEqual({ reason: 'automated_approval_policy_not_authorized' });
    });
    it('allows future automated approval only for a fully authoritative, bounded policy match', () => {
        const governance = {
            ...DEFAULT_GOVERNANCE,
            automatedApprovalPolicies: [{
                id: 'GB_COMPANY_AUTO',
                status: 'APPROVED' as const,
                countries: ['GB'],
                entityTypes: ['COMPANY'],
                mandatoryKinds: ['IDENTITY', 'BUSINESS', 'SANCTIONS'] as CheckKind[],
                approvalReference: 'FICTIONAL-COMPLIANCE-AUTO-001',
                approvedBy: 'Fictional Compliance',
                approvedAt: '2026-12-17',
            }],
        };
        const app = {
            ...structuredClone(base),
            state: 'VERIFICATION_PENDING' as const,
            binding: 'bound',
            consent: { actor: 'owner', version: 1, terms: 'sandbox', at: '2026-12-17T00:00:00Z', external: true, expiresAt: '2027-12-17T00:00:00Z' },
            checks: [
                check({ kind: 'IDENTITY', state: 'PASSED', source: 'PROVIDER_SANDBOX', binding: 'bound', reference: 'i' }),
                check({ kind: 'BUSINESS', state: 'PASSED', source: 'PROVIDER_SANDBOX', binding: 'bound', reference: 'b' }),
                check({ kind: 'SANCTIONS', state: 'PASSED', source: 'PROVIDER_SANDBOX', binding: 'bound', reference: 's' }),
            ],
            documents: [],
        };
        expect(automatedApprovalEligible(app, governance)).toHaveProperty('eligible', true);
        expect(automatedApprovalEligible({ ...app, checks: app.checks.map((c, i) => i === 0 ? { ...c, source: 'MANUAL_REVIEW' as const } : c) }, governance)).toEqual({ eligible: false, reason: 'mandatory_check_not_authoritative_provider_evidence' });
        expect(automatedApprovalEligible({ ...app, checks: [...app.checks, check({ kind: 'BANK', state: 'PENDING', binding: 'bound' })] }, governance)).toEqual({ eligible: false, reason: 'unresolved_verification_check' });
    });
    it('maps every stored outcome to the documented status vocabulary', () => {
        const none = only(), all = only('TRULIOO', 'SUMSUB');
        expect(statusOf(base, check({ state: 'PASSED', source: 'PROVIDER_SANDBOX', reference: 'r' }), true, all)).toBe('VERIFIED');
        expect(statusOf(base, check({ state: 'PASSED', source: 'PROVIDER_SANDBOX' }), false, all)).toBe('PENDING');
        expect(statusOf(base, check({ state: 'FAILED', reason: 'business_registration_number_mismatch' }), false, all)).toBe('MISMATCH');
        expect(statusOf(base, check({ state: 'FAILED', reason: 'document_tampering_suspected' }), false, all)).toBe('FAILED');
        expect(statusOf(base, check({ state: 'FAILED', reason: 'document_expired' }), false, all)).toBe('NEEDS_RESUBMISSION');
        expect(statusOf(base, check({ state: 'PENDING', reason: 'business_status_requires_review' }), false, all)).toBe('MANUAL_REVIEW');
        expect(statusOf(base, check({ state: 'PENDING', reason: 'provider_processing' }), false, all)).toBe('PENDING');
        expect(statusOf(base, check({}), false, none)).toBe('NOT_CONFIGURED');
        expect(statusOf(base, check({ reason: 'country_not_entitled' }), false, all)).toBe('NOT_SUPPORTED');
        expect(statusOf(base, check({ reason: 'provider_timeout' }), false, all)).toBe('PROVIDER_UNAVAILABLE');
        expect(VERIFICATION_STATUSES).toHaveLength(9);
    });
    it('keeps document verified, merchant approved and payments enabled separate; payments are never enabled', () => {
        const service = new OnboardingService(fixture().repo, async () => ({ methods: [], confirmed: false, accountUrl: '' }));
        const app = structuredClone(base); app.checks = [check({ state: 'PASSED', source: 'PROVIDER_SANDBOX', reference: 'r' })];
        const summary = service.verificationSummary(app, only('TRULIOO'));
        expect(summary.documentsVerified).toEqual({ verified: 1, total: 1, complete: true });
        expect(summary.merchantApproved).toBe(false);
        expect(summary.paymentsEnabled).toBe(false);
        // Even a stored APPROVED state cannot enable payments in TEST.
        const approvedApp = { ...app, state: 'APPROVED' as const };
        expect(service.verificationSummary(approvedApp, only('TRULIOO')).paymentsEnabled).toBe(false);
        expect(activationReadiness(approvedApp)).toMatchObject({ liveEnabled: false, eligible: false, settlement: 'NOT_ACTIVATED' });
        expect(JSON.stringify(summary)).not.toMatch(/FICTIONAL-REG|Fictional Shoes/);
    });
    it('reports metrics from stored applications only, never the target as achieved, and no estimated false rates', () => {
        const app = structuredClone(base); app.checks = [check({ state: 'PASSED', source: 'PROVIDER_SANDBOX', reference: 'r' }), check({ kind: 'PAN', slot: 'PAN:business' })];
        const draft = { ...structuredClone(base), state: 'DRAFT' as const };
        const m = verificationMetrics([{ app, statuses: [{ check: app.checks[0]!, status: 'VERIFIED' }, { check: app.checks[1]!, status: 'NOT_CONFIGURED' }] }, { app: draft, statuses: [] }]);
        expect(m.evidence).toBe('STORED_TEST_APPLICATIONS_ONLY');
        expect(m.target.achieved).toBe(false);
        expect(m.falseApprovalRate).toBeNull(); expect(m.falseRejectionRate).toBeNull();
        expect(m.applications).toEqual({ submitted: 1, fullyAutomated: 0, endToEndAutomatedRate: 0 });
        expect(m.business).toEqual({ measured: 2, verified: 1, rate: 50 });
        expect(m.identity.rate).toBeNull();
        expect(m.byCountry.GB).toEqual({ measured: 2, verified: 1, rate: 50 });
        expect(JSON.stringify(m)).not.toMatch(/FICTIONAL-REG|Fictional Shoes/);
    });
});

describe('service routing of identity capture', () => {
    const principal = { sub: 'owner', environment: 'TEST', personas: ['MOWN'], permissions: new Set(['area.merchants']), scope: { kind: 'merchant', environments: ['TEST'], tenantIds: ['fictional'], legalEntityIds: ['fictional'] } } as unknown as Parameters<OnboardingService['hosted']>[0];
    const route = async (configured: (p: ProviderId3) => boolean, sessions: Partial<HostedSession>[] = []) => {
        const v = veriffSetup(configured, sessions); const calls: string[] = [];
        const service = new OnboardingService(v.s.repo, async () => ({ methods: [], confirmed: false, accountUrl: '' }), undefined, { start: async () => { calls.push('SUMSUB'); return {}; } } as never);
        service.useProviders({ veriff: { start: async () => { calls.push('VERIFF'); return {}; } } as never, orchestrator: { configured: async () => configured } as never });
        await service.hosted(principal, 'fictional', v.s.id, v.body(), randomUUID());
        return calls;
    };
    it('sends a person to Sumsub first and to Veriff only as the selected fallback', async () => {
        expect(await route(only('SUMSUB', 'VERIFF'))).toEqual(['SUMSUB']);
        expect(await route(only('SUMSUB', 'VERIFF'), [{ state: 'EXHAUSTED', reason: 'provider_timeout' }])).toEqual(['VERIFF']);
        // A recorded Sumsub rejection never moves to Veriff: Sumsub's own guard then refuses a restart.
        expect(await route(only('SUMSUB', 'VERIFF'), [{ state: 'FAILED', reason: 'identity_declined' }])).toEqual(['SUMSUB']);
    });
});

describe('official registry adapter architecture', () => {
    it('lists candidate registers only, none configured, and runs no adapter', async () => {
        const { OFFICIAL_REGISTRIES, REGISTRY_ADAPTERS, officialRegistryFor } = await import('../src/onboarding/officialRegistries.js');
        expect(OFFICIAL_REGISTRIES.every(r => r.status === 'NOT_CONFIGURED' && r.openQuestions.length > 0)).toBe(true);
        expect(REGISTRY_ADAPTERS.size).toBe(0);
        expect(officialRegistryFor('IN')).toBeUndefined();
        expect(officialRegistryFor('GB')?.operator).toBe('Companies House');
    });
});
