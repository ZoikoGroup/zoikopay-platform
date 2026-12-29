// ZOIKO_ADDRESS: the free TEST address check for US (US Census geocoder) and UK (postcodes.io) applications, through the verification worker.
// No service is called here: a fake fetch answers like the documented Census and postcodes.io JSON.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ADDRESS_PROVIDER_ID, AddressCheckRuntime, CensusAddressAdapter, addressFor, addressGate, type CensusFetch } from '../src/onboarding/address/census.js';
import type { Application } from '../src/onboarding/service.js';
import { memoryRepository, screeningApp } from './sanctionsHelpers.js';

const MATCH = { result: { addressMatches: [{ tigerLine: { side: 'L', tigerLineId: '76225813' }, matchedAddress: '1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500' }] } };
const NO_MATCH = { result: { addressMatches: [] } };

function fakeCensus(answer: (url: string) => { ok: boolean; status?: number; body?: unknown }) {
    const calls: string[] = [];
    const fetcher: CensusFetch = async url => { calls.push(url); const a = answer(url); return { ok: a.ok, status: (a as { status?: number }).status, json: async () => a.body }; };
    return { fetcher, calls };
}

function usApp(clock: number, overrides: Partial<Application> = {}) {
    const app = screeningApp([{ name: 'Jane Fictional' }], clock, overrides);
    const person = app.profile.people[0]!;
    app.profile.country = 'US';
    app.profile.address = { line1: '1600 Pennsylvania Ave NW', line2: '', city: 'Washington', region: 'DC', postal: '20500' };
    person.residenceCountry = 'US';
    person.address = { line1: '100 Test Street', line2: '', city: 'Austin', region: 'TX', postal: '73301' };
    const check = (slot: string) => ({ id: randomUUID(), slot, kind: 'ADDRESS', state: 'UNAVAILABLE' as const, source: 'NOT_CONNECTED' as const, reason: 'fixture', binding: 'bound', attempts: 0 });
    app.checks = [check('ADDRESS:business'), check('ADDRESS:' + person.id), ...app.checks];
    return app;
}

const request = (input?: Record<string, string>) => ({ input, reference: 'chk_1', binding: 'bound', check: 'ADDRESS', subject: 'ADDRESS:business', testDataOnly: true as const, consent: { version: 1, expiresAt: '2026-12-18T09:00:00Z' } });

describe('ZOIKO_ADDRESS adapter', () => {
    const now = () => Date.parse('2026-12-17T09:00:00Z');

    it('passes a matched address with the Census TIGER line as reference and sends only the address', async () => {
        const census = fakeCensus(() => ({ ok: true, body: MATCH }));
        const result = await new CensusAddressAdapter(census.fetcher, now).verify(request({ street: '1600 Pennsylvania Ave NW', city: 'Washington', state: 'DC', zip: '20500' }));
        expect(result).toMatchObject({ outcome: 'PASSED', provider: ADDRESS_PROVIDER_ID, reference: 'census_tl_76225813', reason: 'address_matched', source: 'PROVIDER_SANDBOX', binding: 'bound' });
        const url = new URL(census.calls[0]!);
        expect(url.origin + url.pathname).toBe('https://geocoding.geo.census.gov/geocoder/locations/address');
        expect(Object.fromEntries(url.searchParams)).toEqual({ street: '1600 Pennsylvania Ave NW', city: 'Washington', state: 'DC', zip: '20500', benchmark: 'Public_AR_Current', format: 'json' });
    });

    it('sends a no-match to a person instead of failing it', async () => {
        const result = await new CensusAddressAdapter(fakeCensus(() => ({ ok: true, body: NO_MATCH })).fetcher, now).verify(request({ street: '100 Test Street', city: 'Austin', state: 'TX', zip: '73301' }));
        expect(result).toMatchObject({ outcome: 'PENDING', reason: 'provider_review', reference: 'census_nomatch_chk_1' });
    });

    it('is unavailable, with no reference, when the address is missing or the geocoder fails', async () => {
        const census = fakeCensus(() => ({ ok: false }));
        const adapter = new CensusAddressAdapter(census.fetcher, now);
        expect(await adapter.verify(request())).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'address_incomplete' });
        expect(census.calls).toHaveLength(0);
        const failed = await adapter.verify(request({ street: '1 Main St', city: 'Austin', state: 'TX', zip: '73301' }));
        expect(failed).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'census_unavailable' });
        expect(failed.reference).toBeUndefined();
        const odd = await new CensusAddressAdapter(fakeCensus(() => ({ ok: true, body: { error: 'x' } })).fetcher, now).verify(request({ street: '1 Main St', city: 'Austin', state: 'TX', zip: '73301' }));
        expect(odd).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'census_unexpected_response' });
    });
});

