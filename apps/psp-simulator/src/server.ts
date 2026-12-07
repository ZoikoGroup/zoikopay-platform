import { createServer } from 'node:http';
import { TenantDatabase, sql, canonical, hash, Problem, rejectCardData, signWebhook } from '@zoiko/shared-kernel';
import { testTokens, testScenarios, simulatorDescriptor, type ProviderRequest, type ProviderObservation } from '@zoiko/contracts';
export function createSimulator(db: TenantDatabase, secret: string) {
    return createServer(async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        let status = 200;
        let body: unknown;
        try {
            if (req.url === '/healthz') {
                await db.pool.query('SELECT 1');
                res.end(JSON.stringify({ mode: 'sandbox', status: 'ok',provider:simulatorDescriptor }));
                return;
            }
            if (req.headers['x-sim-secret'] !== secret)
                throw new Problem(401, 'unauthorized', 'Invalid simulator service credential');
            const tenant = req.headers['x-tenant-id'];
            if (typeof tenant !== 'string' || !/^ten_[a-z0-9_]{1,60}$/.test(tenant))
                throw new Problem(400, 'invalid_tenant', 'Invalid simulator tenant');
            if (req.method === 'POST' && req.url === '/effects') {
                let raw = '';
                for await (const chunk of req) {
                    raw += chunk;
                    if (raw.length > 4096)
                        throw new Problem(413, 'too_large', 'Request too large');
                }
                let input: ProviderRequest;
                try {
                    input = JSON.parse(raw);
                }
                catch {
                    throw new Problem(400, 'invalid_json', 'Invalid JSON');
                }
                rejectCardData(input);
                if (!input || Object.keys(input).sort().join(',') !== 'amount_minor,attempt_ref,currency,kind,token' || !/^sim_op_[a-f0-9]{32}$/.test(input.attempt_ref) || !['CHARGE', 'REFUND'].includes(input.kind) || !testTokens.includes(input.token) || !/^\d{1,15}$/.test(input.amount_minor) || BigInt(input.amount_minor) <= 0n || input.currency !== 'USD')
                    throw new Problem(400, 'invalid_simulator_request', 'Invalid simulator request');
                const scenario=testScenarios.find(s=>s.token===input.token)!;const outcome=scenario.outcome;
                const digest = hash(canonical(input));
                const row = await db.tenant(tenant, async (tx) => {
                    await tx.execute(sql `INSERT INTO simulator.effects(tenant_id,attempt_ref,kind,amount_minor,currency,token,outcome,request_hash) VALUES(${tenant},${input.attempt_ref},${input.kind},${input.amount_minor}::bigint,${input.currency},${input.token},${outcome},${digest}) ON CONFLICT DO NOTHING`);
                    if(scenario.callback!=='none') {
                        const ev={event_id:'sim_evt_'+input.attempt_ref,tenant_id:tenant,attempt_ref:input.attempt_ref,outcome:scenario.callback==='conflict'?'FAILED':outcome,amount_minor:input.amount_minor,currency:input.currency};
                        await tx.execute(sql`INSERT INTO simulator.webhook_jobs(tenant_id,event_id,payload,copies,valid_signature,available_at) VALUES(${tenant},${ev.event_id},${JSON.stringify(ev)}::jsonb,${scenario.callback==='duplicate'?2:1},${scenario.callback!=='invalid_signature'},now()+make_interval(secs=>${scenario.callback==='delayed'?5:1})) ON CONFLICT DO NOTHING`);
                        if(scenario.callback==='stale') {
                            const stale={...ev,event_id:'sim_stale_'+input.attempt_ref,outcome:'UNKNOWN'};
                            await tx.execute(sql`INSERT INTO simulator.webhook_jobs(tenant_id,event_id,payload,available_at) VALUES(${tenant},${stale.event_id},${JSON.stringify(stale)}::jsonb,now()+interval '2 seconds') ON CONFLICT DO NOTHING`);
                        }
                    }
                    const saved = (await tx.execute(sql `SELECT request_hash,outcome FROM simulator.effects WHERE attempt_ref=${input.attempt_ref}`)).rows[0]!;
                    if (saved.request_hash !== digest)
                        throw new Problem(409, 'attempt_mismatch', 'Stable provider instruction was reused with different parameters');
                    return saved;
                });
                if(scenario.transport==='disconnect'){res.destroy();return;}
                if (scenario.transport==='timeout'||scenario.transport==='unavailable') {
                    status = 503;
                    body = { attempt_ref: input.attempt_ref, outcome: 'UNKNOWN', amount_minor: input.amount_minor, currency: input.currency };
                }
                else
                    body = { attempt_ref: input.attempt_ref, outcome: row.outcome, amount_minor: input.amount_minor, currency: input.currency };
            }
            else if (req.method === 'POST' && req.url?.endsWith('/authenticate')) {
                const ref = req.url.slice('/effects/'.length, -'/authenticate'.length);
                const found = await db.tenant(tenant, async (tx) => {
                    await tx.execute(sql `UPDATE simulator.effects SET outcome='SUCCEEDED' WHERE attempt_ref=${ref} AND token='tok_sim_requires_action' AND outcome='REQUIRES_CUSTOMER_ACTION'`);
                    return (await tx.execute(sql `SELECT attempt_ref,outcome,amount_minor::text,currency FROM simulator.effects WHERE attempt_ref=${ref}`)).rows[0];
                });
                if (!found)
                    throw new Problem(404, 'not_found', 'Unknown attempt');
                body = found;
            }
            else if (req.method === 'GET' && req.url?.startsWith('/effects/')) {
                const ref = decodeURIComponent(req.url.slice('/effects/'.length));
                const found=await db.tenant(tenant,async tx=>(await tx.execute(sql`UPDATE simulator.effects SET inquiries=inquiries+1,outcome=CASE WHEN token='tok_sim_pending' AND inquiries>=2 AND outcome='UNKNOWN' THEN 'SUCCEEDED' ELSE outcome END WHERE attempt_ref=${ref} RETURNING attempt_ref,outcome,amount_minor::text,currency`)).rows[0]);
                if (!found)
                    throw new Problem(404, 'not_found', 'No provider evidence for this instruction');
                body = found as unknown as ProviderObservation;
            }
            else
                throw new Problem(404, 'not_found', 'Route not found');
        }
        catch (error) {
            status = error instanceof Problem ? error.status : 503;
            body = { code: error instanceof Problem ? error.code : 'simulator_unavailable' };
        }
        res.statusCode = status;
        res.end(JSON.stringify(body));
    });
}
export async function deliverSimulatorWebhooks(db: TenantDatabase, tenant: string, url: string, secret: string) {
    const jobs = await db.tenant(tenant, async (tx) => (await tx.execute(sql `SELECT event_id,payload,copies,valid_signature FROM simulator.webhook_jobs WHERE delivered_at IS NULL AND available_at<=now() AND attempts<5 ORDER BY available_at LIMIT 25`)).rows);
    for (const job of jobs) {
        const raw = JSON.stringify(job.payload);
        let sent = false;
        try {
            sent=true;for(let copy=0;copy<Number(job.copies);copy++){const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Zoiko-Signature':signWebhook(raw,job.valid_signature?secret:secret+'-invalid')},body:raw,signal:AbortSignal.timeout(3000)});sent=sent&&response.ok;}
        }
        catch { /* Durable retry below. */ }
        await db.tenant(tenant, async (tx) => { await tx.execute(sql `UPDATE simulator.webhook_jobs SET attempts=attempts+1,available_at=now()+interval '2 seconds',delivered_at=${sent ? new Date() : null} WHERE event_id=${job.event_id}`); });
    }
    return jobs.length;
}
