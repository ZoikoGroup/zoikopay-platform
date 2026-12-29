import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { countries } from '../src/onboarding/countries.js';
import { countryConfig, ibanCountry, validIban } from '../src/onboarding/countryConfig.js';
import { countryTax, countryRegistration } from '../src/onboarding/countryTax.js';
import { IBAN, IBAN_ALIASES, VERIFIED, FATF_SOURCE } from '../src/onboarding/countryRegistry.js';
import { profileSchema, issues, requirements, supportsVerification, forCountry, type Profile } from '../src/onboarding/policy.js';
import { OnboardingService, type Application } from '../src/onboarding/service.js';
import type { Repository, Event } from '../src/onboarding/repository.js';
import { buildPrincipal } from '../src/authorization/principal.js';
import { TEST_MEMBERSHIPS } from './memberships.js';

/** Test double only: no production fallback uses this repository. */
class MemoryRepository implements Repository {
    records = new Map<string, Application>(); commands = new Map<string, { digest: string; app: Application }>(); events: Event[] = [];
    async list(t: string) { return [...this.records.values()].filter(a => a.tenant === t).map(a => structuredClone(a)); }
    async get(t: string, id: string) { return structuredClone(this.records.get(t + id)); }
    async command(t: string, actor: string, key: string, digest: string, id: string, _request: string, change: (a: Application | undefined) => Promise<{ app: Application; event: Event }>) {
        const old = this.commands.get(t + actor + key); if (old) { if (old.digest !== digest) throw Error('Idempotency conflict'); return structuredClone(old.app); }
        const changed = await change(await this.get(t, id)); this.records.set(t + changed.app.id, structuredClone(changed.app)); this.events.push(changed.event); this.commands.set(t + actor + key, { digest, app: structuredClone(changed.app) }); return changed.app;
    }
    async history() { return this.events.map(e => ({ event: e.name, detail: e.detail })); }
}
const tenant = 'ten_019a0000000170008000000000000001';
function actor() { const m = TEST_MEMBERSHIPS.find(x => x.username === 'merchant.owner')!; return buildPrincipal({ sub: m.sub, username: m.username, displayName: m.displayName, loginAt: Date.now(), authTime: Date.now() / 1000, environment: 'TEST' }, m); }
function draft(country: string, entity: Profile['entity'] = 'COMPANY'): Profile {
    return profileSchema.parse({ country, entity, legalName: 'Fictional Test Business', gstApplies: false, address: { line1: 'Fictional street 1', city: 'Test city', region: 'Test region', postal: '0000' }, operatingAddress: null, phone: '', category: 'RETAIL', description: 'Fictional goods',
        people: [{ id: randomUUID(), name: 'Fictional Person', address: {}, identityType: 'PASSPORT', roles: ['REPRESENTATIVE', 'DIRECTOR'], ownership: 0 }],
        support: { address: null, showPhone: false }, bank: { holder: 'Fictional Test Business' }, capabilities: [], pep: false, complexOwnership: false, extras: { fraud: 'BASELINE', tax: false, climate: false } });
}
const pdf = Buffer.from('%PDF-1.4 fictional evidence').toString('base64');

