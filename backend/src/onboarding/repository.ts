import { lstatSync, readFileSync } from 'node:fs';
import { Pool, type PoolClient } from 'pg';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { AppError } from '../types/errors.js';
import type { Application } from './service.js';
export interface Event {
    name: string;
    detail: Record<string, unknown>;
}
export interface PageOptions { owner?: string; legalEntityIds: string[]; cursor?: string; limit?: number; state?: string }
export interface RegistrationScope { legalEntity: string }
export interface Repository {
    openApplication?(tenant: string, owner: string, legalEntityIds: string[]): Promise<Application | undefined>;
    applicationPage?(tenant: string, options: PageOptions): Promise<{ records: Application[]; nextCursor?: string }>;
    list(tenant: string): Promise<Application[]>;
    /** Every application of a tenant in creation order, one page at a time (background jobs such as sanctions rescreening). */
    applicationsAfter?(tenant: string, cursor?: string, limit?: number): Promise<{ records: Application[]; nextCursor?: string }>;
    get(tenant: string, id: string): Promise<Application | undefined>;
    command(tenant: string, actor: string, key: string, digest: string, id: string, request: string, change: (current: Application | undefined) => Promise<{
        app: Application;
        event: Event;
    }>, registration?: RegistrationScope): Promise<Application>;
    history(tenant: string, id: string, after: number): Promise<Record<string, unknown>[]>;
}
export function cipher(key: string) {
    if (!/^[a-fA-F0-9]{64}$/.test(key) || /^0+$/.test(key))
        throw new Error('A private 32-byte ONBOARDING_DATA_KEY is required');
    const bytes = Buffer.from(key, 'hex');
    return { seal(value: unknown, aad: string) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', bytes, iv); c.setAAD(Buffer.from(aad)); const body = Buffer.concat([c.update(JSON.stringify(value)), c.final()]); return [iv, c.getAuthTag(), body].map(x => x.toString('base64url')).join('.'); }, open<T>(value: string, aad: string): T { const [iv, tag, body] = value.split('.').map(x => Buffer.from(x, 'base64url')); if (!iv || !tag || !body)
            throw Error('Invalid encrypted envelope'); const c = createDecipheriv('aes-256-gcm', bytes, iv); c.setAAD(Buffer.from(aad)); c.setAuthTag(tag); return JSON.parse(Buffer.concat([c.update(body), c.final()]).toString()) as T; } };
}
export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class PgRepository implements Repository {
    private pool: Pool;
    private crypto: ReturnType<typeof cipher>;
    constructor(url: string, key: string) { this.pool = new Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5000, statement_timeout: 10000 }); this.crypto = cipher(key); }
    private async tx<T>(tenant: string, fn: (client: PoolClient) => Promise<T>) { const c = await this.pool.connect(); try {
        await c.query('BEGIN');
        const flags = (await c.query("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0] as {
            rolsuper: boolean;
            rolbypassrls: boolean;
        };
        if (flags.rolsuper || flags.rolbypassrls || (await c.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='onboarding' AND c.relowner=current_user::regrole LIMIT 1")).rowCount)
            throw new AppError(503, 'INVALID_STATE', 'Use a dedicated non-owner sandbox database role');
        await c.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
        const result = await fn(c);
        await c.query('COMMIT');
        return result;
    }
    catch (e) {
        await c.query('ROLLBACK');
        throw e;
    }
    finally {
        c.release();
    } }
    async applicationPage(t: string, options: PageOptions) {
        const limit = Math.max(1, Math.min(100, options.limit ?? 20));
        return this.tx(t, async c => {
            const values = [t, options.owner ?? null, options.legalEntityIds, options.cursor ?? null, options.state ?? null, limit + 1];
            const rows = (await c.query(`SELECT id,cipher FROM onboarding.applications a WHERE tenant_id=$1 AND ($2::text IS NULL OR owner_sub=$2) AND legal_entity_id=ANY($3::text[]) AND ($5::text IS NULL OR state=$5) AND ($4::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM onboarding.applications WHERE tenant_id=$1 AND id=$4::uuid AND ($2::text IS NULL OR owner_sub=$2) AND legal_entity_id=ANY($3::text[]))) ORDER BY created_at DESC,id DESC LIMIT $6`, values)).rows as { id: string; cipher: string }[];
            return { records: rows.slice(0, limit).map(row => this.crypto.open<Application>(row.cipher, t + ':' + row.id)), nextCursor: rows.length > limit ? rows[limit - 1]?.id : undefined };
        });
    }
    async get(t: string, id: string) { return this.tx(t, async (c) => { const row = (await c.query('SELECT cipher FROM onboarding.applications WHERE tenant_id=$1 AND id=$2', [t, id])).rows[0] as {
        cipher: string;
    } | undefined; return row ? this.crypto.open<Application>(row.cipher, t + ':' + id) : undefined; }); }
    async list(t: string) { return this.tx(t, async (c) => ((await c.query('SELECT id,cipher FROM onboarding.applications WHERE tenant_id=$1 ORDER BY updated_at DESC LIMIT 100', [t])).rows as {
        id: string;
        cipher: string;
    }[]).map(x => this.crypto.open<Application>(x.cipher, t + ':' + x.id))); }
    async applicationsAfter(t: string, cursor?: string, limit = 100) {
        const size = Math.max(1, Math.min(100, limit));
        return this.tx(t, async c => {
            // Creation order, not update order: a job that updates what it reads must not skip or repeat applications.
            const rows = (await c.query('SELECT id,cipher FROM onboarding.applications a WHERE tenant_id=$1 AND ($2::uuid IS NULL OR (created_at,id)>(SELECT created_at,id FROM onboarding.applications WHERE tenant_id=$1 AND id=$2::uuid)) ORDER BY created_at,id LIMIT $3', [t, cursor ?? null, size + 1])).rows as { id: string; cipher: string }[];
            return { records: rows.slice(0, size).map(row => this.crypto.open<Application>(row.cipher, t + ':' + row.id)), nextCursor: rows.length > size ? rows[size - 1]?.id : undefined };
        });
    }
    async openApplication(t: string, owner: string, entities: string[]) {
        return this.tx(t, async c => {
            const row = (await c.query("SELECT id,cipher FROM onboarding.applications WHERE tenant_id=$1 AND owner_sub=$2 AND legal_entity_id=ANY($3::text[]) AND state IN ('DRAFT','INFORMATION_REQUIRED') ORDER BY updated_at DESC,id DESC LIMIT 1", [t,owner,entities])).rows[0] as {id:string;cipher:string} | undefined;
            return row ? this.crypto.open<Application>(row.cipher,t+':'+row.id) : undefined;
        });
    }
    async command(t: string, actor: string, key: string, digest: string, id: string, request: string, change: (a: Application | undefined) => Promise<{
        app: Application;
        event: Event;
    }>, registration?: RegistrationScope) {
        return this.tx(t, async (c) => {
            if (registration) await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['registration:'+t+':'+registration.legalEntity]);
            await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [t + ':' + actor + ':' + key]);
            const old = (await c.query('SELECT digest,response_cipher FROM onboarding.commands WHERE tenant_id=$1 AND actor_sub=$2 AND key=$3', [t, actor, key])).rows[0] as {
                digest: string;
                response_cipher: string;
            } | undefined;
            if (old) {
                if (old.digest !== digest)
                    throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This command key was already used for a different request');
                return this.crypto.open<Application>(old.response_cipher, t + ':command:' + actor + ':' + key);
            }
            if (registration) {
                const existing = (await c.query("SELECT id,cipher,owner_sub FROM onboarding.applications WHERE tenant_id=$1 AND legal_entity_id=$2 AND state IN ('DRAFT','INFORMATION_REQUIRED') ORDER BY updated_at DESC,id DESC LIMIT 1 FOR UPDATE", [t,registration.legalEntity])).rows[0] as {id:string;cipher:string;owner_sub:string} | undefined;
                if (existing) {
                    if (existing.owner_sub !== actor) throw new AppError(409,'INVALID_STATE','Registration is already in progress','An existing registration is managed by another owner. Contact that owner to continue.');
                    const app=this.crypto.open<Application>(existing.cipher,t+':'+existing.id);
                    await c.query('INSERT INTO onboarding.commands(tenant_id,actor_sub,key,digest,response_cipher) VALUES($1,$2,$3,$4,$5)', [t,actor,key,digest,this.crypto.seal(app,t+':command:'+actor+':'+key)]);
                    return app;
                }
            }
            const row = (await c.query('SELECT cipher FROM onboarding.applications WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [t, id])).rows[0] as {
                cipher: string;
            } | undefined;
            const current = row ? this.crypto.open<Application>(row.cipher, t + ':' + id) : undefined;
            const { app, event } = await change(current);
            if (current && (app.version !== current.version + 1 || app.owner !== current.owner || app.tenant !== current.tenant || app.id !== current.id || app.legalEntity !== current.legalEntity))
                throw Error('Invalid version or immutable application binding');
            if (current)
                await c.query('UPDATE onboarding.applications SET version=$3,state=$4,cipher=$5,updated_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2', [t, id, app.version, app.state, this.crypto.seal(app, t + ':' + id)]);
            else
                await c.query('INSERT INTO onboarding.applications(tenant_id,id,legal_entity_id,owner_sub,version,state,cipher) VALUES($1,$2,$3,$4,$5,$6,$7)', [t, id, app.legalEntity, app.owner, app.version, app.state, this.crypto.seal(app, t + ':' + id)]);
            await c.query('INSERT INTO onboarding.audit(tenant_id,application_id,version,actor_sub,event,request_id,detail) VALUES($1,$2,$3,$4,$5,$6,$7)', [t, id, app.version, actor, event.name, request, event.detail]);
            await c.query('INSERT INTO onboarding.commands(tenant_id,actor_sub,key,digest,response_cipher) VALUES($1,$2,$3,$4,$5)', [t, actor, key, digest, this.crypto.seal(app, t + ':command:' + actor + ':' + key)]);
            return app;
        });
    }
    async history(t: string, id: string, after: number) { return this.tx(t, async (c) => (await c.query('SELECT id,version,actor_sub,event,request_id,detail,at FROM onboarding.audit WHERE tenant_id=$1 AND application_id=$2 AND id>$3 ORDER BY id LIMIT 50', [t, id, after])).rows as Record<string, unknown>[]); }
    close() { return this.pool.end(); }
}
export function loadOnboardingKey(env: NodeJS.ProcessEnv) {
    const file = env.ONBOARDING_DATA_KEY_FILE;
    if (!file)
        return env.ONBOARDING_DATA_KEY;
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0))
        throw new Error('Onboarding key file must be a private regular file');
    const value = readFileSync(file, 'utf8').trim();
    cipher(value);
    return value;
}