describe('ZOIKO_ADDRESS inputs and gate', () => {
    const clock = Date.parse('2026-12-17T09:00:00Z');

    it('takes the business or person address of the check slot, and nothing when incomplete', () => {
        const app = usApp(clock);
        const [business, person] = app.checks;
        expect(addressFor(app, business!)).toEqual({ country: 'US', street: '1600 Pennsylvania Ave NW', city: 'Washington', state: 'DC', zip: '20500' });
        expect(addressFor(app, person!)).toEqual({ country: 'US', street: '100 Test Street', city: 'Austin', state: 'TX', zip: '73301' });
        app.profile.address = { line1: '', line2: '', city: 'Austin', region: 'TX', postal: '73301' };
        expect(addressFor(app, business!)).toBeUndefined();
        expect(addressFor(app, app.checks.find(c => c.kind === 'SANCTIONS')!)).toBeUndefined();
    });

    it('admits only ADDRESS checks of US and UK applications with residents of the same country', () => {
        const app = usApp(clock);
        const gate = addressGate();
        const [business, person] = app.checks;
        expect(gate(app, business!, ADDRESS_PROVIDER_ID)).toEqual({ allowed: true });
        expect(gate(app, business!, 'TRULIOO').allowed).toBe(false);
        expect(gate(app, app.checks.find(c => c.kind === 'SANCTIONS')!, ADDRESS_PROVIDER_ID).allowed).toBe(false);
        expect(gate({ ...app, profile: { ...app.profile, country: 'CA' } }, business!, ADDRESS_PROVIDER_ID)).toEqual({ allowed: false, reason: 'country_not_covered' });
        expect(gate({ ...app, profile: { ...app.profile, country: 'GB' } }, business!, ADDRESS_PROVIDER_ID)).toEqual({ allowed: true });
        app.profile.people[0]!.residenceCountry = 'CA';
        expect(gate(app, person!, ADDRESS_PROVIDER_ID)).toEqual({ allowed: false, reason: 'country_not_covered' });
    });
});

describe('ZOIKO_ADDRESS through the verification worker', () => {
    function setup(overrides: Partial<Application> = {}) {
        const clock = Date.parse('2026-12-17T09:00:00Z');
        const now = () => clock;
        const app = usApp(clock, overrides);
        const memory = memoryRepository([app]);
        const census = fakeCensus(url => ({ ok: true, body: new URL(url).searchParams.get('street')?.includes('Pennsylvania') ? MATCH : NO_MATCH }));
        const runtime = new AddressCheckRuntime(memory.repo, () => [app.tenant], undefined, undefined, new CensusAddressAdapter(census.fetcher, now), now);
        const check = (slot: string) => memory.app(app.id)!.checks.find(c => c.kind === 'ADDRESS' && c.slot === slot)!;
        return { app, memory, census, runtime, check };
    }

    it('verifies a matched address, sends a no-match to review and never touches other checks', async () => {
        const { app, runtime, census, check } = setup();
        expect(await runtime.sweep()).toEqual({ checked: 2, failed: 0 });
        expect(check('ADDRESS:business')).toMatchObject({ state: 'PASSED', source: 'PROVIDER_SANDBOX', reference: 'census_tl_76225813', reason: 'address_matched' });
        expect(check('ADDRESS:' + app.profile.people[0]!.id)).toMatchObject({ state: 'PENDING', source: 'PROVIDER_SANDBOX', reason: 'provider_review' });
        // Answered checks are not asked again; the sanctions and identity checks are left alone.
        expect(await runtime.sweep()).toEqual({ checked: 0, failed: 0 });
        expect(census.calls).toHaveLength(2);
    });

    it('does nothing for other countries, drafts or expired consent', async () => {
        for (const overrides of [{ state: 'DRAFT' as const }, { consent: { actor: 'owner-fictional', version: 1, terms: 'test', at: '2026-12-15T09:00:00Z', external: true, expiresAt: '2026-12-16T09:00:00Z' } }]) {
            const { runtime, census } = setup(overrides);
            expect(await runtime.sweep()).toEqual({ checked: 0, failed: 0 });
            expect(census.calls).toHaveLength(0);
        }
        const { app, memory, runtime, census } = setup();
        await memory.repo.command(app.tenant, 'test', randomUUID(), 'ca', app.id, 'ca', async current => ({ app: { ...current!, profile: { ...current!.profile, country: 'CA' } }, event: { name: 'test', detail: {} } }));
        expect(await runtime.sweep()).toEqual({ checked: 0, failed: 0 });
        expect(census.calls).toHaveLength(0);
    });
});

