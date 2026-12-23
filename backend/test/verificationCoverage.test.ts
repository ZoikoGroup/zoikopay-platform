import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { pino } from 'pino';
import { countries } from '../src/onboarding/countries.js';
import { countryConfig } from '../src/onboarding/countryConfig.js';
import { profileSchema, requirements, supportsVerification, type Profile } from '../src/onboarding/policy.js';
import { providerDependencies } from '../src/onboarding/providers.js';
import { PROVIDERS, DEFAULT_RESTRICTIONS, checkKinds, providerCoverage, requiredChecks, type Restriction } from '../src/onboarding/verificationCoverage.js';
import { createApp } from '../src/app.js';
import { FakeIdp, FakeAccounts, testConfig, signIn } from './helpers.js';
import { TestDirectory } from './memberships.js';

function profile(country: string, entity: Profile['entity'] = 'COMPANY'): Profile {
    return profileSchema.parse({ country, entity, legalName: 'Fictional Test Business', gstApplies: true, address: { line1: 'Fictional street 1', city: 'Test city', region: 'Test region', postal: '0000' }, operatingAddress: null, phone: '', category: 'REGULATED', description: 'Fictional goods',
        people: [{ id: randomUUID(), name: 'Fictional Person', address: {}, identityType: 'PASSPORT', roles: ['REPRESENTATIVE', 'DIRECTOR'], ownership: 0 }],
        support: { address: null, showPhone: false }, bank: { holder: 'Fictional Test Business' }, capabilities: ['CROSS_BORDER'], pep: true, complexOwnership: true, extras: { fraud: 'BASELINE', tax: false, climate: false } });
}

