import { describe, it, expect } from 'vitest';
import { randomUUID, createHmac } from 'node:crypto';
import { fixture } from './verificationFixture.js';
import { profileSchema } from '../src/onboarding/policy.js';
import { screeningFrom, levelsFor } from '../src/onboarding/hostedProvider.js';
import { beneficiaryTypes } from '../src/onboarding/verificationRuntime.js';
import type { Application } from '../src/onboarding/service.js';

/** Contract doubles only. Nothing here is genuine verification evidence; the application never simulates success. */
const directorId = randomUUID();
function withDirector(s: ReturnType<typeof fixture>, identityReference = 'P1234567', identityType: 'PASSPORT' | 'AADHAAR' = 'PASSPORT') {
    const app = structuredClone(s.get());
    app.profile = profileSchema.parse({ ...app.profile, people: [{ id: directorId, name: 'Fictional Director', dob: '1980-01-01', identityType, identityReference, ownership: 40, roles: ['DIRECTOR'], address: {} }] });
    const check = (kind: string, slot: string): Application['checks'][number] => ({ id: randomUUID(), kind, slot, state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding: 'bound', attempts: 0, reason: 'unavailable' });
    app.checks = [check('BUSINESS', 'BUSINESS:business'), check('OWNERSHIP', 'BUSINESS:business'), check('IDENTITY', 'IDENTITY:' + directorId), check('SANCTIONS', 'IDENTITY:' + directorId)];
    s.set(app);
    s.gateway.config.coverage = { business: ['BUSINESS', 'OWNERSHIP'], identity: ['IDENTITY', 'SANCTIONS'] };
    s.gateway.refresh = async (externalUserId, level) => level === 'business'
        ? { applicantId: 'aaaaaaaaaaaaaaaaaaaaaaaa', reviewId: 'r1', state: 'COMPLETED', coverage: ['BUSINESS', 'OWNERSHIP'], identity: { name: 'Fictional Shoes', registration: 'FICTIONAL-REG' } }
        : { applicantId: 'bbbbbbbbbbbbbbbbbbbbbbbb', reviewId: 'r2', state: 'COMPLETED', coverage: ['IDENTITY', 'SANCTIONS'], identity: { name: 'Fictional Director', dob: '1980-01-01', documentNumber: identityReference }, labels: [] };
}
const personBody = (s: ReturnType<typeof fixture>) => ({ ...s.body(), subject: directorId });

describe('Sumsub phase 2: country eligibility', () => {
    it('refuses Indian merchants (owner decision D2)', async () => {
        const s = fixture('IN'); await expect(s.start()).rejects.toThrow('not approved for this country'); expect(s.creates()).toBe(0);
    });
    it('refuses countries outside the approved account list', async () => {
        const s = fixture('DE'); await expect(s.start()).rejects.toThrow('not approved'); expect(s.creates()).toBe(0);
    });
    it('blocks KP and IR even if a configuration lists them, preserving the application', async () => {
        for (const country of ['KP', 'IR']) {
            const s = fixture(country); s.gateway.config.countries = [country];
            await expect(s.start()).rejects.toThrow('jurisdiction_blocked'); expect(s.creates()).toBe(0); expect(s.get().state).toBe('VERIFICATION_PENDING');
        }
    });
    it('uses country-specific levels when configured', async () => {
        const s = fixture(); s.gateway.config.countryLevels = { GB: { individual: 'gb-person', business: 'gb-business' } }; s.gateway.config.coverage = { 'gb-business': ['BUSINESS'] };
        let level = ''; s.gateway.create = async (_u, l) => { level = l; return 'https://in.sumsub.com/websdk/p/fictional'; };
        await s.start(); expect(level).toBe('gb-business'); expect(s.get().hostedSessions?.[0]).toMatchObject({ level: 'gb-business', country: 'GB' });
        expect(levelsFor(s.gateway.config, 'DE')).toEqual({ individual: 'identity', business: 'business' });
    });
});