describe('ZOIKO_ADDRESS for the UK (postcodes.io)', () => {
    const now = () => Date.parse('2026-12-17T09:00:00Z');
    const POSTCODE = { status: 200, result: { postcode: 'CB1 2JW', admin_district: 'Cambridge', admin_county: 'Cambridgeshire', parish: 'Cambridge, unparished area', admin_ward: 'Petersfield', region: 'East of England', country: 'England' } };
    const uk = (city: string, zip = 'CB1 2JW') => request({ country: 'GB', street: '1 Station Road', city, state: '', zip });

    it('passes a real postcode in the given town and sends only the postcode', async () => {
        const api = fakeCensus(() => ({ ok: true, body: POSTCODE }));
        const result = await new CensusAddressAdapter(api.fetcher, now).verify(uk('Cambridge', 'cb1 2jw'));
        expect(result).toMatchObject({ outcome: 'PASSED', provider: ADDRESS_PROVIDER_ID, reference: 'postcode_CB12JW', reason: 'address_matched' });
        expect(api.calls).toEqual(['https://api.postcodes.io/postcodes/CB12JW']);
    });

    it('sends an unknown postcode, a wrong town or a malformed postcode to a person', async () => {
        const unknown = await new CensusAddressAdapter(fakeCensus(() => ({ ok: false, status: 404, body: { status: 404, error: 'Postcode not found' } })).fetcher, now).verify(uk('Cambridge', 'ZZ99 9ZZ'));
        expect(unknown).toMatchObject({ outcome: 'PENDING', reason: 'provider_review', reference: 'postcode_unknown_chk_1' });
        const town = await new CensusAddressAdapter(fakeCensus(() => ({ ok: true, body: POSTCODE })).fetcher, now).verify(uk('Manchester'));
        expect(town).toMatchObject({ outcome: 'PENDING', reason: 'provider_review', reference: 'postcode_town_mismatch_chk_1' });
        const api = fakeCensus(() => ({ ok: true, body: POSTCODE }));
        expect(await new CensusAddressAdapter(api.fetcher, now).verify(uk('Cambridge', '12345'))).toMatchObject({ outcome: 'PENDING', reference: 'postcode_invalid_chk_1' });
        expect(api.calls).toHaveLength(0);
    });

    it('is unavailable when postcodes.io is down', async () => {
        const result = await new CensusAddressAdapter(fakeCensus(() => ({ ok: false, status: 503 })).fetcher, now).verify(uk('Cambridge'));
        expect(result).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'postcodes_unavailable' });
        expect(result.reference).toBeUndefined();
    });

    it('checks UK business and resident addresses through the worker', async () => {
        const clock = Date.parse('2026-12-17T09:00:00Z');
        const app = usApp(clock);
        app.profile.country = 'GB';
        app.profile.address = { line1: '1 Station Road', line2: '', city: 'Cambridge', region: '', postal: 'CB1 2JW' };
        app.profile.people[0]!.residenceCountry = 'GB';
        app.profile.people[0]!.address = { line1: '2 Mill Road', line2: '', city: 'Cambridge', region: '', postal: 'CB1 2JW' };
        expect(addressFor(app, app.checks[0]!)).toEqual({ country: 'GB', street: '1 Station Road', city: 'Cambridge', state: '', zip: 'CB1 2JW' });
        const memory = memoryRepository([app]);
        const api = fakeCensus(() => ({ ok: true, body: POSTCODE }));
        const runtime = new AddressCheckRuntime(memory.repo, () => [app.tenant], undefined, undefined, new CensusAddressAdapter(api.fetcher, () => clock), () => clock);
        expect(await runtime.sweep()).toEqual({ checked: 2, failed: 0 });
        expect(memory.app(app.id)!.checks.filter(c => c.kind === 'ADDRESS').map(c => c.state)).toEqual(['PASSED', 'PASSED']);
    });
});
