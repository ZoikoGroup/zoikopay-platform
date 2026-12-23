import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { profileSchema, requirements, reusable, type Profile } from '../src/onboarding/policy.js';
import { OnboardingService, approvalIssues, type Application } from '../src/onboarding/service.js';
import type { Repository, Event } from '../src/onboarding/repository.js';
import { buildPrincipal } from '../src/authorization/principal.js';
import { TEST_MEMBERSHIPS } from './memberships.js';
import { containsFullAadhaar, fullAadhaarPaths, identityNumberMatches, isFullAadhaar, verhoeffValid, providerOnlyEvidence } from '../src/onboarding/aadhaar.js';
import type { CashfreeRuntime } from '../src/onboarding/cashfree.js';

/** Fictional data only. Numbers below are generated to satisfy the public Verhoeff checksum; none is a real Aadhaar. */
const fullNumber = (() => { for (let d = 0; d < 10; d++) { const n = '23412341234' + d; if (verhoeffValid(n)) return n; } throw Error('no checksum digit'); })();
const notChecksum = fullNumber.slice(0, 11) + String((Number(fullNumber[11]) + 1) % 10);
function actor() { const m = TEST_MEMBERSHIPS.find(x => x.username === 'merchant.owner')!; return buildPrincipal({ sub: m.sub, username: m.username, displayName: m.displayName, loginAt: Date.now(), authTime: Date.now() / 1000, environment: 'TEST' }, m); }
function profile(identityType: 'AADHAAR' | 'PASSPORT' = 'AADHAAR'): Profile {
    return profileSchema.parse({ country: 'IN', entity: 'SOLE_PROPRIETOR', legalName: 'Fictional Shoes', pan: 'ABCPV1234D', gstApplies: false, gstin: '', registration: '', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, operatingAddress: null, phone: '+919000000000', category: 'RETAIL', description: 'Fictional shoes', people: [{ id: randomUUID(), name: 'Fictional Person', email: 'person@example.test', phone: '+919000000000', dob: '1990-01-01', pan: 'ABCPV1234D', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, identityType, identityReference: identityType === 'AADHAAR' ? '1234' : 'A1234567', ownership: 100, roles: ['REPRESENTATIVE', 'OWNER'] }], support: { email: 'support@example.test', showPhone: false, address: null }, bank: { holder: 'Fictional Person', account: '0000000000', ifsc: 'ABCD0123456' }, capabilities: ['CARD_PAYMENTS'], pep: false, complexOwnership: false, beneficiaryClass: '', extras: { fraud: 'BASELINE', tax: false, climate: false }, descriptor: 'FICTIONAL SHOES' });
}
/** Test double only. */
class MemoryRepository implements Repository {
    records = new Map<string, Application>(); events: Event[] = []; private done = new Map<string, Application>();
    async list(t: string) { return [...this.records.values()].filter(a => a.tenant === t).map(a => structuredClone(a)); }
    async get(t: string, id: string) { return structuredClone(this.records.get(t + id)); }
    async command(t: string, actor: string, key: string, _digest: string, id: string, _r: string, change: (a: Application | undefined) => Promise<{ app: Application; event: Event }>) {
        const old = this.done.get(t + actor + key); if (old) return structuredClone(old);
        const changed = await change(await this.get(t, id)); this.records.set(t + changed.app.id, structuredClone(changed.app)); this.events.push(changed.event); this.done.set(t + actor + key, structuredClone(changed.app)); return changed.app;
    }
    async history() { return this.events.map(e => ({ event: e.name, detail: e.detail })); }
}
const tenant = 'ten_019a0000000170008000000000000001';
function setup(digilocker = false) {
    const repo = new MemoryRepository();
    const cashfree = { availability: async () => ({ configured: digilocker, digilocker }) } as unknown as CashfreeRuntime;
    const service = new OnboardingService(repo, async () => ({ methods: ['otp'], confirmed: true, accountUrl: 'https://idp.example.test/account' }), async () => 'CLEAN', undefined, cashfree);
    return { repo, service };
}
const create = (s: OnboardingService, value = profile()) => s.command(actor(), tenant, undefined, 'create', { profile: value }, randomUUID(), 'test');
const pdf = (text: string) => Buffer.from('%PDF-1.4\n' + text).toString('base64');