describe('Sumsub phase 2: screening and linked individuals', () => {
    it('maps rejection labels to separate sanctions, PEP and adverse-media results', () => {
        expect(screeningFrom('PENDING', [], true)).toEqual({ sanctions: 'PENDING', pep: 'PENDING', adverseMedia: 'PENDING' });
        expect(screeningFrom('COMPLETED', [], true)).toEqual({ sanctions: 'CLEAR', pep: 'CLEAR', adverseMedia: 'CLEAR' });
        expect(screeningFrom('COMPLETED', [], false)).toEqual({ sanctions: 'UNKNOWN', pep: 'UNKNOWN', adverseMedia: 'UNKNOWN' });
        expect(screeningFrom('FAILED', ['PEP'], true)).toEqual({ sanctions: 'UNKNOWN', pep: 'HIT', adverseMedia: 'UNKNOWN' });
        expect(screeningFrom('FAILED', ['SANCTIONS', 'ADVERSE_MEDIA'], true)).toEqual({ sanctions: 'HIT', pep: 'UNKNOWN', adverseMedia: 'HIT' });
    });
    it('maps roles to documented beneficiary types', () => {
        const p = (roles: string[], ownership = 0) => profileSchema.parse({ ...fixture().get().profile, people: [{ id: randomUUID(), roles, ownership, address: {} }] }).people[0]!;
        expect(beneficiaryTypes(p(['REPRESENTATIVE']))).toEqual(['representative']);
        expect(beneficiaryTypes(p(['DIRECTOR'], 10))).toEqual(['director', 'shareholder']);
        expect(beneficiaryTypes(p(['OWNER'], 30))).toEqual(['shareholder', 'ubo']);
        expect(beneficiaryTypes(p(['TRUSTEE']))).toEqual([]);
    });
    it('leaves a possible sanctions match from another screening for a person to review', async () => {
        const s = fixture(); withDirector(s);
        const app = structuredClone(s.get());
        const sanctions = app.checks.find(c => c.kind === 'SANCTIONS')!;
        Object.assign(sanctions, { state: 'PENDING', source: 'PROVIDER_SANDBOX', reference: 'zsr_fictional-run', reason: 'possible_match' });
        s.set(app);
        const person = await s.runtime.start('fictional', s.id, 'owner', personBody(s), randomUUID()); s.advance();
        await s.runtime.refresh('fictional', s.id, person.sessionId);
        expect(s.get().checks.find(c => c.kind === 'IDENTITY')?.state).toBe('PASSED');
        expect(s.get().checks.find(c => c.kind === 'SANCTIONS')).toMatchObject({ state: 'PENDING', reference: 'zsr_fictional-run', reason: 'possible_match' });
    });
    it('passes OWNERSHIP only after business and every linked individual are verified', async () => {
        const s = fixture(); withDirector(s);
        const business = await s.start(); s.advance(); await s.runtime.refresh('fictional', s.id, business.sessionId);
        expect(s.get().checks.find(c => c.kind === 'BUSINESS')?.state).toBe('PASSED');
        expect(s.get().checks.find(c => c.kind === 'OWNERSHIP')?.state).toBe('PENDING');
        const person = await s.runtime.start('fictional', s.id, 'owner', personBody(s), randomUUID()); s.advance();
        await s.runtime.refresh('fictional', s.id, person.sessionId);
        expect(s.get().checks.find(c => c.kind === 'IDENTITY')?.state).toBe('PASSED');
        expect(s.get().checks.find(c => c.kind === 'SANCTIONS')).toMatchObject({ state: 'PASSED', reason: 'sanctions_screening_clear' });
        expect(s.get().checks.find(c => c.kind === 'OWNERSHIP')?.state).toBe('PENDING');
        await s.runtime.link('fictional', s.id, person.sessionId);
        expect(s.links()).toBe(1);
        expect(s.get().hostedSessions?.find(x => x.id === person.sessionId)?.linked).toMatchObject({ applicantId: 'bbbbbbbbbbbbbbbbbbbbbbbb', types: ['director', 'shareholder', 'ubo'], shareSize: 40 });
        expect(s.get().checks.find(c => c.kind === 'OWNERSHIP')).toMatchObject({ state: 'PASSED', reference: 'aaaaaaaaaaaaaaaaaaaaaaaa' });
        expect(s.events).toContain('verification.beneficiary.linked');
        await expect(s.runtime.link('fictional', s.id, person.sessionId)).rejects.toThrow();
        expect(s.links()).toBe(1);
    });
    it('records an uncertain link once and never repeats it automatically', async () => {
        const s = fixture(); withDirector(s); s.gateway.linkBeneficiary = async () => { throw Error('fictional timeout'); };
        const business = await s.start(); s.advance(); await s.runtime.refresh('fictional', s.id, business.sessionId);
        const person = await s.runtime.start('fictional', s.id, 'owner', personBody(s), randomUUID()); s.advance(); await s.runtime.refresh('fictional', s.id, person.sessionId);
        await s.runtime.link('fictional', s.id, person.sessionId);
        expect(s.events).toContain('verification.beneficiary.link_unknown');
        await expect(s.runtime.link('fictional', s.id, person.sessionId)).rejects.toThrow();
        expect(s.get().checks.find(c => c.kind === 'OWNERSHIP')?.state).toBe('PENDING');
    });
    it('fails SANCTIONS on a sanctions hit and adds EDD for PEP or adverse media', async () => {
        const s = fixture(); withDirector(s);
        s.gateway.refresh = async () => ({ applicantId: 'bbbbbbbbbbbbbbbbbbbbbbbb', reviewId: 'r2', state: 'FAILED', coverage: [], identity: { name: 'Fictional Director', dob: '1980-01-01', documentNumber: 'P1234567' }, labels: ['SANCTIONS', 'PEP'], rejectType: 'FINAL' });
        const person = await s.runtime.start('fictional', s.id, 'owner', personBody(s), randomUUID()); s.advance(); await s.runtime.refresh('fictional', s.id, person.sessionId);
        expect(s.get().checks.find(c => c.kind === 'SANCTIONS')).toMatchObject({ state: 'FAILED', reason: 'sanctions_hit' });
        expect(s.get().checks.find(c => c.kind === 'EDD')).toMatchObject({ state: 'PENDING', source: 'NOT_CONNECTED', slot: 'EDD:' + directorId, reason: 'pep_hit_requires_edd' });
        expect(s.get().hostedSessions?.find(x => x.id === person.sessionId)?.screening).toEqual({ sanctions: 'HIT', pep: 'HIT', adverseMedia: 'UNKNOWN' });
    });
    it('keeps SANCTIONS pending when the level does not cover screening', async () => {
        const s = fixture(); withDirector(s); s.gateway.config.coverage = { business: ['BUSINESS'], identity: ['IDENTITY', 'SANCTIONS'] };
        s.gateway.refresh = async () => ({ applicantId: 'bbbbbbbbbbbbbbbbbbbbbbbb', reviewId: 'r2', state: 'PENDING', coverage: [], labels: [] });
        const person = await s.runtime.start('fictional', s.id, 'owner', personBody(s), randomUUID()); s.advance(); await s.runtime.refresh('fictional', s.id, person.sessionId);
        expect(s.get().checks.find(c => c.kind === 'SANCTIONS')?.state).toBe('PENDING');
    });
    it('matches Aadhaar by masked last four digits and refuses an unmasked number', async () => {
        const ok = fixture(); withDirector(ok, '2346', 'AADHAAR');
        ok.gateway.refresh = async () => ({ applicantId: 'bbbbbbbbbbbbbbbbbbbbbbbb', reviewId: 'r2', state: 'COMPLETED', coverage: ['IDENTITY'], identity: { name: 'Fictional Director', dob: '1980-01-01', documentNumber: 'XXXXXXXX2346' }, labels: [] });
        const a = await ok.runtime.start('fictional', ok.id, 'owner', personBody(ok), randomUUID()); ok.advance(); await ok.runtime.refresh('fictional', ok.id, a.sessionId);
        expect(ok.get().checks.find(c => c.kind === 'IDENTITY')?.state).toBe('PASSED');
        const bad = fixture(); withDirector(bad, '2346', 'AADHAAR');
        bad.gateway.refresh = async () => ({ applicantId: 'bbbbbbbbbbbbbbbbbbbbbbbb', reviewId: 'r2', state: 'COMPLETED', coverage: ['IDENTITY'], identity: { name: 'Fictional Director', dob: '1980-01-01', documentNumber: '234123412346' }, labels: [] });
        const b = await bad.runtime.start('fictional', bad.id, 'owner', personBody(bad), randomUUID()); bad.advance(); await bad.runtime.refresh('fictional', bad.id, b.sessionId);
        expect(bad.get().checks.find(c => c.kind === 'IDENTITY')?.state).toBe('PENDING');
        expect(JSON.stringify(bad.get().hostedSessions)).not.toContain('234123412346');
    });
});

