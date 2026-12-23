import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { installPgPoolErrorGuard } from '../src/database/poolErrorGuard.js';

describe('pg pool error guard (backend survives a PostgreSQL restart)', () => {
  it('logs an idle-client error on a pool without listeners instead of crashing, and leaves pool listeners in charge', async () => {
    const warnings: string[] = [];
    installPgPoolErrorGuard({ warn: (o, msg) => warnings.push(`${msg}:${JSON.stringify(o)}`) });
    installPgPoolErrorGuard({ warn: () => warnings.push('second install must be a no-op') });
    const pool = new Pool({ connectionString: 'postgres://nobody@127.0.0.1:1/none' });
    expect(() => pool.emit('error', new Error('Connection terminated unexpectedly'))).not.toThrow();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Connection terminated unexpectedly');

    const seen: Error[] = [];
    pool.on('error', e => seen.push(e));
    pool.emit('error', new Error('handled by owner'));
    expect(seen.map(e => e.message)).toEqual(['handled by owner']);
    expect(warnings).toHaveLength(1);
    pool.emit('connect', {});
    await pool.end();
  });
});