describe('Aadhaar number detection and masked matching', () => {
    it('detects only checksum-valid 12-digit Aadhaar numbers, with or without separators', () => {
        expect(isFullAadhaar(fullNumber)).toBe(true); expect(isFullAadhaar(notChecksum)).toBe(false);
        expect(containsFullAadhaar('id ' + fullNumber.replace(/(\d{4})(\d{4})(\d{4})/, '$1 $2 $3') + ' end')).toBe(true);
        expect(containsFullAadhaar('id ' + fullNumber.replace(/(\d{4})(\d{4})(\d{4})/, '$1-$2-$3'))).toBe(true);
        expect(containsFullAadhaar('1' + fullNumber)).toBe(false);
        expect(containsFullAadhaar('XXXX XXXX ' + fullNumber.slice(8))).toBe(false);
    });
    it('matches on last four digits of a masked provider value and refuses a full number', () => {
        expect(identityNumberMatches('AADHAAR', '1234', 'xxxxxxxx1234')).toBe('MATCH');
        expect(identityNumberMatches('AADHAAR', '1234', 'XXXX XXXX 1234')).toBe('MATCH');
        expect(identityNumberMatches('AADHAAR', '1234', 'xxxxxxxx9999')).toBe('MISMATCH');
        expect(identityNumberMatches('AADHAAR', '1234', fullNumber)).toBe('UNMASKED_AADHAAR');
        expect(identityNumberMatches('AADHAAR', '1234', undefined)).toBe('MISSING');
        expect(identityNumberMatches('PASSPORT', 'A1234567', 'a1234567')).toBe('MISMATCH');
    });
    it('scans free-text profile fields but not account or phone numbers', () => {
        const p = profile(); p.description = 'card ' + fullNumber; p.bank.account = fullNumber;
        expect(fullAadhaarPaths(p)).toEqual(['description']);
    });
});

describe('Aadhaar evidence policy', () => {
    it('requires DigiLocker for an Aadhaar identity and never reuses it as address proof', () => {
        const p = profile(), r = requirements(p), id = r.find(x => x.key === 'IDENTITY:' + p.people[0]!.id)!;
        expect(id.types).toEqual(['DIGILOCKER_AADHAAR']); expect(providerOnlyEvidence(id.types)).toBe(true);
        expect(reusable(p, id, r.find(x => x.key === 'ADDRESS:' + p.people[0]!.id)!)).toBe(false);
        const passport = profile('PASSPORT'), q = requirements(passport);
        expect(q.find(x => x.key.startsWith('IDENTITY:'))!.types).toEqual(['PASSPORT']);
        expect(reusable(passport, q.find(x => x.key.startsWith('IDENTITY:'))!, q.find(x => x.key === 'ADDRESS:' + passport.people[0]!.id)!)).toBe(true);
    });
    it('refuses Aadhaar card uploads whatever the slot', async () => {
        const { service } = setup(), a = await create(service), slot = 'IDENTITY:' + a.profile.people[0]!.id;
        for (const type of ['AADHAAR', 'DIGILOCKER_AADHAAR'])
            await expect(service.command(actor(), tenant, a.id, 'upload', { version: a.version, slot, type, filename: 'card.pdf', mime: 'application/pdf', content: pdf('card'), testDataOnly: true }, randomUUID(), 't')).rejects.toThrow('Aadhaar card images cannot be uploaded');
    });
    it('refuses files whose name or PDF text carries a full Aadhaar number', async () => {
        const { service } = setup(), a = await create(service);
        const up = (filename: string, text: string) => service.command(actor(), tenant, a.id, 'upload', { version: a.version, slot: 'PAN:business', type: 'PAN_CARD', filename, mime: 'application/pdf', content: pdf(text), testDataOnly: true }, randomUUID(), 't');
        await expect(up('pan.pdf', 'Aadhaar ' + fullNumber)).rejects.toThrow('full Aadhaar number');
        await expect(up('scan-' + fullNumber + '.pdf', 'PAN')).rejects.toThrow('full Aadhaar number');
        expect((await up('pan.pdf', 'Reference ' + notChecksum)).documents).toHaveLength(1);
    });
    it('refuses saving a full Aadhaar number in any free-text field', async () => {
        const { service } = setup(), a = await create(service), p = structuredClone(a.profile); p.description = 'Aadhaar ' + fullNumber;
        const refused = await service.command(actor(), tenant, a.id, 'save', { version: a.version, profile: p, step: 'business' }, randomUUID(), 't').then(() => [], (e: { fields?: { path: string; message: string }[] }) => e.fields ?? []);
        expect(refused).toContainEqual({ path: 'description', message: 'Do not enter a full Aadhaar number. Only the last 4 digits are used.' });
    });
    it('blocks submission of an Aadhaar identity unless DigiLocker is available', async () => {
        const body = (v: number) => ({ version: v, terms: 'ZOIKO_SANDBOX_TERMS_1', authority: true, accuracy: true, testDataOnly: true, externalConsent: true });
        const off = setup(), a = await create(off.service);
        await expect(off.service.command(actor(), tenant, a.id, 'submit', body(a.version), randomUUID(), 't')).rejects.toThrow('only through DigiLocker');
        const on = setup(true), b = await create(on.service);
        const error = await on.service.command(actor(), tenant, b.id, 'submit', body(b.version), randomUUID(), 't').then(() => new Error('submitted'), (e: Error) => e);
        expect(error.message).toContain('Provide clean, current evidence'); expect(error.message).not.toContain('identity');
    });
});