describe('verification provider coverage registry', () => {
    it('covers all 249 selectable countries and never reports verification as available', () => {
        expect(countries).toHaveLength(249);
        for (const { code } of countries) {
            const c = providerCoverage(code);
            expect(c.verificationAvailable, code).toBe(false);
            expect(c.reasons.length, code).toBeGreaterThan(0);
            expect(c.checks.map(x => x.kind), code).toEqual(requiredChecks(code));
            for (const p of c.providers) expect(['NOT_CONFIGURED', 'DEFERRED'], code).toContain(p.status);
            for (const x of c.checks) expect(x.provider === null, code + ' ' + x.kind).toBe(['NOT_COVERED', 'REVIEWER_ONLY'].includes(x.route));
        }
        expect(() => providerCoverage('XK')).toThrow();
    });

    it('lists every check kind onboarding can require for the country', () => {
        for (const code of ['IN', 'DE', 'US', 'NG', 'AQ']) for (const entity of ['COMPANY', 'PARTNERSHIP', 'SOLE_PROPRIETOR'] as const) {
            const kinds = new Set(requirements(profile(code, entity)).flatMap(r => r.checks));
            for (const k of kinds) expect(requiredChecks(code), code + ' ' + entity + ' ' + k).toContain(k);
            for (const k of requiredChecks(code)) expect(checkKinds).toContain(k);
        }
    });

    it('keeps Sumsub away from Indian merchants and uses Cashfree only for its documented India checks', () => {
        const india = providerCoverage('IN');
        expect(india.checks.some(c => c.provider === 'SUMSUB')).toBe(false);
        expect(PROVIDERS.SUMSUB.excluded.IN).toMatch(/legal and compliance approval/);
        for (const k of ['PAN', 'GST', 'BUSINESS', 'BANK', 'IDENTITY']) expect(india.checks.find(c => c.kind === k)?.provider, k).toBe('CASHFREE_SECUREID');
        expect(india.gaps).toEqual(expect.arrayContaining(['SANCTIONS', 'DOCUMENT_AUTHENTICITY', 'ADDRESS']));
        expect(india.checks.find(c => c.kind === 'IDENTITY')?.note).toMatch(/no Aadhaar OTP or offline e-KYC/);
        for (const { code } of countries) if (code !== 'IN') expect(providerCoverage(code).checks.some(c => c.provider === 'CASHFREE_SECUREID'), code).toBe(false);
        expect(PROVIDERS.CKYCR.status).toBe('DEFERRED');
    });

    it('blocks North Korea and Iran at the verification layer while their drafts stay available', () => {
        for (const code of ['KP', 'IR']) {
            const c = providerCoverage(code);
            expect(c.restriction?.level, code).toBe('BLOCK_VERIFICATION');
            expect(c.checks.every(x => x.route === 'NOT_COVERED'), code).toBe(true);
            expect(c.reasons[0], code).toMatch(/blocked/);
            expect(countryConfig(code).collection, code).toBe(true);
            expect(supportsVerification(profile(code)), code).toBe(false);
        }
        expect(providerCoverage('MM').restriction?.level).toBe('ENHANCED_DUE_DILIGENCE');
        expect(Object.values(DEFAULT_RESTRICTIONS).every(r => r.review === 'PENDING_COMPLIANCE_REVIEW' && r.source.startsWith('https://'))).toBe(true);
    });

    it('takes jurisdiction restrictions from a replaceable table', () => {
        const reviewed: Record<string, Restriction> = { FR: { level: 'BLOCK_VERIFICATION', reason: 'Fictional reviewed restriction', source: 'https://example.test/policy', asOf: '2026-12-15', review: 'PENDING_COMPLIANCE_REVIEW' } };
        expect(providerCoverage('FR', reviewed).restriction?.level).toBe('BLOCK_VERIFICATION');
        expect(providerCoverage('KP', reviewed).restriction).toBeNull();
        expect(Object.isFrozen(DEFAULT_RESTRICTIONS)).toBe(true);
    });

    it('records published Sumsub gaps instead of assuming coverage', () => {
        expect(providerCoverage('AQ').gaps).toEqual(expect.arrayContaining(['IDENTITY', 'DOCUMENT_AUTHENTICITY', 'ADDRESS']));
        expect(providerCoverage('CC').checks.find(c => c.kind === 'IDENTITY')?.route).toBe('NOT_COVERED');
        expect(providerCoverage('BQ').checks.find(c => c.kind === 'BUSINESS')?.route).toBe('PROVIDER_MANUAL');
        expect(providerCoverage('CU').checks.find(c => c.kind === 'BUSINESS')?.route).toBe('REVIEWER_ONLY');
        expect(providerCoverage('GB').checks.find(c => c.kind === 'BUSINESS')?.route).toBe('AUTOMATED');
        expect(providerCoverage('DE').checks.find(c => c.kind === 'BANK')?.route).toBe('REVIEWER_ONLY');
    });

    it('holds credential names and official sources only, never secret values', () => {
        for (const p of Object.values(PROVIDERS)) {
            for (const s of p.sources) expect(s, p.id).toMatch(/^https:\/\//);
            for (const name of p.credentials) expect(name, p.id).not.toMatch(/sbx:|prd:|[A-Za-z0-9+/=_-]{24,}/);
            expect(p.environment).toBe('sandbox');
        }
        expect(providerDependencies.map(d => d.id)).toEqual(['SUMSUB', 'CASHFREE_SECUREID', 'CKYCR']);
        expect(providerDependencies.every(d => d.status === 'UNAVAILABLE')).toBe(true);
    });
});

describe('provider coverage route', () => {
    it('requires a signed-in TEST merchant user and validates the country', async () => {
        const { app } = createApp({ config: testConfig, log: pino({ level: 'silent' }), idp: new FakeIdp(), directory: new TestDirectory(), accounts: new FakeAccounts() });
        expect((await request(app).get('/api/v1/onboarding/providers/coverage')).status).toBe(401);
        const agent = request.agent(app); await signIn(agent, 'merchant.owner');
        const all = await agent.get('/api/v1/onboarding/providers/coverage');
        expect(all.status).toBe(200);
        expect(all.body.data.countries).toHaveLength(249);
        expect(all.body.data.providers.every((p: { status: string }) => ['NOT_CONFIGURED', 'DEFERRED'].includes(p.status))).toBe(true);
        expect(JSON.stringify(all.body)).not.toMatch(/credentials|secret key value/i);
        const one = await agent.get('/api/v1/onboarding/providers/coverage?country=IR');
        expect(one.body.data.countries[0].restriction.level).toBe('BLOCK_VERIFICATION');
        expect((await agent.get('/api/v1/onboarding/providers/coverage?country=ZZ')).status).toBe(400);
    });
});
