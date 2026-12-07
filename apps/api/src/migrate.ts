import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TenantDatabase, hash } from '@zoiko/shared-kernel';
export async function migrate(connectionString: string, directory = resolve('db/pilot-migrations')) {
    const url = new URL(connectionString);
    if (!['localhost', '127.0.0.1', 'postgres'].includes(url.hostname) || !url.pathname.endsWith('/zoikopay_pilot'))
        throw new Error('Migration restricted to the separate local pilot database');
    const db = new TenantDatabase('control', connectionString);
    const client = await db.pool.connect();
    try {
        const version = await client.query('SHOW server_version_num');
        if (Number(version.rows[0].server_version_num) < 160000 || Number(version.rows[0].server_version_num) >= 170000)
            throw new Error('Pilot requires PostgreSQL 16');
        await client.query('SELECT pg_advisory_lock(492049)');
        await client.query('CREATE TABLE IF NOT EXISTS public.pilot_migrations(name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
        const names = (await readdir(directory)).filter(n => n.endsWith('.sql')).sort();
        const history = await client.query('SELECT name,checksum FROM public.pilot_migrations ORDER BY name');
        for (const row of history.rows) {
            if (!names.includes(row.name) || hash(await readFile(resolve(directory, row.name), 'utf8')) !== row.checksum)
                throw new Error(`Missing or changed applied migration: ${row.name}`);
        }
        const last = history.rows.at(-1)?.name;
        if (last && names.some(name => name < last && !history.rows.some(row => row.name === name)))
            throw new Error('Out-of-order pilot migration');
        for (const name of names) {
            const content = await readFile(resolve(directory, name), 'utf8');
            const checksum = hash(content);
            const previous = await client.query('SELECT checksum FROM public.pilot_migrations WHERE name=$1', [name]);
            if (previous.rows[0]) {
                if (previous.rows[0].checksum !== checksum)
                    throw new Error(`Changed applied migration: ${name}`);
                continue;
            }
            await client.query('BEGIN');
            try {
                await client.query(content);
                await client.query('INSERT INTO public.pilot_migrations(name,checksum) VALUES($1,$2)', [name, checksum]);
                await client.query('COMMIT');
            }
            catch (error) {
                await client.query('ROLLBACK');
                throw error;
            }
        }
    }
    finally {
        await client.query('SELECT pg_advisory_unlock(492049)');
        client.release();
        await db.close();
    }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    await migrate(process.env.PILOT_MIGRATION_URL ?? 'postgres://pilot_admin:local-dev-only-admin@localhost:55433/zoikopay_pilot');
    console.info('Pilot migrations verified');
}
