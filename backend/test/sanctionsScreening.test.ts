/**
 * ZOIKO_SANCTIONS adapter and dispatcher (Q44). Invented people only; the fixture lists hold
 * invented entries. Nothing here reaches a network or a real provider.
 */
import { describe, expect, it } from 'vitest';
import { PROVIDER_ID, SanctionsScreener, ZoikoSanctionsAdapter, subjectFor } from '../src/onboarding/sanctions/adapter.js';
import { SCREENING_ACTOR, ScreeningDispatcher, sumsubSanctionsConflict } from '../src/onboarding/sanctions/dispatcher.js';
import { FRESHNESS_MS } from '../src/onboarding/sanctions/sources.js';
import type { Application } from '../src/onboarding/service.js';
import { MemoryScreeningRecords, fixtureLists, memoryRepository, screeningApp } from './sanctionsHelpers.js';

async function setup(people: Parameters<typeof screeningApp>[0], overrides: Partial<Application> = {}) {
    let clock = Date.parse('2026-12-17T09:00:00Z');
    const now = () => clock;
    const { lists } = await fixtureLists(now);
    const records = new MemoryScreeningRecords(now);
    const screener = new SanctionsScreener(lists, records);
    const adapter = new ZoikoSanctionsAdapter(screener, now);
    const app = screeningApp(people, clock, overrides);
    const memory = memoryRepository([app]);
    const dispatcher = new ScreeningDispatcher(memory.repo, adapter, lists, records, () => [app.tenant, app.tenant], now);
    const sanctionsCheck = (person = 0) => {
        const current = memory.app(app.id)!;
        const slot = 'IDENTITY:' + current.profile.people[person]!.id;
        return current.checks.find(c => c.kind === 'SANCTIONS' && c.slot === slot)!;
    };
    return { app, memory, records, lists, adapter, screener, dispatcher, sanctionsCheck, advance: (ms: number) => { clock += ms; }, now };
}

