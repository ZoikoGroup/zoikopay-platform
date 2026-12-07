import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
export { sql } from 'drizzle-orm';
export type Database = NodePgDatabase;
export type ModuleName = 'control' | 'execution' | 'finance' | 'governance' | 'simulator' | 'corex_stub';
export type Role = 'merchant_admin' | 'merchant_viewer' | 'merchant_developer' | 'payops_analyst' | 'payops_approver' | 'finance' | 'finance_approver' | 'compliance_reviewer' | 'compliance_approver' | 'merchant_finance';
export interface Actor {
    sub: string;
    tenantId: string;
    role: Role;
    credential: 'oidc' | 'api-key';
}
export interface RequestContext {
    actor: Actor;
    traceId: string;
}
export class Problem extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export function uuid7(): string {
    const bytes = randomBytes(16);
    bytes.writeUIntBE(Date.now(), 0, 6);
    bytes[6] = (bytes[6]! & 0x0f) | 0x70;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export const id = (prefix: string) => `${prefix}_${uuid7().replaceAll('-', '')}`;
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const secret = () => randomBytes(32).toString('base64url');
export const notFound = () => new Problem(404, 'resource_not_found', 'Resource not found');
/** No tenant identifier is accepted until authentication has bound it to an actor. */
export class TenantDatabase {
    readonly pool: pg.Pool;
    constructor(readonly module: ModuleName, connectionString: string) { this.pool = new pg.Pool({ connectionString, max: 8 }); }
    async tenant<T>(tenantId: string, work: (db: Database) => Promise<T>): Promise<T> {
        if (!/^ten_[a-z0-9_]{1,60}$/.test(tenantId))
            throw new Problem(400, 'invalid_tenant', 'Invalid tenant context');
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');
            await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
            const result = await work(drizzle(client));
            await client.query('COMMIT');
            return result;
        }
        catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
        finally {
            client.release();
        }
    }
    close() { return this.pool.end(); }
}
export interface Clock {
    now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };
export interface DomainEvent {
    event_id: string;
    event_type: string;
    tenant_id: string;
    aggregate_id: string;
    trace_id: string;
    occurred_at: string;
    payload: Record<string, unknown>;
}
export function event(type: string, aggregate: string, ctx: RequestContext, payload: Record<string, unknown>, clock: Clock = systemClock): DomainEvent {
    return { event_id: uuid7(), event_type: type, tenant_id: ctx.actor.tenantId, aggregate_id: aggregate, trace_id: ctx.traceId, occurred_at: clock.now().toISOString(), payload };
}
/** Stable request hashing; never uses floating point for money. */
export function canonical(value: unknown): string {
    if (Array.isArray(value))
        return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object')
        return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}';
    return JSON.stringify(value) ?? 'null';
}
export function assertIdempotency(key: string | undefined): string {
    if (!key || !/^[a-zA-Z0-9_-]{8,128}$/.test(key))
        throw new Problem(400, 'idempotency_key_required', 'Provide an Idempotency-Key of 8–128 letters, digits, underscores or hyphens');
    return key;
}
export function rejectCardData(value: unknown): void {
    const monetary = new Set(['amount_minor', 'amount_captured_minor', 'amount_refunded_minor', 'gross_minor', 'fee_minor', 'net_minor']);
    function visit(item: unknown, key = '') {
        if (/^(card_?number|pan|cvv|cvc|pin|card_pin|track_data|card_track)$/i.test(key))
            throw new Problem(400, 'card_data_forbidden', 'Use a simulator token; raw card data is not accepted');
        if (typeof item === 'string' && !monetary.has(key))
            for (const match of item.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
                const digits = match[0].replace(/\D/g, '');
                let sum = 0;
                for (let i = digits.length - 1; i >= 0; i--) {
                    let n = Number(digits[i]);
                    if ((digits.length - 1 - i) % 2) {
                        n *= 2;
                        if (n > 9)
                            n -= 9;
                    }
                    sum += n;
                }
                if (sum % 10 === 0)
                    throw new Problem(400, 'card_data_forbidden', 'Use a simulator token; raw card data is not accepted');
            }
        if (item && typeof item === 'object')
            for (const [name, child] of Object.entries(item))
                visit(child, name);
    }
    visit(value);
}
export * from './signature.js';
/** Only the explicit migration command may use an owner or elevated database role. */
export async function assertRuntimeDatabase(db: TenantDatabase): Promise<void> {
    const result = await db.pool.query(`SELECT rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relowner=r.oid AND n.nspname IN ('control','execution','finance','governance','simulator','corex_stub')) AS owns_tables FROM pg_roles r WHERE rolname=current_user`);
    const role = result.rows[0];
    if (!role || role.rolsuper || role.rolbypassrls || role.rolcreaterole || role.rolcreatedb || role.owns_tables)
        throw new Error('Unsafe runtime database role');
}
