import { createHash } from 'node:crypto';
import { fetchList, ListFetchError } from './fetch.js';
import { ListFormatError, parseList } from './parse.js';
import { FRESHNESS_MS, MIN_SHARE_OF_PREVIOUS, REFRESH_INTERVAL_MS, SOURCES, type SourceDefinition } from './sources.js';
import type { SnapshotMeta, SnapshotStore } from './store.js';
import { LIST_SOURCES, type ListEntry, type ListSource, type ParsedList } from './types.js';

/** What changed in one source when a new snapshot became active (drives rescreening). */
export interface ListChange {
    source: ListSource;
    snapshot: SnapshotMeta;
    previous?: SnapshotMeta;
    /** Entries that are new or whose names, dates of birth or programmes changed. */
    changed: ListEntry[];
    /** Publisher identifiers no longer on the list. */
    removed: string[];
}
export type RefreshStatus = 'ACTIVATED' | 'UNCHANGED' | 'REJECTED' | 'FETCH_FAILED';
export interface RefreshResult { source: ListSource; status: RefreshStatus; reason?: string; change?: ListChange }

export interface ListsOptions {
    sources?: Record<ListSource, SourceDefinition>;
    transport?: typeof fetch;
    now?: () => number;
}

const fingerprint = (e: ListEntry) => createHash('sha256').update(JSON.stringify([e.kind, e.names, e.dobs, e.programs])).digest('hex');

export function diff(previous: ListEntry[], next: ListEntry[]): { changed: ListEntry[]; removed: string[] } {
    const before = new Map(previous.map(e => [e.uid, fingerprint(e)]));
    const after = new Set(next.map(e => e.uid));
    return { changed: next.filter(e => before.get(e.uid) !== fingerprint(e)), removed: [...before.keys()].filter(uid => !after.has(uid)) };
}

/**
 * The active official lists, held in memory and refreshed from the publishers.
 * A failed or implausible download never replaces the active snapshot; it is logged and retried later.
 */
export class SanctionsLists {
    private loaded = new Map<ListSource, { meta: SnapshotMeta; entries: ListEntry[] }>();
    private listeners: ((changes: ListChange[]) => void | Promise<void>)[] = [];
    private running?: Promise<RefreshResult[]>;
    private readonly sources: Record<ListSource, SourceDefinition>;
    private readonly now: () => number;

    constructor(private store: SnapshotStore, private options: ListsOptions = {}) {
        this.sources = options.sources ?? SOURCES;
        this.now = options.now ?? Date.now;
    }

    /** Loads the active snapshots from the database (at startup, and after another process refreshed). */
    async load() {
        for (const meta of await this.store.active()) {
            const held = this.loaded.get(meta.source);
            if (held?.meta.id === meta.id) { held.meta = meta; continue; }
            this.loaded.set(meta.source, { meta, entries: await this.store.entries(meta.id) });
        }
    }

    onChange(listener: (changes: ListChange[]) => void | Promise<void>) { this.listeners.push(listener); }

    private timer?: ReturnType<typeof setInterval>;
    /** Loads what is stored, refreshes now if anything is older than one interval, then every interval. */
    async start(intervalMs = REFRESH_INTERVAL_MS) {
        if (this.timer) return;
        const tick = () => { void this.refreshAll().catch(() => { /* Logged per source; the next tick retries. */ }); };
        this.timer = setInterval(tick, intervalMs);
        this.timer.unref();
        await this.load().catch(() => { /* An unreachable database shows as stale lists, never as a pass. */ });
        if (this.status().some(s => !s.verifiedAt || this.now() - Date.parse(s.verifiedAt) > intervalMs)) tick();
    }
    stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

    snapshot(source: ListSource) { return this.loaded.get(source); }