describe('ZOIKO_SANCTIONS through the verification worker', () => {
    it('passes a clear person only after a real screening, and audits it without the name', async () => {
        const s = await setup([{ name: 'Amelia Thornbury', dob: '1984-02-29' }]);
        expect(await s.dispatcher.sweep()).toEqual({ status: 'DONE', screened: 1, failed: 0 });
        const check = s.sanctionsCheck();
        expect(check).toMatchObject({ state: 'PASSED', source: 'PROVIDER_SANDBOX', reason: 'clear' });
        expect(check.reference).toBe('zsr_' + s.records.runs[0]!.id);
        expect(s.records.runs[0]).toMatchObject({ purpose: 'ONBOARDING', outcome: 'CLEAR', algorithm: 'ZP_NAME_DOB_1', threshold: 85, subjectKind: 'PERSON', checkId: check.id, binding: 'bound' });
        expect(s.records.runs[0]!.snapshots.map(x => x.source)).toEqual(['OFAC_SDN', 'OFAC_CONS', 'UK', 'UN']);
        expect(s.memory.audit.map(a => a.name)).toEqual(['verification.attempt.started', 'verification.attempt.completed', 'screening.result.recorded']);
        const recorded = s.memory.audit.at(-1)!;
        expect(recorded.actor).toBe(SCREENING_ACTOR);
        expect(recorded.detail).toMatchObject({ runId: s.records.runs[0]!.id, checkId: check.id, outcome: 'CLEAR', purpose: 'ONBOARDING', environment: 'TEST' });
        const stored = JSON.stringify([s.records.runs, s.memory.audit]);
        expect(stored).not.toMatch(/Thornbury|Amelia|1984-02-29/);
        // The IDENTITY check belongs to another provider and is untouched.
        expect(s.memory.app(s.app.id)!.checks.find(c => c.kind === 'IDENTITY')).toMatchObject({ state: 'UNAVAILABLE', attempts: 0 });
    });

    it('sends a possible match to a person, opens one alert and never fails or rejects', async () => {
        const s = await setup([{ name: 'Torvold Quenbrige', dob: '1971-03-14' }]);
        await s.dispatcher.sweep();
        expect(s.sanctionsCheck()).toMatchObject({ state: 'PENDING', source: 'PROVIDER_SANDBOX' });
        expect(s.memory.app(s.app.id)!.state).toBe('VERIFICATION_PENDING');
        expect(s.records.alertList).toHaveLength(1);
        expect(s.records.alertList[0]).toMatchObject({ status: 'OPEN', purpose: 'ONBOARDING', checkId: s.sanctionsCheck().id });
        expect(s.records.runs[0]!.candidates[0]).toMatchObject({ source: 'OFAC_SDN', uid: '900001', score: 100 });
        expect(s.memory.audit.at(-1)!.detail).toMatchObject({ outcome: 'POSSIBLE_MATCH', alertId: s.records.alertList[0]!.id, alertIsNew: true });
        // While the alert is open the check is not screened again, however long the wait.
        s.advance(60 * 60 * 1000);
        expect(await s.dispatcher.sweep()).toMatchObject({ screened: 0 });
        expect(s.records.runs).toHaveLength(1);
    });

    it('screens every name the application gives for a person', async () => {
        const s = await setup([{ name: 'T. Q. Lantern', nameParts: { first: 'Torvald', last: 'Quenbridge' } }]);
        await s.dispatcher.sweep();
        expect(s.sanctionsCheck().state).toBe('PENDING');
    });

    it('does not spend attempts while the lists are stale', async () => {
        const s = await setup([{ name: 'Amelia Thornbury' }]);
        s.advance(FRESHNESS_MS + 1);
        expect(await s.dispatcher.sweep()).toEqual({ status: 'LISTS_STALE', screened: 0, failed: 0 });
        expect(s.sanctionsCheck()).toMatchObject({ state: 'UNAVAILABLE', attempts: 0 });
        expect(s.records.runs).toHaveLength(0);
    });

    it('leaves applications that are not in review alone', async () => {
        for (const state of ['DRAFT', 'INFORMATION_REQUIRED', 'APPROVED', 'REJECTED', 'SUSPENDED'] as const) {
            const s = await setup([{ name: 'Amelia Thornbury' }], { state });
            expect(await s.dispatcher.sweep()).toMatchObject({ status: 'DONE', screened: 0 });
            expect(s.memory.audit).toHaveLength(0);
        }
    });

    it('skips applications whose external verification consent has expired', async () => {
        const s = await setup([{ name: 'Amelia Thornbury' }]);
        s.advance(86400000 + 1); // consent lasts a day; the lists are still fresh (36 h)
        expect(s.lists.fresh()).toBe(true);
        expect(await s.dispatcher.sweep()).toMatchObject({ status: 'DONE', screened: 0 });
        expect(s.sanctionsCheck().attempts).toBe(0);
    });

    it('refuses to run when another provider may decide SANCTIONS', async () => {
        const s = await setup([{ name: 'Amelia Thornbury' }]);
        s.dispatcher.refuse('Sumsub covers SANCTIONS');
        expect(await s.dispatcher.sweep()).toMatchObject({ status: 'REFUSED', screened: 0 });
        expect(s.sanctionsCheck().attempts).toBe(0);
    });
});