describe('Sumsub phase 2: sandbox circuit breaker', () => {
    it('disables the runtime and audits a correctly signed non-sandbox event', async () => {
        const s = fixture(); await s.start();
        const raw = Buffer.from(JSON.stringify({ applicantId: 'aaaaaaaaaaaaaaaaaaaaaaaa', externalUserId: s.get().hostedSessions?.[0]?.externalUserId, type: 'applicantReviewed', sandboxMode: false, reviewResult: { reviewAnswer: 'GREEN' }, createdAtMs: new Date().toISOString() }));
        const headers = { 'x-payload-digest-alg': 'HMAC_SHA256_HEX', 'x-payload-digest': createHmac('sha256', s.gateway.webhookSecret).update(raw).digest('hex') };
        await expect(s.runtime.callback(raw, headers)).rejects.toThrow('Non-sandbox');
        expect(s.events).toContain('verification.provider.disabled');
        expect(s.get().hostedSessions?.[0]).toMatchObject({ state: 'EXHAUSTED', reason: 'provider_disabled_non_sandbox_event' });
        expect((await s.runtime.availability()).configured).toBe(false);
        await expect(s.start()).rejects.toThrow(); expect(s.creates()).toBe(1);
        expect(s.get().checks.every(c => c.state !== 'PASSED')).toBe(true);
    });
    it('rejects an unsigned non-sandbox event without disabling', async () => {
        const s = fixture(); await s.start();
        const c = s.callback({ sandboxMode: false });
        await expect(s.runtime.callback(c.raw, { ...c.headers, 'x-payload-digest': '00' })).rejects.toThrow('Invalid');
        expect((await s.runtime.availability()).configured).toBe(true);
    });
});
