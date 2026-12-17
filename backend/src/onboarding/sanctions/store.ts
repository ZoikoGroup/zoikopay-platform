import { gunzipSync, gzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import type { ListEntry, ListSource, ParsedList } from './types.js';

export interface SnapshotMeta {
    id: string;
    source: ListSource;
    sha256: string;
    etag?: string;
    lastModified?: string;
    published?: string;
    entryCount: number;
    fetchedAt: string;
    verifiedAt: string;
}
export type LogEvent = 'ACTIVATED' | 'UNCHANGED' | 'REJECTED' | 'FETCH_FAILED' | 'ALGORITHM';

/** Persistence for list snapshots. Global data: no tenant, no applicant information. */
export interface SnapshotStore {
    active(): Promise<SnapshotMeta[]>;
    entries(id: string): Promise<ListEntry[]>;
    /** Replaces the active snapshot for a source in one transaction; returns the new snapshot. */
    activate(list: ParsedList, file: { sha256: string; etag?: string; lastModified?: string }, detail: Record<string, unknown>): Promise<SnapshotMeta>;
    markVerified(id: string): Promise<void>;
    log(source: ListSource | 'ALL', event: LogEvent, detail: Record<string, unknown>, snapshot?: { id: string; sha256: string }): Promise<void>;
    lastLog(event: LogEvent): Promise<Record<string, unknown> | undefined>;
}

export const packEntries = (entries: ListEntry[]) => gzipSync(Buffer.from(JSON.stringify(entries)));
export const unpackEntries = (bytes: Buffer) => JSON.parse(gunzipSync(bytes).toString('utf8')) as ListEntry[];

type Row = { id: string; source: ListSource; sha256: string; etag: string | null; last_modified: string | null; published: string | null; entry_count: number; fetched_at: Date; verified_at: Date };
const meta = (r: Row): SnapshotMeta => ({ id: r.id, source: r.source, sha256: r.sha256, etag: r.etag ?? undefined, lastModified: r.last_modified ?? undefined, published: r.published ?? undefined, entryCount: r.entry_count, fetchedAt: r.fetched_at.toISOString(), verifiedAt: r.verified_at.toISOString() });

export class PgScreeningStore implements SnapshotStore {
    readonly pool: Pool;
    constructor(url: string) { this.pool = new Pool({ connectionString: url, max: 3, connectionTimeoutMillis: 5000, statement_timeout: 30000 }); }

    /** Same rule as the onboarding repository: never a superuser, RLS-bypassing or owning role. */
    async tx<T>(tenant: string | undefined, fn: (c: PoolClient) => Promise<T>): Promise<T> {
        const c = await this.pool.connect();
        try {
            await c.query('BEGIN');
            const flags = (await c.query("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0] as { rolsuper: boolean; rolbypassrls: boolean };
            if (flags.rolsuper || flags.rolbypassrls || (await c.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('screening','onboarding') AND c.relowner=current_user::regrole LIMIT 1")).rowCount)
                throw new Error('Use the dedicated non-owner sandbox database role');
            if (tenant !== undefined) await c.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
            const out = await fn(c);
            await c.query('COMMIT');
            return out;
        } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    }

    async active() {
        return this.tx(undefined, async c => ((await c.query("SELECT id,source,sha256,etag,last_modified,published,entry_count,fetched_at,verified_at FROM screening.snapshots WHERE status='ACTIVE' ORDER BY source")).rows as Row[]).map(meta));
    }
    async entries(id: string) {
        return this.tx(undefined, async c => {
            const row = (await c.query('SELECT entries FROM screening.snapshots WHERE id=$1', [id])).rows[0] as { entries: Buffer } | undefined;
            if (!row) throw new Error('Snapshot missing');
            return unpackEntries(row.entries);
        });
    }
    async activate(list: ParsedList, file: { sha256: string; etag?: string; lastModified?: string }, detail: Record<string, unknown>) {
        return this.tx(undefined, async c => {
            await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['screening-snapshot:' + list.source]);
            await c.query("UPDATE screening.snapshots SET status='SUPERSEDED',superseded_at=clock_timestamp() WHERE source=$1 AND status='ACTIVE'", [list.source]);
            const id = randomUUID();
            const row = (await c.query("INSERT INTO screening.snapshots(id,source,sha256,etag,last_modified,published,entry_count,entries,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE') RETURNING id,source,sha256,etag,last_modified,published,entry_count,fetched_at,verified_at",
                [id, list.source, file.sha256, file.etag ?? null, file.lastModified ?? null, list.published ?? null, list.entries.length, packEntries(list.entries)])).rows[0] as Row;
            await c.query("INSERT INTO screening.snapshot_log(source,event,snapshot_id,sha256,detail) VALUES($1,'ACTIVATED',$2,$3,$4)", [list.source, id, file.sha256, detail]);
            return meta(row);
        });
    }
    async markVerified(id: string) {
        await this.tx(undefined, c => c.query('UPDATE screening.snapshots SET verified_at=clock_timestamp() WHERE id=$1', [id]));
    }
    async log(source: ListSource | 'ALL', event: LogEvent, detail: Record<string, unknown>, snapshot?: { id: string; sha256: string }) {
        await this.tx(undefined, c => c.query('INSERT INTO screening.snapshot_log(source,event,snapshot_id,sha256,detail) VALUES($1,$2,$3,$4,$5)', [source, event, snapshot?.id ?? null, snapshot?.sha256 ?? null, detail]));
    }
    async lastLog(event: LogEvent) {
        return this.tx(undefined, async c => ((await c.query('SELECT detail FROM screening.snapshot_log WHERE event=$1 ORDER BY id DESC LIMIT 1', [event])).rows[0] as { detail: Record<string, unknown> } | undefined)?.detail);
    }
    close() { return this.pool.end(); }
}
