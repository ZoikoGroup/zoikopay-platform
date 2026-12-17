/**
 * Rescreening approved, suspended and in-review applications (Q44 44.8). Invented people and
 * invented list entries only.
 */
import { describe, expect, it } from 'vitest';
import { SanctionsScreener } from '../src/onboarding/sanctions/adapter.js';
import type { ListChange } from '../src/onboarding/sanctions/lists.js';
import { ALGORITHM } from '../src/onboarding/sanctions/match.js';
import { RESCREEN_STATES, Rescreener, subjectsOf } from '../src/onboarding/sanctions/rescreen.js';
import { FRESHNESS_MS } from '../src/onboarding/sanctions/sources.js';
import type { ListEntry } from '../src/onboarding/sanctions/types.js';
import type { Application } from '../src/onboarding/service.js';
import { MemoryScreeningRecords, fixtureLists, memoryRepository, screeningApp } from './sanctionsHelpers.js';
import { ScreeningDispatcher } from '../src/onboarding/sanctions/dispatcher.js';
import { ZoikoSanctionsAdapter } from '../src/onboarding/sanctions/adapter.js';

const newEntry: ListEntry = { source: 'UK', uid: 'FIC0099', kind: 'INDIVIDUAL', names: [{ full: 'Amelia THORNBURY', type: 'PRIMARY', weak: false }], dobs: [], programs: ['Fictional'] };

async function setup(threshold?: number) {
    let clock = Date.parse('2026-12-17T09:00:00Z');
    const now = () => clock;
    const { store, lists } = await fixtureLists(now);
    const records = new MemoryScreeningRecords(now);
    const screener = new SanctionsScreener(lists, records, threshold);
    const make = (state: Application['state'], name: string, extra: Partial<Application['profile']> = {}) => {
        const a = screeningApp([{ name }], clock, { state });
        Object.assign(a.profile, extra);
        return a;
    };
    const apps = {
        approved: make('APPROVED', 'Amelia Thornbury'),
        suspended: make('SUSPENDED', 'Wrenfield Ashgrove'),
        inReview: make('UNDER_REVIEW', 'Ilyara Smith', { publicName: 'Corvanta Lumivex Holdings' }),
        draft: make('DRAFT', 'Torvald Quenbridge'),
        rejected: make('REJECTED', 'Torvald Quenbridge'),
    };
    const memory = memoryRepository(Object.values(apps));
    const rescreener = new Rescreener(memory.repo, screener, lists, store, () => ['ten_fictional'], now);
    const change = (changed: ListEntry[], previous = true): ListChange[] => {
        const held = lists.snapshot('UK')!;
        return [{ source: 'UK', snapshot: held.meta, ...(previous ? { previous: held.meta } : {}), changed, removed: [] }];
    };
    return { apps, memory, records, store, lists, rescreener, change, advance: (ms: number) => { clock += ms; } };
}

const runsFor = (s: Awaited<ReturnType<typeof setup>>, app: Application) => s.records.runs.filter(r => r.applicationId === app.id);