describe('worldwide country configuration', () => {
    it('covers every selectable country with a working draft collection configuration', () => {
        expect(countries).toHaveLength(249);
        for (const { code } of countries) {
            const c = countryConfig(code);
            expect(c.collection, code).toBe(true);
            expect(c.submission, code).toBe(code === 'IN' || code === 'US' || code === 'GB');
            expect(c.identityTypes, code).toContain('PASSPORT');
            expect(c.identityTypes, code).toContain('OTHER');
            expect(countryTax(code).label, code).toBeTruthy();
            expect(countryRegistration(code, 'COMPANY').label, code).toBeTruthy();
            if (!['IN', 'US', 'GB', 'CA'].includes(code)) { expect(c.sources, code).toContain(FATF_SOURCE); expect(c.provider, code).toBe('NOT_CONFIGURED'); }
            for (const r of c.routing) expect(r.key, code).toMatch(/^(ifsc|aba|sortCode|institution|transit|local\.[a-z][A-Za-z]+)$/);
        }
    });
    it('accepts each IBAN registry example for its country and rejects another country\'s IBAN', () => {
        for (const [code, entry] of Object.entries(IBAN)) {
            expect(validIban(entry.example), code).toBe(true);
            expect(entry.example, code).toHaveLength(entry.length);
            if (code === 'GB' || !countries.some(c => c.code === code)) continue; // GB keeps its country policy; XK is not an ISO 3166-1 selectable code
            const ok = profileSchema.parse({ ...draft(code), bank: { holder: 'x', iban: entry.example } });
            expect(issues(ok).filter(x => x.path === 'bank.iban'), code).toEqual([]);
            const other = code === 'DE' ? IBAN.FR!.example : IBAN.DE!.example;
            expect(issues(profileSchema.parse({ ...draft(code), bank: { holder: 'x', iban: other } })).some(x => x.path === 'bank.iban'), code).toBe(true);
        }
        for (const [territory, parent] of Object.entries(IBAN_ALIASES)) {
            expect(ibanCountry(territory), territory).toBe(parent);
            expect(issues(profileSchema.parse({ ...draft(territory), bank: { holder: 'x', iban: IBAN[parent]!.example } })).filter(x => x.path === 'bank.iban'), territory).toEqual([]);
        }
    });
    it('only applies officially sourced formats, and each verified example satisfies its own pattern', () => {
        for (const [code, v] of Object.entries(VERIFIED)) {
            for (const field of [v.tax, v.registration, v.account, ...(v.routing ?? [])]) {
                if (!field) continue;
                expect(field.source, code).toMatch(/^https:\/\//);
                if (field.pattern && field.example) expect(field.pattern.test(field.example), code + ' ' + field.label).toBe(true);
            }
            if (v.nationalId) expect(countryConfig(code).identityTypes, code).toContain('NATIONAL_ID');
        }
        for (const { code } of countries) if (!VERIFIED[code] && !['IN', 'US', 'GB', 'CA'].includes(code)) {
            expect(countryTax(code).label, code).toBe('Business tax identification number');
            expect(issues(profileSchema.parse({ ...draft(code), taxIdentifiers: { [code]: 'Any local reference 123' }, registration: 'Any register ref' })).filter(x => x.path.startsWith('taxIdentifiers') || x.path === 'registration'), code).toEqual([]);
        }
    });
    it.each(Object.keys(VERIFIED))('%s accepts its official examples and rejects malformed values only where a format is published', (code) => {
        const v = VERIFIED[code]!;
        const paths = (p: Profile) => issues(p).filter(x => x.path.startsWith('taxIdentifiers') || x.path === 'registration' || x.path.startsWith('bank.') || x.path.startsWith('people'));
        const local = Object.fromEntries((v.routing ?? []).filter(r => r.example).map(r => [r.key, r.example!]));
        const good = profileSchema.parse({ ...draft(code), taxIdentifiers: v.tax?.example ? { [code]: v.tax.example } : undefined, bank: { holder: 'x', account: v.account?.example ?? '', local },
            people: [{ ...draft(code).people[0]!, identityType: v.nationalId ? 'NATIONAL_ID' : 'PASSPORT' }] });
        expect(paths(good), code).toEqual([]);
        const bad = profileSchema.parse({ ...draft(code), taxIdentifiers: { [code]: '!!' }, registration: '!!', bank: { holder: 'x', account: '!!', local: Object.fromEntries((v.routing ?? []).map(r => [r.key, '!!'])) } });
        const flagged = new Set(paths(bad).map(x => x.path));
        expect(flagged.has('taxIdentifiers.' + code), code + ' tax').toBe(Boolean(v.tax?.pattern));
        expect(flagged.has('registration'), code + ' registration').toBe(Boolean(v.registration?.pattern));
        expect(flagged.has('bank.account'), code + ' account').toBe(Boolean(v.account));
        for (const r of v.routing ?? []) expect(flagged.has('bank.local.' + r.key), code + ' ' + r.key).toBe(true);
    });
});

describe('worldwide onboarding journey (draft, upload, resume, review; no simulated verification)', () => {
    it.each(countries.map(c => c.code))('%s', async (code) => {
        const repo = new MemoryRepository(); const service = new OnboardingService(repo, async () => ({ methods: ['otp'], confirmed: true, accountUrl: 'https://idp.example.test/account' }), async () => 'CLEAN');
        const value = draft(code);
        const created = await service.command(actor(), tenant, undefined, 'create', { profile: value }, randomUUID(), 'create');
        const saved = await service.command(actor(), tenant, created.id, 'save', { version: created.version, profile: value, step: 'documents' }, randomUUID(), 'save');
        expect(saved.state).toBe('DRAFT');
        const needed = requirements(saved.profile);
        expect(needed.length, code).toBeGreaterThan(0);
        const slot = needed.find(r => r.key === 'BANK:business')!;
        const uploaded = await service.command(actor(), tenant, created.id, 'upload', { version: saved.version, slot: slot.key, type: slot.types[0], filename: 'bank.pdf', mime: 'application/pdf', content: pdf, testDataOnly: true }, randomUUID(), 'upload');
        expect(uploaded.documents.filter(d => d.active && d.slot === slot.key), code).toHaveLength(1);
        const resumed = await repo.get(tenant, created.id);
        expect(resumed?.step).toBe('documents'); expect(resumed?.profile.country).toBe(code);
        if (code === 'IN') return; // India's submission journey is covered by onboardingPersisted.test.ts.
        expect(supportsVerification(saved.profile)).toBe(false);
        // US and GB submission is open in TEST (lead approved): an incomplete draft is refused for its gaps, not as draft-only.
        const submit = service.command(actor(), tenant, created.id, 'submit', { version: uploaded.version }, randomUUID(), 'submit');
        if (code === 'US' || code === 'GB') await expect(submit).rejects.not.toThrow(/draft saving only/); else await expect(submit).rejects.toThrow(/draft saving only/);
        expect((await repo.get(tenant, created.id))?.state).toBe('DRAFT');
        expect(resumed?.checks ?? []).toEqual([]);
    });
});

describe('country change keeps nothing from the previous country', () => {
    it('drops another country\'s local routing, IBAN and documents for every IBAN country', () => {
        for (const code of Object.keys(IBAN)) {
            if (code === 'GB' || !countries.some(c => c.code === code)) continue;
            const from = profileSchema.parse({ ...draft('DE'), bank: { holder: 'x', iban: IBAN.DE!.example, local: { test: '1' } } });
            const moved = forCountry({ ...from, country: code }, from);
            if (code !== 'DE') { expect(moved.bank.iban, code).toBeUndefined(); expect(moved.bank.local, code).toBeUndefined(); }
        }
    });
});
