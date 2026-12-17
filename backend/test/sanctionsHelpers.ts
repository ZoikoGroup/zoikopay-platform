import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { SOURCES, type SourceDefinition } from '../src/onboarding/sanctions/sources.js';
import { packEntries, unpackEntries, type LogEvent, type SnapshotMeta, type SnapshotStore } from '../src/onboarding/sanctions/store.js';
import type { ListSource, ParsedList } from '../src/onboarding/sanctions/types.js';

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
