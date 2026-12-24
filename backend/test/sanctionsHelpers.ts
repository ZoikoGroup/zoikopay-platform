import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { SOURCES, type SourceDefinition } from '../src/onboarding/sanctions/sources.js';
import { packEntries, unpackEntries, type LogEvent, type SnapshotMeta, type SnapshotStore } from '../src/onboarding/sanctions/store.js';
import { LIST_SOURCES, type ListSource, type ParsedList } from '../src/onboarding/sanctions/types.js';
import { SanctionsLists } from '../src/onboarding/sanctions/lists.js';
import type { Alert, AlertRecords, AlertStatus, RecordedRun, RunInput, ScreeningRecords, StoredRun } from '../src/onboarding/sanctions/records.js';
import { personSchema, profileSchema } from '../src/onboarding/policy.js';
import type { Application } from '../src/onboarding/service.js';
import type { Repository } from '../src/onboarding/repository.js';

/** Fictional fixture files in each official format (made-up names only). */
export const fixtureFiles: Record<ListSource, string> = { OFAC_SDN: 'ofac-sdn.xml', OFAC_CONS: 'ofac-cons.xml', UK: 'uk.xml', UN: 'un.xml' };
export const fixture = (source: ListSource) => readFileSync(new URL('./fixtures/sanctions/' + fixtureFiles[source], import.meta.url));

/** The real source definitions pointed at a fake publisher, with fixture-sized limits. */
export function fixtureSources(): Record<ListSource, SourceDefinition> {
    const out = {} as Record<ListSource, SourceDefinition>;
    for (const [source, def] of Object.entries(SOURCES) as [ListSource, SourceDefinition][])
        out[source] = { ...def, url: 'https://lists.fixture.invalid/' + fixtureFiles[source], hosts: ['lists.fixture.invalid'], minEntries: 1 };
    return out;
}

/** A fake publisher: serves fixture bytes (or overrides), honours If-None-Match with a stable ETag. */
export function fakePublisher(overrides: Partial<Record<ListSource, Buffer | (() => Response)>> = {}) {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const transport = (async (input: URL | string, init?: RequestInit) => {
        const url = String(input);
        const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
        calls.push({ url, headers });
        const source = (Object.entries(fixtureFiles) as [ListSource, string][]).find(([, f]) => url.endsWith('/' + f))?.[0];
        if (!source) return new Response('missing', { status: 404 });
        const override = overrides[source];
        if (typeof override === 'function') return override();
        const body = override ?? fixture(source);
        const etag = '"' + createHash('sha256').update(body).digest('hex').slice(0, 16) + '"';
        if (headers['if-none-match'] === etag) return new Response(null, { status: 304 });
        return new Response(new Uint8Array(body), { status: 200, headers: { etag, 'content-length': String(body.length) } });
    }) as typeof fetch;
    return { transport, calls };
}

/** In-memory stand-in for PgScreeningStore's snapshot half. */
export class MemorySnapshotStore implements SnapshotStore {
    rows: (SnapshotMeta & { status: 'ACTIVE' | 'SUPERSEDED'; packed: Buffer })[] = [];
    logs: { source: string; event: LogEvent; detail: Record<string, unknown>; snapshotId?: string }[] = [];
    constructor(private now: () => number = Date.now) {}
    async active() { return this.rows.filter(r => r.status === 'ACTIVE').map(({ status: _s, packed: _p, ...m }) => ({ ...m })); }
    async entries(id: string) { const row = this.rows.find(r => r.id === id); if (!row) throw Error('missing'); return unpackEntries(row.packed); }
    async activate(list: ParsedList, file: { sha256: string; etag?: string; lastModified?: string }, detail: Record<string, unknown>) {
        for (const r of this.rows) if (r.source === list.source && r.status === 'ACTIVE') r.status = 'SUPERSEDED';
        const at = new Date(this.now()).toISOString();
        const meta: SnapshotMeta = { id: randomUUID(), source: list.source, sha256: file.sha256, etag: file.etag, lastModified: file.lastModified, published: list.published, entryCount: list.entries.length, fetchedAt: at, verifiedAt: at };
        this.rows.push({ ...meta, status: 'ACTIVE', packed: packEntries(list.entries) });
        this.logs.push({ source: list.source, event: 'ACTIVATED', detail, snapshotId: meta.id });
        return meta;
    }
    async markVerified(id: string) { const row = this.rows.find(r => r.id === id); if (row) row.verifiedAt = new Date(this.now()).toISOString(); }
    async log(source: ListSource | 'ALL', event: LogEvent, detail: Record<string, unknown>, snapshot?: { id: string; sha256: string }) { this.logs.push({ source, event, detail, snapshotId: snapshot?.id }); }
    async lastLog(event: LogEvent) { return [...this.logs].reverse().find(l => l.event === event)?.detail; }
}