describe('rescreening', () => {
    it('screens approved, suspended and in-review applications fully on first start, then logs the algorithm', async () => {
        const s = await setup();
        await s.rescreener.catchUp();
        for (const app of [s.apps.approved, s.apps.suspended, s.apps.inReview]) {
            expect(runsFor(s, app).map(r => [r.subject, r.purpose])).toEqual(subjectsOf(app).map(x => [x.ref, 'RESCREEN']));
        }
        expect(runsFor(s, s.apps.draft)).toEqual([]);
        expect(runsFor(s, s.apps.rejected)).toEqual([]);
        // The suspended person and the in-review business are listed; both wait for a person.
        expect(s.records.alertList.map(a => [a.applicationId, a.subject, a.purpose, a.status])).toEqual([
            [s.apps.suspended.id, s.apps.suspended.profile.people[0]!.id, 'RESCREEN', 'OPEN'],
            [s.apps.inReview.id, 'business', 'RESCREEN', 'OPEN'],
        ]);
        expect(s.memory.app(s.apps.suspended.id)!.state).toBe('SUSPENDED');
        const events = s.memory.audit.filter(e => e.name === 'screening.rescreen.recorded');
        expect(events).toHaveLength(3);
        expect(events[0]!.detail).toMatchObject({ reason: 'algorithm', environment: 'TEST' });
        expect(JSON.stringify(s.memory.audit)).not.toMatch(/Thornbury|Ashgrove|Corvanta|Fictional Lantern/);
        expect(await s.store.lastLog('ALGORITHM')).toMatchObject({ algorithm: ALGORITHM, threshold: 85 });
        // Nothing more is owed.
        const before = s.records.runs.length;
        await s.rescreener.catchUp();
        expect(s.records.runs).toHaveLength(before);
    });

    it('rescreens everything again when the threshold changes', async () => {
        const s = await setup();
        await s.rescreener.catchUp();
        const before = s.records.runs.length;
        const tuned = new Rescreener(s.memory.repo, new SanctionsScreener(s.lists, s.records, 80), s.lists, s.store, () => ['ten_fictional']);
        await tuned.catchUp();
        expect(s.records.runs.length).toBe(before * 2);
        expect(s.records.runs.at(-1)!.threshold).toBe(80);
    });

    it('screens only against changed entries when a list changes, and raises an alert on an approved merchant', async () => {
        const s = await setup();
        await s.rescreener.catchUp();
        const before = s.records.runs.length;
        await s.rescreener.onListChange(s.change([newEntry]));
        const fresh = s.records.runs.slice(before);
        expect(fresh).toHaveLength(before);
        const hit = fresh.find(r => r.outcome === 'POSSIBLE_MATCH')!;
        expect(hit).toMatchObject({ applicationId: s.apps.approved.id, purpose: 'RESCREEN' });
        expect(hit.candidates.map(c => c.uid)).toEqual(['FIC0099']);
        // Others are clear against the change; their earlier alerts are untouched.
        expect(fresh.filter(r => r.outcome !== 'POSSIBLE_MATCH').every(r => r.outcome === 'CLEAR')).toBe(true);
        expect(s.records.alertList.filter(a => a.status === 'OPEN')).toHaveLength(3);
        // An approval is never withdrawn automatically.
        expect(s.memory.app(s.apps.approved.id)!.state).toBe('APPROVED');
        expect(s.memory.audit.at(-1)!.detail).toMatchObject({ reason: 'list_change', changedEntries: 1 });
    });

    it('does nothing for a change with no changed entries', async () => {
        const s = await setup();
        await s.rescreener.catchUp();
        const before = s.records.runs.length;
        await s.rescreener.onListChange(s.change([]));
        expect(s.records.runs).toHaveLength(before);
    });

    it('owes a full rescreen for a change that came while the lists were stale', async () => {
        const s = await setup();
        await s.rescreener.catchUp();
        const before = s.records.runs.length;
        s.advance(FRESHNESS_MS + 1);
        await s.rescreener.onListChange(s.change([newEntry]));
        await s.rescreener.catchUp();
        expect(s.records.runs).toHaveLength(before);
        for (const source of ['OFAC_SDN', 'OFAC_CONS', 'UK', 'UN'] as const) await s.lists.importFile(source, (await import('./sanctionsHelpers.js')).fixture(source));
        await s.rescreener.catchUp();
        expect(s.records.runs.length).toBe(before * 2);
        expect(s.memory.audit.at(-1)!.detail).toMatchObject({ reason: 'full' });
    });

    it('rescreens fully when a list is seen for the first time', async () => {
        const s = await setup();
        await s.rescreener.catchUp();
        const before = s.records.runs.length;
        await s.rescreener.onListChange(s.change([newEntry], false));
        expect(s.records.runs.length).toBe(before * 2);
    });

    it('covers exactly the approved, suspended and in-review states', () => {
        expect([...RESCREEN_STATES].sort()).toEqual(['APPROVED', 'INFORMATION_REQUIRED', 'SUSPENDED', 'UNDER_REVIEW', 'VERIFICATION_PENDING']);
    });

    it('reads every application of a tenant, page by page, not only the first 100', async () => {
        const clock = Date.parse('2026-12-17T09:00:00Z');
        const { store, lists } = await fixtureLists(() => clock);
        const records = new MemoryScreeningRecords(() => clock);
        const screener = new SanctionsScreener(lists, records);
        const approved = Array.from({ length: 250 }, () => screeningApp([{ name: 'Amelia Thornbury' }], clock, { state: 'APPROVED' }));
        const memory = memoryRepository(approved);
        expect(await memory.repo.list('ten_fictional')).toHaveLength(100);
        const rescreener = new Rescreener(memory.repo, screener, lists, store, () => ['ten_fictional'], () => clock);
        await rescreener.catchUp();
        expect(new Set(records.runs.map(r => r.applicationId)).size).toBe(250);
        expect(memory.pages).toEqual([null, approved[99]!.id, approved[199]!.id]);
        // The last application, on the third page, was rescreened and audited.
        expect(memory.audit.filter(e => e.applicationId === approved[249]!.id).map(e => e.name)).toEqual(['screening.rescreen.recorded']);
    });

    it('lets the onboarding sweep reach applications after the first 100 too', async () => {
        const clock = Date.parse('2026-12-17T09:00:00Z');
        const { lists } = await fixtureLists(() => clock);
        const records = new MemoryScreeningRecords(() => clock);
        const apps = Array.from({ length: 120 }, () => screeningApp([{ name: 'Amelia Thornbury' }], clock));
        const memory = memoryRepository(apps);
        const dispatcher = new ScreeningDispatcher(memory.repo, new ZoikoSanctionsAdapter(new SanctionsScreener(lists, records), () => clock), lists, records, () => ['ten_fictional'], () => clock);
        dispatcher.pageSize = 50;
        expect(await dispatcher.sweep()).toEqual({ status: 'DONE', screened: 120, failed: 0 });
        expect(memory.app(apps[119]!.id)!.checks.find(c => c.kind === 'SANCTIONS')!.state).toBe('PASSED');
        expect(memory.pages).toHaveLength(3);
    });
});
