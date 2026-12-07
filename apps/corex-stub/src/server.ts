import { createServer } from 'node:http';
import { TenantDatabase, Problem, sql, id, hash, canonical, rejectCardData } from '@zoiko/shared-kernel';
export function createCorexStub(db: TenantDatabase, secret: string) {
    return createServer(async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        let status = 200, body: unknown;
        try {
            if (req.url === '/healthz') {
                await db.pool.query('SELECT 1');
                res.end(JSON.stringify({ status: 'ok', mode: 'sandbox' }));
                return;
            }
            if (req.headers['x-corex-secret'] !== secret)throw new Problem(401,'unauthorized','Invalid stub credential');
            const tenant=req.headers['x-tenant-id'];if(typeof tenant!=='string'||!/^ten_[a-z0-9_]{1,60}$/.test(tenant))throw new Problem(400,'invalid_tenant','Invalid tenant');
            if(req.method==='GET'&&req.url?.startsWith('/batches/')) {
                const batch=decodeURIComponent(req.url.slice('/batches/'.length));
                const row=await db.tenant(tenant,async tx=>(await tx.execute(sql`SELECT id,ack_ref,request_hash FROM corex_stub.batches WHERE id=${batch}`)).rows[0]);
                if(!row)throw new Problem(404,'not_found','No recorded export');res.end(JSON.stringify(row));return;
            }
            if(req.method!=='POST'||req.url!=='/batches')throw new Problem(404,'not_found','Route not found');
            let raw = '';
            for await (const chunk of req) {
                raw += chunk;
                if (raw.length > 1000000)
                    throw new Problem(413, 'too_large', 'Batch too large');
            }
            let input: {
                sandbox: boolean;
                oracle_status: string;
                tenant_id: string;
                batch_id: string;
                contract_version: string;
                journals: {
                    entries: {
                        amount_minor: string;
                        direction: string;
                        currency: string;
                    }[];
                }[];
            };
            try {
                input = JSON.parse(raw);
            }
            catch {
                throw new Problem(400, 'invalid_json', 'Invalid JSON');
            }
            rejectCardData(input);
            if (!input || input.sandbox !== true || input.oracle_status !== 'DRAFT_SANDBOX' || input.tenant_id !== tenant || !/^batch_[a-f0-9]{32}$/.test(input.batch_id) || input.contract_version !== 'corex-gl-export.v1' || !Array.isArray(input.journals) || !input.journals.length)
                throw new Problem(400, 'invalid_batch', 'Only the documented sandbox contract is accepted');
            for (const journal of input.journals) {
                if (!Array.isArray(journal.entries) || journal.entries.length < 2)
                    throw new Problem(400, 'unbalanced', 'Missing entries');
                let delta = 0n;
                for (const entry of journal.entries) {
                    if (!/^\d{1,15}$/.test(entry.amount_minor) || BigInt(entry.amount_minor) <= 0n || entry.currency !== 'USD' || !['DEBIT', 'CREDIT'].includes(entry.direction))
                        throw new Problem(400, 'invalid_entry', 'Invalid journal entry');
                    delta += (entry.direction === 'DEBIT' ? 1n : -1n) * BigInt(entry.amount_minor);
                }
                if (delta !== 0n)
                    throw new Problem(400, 'unbalanced', 'Journal is not balanced');
            }
            const digest = hash(canonical(input));
            body = await db.tenant(tenant, async (tx) => {
                await tx.execute(sql `INSERT INTO corex_stub.batches(tenant_id,id,request_hash,payload,ack_ref) VALUES(${tenant},${input.batch_id},${digest},${JSON.stringify(input)}::jsonb,${id('ack')}) ON CONFLICT DO NOTHING`);
                const saved = (await tx.execute(sql `SELECT request_hash,ack_ref FROM corex_stub.batches WHERE id=${input.batch_id}`)).rows[0]!;
                if (saved.request_hash !== digest)
                    throw new Problem(409, 'batch_mismatch', 'Batch ID reused with different contents');
                return { ack_ref: saved.ack_ref, sandbox: true };
            });
        }
        catch (error) {
            status = error instanceof Problem ? error.status : 503;
            body = { code: error instanceof Problem ? error.code : 'stub_unavailable' };
        }
        res.statusCode = status;
        res.end(JSON.stringify(body));
    });
}