describe('legacy Aadhaar card images', () => {
    async function legacy() {
        const s = setup(), a = await create(s.service), stored = (await s.repo.get(tenant, a.id))!;
        stored.documents.push({ id: randomUUID(), slot: 'IDENTITY:' + a.profile.people[0]!.id, type: 'AADHAAR', filename: 'card.png', mime: 'image/png', hash: 'h', content: 'iVBORw0KGgo=', scan: 'CLEAN', active: true, version: 1 });
        s.repo.records.set(tenant + a.id, stored);
        return { ...s, a: stored };
    }
    it('can never be previewed, reused or count towards approval', async () => {
        const { service, a } = await legacy(), doc = a.documents[0]!;
        await expect(service.preview(actor(), tenant, a.id, doc.id)).rejects.toThrow();
        await expect(service.command(actor(), tenant, a.id, 'reuse', { version: a.version, slot: 'ADDRESS:' + a.profile.people[0]!.id, source: doc.id, currentAddressMatches: true }, randomUUID(), 't')).rejects.toThrow('No compatible');
        expect(approvalIssues({ ...a, state: 'UNDER_REVIEW' })).toBe(true);
        const view = await service.get(actor(), tenant, a.id);
        expect(view.requirements.flatMap(r => r.reuseCandidates.map(c => c.id))).not.toContain(doc.id);
    });
    it('is withdrawn and erased on the owner’s next change, with an audit count', async () => {
        const { service, repo, a } = await legacy();
        await service.command(actor(), tenant, a.id, 'save', { version: a.version, profile: a.profile, step: 'business' }, randomUUID(), 't');
        const after = (await repo.get(tenant, a.id))!.documents[0]!;
        expect(after).toMatchObject({ active: false, content: '' });
        expect(repo.events.at(-1)?.detail).toMatchObject({ aadhaarImagesErased: 1 });
    });
});

describe('full-Aadhaar text check does not misfire on identifiers', () => {
    it('ignores ids, registrations, tax identifiers, accounts and phones', () => {
        const p = profile(); p.people[0]!.id = '00000000-0000-4000-8000-' + fullNumber; p.registration = fullNumber; p.bank.account = fullNumber; p.phone = fullNumber;
        p.taxIdentifiers = { IN: fullNumber };
        expect(fullAadhaarPaths(p)).toEqual([]);
    });
    it('is not applied to non-Indian merchants without Indian residents', async () => {
        const { service } = setup(), a = await create(service), p = structuredClone(a.profile);
        p.country = 'KZ'; p.pan = ''; p.description = 'BIN ' + fullNumber; p.people[0]!.identityType = 'PASSPORT'; p.people[0]!.identityReference = '';
        const outcome = await service.command(actor(), tenant, a.id, 'save', { version: a.version, profile: p, step: 'business' }, randomUUID(), 't').then(() => [], (e: { fields?: { message: string }[] }) => e.fields ?? []);
        expect(outcome.some(f => /Aadhaar/.test(f.message))).toBe(false);
    });
});