/** Runs and alerts in memory, with the same one-open-alert-per-subject rule as PostgreSQL. */
export class MemoryScreeningRecords implements ScreeningRecords, AlertRecords {
    runs: (RunInput & { id: string; at: string })[] = [];
    alertList: Alert[] = [];
    constructor(private now: () => number = Date.now) {}
    async recordRun(run: RunInput): Promise<RecordedRun> {
        const runId = randomUUID();
        this.runs.push({ ...structuredClone(run), id: runId, at: new Date(this.now()).toISOString() });
        if (run.outcome !== 'POSSIBLE_MATCH') return { runId, alertIsNew: false };
        const open = await this.openAlert(run.tenant, run.applicationId, run.subject);
        if (open) return { runId, alertId: open.id, alertIsNew: false };
        const alert: Alert = { id: randomUUID(), tenant: run.tenant, applicationId: run.applicationId, runId, subject: run.subject, purpose: run.purpose, ...(run.checkId ? { checkId: run.checkId } : {}), status: 'OPEN', createdAt: new Date(this.now()).toISOString() };
        this.alertList.push(alert);
        return { runId, alertId: alert.id, alertIsNew: true };
    }
    async openAlert(tenant: string, applicationId: string, subject: string) {
        return this.alertList.find(a => a.tenant === tenant && a.applicationId === applicationId && a.subject === subject && a.status === 'OPEN');
    }
    async alerts(tenant: string, status?: AlertStatus) { return this.alertList.filter(a => a.tenant === tenant && (!status || a.status === status)).map(a => structuredClone(a)); }
    async alert(tenant: string, id: string) { const a = this.alertList.find(x => x.tenant === tenant && x.id === id); return a && structuredClone(a); }
    async run(tenant: string, id: string): Promise<StoredRun | undefined> {
        const r = this.runs.find(x => x.tenant === tenant && x.id === id);
        if (!r) return undefined;
        const { tenant: _t, ...rest } = structuredClone(r);
        return rest;
    }
    async decide(tenant: string, id: string, status: 'CLEARED' | 'CONFIRMED', actor: string, reason: string) {
        const a = this.alertList.find(x => x.tenant === tenant && x.id === id);
        if (a?.status === 'OPEN') Object.assign(a, { status, decidedBy: actor, decidedAt: new Date(this.now()).toISOString(), reason });
        return a && structuredClone(a);
    }
}

/** All four fixture lists loaded and fresh at the given clock. */
export async function fixtureLists(now: () => number = Date.now) {
    const store = new MemorySnapshotStore(now);
    const lists = new SanctionsLists(store, { sources: fixtureSources(), now });
    for (const source of LIST_SOURCES) await lists.importFile(source, fixture(source));
    return { store, lists };
}

/** A submitted TEST application with invented people, in the verification worker's eligible state. */
export function screeningApp(people: { name: string; dob?: string; nameParts?: { first: string; last: string } }[], clock: number, overrides: Partial<Application> = {}): Application {
    const persons = people.map(p => personSchema.parse({ id: randomUUID(), address: {}, roles: ['REPRESENTATIVE'], ...p }));
    const profile = profileSchema.parse({ country: 'IN', entity: 'INDIVIDUAL', legalName: 'Fictional Lantern Studio', gstApplies: false, address: {}, operatingAddress: null, category: '', people: persons, support: { address: null, showPhone: false }, bank: {}, capabilities: [], pep: null, complexOwnership: null, extras: { fraud: 'BASELINE', tax: false, climate: false } });
    return {
        id: randomUUID(), tenant: 'ten_fictional', legalEntity: 'le_fictional', owner: 'owner-fictional', version: 1, state: 'VERIFICATION_PENDING', profile, step: 'review', documents: [],
        checks: persons.flatMap(p => [
            { id: randomUUID(), slot: 'IDENTITY:' + p.id, kind: 'IDENTITY', state: 'UNAVAILABLE' as const, source: 'NOT_CONNECTED' as const, reason: 'fixture', binding: 'bound', attempts: 0 },
            { id: randomUUID(), slot: 'IDENTITY:' + p.id, kind: 'SANCTIONS', state: 'UNAVAILABLE' as const, source: 'NOT_CONNECTED' as const, reason: 'fixture', binding: 'bound', attempts: 0 },
        ]),
        binding: 'bound', consent: { actor: 'owner-fictional', version: 1, terms: 'test', at: new Date(clock).toISOString(), external: true, expiresAt: new Date(clock + 86400000).toISOString() },
        decisions: [], updated: new Date(clock).toISOString(), ...overrides,
    };
}

/** A repository over a few applications that records every audit event (name and detail). */
export function memoryRepository(apps: Application[]) {
    const byId = new Map(apps.map(a => [a.id, a]));
    const audit: { tenant: string; applicationId: string; actor: string; name: string; detail: Record<string, unknown> }[] = [];
    const keys = new Map<string, Application>();
    let queue = Promise.resolve();
    const pages: (string | null)[] = [];
    const repo: Repository = {
        get: async (t, id) => { const a = byId.get(id); return a && a.tenant === t ? structuredClone(a) : undefined; },
        // Like PgRepository: list() stops at 100; applicationsAfter() pages through everything in creation order.
        list: async t => [...byId.values()].filter(a => a.tenant === t).slice(0, 100).map(a => structuredClone(a)),
        applicationsAfter: async (t, cursor, limit = 100) => {
            pages.push(cursor ?? null);
            const all = [...byId.values()].filter(a => a.tenant === t);
            const from = cursor ? all.findIndex(a => a.id === cursor) + 1 : 0;
            const records = all.slice(from, from + limit).map(a => structuredClone(a));
            return { records, ...(from + limit < all.length ? { nextCursor: records.at(-1)?.id } : {}) };
        },
        history: async () => [],
        command: async (t, actor, key, _digest, id, _request, change) => {
            let result: Application | undefined;
            const run = async () => {
                const seen = keys.get(t + actor + key);
                if (seen) { result = structuredClone(seen); return; }
                const current = byId.get(id);
                const changed = await change(current && current.tenant === t ? structuredClone(current) : undefined);
                byId.set(id, changed.app);
                audit.push({ tenant: t, applicationId: id, actor, name: changed.event.name, detail: changed.event.detail });
                keys.set(t + actor + key, changed.app);
                result = structuredClone(changed.app);
            };
            const work = queue.then(run, run); queue = work.catch(() => {}); await work;
            if (!result) throw Error('missing'); return result;
        },
    };
    return { repo, audit, pages, app: (id: string) => byId.get(id) };
}