describe('ZOIKO_SANCTIONS adapter', () => {
    const request = (reference: string) => ({ reference, binding: 'bound', check: 'SANCTIONS', subject: 'IDENTITY:x', testDataOnly: true as const, consent: { version: 1, expiresAt: '2099-01-01T00:00:00Z' } });

    it('is a TEST sandbox adapter for SANCTIONS only and takes no callbacks', async () => {
        const s = await setup([{ name: 'Amelia Thornbury' }]);
        expect([s.adapter.id, s.adapter.environment, s.adapter.checks]).toEqual([PROVIDER_ID, 'sandbox', ['SANCTIONS']]);
        expect(() => s.adapter.verifyCallback()).toThrow(/no callbacks/);
    });

    it('gives no reference for a check it was not prepared for, so the worker cannot trust it', async () => {
        const s = await setup([{ name: 'Amelia Thornbury' }]);
        const r = await s.adapter.verify(request('unknown-check'));
        expect(r).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'subject_not_prepared' });
        expect(r.reference).toBeUndefined();
        expect(s.records.runs).toHaveLength(0);
    });

    it('is UNAVAILABLE, never PASSED, without a name or with stale lists', async () => {
        const s = await setup([{ name: '' }]);
        s.adapter.prepare('c1', { tenant: s.app.tenant, applicationId: s.app.id, binding: 'bound', subject: subjectFor(s.app, s.sanctionsCheck().slot) });
        expect(await s.adapter.verify(request('c1'))).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'no_name' });
        s.adapter.prepare('c2', { tenant: s.app.tenant, applicationId: s.app.id, binding: 'bound', subject: { ref: 'p', kind: 'PERSON', names: ['Amelia Thornbury'] } });
        s.advance(FRESHNESS_MS + 1);
        const stale = await s.adapter.verify(request('c2'));
        expect(stale).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'lists_stale' });
        expect(stale.reference).toMatch(/^zsr_/);
        expect(s.records.runs.map(r => r.outcome)).toEqual(['UNAVAILABLE', 'UNAVAILABLE']);
    });

    it('refuses a result for another binding', async () => {
        const s = await setup([{ name: 'Amelia Thornbury' }]);
        s.adapter.prepare('c1', { tenant: s.app.tenant, applicationId: s.app.id, binding: 'bound', subject: { ref: 'p', kind: 'PERSON', names: ['Amelia Thornbury'] } });
        expect(await s.adapter.verify({ ...request('c1'), binding: 'other' })).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'subject_not_prepared' });
    });

    it('screens again on inquiry instead of assuming an earlier answer', async () => {
        const s = await setup([{ name: 'Amelia Thornbury' }]);
        s.adapter.prepare('c1', { tenant: s.app.tenant, applicationId: s.app.id, binding: 'bound', subject: { ref: 'p', kind: 'PERSON', names: ['Amelia Thornbury'] } });
        await s.adapter.verify(request('c1'));
        const again = await s.adapter.inquire('c1');
        expect(again).toMatchObject({ outcome: 'PASSED' });
        expect(s.records.runs).toHaveLength(2);
        expect(s.adapter.release('c1')?.run.runId).toBe(s.records.runs[1]!.id);
        expect(await s.adapter.inquire('c1')).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'subject_not_prepared' });
    });

    it('screens the business by its legal and public names', async () => {
        const s = await setup([{ name: 'Amelia Thornbury' }]);
        const app = structuredClone(s.app);
        app.profile.legalName = 'Fictional Lantern Studio';
        app.profile.publicName = 'Corvanta Lumivex Holdings';
        expect(subjectFor(app, 'BUSINESS:business')).toEqual({ ref: 'business', kind: 'BUSINESS', names: ['Fictional Lantern Studio', 'Corvanta Lumivex Holdings'] });
        const screening = await s.screener.screen({ tenant: app.tenant, applicationId: app.id, subject: subjectFor(app, 'BUSINESS:business'), purpose: 'RESCREEN' });
        expect(screening).toMatchObject({ outcome: 'POSSIBLE_MATCH', purpose: 'RESCREEN' });
        expect(screening.candidates[0]).toMatchObject({ source: 'OFAC_CONS', uid: '800002' });
    });
});

describe('only one provider decides SANCTIONS', () => {
    const config = (coverage: Record<string, string[]>) => JSON.stringify({
        environment: 'sandbox', tokenFile: '/run/fictional/token', secretFile: '/run/fictional/secret', webhookSecretFile: '/run/fictional/webhook',
        tenants: ['ten_fictional'], approvedFictionalApplications: ['00000000-0000-4000-8000-000000000001'], individualLevel: 'basic', businessLevel: 'kyb',
        coverage, policyApprovalReference: 'fictional-approval-1', hostedOrigins: ['https://api.sumsub.com'], biometricCapture: false, countries: ['GB'],
        sandboxConfirmation: { method: 'DASHBOARD_SANDBOX_MODE', confirmedBy: 'fictional operator', confirmedAt: '2026-12-01' },
    });

    it('allows screening when no Sumsub configuration is set or it leaves SANCTIONS alone', async () => {
        expect(await sumsubSanctionsConflict(undefined)).toBeUndefined();
        expect(await sumsubSanctionsConflict('/run/fictional/sumsub.json', async () => config({ basic: ['IDENTITY'] }))).toBeUndefined();
    });

    it('refuses when Sumsub covers SANCTIONS or its configuration cannot be read', async () => {
        expect(await sumsubSanctionsConflict('/run/fictional/sumsub.json', async () => config({ basic: ['IDENTITY', 'SANCTIONS'] }))).toMatch(/also covers SANCTIONS/);
        expect(await sumsubSanctionsConflict('/run/fictional/sumsub.json', async () => { throw new Error('unreadable'); })).toMatch(/could not be read/);
        expect(await sumsubSanctionsConflict('/run/fictional/sumsub.json', async () => '{"environment":"live"}')).toMatch(/could not be read/);
    });
});
