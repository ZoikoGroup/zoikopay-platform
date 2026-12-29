// ZOIKO_COMPANIES_HOUSE: the free TEST business check for UK companies, through the verification worker.
// The register is never called here: a fake fetch answers like the documented Companies House JSON.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { COMPANIES_HOUSE_PROVIDER_ID, CompaniesHouseAdapter, CompaniesHouseRuntime, companiesHouseGate, companyInputs, companyNumber, sameCompanyName, type RegisterFetch } from '../src/onboarding/companiesHouse.js';
import type { Application } from '../src/onboarding/service.js';
import { memoryRepository, screeningApp } from './sanctionsHelpers.js';

const COMPANY = { company_name: 'ZOIKO TEST TRADING LIMITED', company_number: '12345678', company_status: 'active' };

function fakeRegister(answer: (url: string) => { ok: boolean; status?: number; body?: unknown }) {
    const calls: { url: string; auth: string }[] = [];
    const fetcher: RegisterFetch = async (url, init) => { calls.push({ url, auth: init.headers.authorization ?? '' }); const a = answer(url); return { ok: a.ok, status: a.status, json: async () => a.body }; };
    return { fetcher, calls };
}
const key = async () => 'fictional-test-key-0000';
const now = () => Date.parse('2026-12-17T09:00:00Z');
const request = (check: string, input?: Record<string, string>) => ({ input, reference: 'chk_1', binding: 'bound', check, subject: check + ':business', testDataOnly: true as const, consent: { version: 1, expiresAt: '2026-12-18T09:00:00Z' } });

function ukApp(overrides: Partial<Application> = {}) {
    const app = screeningApp([{ name: 'Emma Taylor' }], now(), overrides);
    app.profile.country = 'GB';
    app.profile.entity = 'COMPANY';
    app.profile.legalName = 'Zoiko Test Trading Ltd';
    app.profile.registration = '12345678';
    app.profile.people[0]!.roles = ['REPRESENTATIVE', 'OWNER'];
    app.profile.people[0]!.ownership = 100;
    const check = (kind: string, slot: string) => ({ id: randomUUID(), slot, kind, state: 'UNAVAILABLE' as const, source: 'NOT_CONNECTED' as const, reason: 'fixture', binding: 'bound', attempts: 0 });
    app.checks = [check('BUSINESS', 'BUSINESS:business'), check('OWNERSHIP', 'OWNERSHIP:business'), check('BUSINESS', 'TAX:business'), ...app.checks];
    return app;
}

describe('Companies House helpers', () => {
    it('writes company numbers like the register', () => {
        expect(companyNumber('1234567')).toBe('01234567');
        expect(companyNumber(' sc123456 ')).toBe('SC123456');
        expect(companyNumber('R1234567')).toBe('R1234567');
        expect(companyNumber('ABC')).toBeUndefined();
    });

    it('treats Limited and Ltd, case and punctuation as the same name', () => {
        expect(sameCompanyName('ZOIKO TEST TRADING LIMITED', 'Zoiko Test Trading Ltd')).toBe(true);
        expect(sameCompanyName('Zoiko Test Trading Ltd.', 'zoiko test trading limited')).toBe(true);
        expect(sameCompanyName('ACME PUBLIC LIMITED COMPANY', 'Acme plc')).toBe(true);
        expect(sameCompanyName('Zoiko Test Trading Ltd', 'Zoiko Other Ltd')).toBe(false);
    });

    it('sends only the company number and the legal name, for the business check only', () => {
        const app = ukApp();
        expect(companyInputs(app, app.checks[0]!)).toEqual({ crn: '12345678', name: 'Zoiko Test Trading Ltd' });
        expect(companyInputs(app, app.checks[1]!)).toBeUndefined();
        expect(companyInputs(app, app.checks[2]!)).toBeUndefined();
        app.profile.registration = '';
        expect(companyInputs(app, app.checks[0]!)).toBeUndefined();
    });

    it('admits only UK companies and LLPs', () => {
        const app = ukApp();
        const gate = companiesHouseGate();
        expect(gate(app, app.checks[0]!, COMPANIES_HOUSE_PROVIDER_ID)).toEqual({ allowed: true });
        expect(gate(app, app.checks[1]!, COMPANIES_HOUSE_PROVIDER_ID).allowed).toBe(false);
        expect(gate(app, app.checks[2]!, COMPANIES_HOUSE_PROVIDER_ID).allowed).toBe(false);
        expect(gate({ ...app, profile: { ...app.profile, country: 'US' } }, app.checks[0]!, COMPANIES_HOUSE_PROVIDER_ID)).toEqual({ allowed: false, reason: 'country_not_covered' });
        expect(gate({ ...app, profile: { ...app.profile, entity: 'SOLE_PROPRIETOR' } }, app.checks[0]!, COMPANIES_HOUSE_PROVIDER_ID)).toEqual({ allowed: false, reason: 'country_not_covered' });
        expect(gate(app, app.checks[0]!, 'TRULIOO').allowed).toBe(false);
    });
});

