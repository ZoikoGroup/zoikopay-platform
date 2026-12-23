/**
 * Write-through persistence for the TEST kit on Node's built-in SQLite (node:sqlite). One table per collection,
 * each row `id TEXT PRIMARY KEY, json TEXT`. The service keeps its Maps as the working set; `sync()` writes every
 * record whose JSON changed since the last write, inside one transaction. ':memory:' keeps nothing.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const COLLECTIONS = [
  'accounts', 'sessions', 'orgs', 'workspaces', 'subscriptions', 'invoices', 'receipts',
  'processed_events', 'promo_redemptions', 'outbox', 'events', 'meta',
] as const;
export type Collection = typeof COLLECTIONS[number];

export class KitStore {
  private readonly db: DatabaseSync;
  /** Last JSON written per collection/id, so unchanged records are not rewritten. */
  private readonly written = new Map<string, string>();

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    for (const c of COLLECTIONS) this.db.exec(`CREATE TABLE IF NOT EXISTS ${c} (id TEXT PRIMARY KEY, json TEXT NOT NULL)`);
  }

  load<T>(c: Collection): Array<[string, T]> {
    const rows = this.db.prepare(`SELECT id, json FROM ${c} ORDER BY rowid`).all() as Array<{ id: string; json: string }>;
    for (const r of rows) this.written.set(`${c}\u0000${r.id}`, r.json);
    return rows.map(r => [r.id, JSON.parse(r.json) as T]);
  }

  /** Writes changed records of every collection in one transaction. */
  sync(snapshot: Array<[Collection, Iterable<[string, unknown]>]>): void {
    const changes: Array<[Collection, string, string]> = [];
    for (const [c, entries] of snapshot) {
      for (const [id, value] of entries) {
        const json = JSON.stringify(value);
        if (this.written.get(`${c}\u0000${id}`) !== json) changes.push([c, id, json]);
      }
    }
    if (!changes.length) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [c, id, json] of changes) {
        this.db.prepare(`INSERT INTO ${c} (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json`).run(id, json);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    for (const [c, id, json] of changes) this.written.set(`${c}\u0000${id}`, json);
  }

  close(): void { this.db.close(); }
}
