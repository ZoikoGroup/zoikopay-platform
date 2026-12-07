import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createServer, type Server } from 'node:http';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { createApp } from '../dist/app.js';
import { migrate } from '../dist/migrate.js';
import { hash, sql, event, type RequestContext } from '@zoiko/shared-kernel';
let container: StartedPostgreSqlContainer, jwks: Server, privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let runtime: Awaited<ReturnType<typeof createApp>>, base: string, issuer: string;
const logs: string[] = [];
async function token(subject = '00000000-0000-4000-8000-000000000101', audience = 'zoikopay-pilot-api') {
    return new SignJWT({ roles: ['merchant_admin'] }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setSubject(subject).setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime('5m').sign(privateKey);
}
async function request(path: string, options: {
    method?: string;
    idempotency?: string;
    body?: unknown;
    subject?: string;
    key?: string;
    audience?: string;
    tenant?: string;
} = {}) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if(options.idempotency)headers['Idempotency-Key']=options.idempotency;
    if (options.key)
        headers['X-Api-Key'] = options.key;
    else
        headers.Authorization = `Bearer ${await token(options.subject, options.audience)}`;
    if (options.tenant)
        headers['X-Tenant-Id'] = options.tenant;
    const response = await fetch(base + path, { method: options.method ?? 'GET', headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
    return { status: response.status, trace: response.headers.get('x-trace-id'), body: await response.json() };
}
beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16.6-alpine').withDatabase('zoikopay_pilot').withUsername('pilot_admin').withPassword('local-dev-only-admin').start();
    await migrate(container.getConnectionUri());
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    const publicJwk = { ...await exportJWK(pair.publicKey), kid: 'test-key', alg: 'RS256', use: 'sig' };
    jwks = createServer((_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ keys: [publicJwk] })); });
    await new Promise<void>(resolve => jwks.listen(0, '127.0.0.1', resolve));
    const address = jwks.address();
    if (!address || typeof address === 'string')
        throw new Error('JWKS port unavailable');
    issuer = `http://127.0.0.1:${address.port}/realms/test`;
    function url(user: string, password: string) { const u = new URL(container.getConnectionUri()); u.username = user; u.password = password; return u.href; }
    runtime = await createApp({ mode: 'sandbox', controlUrl: url('zp_control', 'local-dev-only-control'), executionUrl: url('zp_execution_ts', 'local-dev-only-execution'), governanceUrl: url('zp_governance_ts', 'local-dev-only-governance'), issuer, audience: 'zoikopay-pilot-api', log: line => logs.push(line) });
    await runtime.app.listen(0, '127.0.0.1');
    base = await runtime.app.getUrl();
}, 120000);
afterAll(async () => { await runtime?.close(); await new Promise<void>(resolve => jwks ? jwks.close(() => resolve()) : resolve()); await container?.stop(); });
describe('Stage 1 real database acceptance', () => {
    it('refuses production configuration before serving sandbox credentials', async () => {
        await expect(createApp({ mode: 'production' as 'sandbox', controlUrl: '', executionUrl: '', governanceUrl: '', issuer, audience: 'zoikopay-pilot-api' })).rejects.toThrow('Only sandbox mode');
    });
    it('authenticates signed tokens and ignores forged JWT role claims', async () => {
        expect((await request('/v1/me')).body.role).toBe('merchant_admin');
        expect((await request('/v1/me', { audience: 'other-api' })).status).toBe(401);
        const viewer = await request('/v1/api_keys', { method: 'POST', subject: '00000000-0000-4000-8000-000000000102', body: { label: 'forbidden' } });
        expect(viewer.status).toBe(403);
        expect((await request('/v1/me', { tenant: 'ten_negative' })).status).toBe(403);
        expect((await request('/v1/payment_intents/pi_demo_stage1', { subject: '00000000-0000-4000-8000-000000000103' })).status).toBe(403);
    });
    it('returns an owned payment and hides an existing foreign payment, with trace-linked audit', async () => {
        const own = await request('/v1/payment_intents/pi_demo_stage1');
        expect(own.status).toBe(200);
        expect(own.body.amount_minor).toBe('4900');
        const denied = await request('/v1/payment_intents/pi_negative_stage1');
        expect(denied.status).toBe(404);
        expect(denied.trace).toMatch(/^[a-f0-9]{32}$/);
        expect(logs.some(line => JSON.parse(line).trace_id === denied.trace)).toBe(true);
        const audit = await runtime.governance.auditRows('ten_demo');
        expect(audit.some(row => row.trace_id === denied.trace && row.outcome === 'DENIED')).toBe(true);
    });
    it('fails closed without tenant context and rejects cross-schema SQL and evidence mutation', async () => {
        const executionDb = runtime.databases[1]!;
        expect((await executionDb.pool.query('SELECT * FROM execution.payment_intents')).rows).toEqual([]);
        await expect(executionDb.pool.query('SELECT * FROM control.merchants')).rejects.toThrow(/permission denied/);
        await expect(runtime.databases[2]!.pool.query("DELETE FROM governance.audit_log")).rejects.toThrow(/permission denied/);
        await expect(runtime.databases[0]!.pool.query('SELECT * FROM control.memberships')).rejects.toThrow(/permission denied/);
    });
    it('stores key hashes only, revokes immediately and keeps raw keys out of logs', async () => {
        const created = await request('/v1/api_keys', { method: 'POST', body: { label: 'integration' } });
        expect(created.status).toBe(201);
        const raw = created.body.key as string;
        expect(raw).toMatch(/^zp_sk_test_/);
        const stored = await runtime.databases[0]!.tenant('ten_demo', async (db) => (await db.execute(sql `SELECT key_hash FROM control.api_keys WHERE id=${created.body.id}`)).rows[0]);
        expect(stored?.key_hash).toBe(hash(raw));
        expect((await request('/v1/payment_intents/pi_demo_stage1', { key: raw })).status).toBe(200);
        expect((await request('/v1/api_keys', { method: 'POST', key: raw, body: { label: 'forbidden' } })).status).toBe(403);
        expect((await request('/v1/api_keys/' + created.body.id, { method: 'DELETE' })).status).toBe(200);
        expect((await request('/v1/me', { key: raw })).status).toBe(401);
        expect(logs.join('')).not.toContain(raw);
        expect((await request('/v1/api_keys', { method: 'POST', body: { label: 'live', mode: 'live' } })).status).toBe(403);
        expect((await request('/v1/me', { key: 'zp_live_invalid' })).status).toBe(401);
    });
    it('permits only the fictional sandbox cell', async () => {
        const body = { merchant_id: 'mer_demo', amount_minor: '4900', currency: 'USD', method: 'card', processor: 'SIM', territory: 'Demo Market' };
        expect((await request('/internal/can_execute', { method: 'POST', body })).body.decision).toBe('ALLOW');
        for (const override of [{ currency: 'GBP' }, { processor: 'STRIPE' }, { territory: 'United Kingdom' }, { method: 'bank' }, { amount_minor: '1.5' }])
            expect((await request('/internal/can_execute', { method: 'POST', body: { ...body, ...override } })).body.decision).toBe('DENY');
    });
    it('denies an unapproved legal cell', async () => {
        await container.exec(['psql', '-U', 'pilot_admin', '-d', 'zoikopay_pilot', '-c', "UPDATE control.legal_cells SET approval_status='PENDING' WHERE id='cell_demo'"]);
        try {
            expect((await request('/internal/can_execute', { method: 'POST', body: { merchant_id: 'mer_demo', amount_minor: '4900', currency: 'USD', method: 'card', processor: 'SIM', territory: 'Demo Market' } })).body).toEqual({ decision: 'DENY', reason: 'cell_not_approved' });
        }
        finally {
            await container.exec(['psql', '-U', 'pilot_admin', '-d', 'zoikopay_pilot', '-c', "UPDATE control.legal_cells SET approval_status='SANDBOX_ONLY' WHERE id='cell_demo'"]);
        }
    });
    it('rolls back failed outbox writes and deduplicates replay at the consumer', async () => {
        const ctx: RequestContext = { actor: { tenantId: 'ten_demo', sub: 'test', role: 'merchant_admin', credential: 'oidc' }, traceId: '12345678901234567890123456789012' };
        const e = event('test.rollback', 'rollback', ctx, {});
        await expect(runtime.databases[0]!.tenant('ten_demo', async (db) => { await db.execute(sql `INSERT INTO control.outbox(event_id,tenant_id,event_type,aggregate_id,trace_id,payload) VALUES(${e.event_id},'ten_demo',${e.event_type},${e.aggregate_id},${e.trace_id},${JSON.stringify(e)}::jsonb)`); throw new Error('rollback'); })).rejects.toThrow('rollback');
        expect((await runtime.databases[0]!.tenant('ten_demo', async (db) => (await db.execute(sql `SELECT * FROM control.outbox WHERE event_id=${e.event_id}`)).rows))).toHaveLength(0);
        await runtime.governance.acceptEvent(e);
        await runtime.governance.acceptEvent(e);
        expect((await runtime.governance.auditRows('ten_demo')).filter(row => row.action === 'test.rollback')).toHaveLength(1);
        expect(await runtime.relay('ten_demo')).toBeGreaterThan(0);
        expect(await runtime.relay('ten_demo')).toBe(0);
    });
    it('exposes persisted KYC through authenticated, contract-validated routes',async()=>{
        const p={legal_name:'HTTP Sandbox Merchant',entity_type:'INDIVIDUAL',address:'Fictional address',country:'IN',activity:'Fictional sales',tax_pan:'TESTPAN_HTTP',gst_applicable:false,gstin:'',registration_id:'',persons:[{id:'person_signer',name:'Fictional Signer',role:'SIGNATORY',ownership_percent:100,identity_reference:'TESTID_HTTP'}],bank:{holder:'HTTP Sandbox Merchant',account:'TESTBANK_HTTP',ifsc:'TESTIFSC_HTTP'},consent:true};
        expect((await request('/v1/merchant_applications',{method:'POST',body:{profile:p,live_enabled:true},idempotency:'http-create-invalid'})).status).toBe(400);
        const created=await request('/v1/merchant_applications',{method:'POST',body:{profile:p},idempotency:'http-create-valid'});expect(created.status).toBe(201);
        const again=await request('/v1/merchant_applications',{method:'POST',body:{profile:p},idempotency:'http-create-valid'});expect(again.body.id).toBe(created.body.id);
        const detail=await request('/v1/merchant_applications/'+created.body.id);expect(detail.body.status).toBe('DRAFT');expect(detail.body.live_enabled).toBe(false);
        expect((await request('/v1/merchant_applications/'+created.body.id,{subject:'00000000-0000-4000-8000-000000000104',tenant:'ten_negative'})).status).toBe(404);
        expect((await request('/v1/merchant_applications',{method:'POST',subject:'00000000-0000-4000-8000-000000000103',body:{profile:p},idempotency:'finance-not-allowed'})).status).toBe(403);
    });

});