describe('ZOIKO_COMPANIES_HOUSE adapter', () => {
    it('passes an active company with a matching name, using the key as Basic auth user', async () => {
        const register = fakeRegister(() => ({ ok: true, body: COMPANY }));
        const result = await new CompaniesHouseAdapter(key, register.fetcher, now).verify(request('BUSINESS', { crn: '12345678', name: 'Zoiko Test Trading Ltd' }));
        expect(result).toMatchObject({ outcome: 'PASSED', provider: COMPANIES_HOUSE_PROVIDER_ID, reference: 'ch_12345678', reason: 'company_active_name_matched' });
        expect(register.calls[0]!.url).toBe('https://api.company-information.service.gov.uk/company/12345678');
        expect(register.calls[0]!.auth).toBe('Basic ' + Buffer.from('fictional-test-key-0000:').toString('base64'));
    });

    it('sends an unknown, dissolved or differently named company to a person', async () => {
        const verify = (answer: { ok: boolean; status?: number; body?: unknown }, name = 'Zoiko Test Trading Ltd') => new CompaniesHouseAdapter(key, fakeRegister(() => answer).fetcher, now).verify(request('BUSINESS', { crn: '12345678', name }));
        expect(await verify({ ok: false, status: 404 })).toMatchObject({ outcome: 'PENDING', reason: 'provider_review', reference: 'ch_company_not_found_chk_1' });
        expect(await verify({ ok: true, body: { ...COMPANY, company_status: 'dissolved' } })).toMatchObject({ outcome: 'PENDING', reference: 'ch_company_not_active_chk_1' });
        expect(await verify({ ok: true, body: COMPANY }, 'Another Name Ltd')).toMatchObject({ outcome: 'PENDING', reference: 'ch_name_mismatch_chk_1' });
    });

    it('is unavailable when the register fails or the number is missing', async () => {
        const adapter = new CompaniesHouseAdapter(key, fakeRegister(() => ({ ok: false, status: 503 })).fetcher, now);
        expect(await adapter.verify(request('BUSINESS', { crn: '12345678', name: 'x' }))).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'companies_house_unavailable' });
        expect(await adapter.verify(request('BUSINESS'))).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'company_number_missing' });
    });
});

describe('ZOIKO_COMPANIES_HOUSE through the verification worker', () => {
    it('checks the business of a submitted UK company once, and leaves ownership to identity verification', async () => {
        const app = ukApp();
        const memory = memoryRepository([app]);
        const register = fakeRegister(() => ({ ok: true, body: COMPANY }));
        const runtime = new CompaniesHouseRuntime(memory.repo, () => [app.tenant], new CompaniesHouseAdapter(key, register.fetcher, now), undefined, undefined, now);
        expect(await runtime.sweep()).toEqual({ checked: 1, failed: 0 });
        const state = (slot: string) => memory.app(app.id)!.checks.find(c => c.slot === slot)!;
        expect(state('BUSINESS:business')).toMatchObject({ state: 'PASSED', reference: 'ch_12345678' });
        expect(state('OWNERSHIP:business').state).toBe('UNAVAILABLE');
        expect(state('TAX:business').state).toBe('UNAVAILABLE');
        expect(await runtime.sweep()).toEqual({ checked: 0, failed: 0 });
        expect(register.calls).toHaveLength(1);
    });

    it('does nothing for other countries or drafts', async () => {
        for (const overrides of [{ state: 'DRAFT' as const }]) {
            const app = ukApp(overrides);
            const register = fakeRegister(() => ({ ok: true, body: COMPANY }));
            const runtime = new CompaniesHouseRuntime(memoryRepository([app]).repo, () => [app.tenant], new CompaniesHouseAdapter(key, register.fetcher, now), undefined, undefined, now);
            expect(await runtime.sweep()).toEqual({ checked: 0, failed: 0 });
        }
        const app = ukApp(); app.profile.country = 'US';
        const register = fakeRegister(() => ({ ok: true, body: COMPANY }));
        const runtime = new CompaniesHouseRuntime(memoryRepository([app]).repo, () => [app.tenant], new CompaniesHouseAdapter(key, register.fetcher, now), undefined, undefined, now);
        expect(await runtime.sweep()).toEqual({ checked: 0, failed: 0 });
        expect(register.calls).toHaveLength(0);
    });
});