    /** Per source: active file, when the publisher last confirmed it, and whether it is fresh (36 h, Q44). */
    status() {
        return LIST_SOURCES.map(source => {
            const held = this.loaded.get(source)?.meta;
            const fresh = Boolean(held && this.now() - Date.parse(held.verifiedAt) <= FRESHNESS_MS);
            return { source, publisher: this.sources[source].publisher, snapshotId: held?.id ?? null, sha256: held?.sha256 ?? null, entryCount: held?.entryCount ?? 0, published: held?.published ?? null, verifiedAt: held?.verifiedAt ?? null, fresh };
        });
    }

    /** True only when every source has an active snapshot the publisher confirmed within 36 hours. */
    fresh() { return this.status().every(s => s.fresh); }

    async refreshAll(): Promise<RefreshResult[]> {
        this.running ??= (async () => {
            try {
                const results: RefreshResult[] = [];
                for (const source of LIST_SOURCES) results.push(await this.refresh(source));
                const changes = results.flatMap(r => r.change ? [r.change] : []);
                if (changes.length) for (const listener of this.listeners) await listener(changes);
                return results;
            } finally { this.running = undefined; }
        })();
        return this.running;
    }

    /** Activates an official file obtained another way (for example downloaded by hand), with the same checks. */
    async importFile(source: ListSource, bytes: Buffer): Promise<RefreshResult> {
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const result = await this.accept(source, bytes, { sha256 }, 'local-file');
        if (result.change) for (const listener of this.listeners) await listener([result.change]);
        return result;
    }

    private async refresh(source: ListSource): Promise<RefreshResult> {
        const def = this.sources[source];
        const held = this.loaded.get(source);
        let download;
        try {
            download = await fetchList(def, held ? { etag: held.meta.etag, lastModified: held.meta.lastModified } : {}, this.options.transport);
        } catch (e) {
            // Our own messages only: publisher redirect URLs can carry signed tokens.
            const reason = e instanceof ListFetchError ? e.message : source + ': transport error';
            await this.store.log(source, 'FETCH_FAILED', { reason });
            return { source, status: 'FETCH_FAILED', reason };
        }
        if (held && (download.status === 'NOT_MODIFIED' || download.sha256 === held.meta.sha256)) {
            await this.store.markVerified(held.meta.id);
            await this.store.log(source, 'UNCHANGED', { how: download.status === 'NOT_MODIFIED' ? 'not-modified' : 'same-content' }, held.meta);
            await this.load();
            return { source, status: 'UNCHANGED' };
        }
        if (download.status === 'NOT_MODIFIED') {
            await this.store.log(source, 'FETCH_FAILED', { reason: source + ': publisher said not modified but no snapshot is held' });
            return { source, status: 'FETCH_FAILED', reason: 'not-modified without a snapshot' };
        }
        return this.accept(source, download.body, download, 'publisher');
    }

    private async accept(source: ListSource, bytes: Buffer, file: { sha256: string; etag?: string; lastModified?: string }, origin: string): Promise<RefreshResult> {
        const def = this.sources[source];
        const held = this.loaded.get(source);
        let parsed: ParsedList;
        try { parsed = parseList(source, bytes); } catch (e) {
            const reason = e instanceof ListFormatError ? e.message : 'unreadable file';
            await this.store.log(source, 'REJECTED', { reason, origin, sha256: file.sha256 });
            return { source, status: 'REJECTED', reason };
        }
        const floor = Math.max(def.minEntries, held ? Math.ceil(held.meta.entryCount * MIN_SHARE_OF_PREVIOUS) : 0);
        if (parsed.entries.length < floor) {
            const reason = `only ${parsed.entries.length} entries (at least ${floor} expected)`;
            await this.store.log(source, 'REJECTED', { reason, origin, sha256: file.sha256 });
            return { source, status: 'REJECTED', reason };
        }
        const { changed, removed } = diff(held?.entries ?? [], parsed.entries);
        const snapshot = await this.store.activate(parsed, file, { origin, entries: parsed.entries.length, changed: changed.length, removed: removed.length, published: parsed.published ?? null });
        this.loaded.set(source, { meta: snapshot, entries: parsed.entries });
        return { source, status: 'ACTIVATED', change: { source, snapshot, previous: held?.meta, changed, removed } };
    }
}
