/** PREPARED ONLY. Not included in automatic test discovery. No database work without written approval. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir, mkdtemp, copyFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
const root = resolve(import.meta.dirname, '../../..');
const sqlPath = join(root, 'docs/reports/proposals/0035_payment_notification_attempts.sql');
const digest = value => createHash('sha256').update(value).digest('hex');
const pinned = '25b1e1641e47c3746eee2a716c73d5b09815333efee4f5469be769c904bb7d4c';
const plan = [
 'Transactional migration failure leaves no objects or changes to existing records',
 'Upgrade preserves all existing table rows and migration checksums',
 'Successful notification: START/RESULT and parent update in one transaction',
 'Failed delivery, retry success, retry exhaustion and no sixth claim',
 'Logical-event deduplication and concurrent phase idempotency',
 'Forced RLS, absent tenant, parent/event/endpoint/destination mismatch',
 'Runtime and administrator UPDATE/DELETE/TRUNCATE rejection',
 'Concurrent claims and stale result fencing',
 'Committed START survives database restart; uncommitted result is rolled back',
 'Recovery appends UNKNOWN and retry uses a new attempt',
 'Rollback retains history; old catalogue rejection and retained-catalogue compatibility',
 'GAP probes: missing START, different lease and backdated timestamp',
 'Production writer integration: explicitly BLOCKED, not substituted by test protocol'
];
if (!process.argv.includes('--run-approved-disposable')) {
 console.log(JSON.stringify({status:'PREPARED / DATABASE TESTS NOT EXECUTED', sql_sha256:pinned, scenarios:plan}, null, 2));
 process.exit(0);
}
// This gate must run before importing database/container code or creating any connection.
const approvalPath = process.argv.find(a => a.startsWith('--approval-file='))?.slice('--approval-file='.length);
let approval;
try { approval = JSON.parse(await readFile(approvalPath ?? '', 'utf8')); } catch { /* fail closed */ }
if (!approval || approval.approved !== true || approval.scope !== 'disposable-only' || approval.sql_sha256 !== pinned ||
 !approval.approved_by?.trim() || !Number.isFinite(Date.parse(approval.approved_at)) || process.env.NODE_ENV === 'production') {
 console.error('BLOCKED: explicit written approval for this exact SQL and disposable execution is required. No database/container action performed.');
 process.exit(2);
}
const sql = await readFile(sqlPath, 'utf8');
assert.equal(digest(sql), pinned, 'SQL revision changed: obtain new approval');
const catalogue = join(root, 'db/pilot-migrations');
const names = (await readdir(catalogue)).filter(n => n.endsWith('.sql')).sort();
assert.equal(names.length, 34, 'Review revised base catalogue before execution');
assert(names.at(-1).startsWith('0034_'));
const requireRoot = createRequire(join(root, 'package.json'));
const requireShared = createRequire(join(root, 'packages/shared-kernel/package.json'));
const { PostgreSqlContainer } = requireRoot('@testcontainers/postgresql');
const { Pool, Client } = requireShared('pg');
const { migrate } = await import(pathToFileURL(join(root, 'apps/api/dist/migrate.js')).href);
let container, admin, runtime, receiver, pendingClient, staged;
const results = [];
async function test(name, fn) {
 try { await fn(); results.push({name,status:'PASS'}); }
 catch (error) { results.push({name,status:'FAIL', code:error.code ?? error.name, message:'Assertion or database check failed; inspect test locally without logging sensitive parameters.'}); }
}
async function tenant(id, fn) {
 const c = await runtime.connect();
 try { await c.query('BEGIN'); await c.query("SELECT set_config('app.tenant_id',$1,true)",[id]); const out=await fn(c); await c.query('COMMIT'); return out; }
 catch(e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
const qcount = async (table) => Number((await admin.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);
async function snapshot() {
 const tables = (await admin.query("SELECT schemaname,tablename FROM pg_tables WHERE schemaname IN ('control','execution','finance','governance','simulator') AND tablename<>'payment_notification_attempts' ORDER BY 1,2")).rows;
 const out={};
 for(const t of tables) { const name=`${t.schemaname}.${t.tablename}`; out[name]=digest(JSON.stringify((await admin.query(`SELECT to_jsonb(t) AS row FROM ${name} t ORDER BY to_jsonb(t)::text`)).rows)); }
 return out;
}
const fixture = async (t='review_a') => {
 const id=`review_${randomUUID()}`, event=`review_event_${randomUUID()}`, endpoint=`ep_${t}`;
 await admin.query("INSERT INTO control.webhook_deliveries(id,tenant_id,endpoint_id,event_id,payload) VALUES($1,$2,$3,$4,$5)",[id,t,endpoint,event,{livemode:false,purpose:'fictional notification test'}]);
 return {tenant_id:t,delivery_id:id,event_id:event,endpoint_id:endpoint};
};
let receiverUrl;
function row(f, attempt=1, phase='START', extra={}) {
 return {id:`na_${randomUUID()}`,...f,destination_hash:digest(receiverUrl),attempt,phase,
 outcome:phase==='START'?'IN_FLIGHT':'DELIVERED', http_status:phase==='START'?null:200,
 reason_code:phase==='START'?'ATTEMPT_STARTED':'DELIVERED',lease_id:'lease_fixture',...extra};
}
async function insert(c,r) {
 const keys=Object.keys(r); return c.query(`INSERT INTO control.payment_notification_attempts(${keys.join(',')}) VALUES(${keys.map((_,i)=>`$${i+1}`).join(',')}) ON CONFLICT(tenant_id,delivery_id,attempt,phase) DO NOTHING RETURNING *`,keys.map(k=>r[k]));
}
// Test-only protocol. It demonstrates required atomicity/fencing, NOT production integration.
async function claim(f) {
 return tenant(f.tenant_id,async c=>{
 const d=(await c.query('SELECT * FROM control.webhook_deliveries WHERE id=$1 FOR UPDATE',[f.delivery_id])).rows[0];
 if(d.status!=='PENDING'||d.attempts>=5||(d.lease_until&&new Date(d.lease_until)>new Date())||new Date(d.available_at)>new Date()) return null;
 const lease=randomUUID(), attempt=d.attempts+1;
 await c.query("UPDATE control.webhook_deliveries SET attempts=$2,lease_token=$3,lease_until=now()+interval '30 seconds' WHERE id=$1",[f.delivery_id,attempt,lease]);
 await insert(c,row(f,attempt,'START',{lease_id:lease})); return {attempt,lease};
 });
}
async function finish(f,claim,status) {
 return tenant(f.tenant_id,async c=>{
 const d=(await c.query('SELECT * FROM control.webhook_deliveries WHERE id=$1 FOR UPDATE',[f.delivery_id])).rows[0];
 if(d.lease_token!==claim.lease||d.status!=='PENDING') {
 await insert(c,row(f,claim.attempt,'STALE',{lease_id:claim.lease,outcome:'UNKNOWN',http_status:null,reason_code:'STALE_LEASE'})); return 'STALE';
 }
 const start=(await c.query("SELECT * FROM control.payment_notification_attempts WHERE delivery_id=$1 AND attempt=$2 AND phase='START'",[f.delivery_id,claim.attempt])).rows[0];
 assert.equal(start.lease_id,claim.lease);
 const outcome=status>=200&&status<300?'DELIVERED':claim.attempt===5?'FAILED':'RETRY_SCHEDULED';
 await insert(c,row(f,claim.attempt,'RESULT',{lease_id:claim.lease,outcome,http_status:status,reason_code:outcome==='DELIVERED'?'DELIVERED':outcome==='FAILED'?'RETRY_BUDGET_EXHAUSTED':'HTTP_NON_SUCCESS'}));
 await c.query("UPDATE control.webhook_deliveries SET status=$2,last_status=$3,lease_until=NULL,available_at=now(),lease_token=NULL WHERE id=$1 AND lease_token=$4",[f.delivery_id,outcome==='RETRY_SCHEDULED'?'PENDING':outcome,status,claim.lease]);
 return outcome;
 });
}
async function denied(fn) { await assert.rejects(fn); }
try {
 container=await new PostgreSqlContainer('postgres:16.6-alpine').withDatabase('zoikopay_pilot').withUsername('pilot_admin').withPassword(randomUUID()).withLabels({'zoiko.review':'notification-attempts-disposable'}).start();
 const uri=container.getConnectionUri(), u=new URL(uri);
 assert(['localhost','127.0.0.1'].includes(u.hostname)); assert.notEqual(u.port,'55433');
 await migrate(uri,catalogue);
 const connect=()=>{ admin=new Pool({connectionString:uri}); const ru=new URL(uri); ru.username='zp_control'; ru.password='local-dev-only-control'; runtime=new Pool({connectionString:ru.href}); };
 connect();
 receiver=createServer((req,res)=>{req.resume();res.writeHead(req.url==='/fail'?503:200);res.end();});
 await new Promise(r=>receiver.listen(0,'127.0.0.1',r)); receiverUrl=`http://127.0.0.1:${receiver.address().port}/ok`;
 for(const t of ['review_a','review_b']) {
 await admin.query("INSERT INTO control.tenants VALUES($1,'Fictional review tenant','ACTIVE')",[t]);
 await admin.query('INSERT INTO control.webhook_endpoints(id,tenant_id,url,secret_cipher) VALUES($1,$2,$3,$4)',[`ep_${t}`,t,receiverUrl,'fictional-unused-cipher']);
 }
 const before=await snapshot(); const oldLedger=(await admin.query('SELECT name,checksum FROM public.pilot_migrations ORDER BY name')).rows;
 await test('Failed DDL transaction rolls back completely',async()=>{
 const c=await admin.connect(); try {await c.query('BEGIN');await c.query(sql);await assert.rejects(c.query("SELECT 1/0"));await c.query('ROLLBACK');}finally{c.release();}
 assert.equal((await admin.query("SELECT to_regclass('control.payment_notification_attempts') AS t")).rows[0].t,null);
 assert.equal((await admin.query("SELECT to_regprocedure('control.notification_attempt_tenant_guard()') AS f")).rows[0].f,null);
 assert.deepEqual(await snapshot(),before);
 });
 // Approved-disposable execution only: never used during preparation.
 const c=await admin.connect();try{await c.query('BEGIN');await c.query(sql);await c.query('INSERT INTO public.pilot_migrations(name,checksum) VALUES($1,$2)',['0035_payment_notification_attempts.sql',pinned]);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 await test('Upgrade preserves every pre-existing row and ledger checksum',async()=>{assert.deepEqual(await snapshot(),before);assert.deepEqual((await admin.query("SELECT name,checksum FROM public.pilot_migrations WHERE name<>'0035_payment_notification_attempts.sql' ORDER BY name")).rows,oldLedger);});
 await test('Actual local HTTP success with atomic test-protocol history',async()=>{const f=await fixture(),cl=await claim(f);const response=await fetch(receiverUrl);assert.equal(await finish(f,cl,response.status),'DELIVERED');assert.equal(Number((await admin.query('SELECT count(*) AS n FROM control.payment_notification_attempts WHERE delivery_id=$1',[f.delivery_id])).rows[0].n),2);});
 await test('Failed receiver then retry succeeds without duplicate event',async()=>{const f=await fixture();assert.equal(await finish(f,await claim(f),(await fetch(receiverUrl.replace('/ok','/fail'))).status),'RETRY_SCHEDULED');assert.equal(await finish(f,await claim(f),200),'DELIVERED');assert.equal((await admin.query('SELECT attempts FROM control.webhook_deliveries WHERE id=$1',[f.delivery_id])).rows[0].attempts,2);});
 await test('Retry budget exhausted; no sixth attempt',async()=>{const f=await fixture();for(let i=1;i<=5;i++)assert.equal(await finish(f,await claim(f),503),i===5?'FAILED':'RETRY_SCHEDULED');assert.equal(await claim(f),null);});
 await test('Duplicate events and concurrent phase insertion',async()=>{const f=await fixture();await assert.rejects(admin.query('INSERT INTO control.webhook_deliveries(id,tenant_id,endpoint_id,event_id,payload) VALUES($1,$2,$3,$4,$5)',[`dup_${randomUUID()}`,f.tenant_id,f.endpoint_id,f.event_id,{}]),e=>e.code==='23505');const r=row(f);const counts=await Promise.all([1,2].map(()=>tenant(f.tenant_id,async c=>(await insert(c,{...r,id:randomUUID()})).rowCount)));assert.equal(counts.reduce((a,b)=>a+b),1);});
 await test('Tenant isolation and insert-parent binding',async()=>{const f=await fixture();await tenant('review_a',c=>insert(c,row(f)));assert.equal(await tenant('review_b',async c=>Number((await c.query('SELECT count(*) n FROM control.payment_notification_attempts')).rows[0].n)),0);assert.equal(await tenant('',async c=>Number((await c.query('SELECT count(*) n FROM control.payment_notification_attempts')).rows[0].n)),0);for(const extra of [{tenant_id:'review_b'},{event_id:'wrong'},{endpoint_id:'ep_review_b'},{destination_hash:'0'.repeat(64)}])await denied(()=>tenant('review_a',c=>insert(c,row(f,2,'START',extra))));});
 await test('Append-only grants and triggers prevent mutation',async()=>{const n=await qcount('control.payment_notification_attempts');for(const sql of ["UPDATE control.payment_notification_attempts SET reason_code='STALE_LEASE'",'DELETE FROM control.payment_notification_attempts','TRUNCATE control.payment_notification_attempts']){await denied(()=>tenant('review_a',c=>c.query(sql)));await denied(()=>admin.query(sql));}assert.equal(await qcount('control.payment_notification_attempts'),n);});
 await test('Concurrent claims and stale completion cannot overwrite latest result',async()=>{const f=await fixture();const claims=await Promise.all([claim(f),claim(f)]);assert.equal(claims.filter(Boolean).length,1);const first=claims.find(Boolean);await admin.query("UPDATE control.webhook_deliveries SET lease_until=now()-interval '1 second' WHERE id=$1",[f.delivery_id]);const next=await claim(f);assert.equal(await finish(f,next,200),'DELIVERED');assert.equal(await finish(f,first,503),'STALE');assert.equal((await admin.query('SELECT status FROM control.webhook_deliveries WHERE id=$1',[f.delivery_id])).rows[0].status,'DELIVERED');});
 await test('Database restart preserves START and rolls back unfinished RESULT',async()=>{
 const f=await fixture(), cl=await claim(f);pendingClient=new Client({connectionString:uri});pendingClient.on('error',()=>{});await pendingClient.connect();await pendingClient.query('BEGIN');await insert(pendingClient,row(f,cl.attempt,'RESULT',{lease_id:cl.lease}));await runtime.end();await admin.end();await container.restart();await pendingClient.end().catch(()=>{});pendingClient=null;connect();
 const rows=(await admin.query('SELECT phase FROM control.payment_notification_attempts WHERE delivery_id=$1',[f.delivery_id])).rows;assert.deepEqual(rows,[{phase:'START'}]);
 await tenant(f.tenant_id,async c=>{await insert(c,row(f,cl.attempt,'RECOVERY',{lease_id:cl.lease,outcome:'UNKNOWN',http_status:null,reason_code:'LEASE_EXPIRED'}));await c.query("UPDATE control.webhook_deliveries SET lease_until=NULL WHERE id=$1",[f.delivery_id]);});const next=await claim(f);assert.equal(next.attempt,2);assert.equal(await finish(f,next,200),'DELIVERED');
 });
 await test('Rollback compatibility requires retaining approved catalogue',async()=>{
 const n=await qcount('control.payment_notification_attempts');await assert.rejects(migrate(uri,catalogue),/Missing or changed applied migration/);
 staged=await mkdtemp(join(tmpdir(),'zoiko-approved-catalogue-'));for(const name of names)await copyFile(join(catalogue,name),join(staged,name));await copyFile(sqlPath,join(staged,'0035_payment_notification_attempts.sql'));await migrate(uri,staged);assert.equal(await qcount('control.payment_notification_attempts'),n);
 });
 // These probes must remain visible as gaps, never greenwashed by the test-only protocol above.
 for(const [name,probe] of [
 ['SQL accepts RESULT without START',async()=>{const f=await fixture();await tenant(f.tenant_id,c=>insert(c,row(f,1,'RESULT')));}],
 ['SQL accepts different START/RESULT leases',async()=>{const f=await fixture();await tenant(f.tenant_id,async c=>{await insert(c,row(f));await insert(c,row(f,1,'RESULT',{lease_id:'different_lease'}));});}],
 ['SQL allows explicit backdated created_at',async()=>{const f=await fixture();await tenant(f.tenant_id,c=>insert(c,row(f,1,'START',{created_at:'2000-01-01T00:00:00Z'})));}]
 ]){try{await probe();results.push({name,status:'GAP_OBSERVED'});}catch{results.push({name,status:'REVIEW_REQUIRED',message:'SQL behavior changed; review before interpreting.'});}}
 results.push({name:'Production writer/API history integration and receiver signatures',status:'BLOCKED',message:'No production attempt-history writer exists. SQL protocol tests do not validate the runtime or signatures. Separate integration tests required after implementation.'});
 console.log(JSON.stringify({status:'NO-GO',environment:'fresh disposable fictional database only',results},null,2));
 process.exitCode=results.some(r=>r.status!=='PASS')?1:0;
} finally {
 if(pendingClient)await pendingClient.end().catch(()=>{});
 if(runtime)await runtime.end().catch(()=>{});if(admin)await admin.end().catch(()=>{});
 if(receiver)await new Promise(r=>receiver.close(r));if(container)await container.stop();if(staged)await rm(staged,{recursive:true,force:true});
}
