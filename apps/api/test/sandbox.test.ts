import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import {FinanceService} from '@zoiko/finance';
import { validResponse } from '@zoiko/contracts';
import { TenantDatabase, sql, signWebhook, verifyWebhook } from '@zoiko/shared-kernel';
import { createApp } from '../dist/app.js';
import { migrate } from '../dist/migrate.js';
import { createSimulator, deliverSimulatorWebhooks } from '../../psp-simulator/dist/server.js';
import { createCorexStub } from '../../corex-stub/dist/server.js';
let container: StartedPostgreSqlContainer, runtime: Awaited<ReturnType<typeof createApp>>, simDb: TenantDatabase, stubDb: TenantDatabase;
let issuer: Server, sim: Server, stub: Server, receiver: Server, base: string, issuerUrl: string, receiverUrl: string;
let appConfig:Parameters<typeof createApp>[0];
let signingKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
const logs: string[] = [], received: string[] = [];
let merchantSecret = '';
const acceptanceArtifacts=process.env.P2_ARTIFACT_DIR??'docs/reports/artifacts/2026-12-07-phase2';
let activeTenant:string|undefined;let activeMerchant='mer_demo';
async function listen(server: Server) { await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); const a = server.address(); if (!a || typeof a === 'string')
    throw new Error('No port'); return `http://127.0.0.1:${a.port}`; }
const financeSubject = '00000000-0000-4000-8000-000000000103', approverSubject = '00000000-0000-4000-8000-000000000105';
async function token(sub = '00000000-0000-4000-8000-000000000101') { return new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: 'sandbox-test' }).setSubject(sub).setIssuer(issuerUrl).setAudience('zoikopay-pilot-api').setIssuedAt().setExpirationTime('10m').sign(signingKey); }
async function req(path: string, opts: {
    method?: string;
    body?: unknown;
    key?: string;
    subject?: string;
    idempotency?: string;
    headers?: Record<string, string>;
} = {}) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Idempotency-Key': opts.idempotency ?? randomUUID(), ...opts.headers };
    headers['X-Tenant-Id']=activeTenant??'ten_demo';
    if (opts.key)
        headers['X-Api-Key'] = opts.key;
    else
        headers.Authorization = 'Bearer ' + await token(opts.subject);
    const response = await fetch(base + path, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    return { status: response.status, body: await response.json() };
}
async function create(token = 'tok_sim_success') { const r = await req('/v1/payment_intents', { method: 'POST', body: { merchant_id: activeMerchant, amount_minor: '4900', currency: 'USD', external_reference: 'INV-DEMO-' + randomUUID().slice(0, 8), payment_method_token: token } }); expect(r.status).toBe(201); expect(validResponse('createPayment', r.status, r.body)).toBe(true); return r.body; }
async function paid() { const payment = await create(); const r = await req(`/v1/payment_intents/${payment.id}/confirm`, { method: 'POST', body: {} }); expect(r.status).toBe(202); expect(validResponse('confirmPayment', r.status, r.body)).toBe(true); await runtime.execution.process(activeTenant??'ten_demo', r.body.operation_id); return { id: payment.id, op: r.body.operation_id }; }

const today=()=>new Date().toISOString().slice(0,10);
async function withTenant(tenant:string,work:()=>Promise<void>) {
 const admin=new TenantDatabase('finance',container.getConnectionUri());const merchant='mer_'+tenant.slice(4);
 try{
  await admin.pool.query("INSERT INTO control.tenants(id,name,status) VALUES($1,$1,'ACTIVE')",[tenant]);
  await admin.pool.query("INSERT INTO control.merchants(id,tenant_id,legal_cell_id,status) VALUES($1,$2,'cell_demo','ACTIVE')",[merchant,tenant]);
  await admin.pool.query("INSERT INTO control.kyc_sandbox_exemptions(tenant_id,merchant_id,reason) VALUES($1,$2,'Isolated finance/recovery regression fixture, not KYC approval')",[tenant,merchant]);
  await admin.pool.query("INSERT INTO control.charge_execution_controls(tenant_id,new_charges_enabled,reason,changed_by) VALUES($1,true,'Isolated sandbox test fixture','test-fixture')",[tenant]);
  await admin.pool.query("INSERT INTO control.memberships(user_id,tenant_id,role) SELECT id,$1,CASE id WHEN 'usr_admin' THEN 'merchant_admin' WHEN 'usr_finance' THEN 'finance' WHEN 'usr_ops_approver' THEN 'payops_approver' ELSE 'finance_approver' END FROM control.users WHERE id IN ('usr_admin','usr_finance','usr_finance_approver','usr_ops_approver')",[tenant]);
 }finally{await admin.close();}
 const oldTenant=activeTenant,oldMerchant=activeMerchant;activeTenant=tenant;activeMerchant=merchant;
 try{await work();}finally{activeTenant=oldTenant;activeMerchant=oldMerchant;}
}
async function reconcileAll() {
 await runtime.relay(activeTenant!);
 const files=await req('/v1/finance/sandbox_files',{subject:financeSubject});expect(files.status).toBe(200);
 expect((await req('/v1/finance/imports',{method:'POST',subject:financeSubject,body:files.body.settlement})).status).toBe(201);
 expect((await req('/v1/finance/imports',{method:'POST',subject:financeSubject,body:files.body.bank})).status).toBe(201);
}
async function importMissingBank() {
 await paid();await runtime.relay(activeTenant!);const files=await req('/v1/finance/sandbox_files',{subject:financeSubject});
 expect((await req('/v1/finance/imports',{method:'POST',subject:financeSubject,body:files.body.settlement})).status).toBe(201);return files.body;
}

beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16.6-alpine').withDatabase('zoikopay_pilot').withUsername('pilot_admin').withPassword('local-dev-only-admin').start();
    await migrate(container.getConnectionUri());
    await migrate(container.getConnectionUri());
    const pair = await generateKeyPair('RS256');
    signingKey = pair.privateKey;
    const jwk = { ...await exportJWK(pair.publicKey), kid: 'sandbox-test', alg: 'RS256', use: 'sig' };
    issuer = createServer((_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ keys: [jwk] })); });
    issuerUrl = await listen(issuer);
    function url(user: string, password: string) { const u = new URL(container.getConnectionUri()); u.username = user; u.password = password; return u.href; }
    simDb = new TenantDatabase('simulator', url('zp_simulator', 'local-dev-only-simulator'));
    stubDb = new TenantDatabase('corex_stub', url('zp_corex_stub', 'local-dev-only-corex'));
    sim = createSimulator(simDb, 'sim-test');
    stub = createCorexStub(stubDb, 'corex-test');
    const simUrl = await listen(sim), stubUrl = await listen(stub);
    receiver = createServer(async (request, response) => { let raw = ''; for await (const chunk of request)
        raw += chunk; const ok = verifyWebhook(raw, request.headers['x-zoiko-signature'] as string, merchantSecret); if (ok)
        received.push(raw); response.statusCode = ok ? 200 : 400; response.end(); });
    receiverUrl = await listen(receiver);
    appConfig = { mode: 'sandbox', issuer: issuerUrl, audience: 'zoikopay-pilot-api', controlUrl: url('zp_control', 'local-dev-only-control'), executionUrl: url('zp_execution_ts', 'local-dev-only-execution'), governanceUrl: url('zp_governance_ts', 'local-dev-only-governance'), financeUrl: url('zp_finance_ts', 'local-dev-only-finance'), simulatorUrl: simUrl, simSecret: 'sim-test', providerWebhookSecret: 'provider-test', corexUrl: stubUrl, corexSecret: 'corex-test', dataKey: '1'.repeat(64), webhookAllowedOrigins: [receiverUrl], log: line => logs.push(line) };
    runtime=await createApp(appConfig);
    await runtime.app.listen(0, '127.0.0.1');
    base = await runtime.app.getUrl();
}, 120000);
afterAll(async () => { await runtime?.close(); for (const server of [issuer, sim, stub, receiver])
    if (server)
        await new Promise<void>(r => server.close(() => r())); await simDb?.close(); await stubDb?.close(); await container?.stop(); });
describe('sandbox backend end-to-end', () => {
    it('removes private KYC assessments, notes and search signals from merchant HTTP responses while preserving reviewer access',async()=>{
      const tag=randomUUID().replaceAll('-','').slice(0,12).toUpperCase(),maker={actor:{sub:'00000000-0000-4000-8000-000000000101',role:'merchant_admin' as const,tenantId:'ten_demo',credential:'oidc' as const},traceId:'privacy-fixture'},reviewer={...maker,actor:{...maker.actor,sub:'00000000-0000-4000-8000-000000000107',role:'compliance_reviewer' as const}};
      const profile={legal_name:'Fictional private KYC '+tag,entity_type:'SOLE_PROPRIETOR',country:'IN',address:'Fictional street',activity:'Fictional retail',tax_pan:'TESTPAN_'+tag,registration_id:'TESTREG_'+tag,gst_applicable:false,gstin:'',persons:[{id:'person_owner',name:'Fictional Owner '+tag,role:'SIGNATORY',ownership_percent:100,tax_pan:'TESTPAN_PERSON_'+tag,address:'Fictional personal street',identity_reference:'TESTID_'+tag}],bank:{holder:'Fictional private KYC '+tag,account:'TESTBANK_'+tag,ifsc:'TESTIFSC_'+tag},due_diligence:{capabilities:['CARD_PAYMENTS'],category:'RETAIL',annual_turnover_minor:'0',complex_ownership:true,politically_exposed:true,source_of_funds:'Declared fictional capital',business_model:'Declared fictional sales'},consent:true};
      const created=await runtime.kyc.create(maker,{profile},randomUUID()),aid=String(created.id),privateNote='PRIVATE_KYC_CANARY duplicate identity investigation';
      await runtime.kyc.review(reviewer,aid,{version:1,action:'note',reason:privateNote},randomUUID());
      for(const subject of ['00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-000000000102']){
        const detail=await req('/v1/merchant_applications/'+aid,{subject});expect(detail.status).toBe(200);expect(detail.body).not.toHaveProperty('risk');expect(detail.body).not.toHaveProperty('risk_snapshot');expect(detail.body.profile.due_diligence).toEqual(profile.due_diligence);expect(JSON.stringify(detail.body)).not.toContain(privateNote);
        const list=await req('/v1/merchant_applications',{subject});const row=list.body.items.find((x:{id:string})=>x.id===aid);expect(row).not.toHaveProperty('risk_level');expect(row).not.toHaveProperty('review_escalated');
        for(const category of ['application','decisions','attempts']){const history=await req('/v1/merchant_applications/'+aid+'/history?category='+category+'&q=PRIVATE_KYC_CANARY',{subject});expect(history.status).toBe(200);expect(history.body.items).toEqual([]);expect(history.body.next_cursor).toBeNull();}
      }
      const internal=await req('/v1/merchant_applications/'+aid,{subject:reviewer.actor.sub});expect(internal.status).toBe(200);expect(internal.body.risk.score).toBeGreaterThan(0);expect(internal.body.risk.flags.length).toBeGreaterThan(0);expect(JSON.stringify(internal.body.history)).toContain(privateNote);
      const privateSearch=await req('/v1/merchant_applications/'+aid+'/history?q=PRIVATE_KYC_CANARY',{subject:reviewer.actor.sub});expect(privateSearch.body.items).toHaveLength(1);
      // Same identity in another fictional application remains an enforcement hold, not public diagnostic detail.
      await runtime.kyc.create(maker,{profile:{...profile,legal_name:profile.legal_name+' second'}},randomUUID());
      const denied=await req('/v1/payment_intents',{method:'POST',body:{merchant_id:created.merchant_id,amount_minor:'4900',currency:'USD',external_reference:'PRIVATE-CHECK-'+tag,payment_method_token:'tok_sim_success'}});expect(denied.status).toBe(403);expect(JSON.stringify(denied.body)).not.toMatch(/duplicate_identity|PRIVATE_KYC_CANARY|risk_flags/);expect(denied.body.type).toBe('urn:zoikopay:problem:application_review_required');
      const retained=await runtime.kyc.get(reviewer,aid);expect(retained.risk.duplicate_identity).toBe(true);expect(JSON.stringify(retained.history)).toContain(privateNote);
      const endpoint='/v1/merchant_applications/'+aid+'/investigations',checker='00000000-0000-4000-8000-000000000108';
      expect((await req(endpoint)).status).toBe(403);
      expect((await req(endpoint,{subject:'00000000-0000-4000-8000-000000000104'})).status).not.toBe(200);
      const openKey=randomUUID(),opening={action:'open',reason:'Investigate exact fictional reference overlap'};
      const opened=await req(endpoint,{method:'POST',subject:reviewer.actor.sub,idempotency:openKey,body:opening});expect(opened.status).toBe(200);expect(opened.body.payment_hold_released).toBe(false);
      expect((await req(endpoint,{method:'POST',subject:reviewer.actor.sub,idempotency:openKey,body:opening})).body).toEqual(opened.body);
      const claimed=await req(endpoint,{method:'POST',subject:reviewer.actor.sub,body:{action:'claim',version:opened.body.version,reason:'Independent reviewer assigned to fictional match'}});expect(claimed.status).toBe(200);
      const proposed=await req(endpoint,{method:'POST',subject:reviewer.actor.sub,body:{action:'propose',version:claimed.body.version,disposition:'RELATED_LEGITIMATE_IDENTITY',reason:'Fictional related business; no verification waiver requested'}});expect(proposed.status).toBe(200);
      expect((await req(endpoint,{method:'POST',subject:reviewer.actor.sub,body:{action:'confirm',version:proposed.body.version,reason:'Self confirmation must be rejected'}})).status).toBe(403);
      const confirmed=await req(endpoint,{method:'POST',subject:checker,body:{action:'confirm',version:proposed.body.version,reason:'Independent disposition only; preserve all eligibility holds'}});expect(confirmed.status).toBe(200);expect(confirmed.body).toMatchObject({status:'RESOLVED_WITH_HOLD',payment_hold_released:false,live_enabled:false});
      const before=await runtime.kyc.get(maker,aid);
      await runtime.kyc.update(maker,aid,{version:before.version,profile:{...profile,address:'Changed fictional address',due_diligence:{...profile.due_diligence,annual_export_turnover_minor:'120000'}}},randomUUID());
      expect((await runtime.kyc.get(maker,aid)).profile.due_diligence?.annual_export_turnover_minor).toBe('120000');
      const stale=await req(endpoint,{method:'POST',subject:reviewer.actor.sub,body:{action:'claim',version:confirmed.body.version,reason:'Cannot decide against changed evidence'}});expect(stale.status).toBe(409);expect(stale.body.type).toContain('case_evidence_changed');
      const reopened=await req(endpoint,{method:'POST',subject:reviewer.actor.sub,body:{action:'open',version:confirmed.body.version,reason:'Reopen against updated fictional evidence'}});expect(reopened.status).toBe(200);
      const race=await Promise.all([reviewer.actor.sub,checker].map(subject=>req(endpoint,{method:'POST',subject,body:{action:'claim',version:reopened.body.version,reason:'Concurrent independent reviewer ownership request'}})));expect(race.map(r=>r.status).sort()).toEqual([200,409]);
      const history=await req(endpoint,{subject:reviewer.actor.sub});expect(history.body.history.length).toBeGreaterThanOrEqual(6);expect(history.body.history.every((h:{correlation_id:string})=>Boolean(h.correlation_id))).toBe(true);
      const caseOwner=history.body.items[0].owner,ownerCtx={...reviewer,actor:{...reviewer.actor,sub:caseOwner}},basis=await runtime.kyc.investigationContext(ownerCtx,aid);let caseVersion=history.body.items[0].version;
      for(let i=0;i<52;i++){const result=await runtime.governance.reviewKyc(ownerCtx,basis,{action:'note',version:caseVersion,reason:'Fictional paginated investigation note '+i},randomUUID()) as {version:number};caseVersion=result.version;}
      const page1=await req(endpoint,{subject:checker});expect(page1.body.history).toHaveLength(50);expect(page1.body.next_cursor).toBeTruthy();
      const page2=await req(endpoint+'?cursor='+page1.body.next_cursor,{subject:checker});expect(page2.status).toBe(200);expect(page2.body.history.length).toBeGreaterThan(0);expect(new Set([...page1.body.history,...page2.body.history].map((h:{id:string})=>h.id)).size).toBe(page1.body.history.length+page2.body.history.length);
      expect((await req(endpoint+'?cursor=invalid',{subject:checker})).status).toBe(400);

      expect((await req('/v1/payment_intents',{method:'POST',body:{merchant_id:created.merchant_id,amount_minor:'4900',currency:'USD',external_reference:'AFTER-CASE-'+tag,payment_method_token:'tok_sim_success'}})).status).toBe(403);
      const gov=new TenantDatabase('governance',appConfig.governanceUrl);try{await expect(gov.tenant('ten_demo',tx=>tx.execute(sql`UPDATE governance.case_history SET action='forged' WHERE case_id=${opened.body.id}`))).rejects.toThrow();await expect(gov.tenant('ten_demo',tx=>tx.execute(sql`DELETE FROM governance.case_history WHERE case_id=${opened.body.id}`))).rejects.toThrow();expect((await gov.tenant('ten_negative',tx=>tx.execute(sql`SELECT id FROM governance.case_history WHERE case_id=${opened.body.id}`))).rows).toEqual([]);}finally{await gov.close();}

    });
    it('accepts only signed workspace-bound console sessions and preserves engine membership authorization',async()=>{
      const key=Buffer.from('a'.repeat(64),'hex'),isolated=await createApp({...appConfig,consoleBridgeKey:'a'.repeat(64)});
      try{await isolated.app.listen(0,'127.0.0.1');const address=await isolated.app.getUrl();
        const assertion=async(subject='console:00000000-0000-4000-8000-000000000010',tenant='ten_northwind',patch:Record<string,unknown>={},signer=key)=>new SignJWT({tenant,...patch}).setProtectedHeader({alg:'HS256'}).setSubject(subject).setIssuer('zoiko-local-console').setAudience('zoikopay-pilot-api').setIssuedAt().setExpirationTime('60s').setJti(randomUUID()).sign(signer);
        const call=async(jwt:string,tenant='ten_northwind',path='/v1/me',method='GET',body?:unknown)=>fetch(address+path,{method,headers:{Authorization:'ConsoleSession '+jwt,'X-Tenant-Id':tenant,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:body?JSON.stringify(body):undefined});
        const clockToken=async(iat:number,exp:number)=>new SignJWT({tenant:'ten_northwind'}).setProtectedHeader({alg:'HS256'}).setSubject('console:00000000-0000-4000-8000-000000000010').setIssuer('zoiko-local-console').setAudience('zoikopay-pilot-api').setIssuedAt(iat).setExpirationTime(exp).setJti(randomUUID()).sign(key);
        const clockNow=Math.floor(Date.now()/1000);expect((await call(await clockToken(clockNow+2,clockNow+62))).status).toBe(200);expect((await call(await clockToken(clockNow+30,clockNow+90))).status).toBe(401);expect((await call(await clockToken(clockNow-30,clockNow+40))).status).toBe(401);expect((await call(await clockToken(clockNow-59,clockNow-1))).status).toBe(401);
        const own=await assertion(),identity=await call(own);expect(identity.status).toBe(200);expect(await identity.json()).toMatchObject({subject:'console:00000000-0000-4000-8000-000000000010',tenant_id:'ten_northwind',role:'merchant_admin'});
        expect((await call(own,'ten_alder')).status).toBe(401);
        expect((await call(await assertion(undefined,undefined,{},Buffer.from('b'.repeat(64),'hex')))).status).toBe(401);
        expect((await call(await assertion('console:00000000-0000-4000-8000-000000000001'))).status).toBe(403);
        const viewer=await assertion('console:00000000-0000-4000-8000-000000000012','ten_alder',{role:'merchant_admin'});expect(await (await call(viewer,'ten_alder')).json()).toMatchObject({role:'merchant_viewer'});
        expect((await call(viewer,'ten_alder','/v1/payment_intents','POST',{merchant_id:'mer_demo',amount_minor:'4900',currency:'USD',external_reference:'forbidden',payment_method_token:'tok_sim_success'})).status).toBe(403);
        const profile={legal_name:'Single-login KYC test',entity_type:'INDIVIDUAL',address:'Fictional sandbox address',country:'IN',activity:'Fictional test sales',tax_pan:'TESTPAN_SINGLE_LOGIN',gst_applicable:false,gstin:'',registration_id:'',persons:[{id:'person_signatory',name:'Fictional Signer',role:'SIGNATORY',ownership_percent:100,identity_reference:'TESTID_SINGLE',tax_pan:'TESTPAN_SIGNER_SINGLE',address:'Fictional signer address'}],bank:{holder:'Single-login KYC test',account:'TESTBANK_SINGLE',ifsc:'TESTIFSC_SINGLE'},contact:{email:'support@example.test',phone:'+91 90000 00000',website:''},consent:true};
        const created=await call(own,'ten_northwind','/v1/merchant_applications','POST',{profile});expect(created.status).toBe(201);const app=await created.json() as {id:string};
        expect((await call(own,'ten_northwind','/v1/merchant_applications/'+app.id)).status).toBe(200);
        expect((await call(viewer,'ten_alder','/v1/merchant_applications/'+app.id)).status).toBe(404);
        const expired=await new SignJWT({tenant:'ten_northwind'}).setProtectedHeader({alg:'HS256'}).setSubject('console:00000000-0000-4000-8000-000000000010').setIssuer('zoiko-local-console').setAudience('zoikopay-pilot-api').setIssuedAt(Math.floor(Date.now()/1000)-120).setExpirationTime(Math.floor(Date.now()/1000)-60).setJti(randomUUID()).sign(key);expect((await call(expired)).status).toBe(401);
        const impersonating=await token('console:00000000-0000-4000-8000-000000000010');expect((await fetch(address+'/v1/me',{headers:{Authorization:'Bearer '+impersonating,'X-Tenant-Id':'ten_northwind'}})).status).toBe(401);
      }finally{await isolated.close();}
    });
    it('maps the legacy console merchant to ten_demo only without changing approver permissions',async()=>{
      const subject='console:00000000-0000-4000-8000-000000000019';
      expect(await runtime.control.authenticateSubject(subject,'ten_demo')).toMatchObject({role:'merchant_admin',tenantId:'ten_demo'});
      await expect(runtime.control.authenticateSubject(subject,'ten_northwind')).rejects.toMatchObject({status:403});
      expect(await runtime.control.authenticateSubject('console:00000000-0000-4000-8000-000000000002','ten_demo')).toMatchObject({role:'payops_approver'});
    });
    it('distinguishes merchant finance read access from internal finance and blocks financial writes',async()=>{
      const actor=await runtime.control.authenticateSubject('console:00000000-0000-4000-8000-000000000014','ten_northwind'),ctx={actor,traceId:randomUUID()};expect(actor.role).toBe('merchant_finance');
      expect((await runtime.execution.list(ctx)).items).toEqual([]);expect((await runtime.execution.disputes(ctx)).items).toEqual([]);expect((await runtime.finance.journals(ctx)).items).toEqual([]);
      await expect(runtime.execution.create(ctx,{merchant_id:'mer_demo',amount_minor:'4900',currency:'USD',external_reference:'forbidden',payment_method_token:'tok_sim_success'},randomUUID())).rejects.toMatchObject({status:403});
      await expect(runtime.execution.openDispute(ctx,{payment_id:'pi_'+'a'.repeat(32),reason:'DUPLICATE',simulated:true},randomUUID())).rejects.toMatchObject({status:403});
      const internal={actor:{...actor,role:'finance' as const},traceId:randomUUID()};await expect(runtime.execution.list(internal)).rejects.toMatchObject({status:403});
    });
    it('serves tenant-scoped simulated disputes through the strict HTTP contract',async()=>{
      const p=await paid(),body={payment_id:p.id,reason:'DUPLICATE',simulated:true},key=randomUUID();
      const opened=await req('/v1/disputes',{method:'POST',body,idempotency:key});expect(opened.status).toBe(201);expect(opened.body).toMatchObject({simulated:true,financial_effects:false});
      expect((await req('/v1/disputes',{method:'POST',body,idempotency:key})).body.id).toBe(opened.body.id);
      expect((await req('/v1/disputes',{method:'POST',body:{...body,unexpected:true}})).status).toBe(400);
      expect((await req('/v1/disputes')).body.items.some((d:{id:string})=>d.id===opened.body.id)).toBe(true);
      const path='/v1/disputes/'+opened.body.id;
      expect((await req(path)).body.history).toHaveLength(1);
      expect((await req(path+'/actions',{method:'POST',body:{version:1,action:'respond',response_reference:'TESTEVIDENCE_HTTP',simulated:true}})).status).toBe(200);
      expect((await req(path+'/actions',{method:'POST',subject:'00000000-0000-4000-8000-000000000106',body:{version:2,action:'lose',simulated:true}})).body.status).toBe('LOST');
      expect((await req('/v1/payment_intents/'+p.id)).body).toMatchObject({status:'SUCCEEDED',amount_refunded_minor:'0'});
    });
    it('generates server and publishable test keys with separate capabilities', async () => {
        const keys = await req('/v1/api_keys', { method: 'POST', body: { label: 'sandbox suite' } });
        expect(keys.status).toBe(201);
        expect(keys.body.secret_key).toMatch(/^zp_sk_test_/);
        expect(keys.body.publishable_key).toMatch(/^zp_pk_test_/);
        expect((await req('/v1/me', { key: keys.body.publishable_key })).status).toBe(401);
        const method = await req('/v1/payment_methods', { method: 'POST', body: { scenario: 'success' }, headers: { 'X-Publishable-Key': keys.body.publishable_key } });
        expect(method.body.id).toBe('tok_sim_success');
        const listing = await req('/v1/api_keys');
        expect(JSON.stringify(listing.body)).not.toContain(keys.body.secret_key);
        expect(logs.join('')).not.toContain(keys.body.secret_key);
        expect((await req('/v1/api_keys/' + keys.body.id, { method: 'DELETE' })).status).toBe(200);
        expect((await req('/v1/payment_methods', { method: 'POST', body: { scenario: 'success' }, headers: { 'X-Publishable-Key': keys.body.publishable_key } })).status).toBe(401);
    });
    it('Case A: concurrent retries create one intent, operation, provider charge and journal', async () => {
        const key = randomUUID(), body = { merchant_id: 'mer_demo', amount_minor: '4900', currency: 'USD', external_reference: 'INV-A', payment_method_token: 'tok_sim_success' };
        const created = await Promise.all([req('/v1/payment_intents', { method: 'POST', body, idempotency: key }), req('/v1/payment_intents', { method: 'POST', body: { ...body }, idempotency: key })]);
        expect(created.map(r => r.status)).toEqual([201, 201]);
        expect(created[0]!.body.id).toBe(created[1]!.body.id);
        expect((await req('/v1/payment_intents', { method: 'POST', body: { ...body, amount_minor: '5900' }, idempotency: key })).status).toBe(422);
        const pid = created[0]!.body.id, confirmKey = randomUUID();
        const confirmed = await Promise.all([req(`/v1/payment_intents/${pid}/confirm`, { method: 'POST', body: {}, idempotency: confirmKey }), req(`/v1/payment_intents/${pid}/confirm`, { method: 'POST', body: {}, idempotency: confirmKey })]);
        expect(confirmed.map(r => r.status)).toEqual([202, 202]);
        const op = confirmed[0]!.body.operation_id;
        expect(op).toBe(confirmed[1]!.body.operation_id);
        await Promise.all([runtime.execution.process('ten_demo', op), runtime.execution.process('ten_demo', op)]);
        await runtime.execution.inquire('ten_demo', op);
        expect((await req(`/v1/payment_intents/${pid}`)).body).toMatchObject({ status: 'SUCCEEDED', amount_captured_minor: '4900', livemode: false });
        expect((await simDb.tenant('ten_demo', async (tx) => (await tx.execute(sql `SELECT * FROM simulator.effects WHERE attempt_ref=${'sim_' + op}`)).rows)).length).toBe(1);
        await runtime.relay('ten_demo');
        await runtime.relay('ten_demo');
        const journals = await req('/v1/finance/journals', { subject: financeSubject });
        expect(journals.body.items.filter((row: {
            effect_key: string;
        }) => row.effect_key === 'capture:' + op)).toHaveLength(1);
    });
    it('Case B: timeout remains UNKNOWN until inquiry proves success or decline, without charging again', async () => {
        for (const [scenario, outcome] of [['tok_sim_timeout_success', 'SUCCEEDED'], ['tok_sim_timeout_declined', 'FAILED']]) {
            const pi = await create(scenario);
            const confirmed = await req(`/v1/payment_intents/${pi.id}/confirm`, { method: 'POST', body: {} });
            const op = confirmed.body.operation_id;
            expect(await runtime.execution.process('ten_demo', op)).toBe('UNKNOWN');
            expect((await req(`/v1/payment_intents/${pi.id}`)).body.status).toBe('PROCESSING');
            expect((await req(`/v1/payment_intents/${pi.id}/confirm`, { method: 'POST', body: {} })).status).toBe(409);
            expect(await runtime.execution.inquire('ten_demo', op)).toBe(outcome);
            expect((await req(`/v1/payment_intents/${pi.id}`)).body.status).toBe(outcome);
            expect((await req(`/v1/payment_intents/${pi.id}/timeline`)).body.items.some((entry: {
                kind: string;
            }) => entry.kind === 'INQUIRY')).toBe(true);
            await runtime.relay('ten_demo');
            if (outcome === 'FAILED')
                expect((await req('/v1/finance/journals', { subject: financeSubject })).body.items.some((row: {
                    effect_key: string;
                }) => row.effect_key === 'capture:' + op)).toBe(false);
        }
    });
    it('Case C: refunds retain the original success and reserve funds against concurrent requests', async () => {
        const pi = await paid();
        const key = randomUUID();
        const body = { payment_intent: pi.id, amount_minor: '1500', reason: 'Partial sandbox refund' };
        const refund = await req('/v1/refunds', { method: 'POST', body, idempotency: key });
        expect(refund.status).toBe(202);
        expect((await req('/v1/refunds', { method: 'POST', body, idempotency: key })).body.id).toBe(refund.body.id);
        await runtime.execution.process('ten_demo', refund.body.operation_id);
        expect((await req(`/v1/payment_intents/${pi.id}`)).body).toMatchObject({ status: 'SUCCEEDED', amount_refunded_minor: '1500' });
        const another = await paid();
        const results = await Promise.all([1, 2].map(() => req('/v1/refunds', { method: 'POST', body: { payment_intent: another.id, amount_minor: '3000', reason: 'Concurrent test' } })));
        expect(results.map(r => r.status).sort()).toEqual([202, 409]);
        expect((await req('/v1/refunds', { method: 'POST', body: { payment_intent: pi.id, amount_minor: '4000', reason: 'Too much' } })).body.type).toContain('amount_exceeds_refundable');
        expect((await req('/v1/refunds', { method: 'POST', body, subject: '00000000-0000-4000-8000-000000000102' })).status).toBe(403);
    });
    it('simulates buyer authentication without a second charge', async () => {
        const pi = await create('tok_sim_requires_action');
        const confirmed = await req(`/v1/payment_intents/${pi.id}/confirm`, { method: 'POST', body: {} });
        await runtime.execution.process('ten_demo', confirmed.body.operation_id);
        expect((await req(`/v1/payment_intents/${pi.id}`)).body.status).toBe('REQUIRES_CUSTOMER_ACTION');
        expect((await req(`/v1/payment_intents/${pi.id}/complete_authentication`, { method: 'POST', body: {} })).body.status).toBe('SUCCEEDED');
    });
    it('verifies provider signatures, deduplicates events and reviews contradictory evidence', async () => {
        const pi = await paid();
        const payload = { tenant_id: 'ten_demo', event_id: randomUUID(), attempt_ref: 'sim_' + pi.op, amount_minor: '4900', currency: 'USD', outcome: 'FAILED' }, raw = JSON.stringify(payload);
        for (const signature of ['invalid', signWebhook(raw, 'provider-test', Math.floor(Date.now() / 1000) - 301)])
            expect((await fetch(base + '/webhooks/providers/sim', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zoiko-Signature': signature }, body: raw })).status).toBe(400);
        const send = () => fetch(base + '/webhooks/providers/sim', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zoiko-Signature': signWebhook(raw, 'provider-test') }, body: raw });
        expect((await send()).status).toBe(202);
        expect((await send()).status).toBe(202);
        expect(await runtime.execution.processInbox('ten_demo')).toBe(1);
        await runtime.relay('ten_demo');
        expect((await req(`/v1/payment_intents/${pi.id}`)).body).toMatchObject({ status: 'SUCCEEDED', under_review: true });
        expect((await req('/v1/cases', { subject: financeSubject })).body.items.length).toBeGreaterThan(0);
    });
    it('delivers simulator webhooks and signed merchant events with durable delivery records', async () => {
        const endpoint = await req('/v1/webhook_endpoints', { method: 'POST', body: { url: receiverUrl + '/events' } });
        expect(endpoint.status).toBe(201);
        merchantSecret = endpoint.body.signing_secret;
        const pi = await paid();
        await new Promise(resolve => setTimeout(resolve, 1100));
        expect(await deliverSimulatorWebhooks(simDb, 'ten_demo', base + '/webhooks/providers/sim', 'provider-test')).toBeGreaterThan(0);
        await runtime.execution.processInbox('ten_demo');
        await runtime.relay('ten_demo');
        await runtime.control.deliverWebhooks('ten_demo');
        expect(received.some(raw => JSON.parse(raw).aggregate_id === pi.op)).toBe(true);
        expect((await req('/v1/webhook_deliveries')).body.items.some((row: {
            status: string;
        }) => row.status === 'DELIVERED')).toBe(true);
        expect((await req('/v1/webhook_endpoints', { method: 'POST', body: { url: 'http://169.254.169.254/latest/meta-data' } })).status).toBe(400);
    });
    it('matches synthetic PSP and bank evidence and keeps journals balanced and immutable', async () => {
        const pi = await paid();
        const refund = await req('/v1/refunds', { method: 'POST', body: { payment_intent: pi.id, amount_minor: '1500', reason: 'Reconciliation test' } });
        await runtime.execution.process('ten_demo', refund.body.operation_id);
        await runtime.relay('ten_demo');
        const batch = 'payout_' + randomUUID(), date = '2026-11-24', lines = [{ provider_attempt_ref: 'sim_' + pi.op, kind: 'CHARGE', gross_minor: '4900', fee_minor: '0', net_minor: '4900', currency: 'USD', payout_batch_id: batch, value_date: date }, { provider_attempt_ref: 'sim_' + refund.body.operation_id, kind: 'REFUND', gross_minor: '1500', fee_minor: '0', net_minor: '-1500', currency: 'USD', payout_batch_id: batch, value_date: date }];
        const input = { kind: 'PSP_SETTLEMENT', lines };
        const imported = await req('/v1/finance/imports', { method: 'POST', body: input, subject: financeSubject });
        expect(imported.status).toBe(201);
        expect((await req('/v1/finance/imports', { method: 'POST', body: input, subject: financeSubject })).body.duplicate).toBe(true);
        expect((await req(`/v1/payment_intents/${pi.id}/settlement`)).body.status).toBe('PSP_SETTLED');
        expect((await req('/v1/finance/imports', { method: 'POST', subject: financeSubject, body: { kind: 'BANK_STATEMENT', lines: [{ amount_minor: '3400', currency: 'USD', reference: batch, value_date: date }] } })).status).toBe(201);
        expect((await req(`/v1/payment_intents/${pi.id}/settlement`)).body.status).toBe('BANK_RECEIVED');
        const journals = await req('/v1/finance/journals', { subject: financeSubject });
        for (const journal of journals.body.items) {
            let sum = 0n;
            for (const entry of journal.entries)
                sum += (entry.direction === 'DEBIT' ? 1n : -1n) * BigInt(entry.amount_minor);
            expect(sum).toBe(0n);
            expect(journal.approval_status).toBe('DRAFT_SANDBOX');
        }
        await expect(runtime.databases[3]!.tenant('ten_demo', async (tx) => { await tx.execute(sql `INSERT INTO finance.journals(id,tenant_id,effect_key,source_type,source_id,trace_id) VALUES('invalid_balance','ten_demo','invalid_balance','TEST','test','test')`); })).rejects.toThrow(/balanced/);
        await expect(runtime.databases[3]!.pool.query('UPDATE finance.journal_entries SET amount_minor=1')).rejects.toThrow(/permission denied/);
    });
    it('requires independent correction and export approval and gets an idempotent CoreX acknowledgement', async () => {
        await withTenant('ten_export_success',async()=>{
        await paid();await paid();
        await runtime.relay(activeTenant!);
        const journals = await req('/v1/finance/journals', { subject: financeSubject });
        const proposed = await req('/v1/finance/corrections', { method: 'POST', subject: financeSubject, body: { journal_id: journals.body.items[0].id, reason: 'Draft reversal test' } });
        expect(proposed.status).toBe(201);
        expect((await req(`/v1/finance/corrections/${proposed.body.id}/approve`, { method: 'POST', body: {}, subject: financeSubject })).status).toBe(403);
        expect((await req(`/v1/finance/corrections/${proposed.body.id}/approve`, { method: 'POST', body: {}, subject: approverSubject })).status).toBe(200);
        const correctionQueue=await req('/v1/finance/corrections',{subject:approverSubject});expect(correctionQueue.body.items).toHaveLength(1);expect(correctionQueue.body.items[0].status).toBe('APPROVED');
        const captured=(await req('/v1/payment_intents?limit=25')).body.items;const inspections=await Promise.all(captured.map(p=>req('/v1/payment_intents/'+p.id+'/inspection')));expect(inspections.some(r=>r.body.ledger.items.some(j=>j.source_type==='APPROVED_CORRECTION'))).toBe(true);
        const own = await req('/v1/finance/corrections', { method: 'POST', subject: approverSubject, body: { journal_id: journals.body.items[1].id, reason: 'Self approval test' } });
        expect((await req(`/v1/finance/corrections/${own.body.id}/approve`, { method: 'POST', body: {}, subject: approverSubject })).body.type).toContain('four_eyes_required');
        await reconcileAll();
        const batch = await req('/v1/finance/corex_batches', { method: 'POST', subject: financeSubject, body: {business_date:today()} });
        expect(batch.status).toBe(201);
        expect((await req(`/v1/finance/corex_batches/${batch.body.id}/send`, { method: 'POST', subject: financeSubject, body: {} })).status).toBe(409);
        expect((await req(`/v1/finance/corex_batches/${batch.body.id}/approve`, { method: 'POST', subject: approverSubject, body: {} })).status).toBe(200);
        const sent = await req(`/v1/finance/corex_batches/${batch.body.id}/send`, { method: 'POST', subject: financeSubject, body: {} });
        expect(sent.status).toBe(200);
        expect(sent.body.status).toBe('ACKNOWLEDGED');
        expect((await req(`/v1/finance/corex_batches/${batch.body.id}/send`, { method: 'POST', subject: financeSubject, body: {} })).body.ack_ref).toBe(sent.body.ack_ref);
        });
    });
    it('opens one owned missing-bank case and preserves evidence-based resolution history',async()=>{
      await withTenant('ten_missing_bank',async()=>{
        const files=await importMissingBank();
        for(let n=0;n<2;n++)expect((await req('/v1/finance/reconcile',{method:'POST',subject:financeSubject,body:{}})).status).toBe(200);
        let cases=await req('/v1/finance/exceptions',{subject:financeSubject});
        const missing=cases.body.items.filter((c:{type:string;status:string})=>c.type==='MISSING_BANK_RECEIPT'&&c.status!=='RESOLVED');expect(missing).toHaveLength(1);expect(missing[0].owner).toBe('queue:finance');
        expect((await req(`/v1/finance/exceptions/${missing[0].id}/claim`,{method:'POST',subject:financeSubject,body:{}})).body.owner).toBe(financeSubject);
        expect((await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:today()}})).body.type).toContain('reconciliation_blocked');
        expect((await req('/v1/finance/imports',{method:'POST',subject:financeSubject,body:files.bank})).status).toBe(201);
        cases=await req('/v1/finance/exceptions',{subject:financeSubject});expect(cases.body.items.find((c:{id:string})=>c.id===missing[0].id).status).toBe('RESOLVED');
        const history=await runtime.databases[3]!.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT action FROM finance.exception_history WHERE exception_id=${missing[0].id} ORDER BY at`)).rows);
        expect(history.map(r=>r.action)).toEqual(['OPENED','ASSIGNED','EVIDENCE_RESOLVED']);
      });
    });
    it('creates one owned late-settlement case using the explicit sandbox date window',async()=>{
      await withTenant('ten_late_receipt',async()=>{
        await importMissingBank();
        const ctx={actor:{sub:financeSubject,tenantId:activeTenant!,role:'finance' as const,credential:'oidc' as const},traceId:'aabbccddeeff00112233445566778899'};
        const early=new FinanceService(runtime.databases[3]!,undefined,{now:()=>new Date('2000-01-01T00:00:00Z')});
        expect((await early.reconcile(ctx,await runtime.execution.settlementFacts(ctx) as never)).status).toBe('COMPLETE');
        expect((await req('/v1/finance/exceptions',{subject:financeSubject})).body.items.some((r:{type:string})=>r.type==='LATE_SETTLEMENT')).toBe(false);
        const late=new FinanceService(runtime.databases[3]!,undefined,{now:()=>new Date(Date.now()+10*86400000)});
        const facts=await runtime.execution.settlementFacts(ctx);
        await late.reconcile(ctx,facts as never);await late.reconcile(ctx,facts as never);
        const cases=await req('/v1/finance/exceptions',{subject:financeSubject});const rows=cases.body.items.filter((row:{type:string})=>row.type==='LATE_SETTLEMENT');
        expect(rows).toHaveLength(1);expect(rows[0].owner).toBe('queue:finance');
      });
    });
    it('does not treat a manual case resolution as bank evidence',async()=>{
      await withTenant('ten_no_fabrication',async()=>{
        await importMissingBank();const cases=await req('/v1/finance/exceptions',{subject:financeSubject});
        for(const c of cases.body.items)await req(`/v1/finance/exceptions/${c.id}/resolve`,{method:'POST',subject:financeSubject,body:{resolution:'Reviewed but bank evidence is still absent'}});
        const batch=await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:today()}});expect(batch.status).toBe(409);expect(batch.body.type).toContain('journal_not_reconciled');
      });
    });
    it('scopes export journals to an explicit UTC business date',async()=>{
      await withTenant('ten_business_date',async()=>{
        await paid();await reconcileAll();
        expect((await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{}})).status).toBe(400);
        expect((await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:'2026-02-30'}})).status).toBe(400);
        expect((await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:'2000-01-01'}})).status).toBe(409);
        const batch=await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:today()}});expect(batch.status).toBe(201);expect(batch.body.business_date).toBe(today());
      });
    });
    it('rechecks new blockers on approval and send without delivering an unsafe batch',async()=>{
      await withTenant('ten_recheck_export',async()=>{
        await paid();await reconcileAll();const batch=await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:today()}});expect(batch.status).toBe(201);
        const pending=await importMissingBank();
        expect((await req(`/v1/finance/corex_batches/${batch.body.id}/approve`,{method:'POST',subject:approverSubject,body:{}})).status).toBe(409);
        await req('/v1/finance/imports',{method:'POST',subject:financeSubject,body:pending.bank});
        expect((await req(`/v1/finance/corex_batches/${batch.body.id}/approve`,{method:'POST',subject:approverSubject,body:{}})).status).toBe(200);
        const another=await importMissingBank();
        expect((await req(`/v1/finance/corex_batches/${batch.body.id}/send`,{method:'POST',subject:financeSubject,body:{}})).status).toBe(409);
        expect((await stubDb.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT id FROM corex_stub.batches WHERE id=${batch.body.id}`)).rows)).length).toBe(0);
        await req('/v1/finance/imports',{method:'POST',subject:financeSubject,body:another.bank});
        expect((await req(`/v1/finance/corex_batches/${batch.body.id}/send`,{method:'POST',subject:financeSubject,body:{}})).status).toBe(200);
      });
    });
    it('recovers a previous remote acknowledgement without sending a new export after a blocker',async()=>{
      await withTenant('ten_export_uncertain',async()=>{
        await paid();await reconcileAll();const batch=await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:today()}});
        await req(`/v1/finance/corex_batches/${batch.body.id}/approve`,{method:'POST',subject:approverSubject,body:{}});
        const saved=await runtime.databases[3]!.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT payload FROM finance.corex_batches WHERE id=${batch.body.id}`)).rows[0]!);
        const address=stub.address();if(!address||typeof address==='string')throw new Error('Stub unavailable');
        const sent=await fetch(`http://127.0.0.1:${address.port}/batches`,{method:'POST',headers:{'Content-Type':'application/json','X-Corex-Secret':'corex-test','X-Tenant-Id':activeTenant!},body:JSON.stringify(saved.payload)});expect(sent.status).toBe(200);const ack=await sent.json();
        await importMissingBank();
        const recovered=await req(`/v1/finance/corex_batches/${batch.body.id}/send`,{method:'POST',subject:financeSubject,body:{}});expect(recovered.status).toBe(200);expect(recovered.body.ack_ref).toBe(ack.ack_ref);
        expect((await stubDb.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT id FROM corex_stub.batches WHERE id=${batch.body.id}`)).rows)).length).toBe(1);
      });
    });
    it('rejects a direct database export of an unreconciled journal',async()=>{
      await withTenant('ten_db_export_guard',async()=>{
        await paid();await runtime.relay(activeTenant!);const journal=(await req('/v1/finance/journals',{subject:financeSubject})).body.items[0];
        await expect(runtime.databases[3]!.tenant(activeTenant!,async tx=>{await tx.execute(sql`INSERT INTO finance.corex_batches(id,tenant_id,payload,created_by,status,business_date) VALUES('batch_invalid',${activeTenant},${JSON.stringify({business_date:today(),journals:[{id:journal.id}]})}::jsonb,${financeSubject},'DRAFT',${today()}::date)`);})).rejects.toThrow();
      });
    });
    it('recovers pending, provider-unavailable and dropped-connection scenarios without another instruction',async()=>{
      for(const [scenario,expected] of [['tok_sim_pending','SUCCEEDED'],['tok_sim_provider_unavailable','FAILED'],['tok_sim_network_interruption','SUCCEEDED']]){
        const pi=await create(scenario);const confirmed=await req(`/v1/payment_intents/${pi.id}/confirm`,{method:'POST',body:{}});const op=confirmed.body.operation_id;
        expect(await runtime.execution.process('ten_demo',op)).toBe('UNKNOWN');
        if(scenario==='tok_sim_pending'){expect(await runtime.execution.inquire('ten_demo',op)).toBe('UNKNOWN');expect(await runtime.execution.inquire('ten_demo',op)).toBe('UNKNOWN');}
        expect(await runtime.execution.inquire('ten_demo',op)).toBe(expected);
        const records=await simDb.tenant('ten_demo',async tx=>(await tx.execute(sql`SELECT attempt_ref FROM simulator.effects WHERE attempt_ref=${'sim_'+op}`)).rows);expect(records).toHaveLength(1);
        const timeline=await req(`/v1/payment_intents/${pi.id}/timeline`);expect(JSON.stringify(timeline.body)).not.toContain(scenario);
      }
    });
    it('verifies refund failures and supports multiple partial refunds followed by a full remaining refund',async()=>{
      const pi=await paid();
      for(const simulation of ['decline','timeout_declined']){
        const refund=await req('/v1/refunds',{method:'POST',body:{payment_intent:pi.id,amount_minor:'1500',reason:'Failure injection',simulation}});expect(refund.status).toBe(202);
        await runtime.execution.process('ten_demo',refund.body.operation_id);await runtime.execution.inquire('ten_demo',refund.body.operation_id);
        expect((await req('/v1/refunds/'+refund.body.id)).body.status).toBe('FAILED');expect((await req('/v1/payment_intents/'+pi.id)).body.amount_refunded_minor).toBe('0');
      }
      for(const [amount,simulation] of [['1500','pending'],['3400','success']]){
        const refund=await req('/v1/refunds',{method:'POST',body:{payment_intent:pi.id,amount_minor:amount,reason:'Verified refund',simulation}});expect(refund.status).toBe(202);
        await runtime.execution.process('ten_demo',refund.body.operation_id);
        for(let i=0;i<3;i++)await runtime.execution.inquire('ten_demo',refund.body.operation_id);
        expect((await req('/v1/refunds/'+refund.body.id)).body.status).toBe('SUCCEEDED');
      }
      expect((await req('/v1/payment_intents/'+pi.id)).body).toMatchObject({status:'SUCCEEDED',amount_refunded_minor:'4900'});
      expect((await req('/v1/refunds',{method:'POST',body:{payment_intent:pi.id,amount_minor:'1',reason:'Over refund'}})).status).toBe(409);
    });
    it('simulates duplicated, delayed, stale and invalid-signature callbacks without changing proven success',async()=>{
      for(const scenario of ['tok_sim_duplicate_webhook','tok_sim_delayed_webhook','tok_sim_out_of_order_webhook','tok_sim_invalid_signature']){
        await withTenant('ten_'+scenario.slice(8),async()=>{
          const pi=await create(scenario);const confirmed=await req(`/v1/payment_intents/${pi.id}/confirm`,{method:'POST',body:{}});await runtime.execution.process(activeTenant!,confirmed.body.operation_id);
          if(scenario==='tok_sim_delayed_webhook'){
            const pending=await simDb.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT available_at>now() AS future FROM simulator.webhook_jobs`)).rows[0]);expect(pending?.future).toBe(true);
            expect(await deliverSimulatorWebhooks(simDb,activeTenant!,base+'/webhooks/providers/sim','provider-test')).toBe(0);
          }
          await simDb.tenant(activeTenant!,async tx=>{await tx.execute(sql`UPDATE simulator.webhook_jobs SET available_at=now()`);});
          await deliverSimulatorWebhooks(simDb,activeTenant!,base+'/webhooks/providers/sim','provider-test');await runtime.execution.processInbox(activeTenant!);
          expect((await req('/v1/payment_intents/'+pi.id)).body).toMatchObject({status:'SUCCEEDED',under_review:false});
          const inbox=await runtime.databases[1]!.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT provider_event_id FROM execution.webhook_inbox WHERE signature_valid`)).rows);
          expect(inbox).toHaveLength(scenario==='tok_sim_invalid_signature'?0:scenario==='tok_sim_out_of_order_webhook'?2:1);
        });
      }
    });
    it('reports verified own-provider health and an explicit live NO-GO',async()=>{
      const health=await req('/v1/providers/health');expect(health.status).toBe(200);expect(health.body).toMatchObject({provider_id:'SIM',environment:'sandbox',status:'HEALTHY'});
      const readiness=await req('/v1/readiness');expect(readiness.body.live).toMatchObject({enabled:false,status:'NO_GO'});expect(readiness.body.provider.simulated).toBe(true);
    });
    it('pauses new sandbox charges while preserving inquiry and refund recovery',async()=>{
      await withTenant('ten_charge_controls',async()=>{
        const pi=await create('tok_sim_timeout_success');
        const confirmed=await req(`/v1/payment_intents/${pi.id}/confirm`,{method:'POST',body:{}});
        await runtime.execution.process(activeTenant!,confirmed.body.operation_id);
        const queued=await create();const next=await req(`/v1/payment_intents/${queued.id}/confirm`,{method:'POST',body:{}});
        expect((await req('/v1/sandbox/execution_control',{method:'POST',body:{enabled:false,reason:'Pause for operational investigation'}})).status).toBe(200);
        expect((await req('/v1/payment_intents',{method:'POST',body:{merchant_id:activeMerchant,amount_minor:'4900',currency:'USD',payment_method_token:'tok_sim_success',external_reference:'PAUSED'}})).status).toBe(403);
        await expect(runtime.execution.process(activeTenant!,next.body.operation_id)).rejects.toThrow();
        await runtime.execution.inquire(activeTenant!,confirmed.body.operation_id);
        expect((await req('/v1/payment_intents/'+pi.id)).body.status).toBe('SUCCEEDED');
        const refund=await req('/v1/refunds',{method:'POST',body:{payment_intent:pi.id,amount_minor:'100',reason:'Recovery while paused'}});expect(refund.status).toBe(202);
        await runtime.execution.process(activeTenant!,refund.body.operation_id);expect((await req('/v1/refunds/'+refund.body.id)).body.status).toBe('SUCCEEDED');
        expect((await req('/v1/sandbox/execution_control',{method:'POST',body:{enabled:true,reason:'Unauthorized restart attempt'}})).status).toBe(403);
        expect((await req('/v1/sandbox/execution_control',{method:'POST',subject:'00000000-0000-4000-8000-000000000106',body:{enabled:true,reason:'Approved sandbox restart'}})).status).toBe(200);
        await runtime.execution.process(activeTenant!,next.body.operation_id);expect((await req('/v1/payment_intents/'+queued.id)).body.status).toBe('SUCCEEDED');
      });
    });
    it('enforces shared principal and edge request budgets with HTTP 429',async()=>{
      for(const edge of [false,true]){
        const limited=await createApp({...appConfig,rateLimits:{namespace:randomUUID(),edgePerMinute:edge?2:100,principalPerMinute:edge?100:2,clock:{now:()=>new Date('2026-11-25T12:00:00Z')}}});
        try{
          await limited.app.listen(0,'127.0.0.1');const address=await limited.app.getUrl();
          const headers={Authorization:'Bearer '+(edge?'invalid-token':await token()),'X-Tenant-Id':'ten_demo'};
          for(let i=0;i<2;i++)expect((await fetch(address+'/v1/me',{headers})).status).toBe(edge?401:200);
          const blocked=await fetch(address+'/v1/me',{headers});expect(blocked.status).toBe(429);expect(blocked.headers.get('Retry-After')).toBe('60');expect(blocked.headers.get('X-Trace-Id')).toMatch(/^[a-f0-9]{32}$/);
          if(!edge)expect((await fetch(address+'/v1/me',{headers:{Authorization:'Bearer '+await token(financeSubject),'X-Tenant-Id':'ten_demo'}})).status).toBe(200);
        }finally{await limited.close();}
      }
    });
    it('restricts database metrics to authorized tenant operators and rejects raw PIN fields',async()=>{
      expect((await req('/internal/v1/metrics')).status).toBe(403);
      const metrics=await req('/internal/v1/metrics',{subject:'00000000-0000-4000-8000-000000000106'});
      expect(metrics.status).toBe(200);expect(metrics.body).toMatchObject({environment:'sandbox',source:'database'});expect(metrics.body.execution).toBeDefined();
      expect((await req('/v1/api_keys',{method:'POST',body:{label:'Raw PIN rejected',pin:'1234'}})).status).toBe(400);
    });
    it('requires explicit tenant selection for identities with multiple memberships',async()=>{
      const response=await fetch(base+'/v1/me',{headers:{Authorization:'Bearer '+await token()}});
      expect(response.status).toBe(400);expect((await response.json()).type).toContain('tenant_context_required');
      expect((await req('/v1/me')).body.tenant_id).toBe('ten_demo');
    });
    it('rejects database attempts to fabricate capture without provider evidence', async () => {
        const pi = await create();
        const confirmed = await req(`/v1/payment_intents/${pi.id}/confirm`, { method: 'POST', body: {} });
        await expect(runtime.databases[1]!.tenant('ten_demo', async (tx) => { await tx.execute(sql `UPDATE execution.operations SET outcome='SUCCEEDED' WHERE id=${confirmed.body.operation_id}`); })).rejects.toThrow();
        await expect(runtime.databases[1]!.tenant('ten_demo', async (tx) => { await tx.execute(sql `UPDATE execution.payment_intents SET status='SUCCEEDED',amount_captured_minor=4900 WHERE id=${pi.id}`); })).rejects.toThrow();
        expect((await req(`/v1/payment_intents/${pi.id}`)).body.status).toBe('PROCESSING');
    });
    it('retains rejected settlement evidence and matches corrected files without false bank receipt', async () => {
        const pi = await paid();
        await runtime.relay('ten_demo');
        const batch = 'corrected_' + randomUUID(), date = '2026-11-24';
        const wrong = { provider_attempt_ref: 'sim_' + pi.op, kind: 'CHARGE', gross_minor: '4800', fee_minor: '0', net_minor: '4800', currency: 'USD', payout_batch_id: batch, value_date: date };
        expect((await req('/v1/finance/imports', { method: 'POST', subject: financeSubject, body: { kind: 'PSP_SETTLEMENT', lines: [wrong] } })).status).toBe(201);
        expect((await req(`/v1/payment_intents/${pi.id}/settlement`)).body.status).toBe('UNSETTLED');
        expect((await req('/v1/finance/imports', { method: 'POST', subject: financeSubject, body: { kind: 'PSP_SETTLEMENT', lines: [{ ...wrong, gross_minor: '4900', net_minor: '4900' }] } })).status).toBe(201);
        await req('/v1/finance/imports', { method: 'POST', subject: financeSubject, body: { kind: 'BANK_STATEMENT', lines: [{ amount_minor: '4800', currency: 'USD', reference: batch, value_date: date }] } });
        expect((await req(`/v1/payment_intents/${pi.id}/settlement`)).body.status).toBe('PSP_SETTLED');
        await req('/v1/finance/imports', { method: 'POST', subject: financeSubject, body: { kind: 'BANK_STATEMENT', lines: [{ amount_minor: '4900', currency: 'USD', reference: batch, value_date: date }] } });
        expect((await req(`/v1/payment_intents/${pi.id}/settlement`)).body.status).toBe('BANK_RECEIVED');
    });
    it('waits for the journal and can reconcile previously imported evidence afterwards', async () => {
        const pi = await paid();
        const batch = 'journal_wait_' + randomUUID();
        await req('/v1/finance/imports', { method: 'POST', subject: financeSubject, body: { kind: 'PSP_SETTLEMENT', lines: [{ provider_attempt_ref: 'sim_' + pi.op, kind: 'CHARGE', gross_minor: '4900', fee_minor: '0', net_minor: '4900', currency: 'USD', payout_batch_id: batch, value_date: '2026-11-24' }] } });
        expect((await req(`/v1/payment_intents/${pi.id}/settlement`)).body.status).toBe('UNSETTLED');
        await runtime.relay('ten_demo');
        expect((await req('/v1/finance/reconcile', { method: 'POST', subject: financeSubject, body: {} })).status).toBe(200);
        expect((await req(`/v1/payment_intents/${pi.id}/settlement`)).body.status).toBe('PSP_SETTLED');
    });
    it('audits malformed JSON and returns a trace without retaining untrusted card bytes', async () => {
        const response = await fetch(base + '/webhooks/providers/sim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"card_number":"4242424242424242",' });
        expect(response.status).toBe(400);
        expect(response.headers.get('X-Trace-Id')).toMatch(/^[a-f0-9]{32}$/);
        const records = await runtime.databases[1]!.tenant('ten_security', async (tx) => (await tx.execute(sql `SELECT payload_raw FROM execution.webhook_inbox`)).rows);
        expect(JSON.stringify(records)).not.toContain('4242424242424242');
    });
    it('rejects card data, foreign-tenant writes, and missing idempotency keys', async () => {
        const body = { merchant_id: 'mer_demo', amount_minor: '4900', currency: 'USD', external_reference: 'INV-TEST', payment_method_token: 'tok_sim_success' };
        expect((await req('/v1/payment_intents', { method: 'POST', body: { ...body, card_number: '4242424242424242' } })).status).toBe(400);
        expect((await req('/v1/payment_intents', { method: 'POST', body: { ...body, merchant_id: 'mer_negative' } })).status).toBe(404);
        const response = await fetch(base + '/v1/payment_intents', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await token() }, body: JSON.stringify(body) });
        expect(response.status).toBe(400);
        expect(logs.join('')).not.toContain('4242424242424242');
    });
    it('seals posted journals against balanced appends and propagates conflict holds before relay',async()=>{
      await withTenant('ten_audit_holds',async()=>{
        const paidPayment=await paid();await runtime.relay(activeTenant!);
        const financeCtx={actor:{tenantId:activeTenant!,sub:financeSubject,role:'finance' as const,credential:'oidc' as const},traceId:randomUUID()};
        const j=(await runtime.finance.journals(financeCtx)).items[0]!;
        await expect(runtime.databases[3]!.tenant(activeTenant!,async tx=>{for(const [direction,account]of [['DEBIT','1100'],['CREDIT','2100']])await tx.execute(sql`INSERT INTO finance.journal_entries(id,tenant_id,journal_id,account_code,direction,amount_minor,currency) VALUES(${randomUUID()},${activeTenant!},${j.id},${account},${direction},777,'USD')`);})).rejects.toMatchObject({cause:{message:expect.stringContaining('sealed')}});
        await reconcileAll();
        const initial=await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:today()}});expect(initial.status).toBe(201);
        expect((await req('/v1/finance/corex_batches/'+initial.body.id+'/approve',{method:'POST',subject:approverSubject,body:{}})).status).toBe(200);
        const payload={tenant_id:activeTenant!,event_id:'same-audit-event',attempt_ref:'sim_'+paidPayment.op,amount_minor:'4900',currency:'USD',outcome:'SUCCEEDED'};
        for(const outcome of ['SUCCEEDED','FAILED']){const raw=JSON.stringify({...payload,outcome});await runtime.execution.webhook(raw,signWebhook(raw,'provider-test'));}
        expect((await runtime.execution.payment({actor:{tenantId:activeTenant!,sub:'audit',role:'merchant_admin',credential:'oidc'},traceId:randomUUID()},paidPayment.id)).under_review).toBe(true);
        const approved=await req('/v1/finance/corex_batches/'+initial.body.id+'/approve',{method:'POST',subject:approverSubject,body:{}});expect(approved.status).toBe(409);expect(approved.body.type).toContain('execution_evidence_hold');
        const deniedSend=await req('/v1/finance/corex_batches/'+initial.body.id+'/send',{method:'POST',subject:financeSubject,body:{}});expect(deniedSend.status).toBe(409);
        expect(await stubDb.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT id FROM corex_stub.batches WHERE id=${initial.body.id}`)).rows)).toHaveLength(0);
        await runtime.relay(activeTenant!);
        const next=await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:today()}});expect(next.status).toBe(409);
      });
    });
    it('recovers a pre-send crash only by authoritative not-found and the same simulator instruction',async()=>{
      await withTenant('ten_audit_dispatch',async()=>{
        const p=await create(),r=await req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}}),op=r.body.operation_id;
        await runtime.databases[1]!.tenant(activeTenant!,tx=>tx.execute(sql`UPDATE execution.provider_attempts SET sent_at=now(),dispatch_lease_until=now()-interval '1 second' WHERE operation_id=${op}`));
        expect(await runtime.execution.process(activeTenant!,op)).toBe('SUCCEEDED');
        await runtime.execution.process(activeTenant!,op);
        const effects=await simDb.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT * FROM simulator.effects WHERE attempt_ref=${'sim_'+op}`)).rows);expect(effects).toHaveLength(1);
      });
    });
    it('fences stale webhook delivery completions and counts both attempts',async()=>{
      const tenant='ten_audit_delivery';await withTenant(tenant,async()=>{
        let first:import('node:http').ServerResponse|undefined,seen!:()=>void,count=0;const receivedFirst=new Promise<void>(r=>seen=r);
        const server=createServer((req,res)=>{req.resume();if(++count===1){first=res;seen();}else{res.writeHead(200);res.end('{}');}});const url=await listen(server);
        const {ControlService}=await import('@zoiko/control'),control=new ControlService(runtime.databases[0]!,{dataKey:'a'.repeat(64),allowedOrigins:[url]});const ctx={actor:{tenantId:tenant,sub:'audit',role:'merchant_admin' as const,credential:'oidc' as const},traceId:randomUUID()};
        try{await control.createWebhook(ctx,url);await control.queueEvent({event_id:randomUUID(),event_type:'payment.intent.created.v1',tenant_id:tenant,aggregate_id:'audit',trace_id:ctx.traceId,occurred_at:new Date().toISOString(),payload:{livemode:false}});
          const stale=control.deliverWebhooks(tenant);await receivedFirst;await runtime.databases[0]!.tenant(tenant,tx=>tx.execute(sql`UPDATE control.webhook_deliveries SET lease_until=now()-interval '1 second'`));await control.deliverWebhooks(tenant);first!.writeHead(500);first!.end('{}');await stale;
          const deliveries=await control.webhookDeliveries(ctx);expect(deliveries.items[0]).toMatchObject({status:'DELIVERED',attempts:2});
        }finally{first?.end();await new Promise<void>(r=>server.close(()=>r()));}
      });
    });
    it('accepts normal-format KYC profiles without treating bank account numbers as card payments',async()=>{
      const name='Onboarding API '+randomUUID().slice(0,8),profile={legal_name:name,entity_type:'SOLE_PROPRIETOR',address:'Onboarding test address',country:'IN',activity:'Onboarding validation',tax_pan:'ABCDE1234F',gst_applicable:false,gstin:'',registration_id:'REG-ONBOARDING-001',persons:[{id:'person_signer',name:'Onboarding Signer',role:'SIGNATORY',ownership_percent:100,identity_reference:'ID-DOCUMENT-001'}],bank:{holder:name,account:'1234567890123452',ifsc:'ABCD0123456'},consent:true};
      const created=await req('/v1/merchant_applications',{method:'POST',body:{profile}});expect(created.status).toBe(201);expect(created.body.status).toBe('DRAFT');expect(created.body.simulated).toBe(false);const saved=await req('/v1/merchant_applications/'+created.body.id);expect(saved.body.profile.tax_pan).toBe(profile.tax_pan);const consent=await req('/v1/merchant_applications/'+created.body.id+'/ckycr_consent',{method:'POST',body:{version:saved.body.version,action:'grant',subject_id:'business',purpose:'MERCHANT_CDD',policy_version:'CKYCR_CONSENT_1'}});expect(consent.status).toBe(200);expect(consent.body).toMatchObject({retrieval_status:'BLOCKED_NOT_AUTHORIZED',satisfies_requirements:false});
      expect((await req('/v1/merchant_applications',{method:'POST',body:{profile:{...profile,bank:{...profile.bank,card_number:'4111111111111111'}}}})).status).toBe(400);
    });

    it('completes merchant HTTP onboarding and blocks challenge completion after KYC suspension',async()=>{
      const name='HTTP Fictional Merchant '+randomUUID().slice(0,8),profile={due_diligence:{capabilities:['CARD_PAYMENTS'],category:'RETAIL',annual_turnover_minor:'0',complex_ownership:false,politically_exposed:false,source_of_funds:'',business_model:''},legal_name:name,entity_type:'SOLE_PROPRIETOR',address:'Synthetic Indian address',country:'IN',activity:'Fictional audit sales',tax_pan:'TESTPAN_HTTP_FLOW',gst_applicable:true,gstin:'TESTGST_HTTP_FLOW',registration_id:'TESTREG_HTTP_FLOW',persons:[{id:'person_signer',name:'Fictional HTTP Signer',role:'SIGNATORY',ownership_percent:100,identity_reference:'TESTID_HTTP_FLOW',tax_pan:'TESTPAN_SIGNER_HTTP',address:'Fictional signatory address, India'}],bank:{holder:name,account:'TESTBANK_HTTP_FLOW',ifsc:'TESTIFSC_HTTP_FLOW'},contact:{email:'support@example.test',phone:'+91 90000 00000',website:''},consent:true};
      const created=await req('/v1/merchant_applications',{method:'POST',body:{profile}});expect(created.status).toBe(201);const aid=created.body.id;
      let detail=await req('/v1/merchant_applications/'+aid);
      for(const r of detail.body.requirements){const fields=r.expected_fields;const uploaded=await req('/v1/merchant_applications/'+aid+'/documents',{method:'POST',body:{version:detail.body.version,kind:r.kind,subject_id:r.subject_id,filename:r.kind+'.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:Buffer.from(JSON.stringify({synthetic:true,document_kind:r.kind,subject_id:r.subject_id,scenario:'PASS',fields})).toString('base64'),expires_on:'2030-01-01'}});expect(uploaded.status).toBe(201);detail=await req('/v1/merchant_applications/'+aid);}
      expect((await req('/v1/merchant_applications/'+aid+'/submit',{method:'POST',body:{version:detail.body.version}})).status).toBe(202);
      for(let i=0;i<30;i++)if(!await runtime.kyc.process('ten_demo'))break;
      detail=await req('/v1/merchant_applications/'+aid);expect(detail.body.status).toBe('UNDER_REVIEW');for(const j of detail.body.jobs){expect(j.status).toBe('PASSED');expect(j.request_id).toBeTruthy();expect(j.result.request_id).toBe(j.request_id);expect(j.result.simulated).toBe(true);}
      expect(detail.body.attempt_history).toEqual([]);
      const internalAttempts=await req('/v1/merchant_applications/'+aid,{subject:'00000000-0000-4000-8000-000000000107'});expect(internalAttempts.body.attempt_history.length).toBeGreaterThan(0);
      const reviewer='00000000-0000-4000-8000-000000000107',checker='00000000-0000-4000-8000-000000000108';
      expect((await req('/v1/merchant_applications/'+aid+'/review',{method:'POST',subject:reviewer,body:{version:detail.body.version,action:'under_review',reason:'Independent HTTP evidence review'}})).status).toBe(200);detail=await req('/v1/merchant_applications/'+aid);
      expect((await req('/v1/merchant_applications/'+aid+'/review',{method:'POST',subject:checker,body:{version:detail.body.version,action:'approve',reason:'Independent HTTP approval'}})).status).toBe(200);
      detail=await req('/v1/merchant_applications/'+aid);expect((await req('/v1/merchant_applications/'+aid+'/capabilities',{method:'POST',subject:checker,body:{version:detail.body.version,capability:'CARD_PAYMENTS',status:'APPROVED',reason:'Explicit HTTP sandbox card acceptance'}})).status).toBe(200);
      const beforeCorrection=await req('/v1/payment_intents',{method:'POST',body:{merchant_id:created.body.merchant_id,amount_minor:'2000',currency:'USD',external_reference:'KYC-CREATE-BEFORE-CORRECTION',payment_method_token:'tok_sim_success'}});expect(beforeCorrection.status).toBe(201);
      // Reopen through the actual API: approval must be withdrawn before any new charge.
      detail=await req('/v1/merchant_applications/'+aid);
      expect((await req('/v1/merchant_applications/'+aid+'/remediate',{method:'POST',subject:reviewer,body:{version:detail.body.version,reason:'Reviewer cannot impersonate merchant'}})).status).toBe(403);
      expect((await req('/v1/merchant_applications/'+aid+'/remediate',{method:'POST',body:{version:detail.body.version,reason:'Merchant requests sandbox correction'}})).status).toBe(200);
      expect((await req('/v1/payment_intents/'+beforeCorrection.body.id+'/confirm',{method:'POST',body:{}})).status).toBe(403);
      expect((await req('/v1/payment_intents',{method:'POST',body:{merchant_id:created.body.merchant_id,amount_minor:'2000',currency:'USD',external_reference:'KYC-REMEDIATION-BLOCKED',payment_method_token:'tok_sim_success'}})).status).toBe(403);
      detail=await req('/v1/merchant_applications/'+aid);expect((await req('/v1/merchant_applications/'+aid+'/submit',{method:'POST',body:{version:detail.body.version}})).status).toBe(202);
      for(let i=0;i<30;i++)if(!await runtime.kyc.process('ten_demo'))break;
      detail=await req('/v1/merchant_applications/'+aid);expect((await req('/v1/merchant_applications/'+aid+'/review',{method:'POST',subject:reviewer,body:{version:detail.body.version,action:'under_review',reason:'Review corrected HTTP submission'}})).status).toBe(200);
      detail=await req('/v1/merchant_applications/'+aid);expect((await req('/v1/merchant_applications/'+aid+'/review',{method:'POST',subject:checker,body:{version:detail.body.version,action:'approve',reason:'Approve corrected HTTP submission'}})).status).toBe(200);
      detail=await req('/v1/merchant_applications/'+aid);expect((await req('/v1/merchant_applications/'+aid+'/capabilities',{method:'POST',subject:checker,body:{version:detail.body.version,capability:'CARD_PAYMENTS',status:'APPROVED',reason:'Explicit HTTP sandbox card acceptance'}})).status).toBe(200);
      const payment=await req('/v1/payment_intents',{method:'POST',body:{merchant_id:created.body.merchant_id,amount_minor:'2000',currency:'USD',external_reference:'HTTP-KYC-CHALLENGE',payment_method_token:'tok_sim_requires_action'}});expect(payment.status).toBe(201);
      const confirmed=await req('/v1/payment_intents/'+payment.body.id+'/confirm',{method:'POST',body:{}});await runtime.execution.process('ten_demo',confirmed.body.operation_id);
      detail=await req('/v1/merchant_applications/'+aid);expect((await req('/v1/merchant_applications/'+aid+'/review',{method:'POST',subject:checker,body:{version:detail.body.version,action:'suspend',reason:'Suspended before customer authentication'}})).status).toBe(200);
      const denied=await req('/v1/payment_intents/'+payment.body.id+'/complete_authentication',{method:'POST',body:{}});expect(denied.status).toBe(403);
      expect((await req('/v1/payment_intents/'+payment.body.id)).body.status).toBe('REQUIRES_CUSTOMER_ACTION');
    });

    it('schedules beyond fifty older unresolved operations without starvation',async()=>{
      await withTenant('ten_audit_fairness',async()=>{
        const ops:string[]=[];for(let i=0;i<51;i++){const p=await create('tok_sim_pending');const r=await req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}});ops.push(r.body.operation_id);}
        const first=await runtime.execution.pending(activeTenant!);expect(first).toHaveLength(50);for(const op of first)await runtime.execution.scheduled(activeTenant!,op);
        expect((await runtime.execution.pending(activeTenant!))[0]).toBe(ops[50]);
        await runtime.execution.escalate(activeTenant!,ops[0]!);expect(await runtime.execution.pending(activeTenant!)).not.toContain(ops[0]);
      });
    });

    it('queries complete history with stable pagination, filters and sanitized inspection',async()=>{
      await withTenant('ten_payment_queries',async()=>{
        const ids=[];for(let i=0;i<105;i++)ids.push((await create()).id);
        const all=await req('/v1/payment_intents?limit=2&sort=amount_minor&direction=asc');expect(all.status).toBe(200);expect(all.body.total).toBe('105');expect(all.body.items).toHaveLength(2);
        const next=await req('/v1/payment_intents?limit=2&sort=amount_minor&direction=asc&cursor='+all.body.next_cursor);expect(next.body.items).toHaveLength(2);expect(new Set([...all.body.items,...next.body.items].map(x=>x.id)).size).toBe(4);
        const summary=await req('/v1/payment_summary');expect(summary.body.counts).toMatchObject({total_intents:'105',awaiting_confirmation:'105',succeeded:'0',unknown:'0'});
        expect((await req('/v1/payment_summary?merchant=other')).body.counts.total_intents).toBe('0');expect((await req('/v1/payment_intents?from=2026-02-30')).status).toBe(400);
        const detail=await req('/v1/payment_intents/'+ids[0]+'/inspection');expect(detail.status).toBe(200);expect(detail.body.timeline[0].actor).toBe('00000000-0000-4000-8000-000000000101');expect(JSON.stringify(detail.body)).not.toContain('tok_sim');expect(detail.body.ledger.items).toEqual([]);
        const p=await req('/v1/payment_intents/'+ids[0]);const duplicate=await req('/v1/payment_intents',{method:'POST',body:{merchant_id:activeMerchant,amount_minor:'4900',currency:'USD',external_reference:p.body.external_reference,payment_method_token:'tok_sim_success'}});expect(duplicate.status).toBe(409);
      });
    });
    it('reserves a large refund until independent approval and posts it only once',async()=>{
      await withTenant('ten_refund_approval',async()=>{
        const p=await req('/v1/payment_intents',{method:'POST',body:{merchant_id:activeMerchant,amount_minor:'20000',currency:'USD',external_reference:'TEST_LARGE',payment_method_token:'tok_sim_success'}});expect(p.status).toBe(201);
        const c=await req('/v1/payment_intents/'+p.body.id+'/confirm',{method:'POST',body:{}});await runtime.execution.process(activeTenant!,c.body.operation_id);
        const r=await req('/v1/refunds',{method:'POST',body:{payment_intent:p.body.id,amount_minor:'15000',reason:'Fictional refund approval test'}});expect(r.body.status).toBe('PENDING_APPROVAL');
        expect((await req('/v1/refund_requests/'+r.body.id+'/actions',{method:'POST',body:{action:'approve',version:1,reason:'Review test'}})).status).toBe(403);
        const key=randomUUID(),path='/v1/refund_requests/'+r.body.id+'/actions',opts={method:'POST',subject:'00000000-0000-4000-8000-000000000106',idempotency:key,body:{action:'approve',version:1,reason:'Independent fictional refund review'}};
        const approved=await req(path,opts);expect(approved.status).toBe(200);expect(approved.body.status).toBe('APPROVED');expect((await req(path,opts)).body).toEqual(approved.body);await runtime.execution.process(activeTenant!,approved.body.operation_id);
        expect((await req('/v1/payment_intents/'+p.body.id)).body.amount_refunded_minor).toBe('15000');expect((await req('/v1/payment_summary')).body.counts.refunds_issued).toBe('1');
      });
    });
    it('binds routing to independently approved policy versions and refuses unsupported fallback',async()=>{
      await withTenant('ten_routing_versions',async()=>{
        const config={merchant_id:activeMerchant,method:'card',currency:'USD',country:'DEMO',minimum_minor:'1',maximum_minor:'10000',priority:10,providers:['SIM'],fallback_providers:[],effective_from:'2020-01-01T00:00:00Z',effective_until:'2099-01-01T00:00:00Z',block:false,risk_restrictions:'CONTROL_ELIGIBILITY_REQUIRED'};
        expect((await req('/v1/routing_policies',{method:'POST',body:{name:'Unsupported',config:{...config,providers:['STRIPE']}}})).status).toBe(400);
        const p=await req('/v1/routing_policies',{method:'POST',body:{name:'Fictional SIM route',config}});expect(p.status).toBe(200);const path='/v1/routing_policies/'+p.body.id+'/actions';expect((await req(path,{method:'POST',body:{action:'approve',version:1,reason:'Cannot self approve'}})).status).toBe(403);
        const actor='00000000-0000-4000-8000-000000000106';expect((await req(path,{method:'POST',subject:actor,body:{action:'approve',version:1,reason:'Independent review'}})).body.version).toBe(2);expect((await req(path,{method:'POST',subject:actor,body:{action:'activate',version:2,reason:'Sandbox activation'}})).body.status).toBe('ACTIVE');
        const paidPayment=await paid();const detail=await req('/v1/payment_intents/'+paidPayment.id+'/inspection');expect(detail.body.routing[0]).toMatchObject({policy_id:p.body.id,policy_version:3});expect(detail.body.attempts[0].routing_decision_id).toBe(detail.body.routing[0].id);
      });
    });

    it('redeems links through the same engine with concurrency limits, replay protection and safe tokens',async()=>{
      await withTenant('ten_payment_links',async()=>{
        const body={merchant_id:activeMerchant,amount_minor:'4900',currency:'USD',description:'Fictional shoe purchase',external_reference:'TEST_LINK',expires_at:new Date(Date.now()+3600000).toISOString(),max_payments:1,return_path:'/',method:'card',scenario:'success'};
        const key=randomUUID(),link=await req('/v1/payment_links',{method:'POST',body,idempotency:key});expect(link.status).toBe(200);expect((await req('/v1/payment_links',{method:'POST',body,idempotency:key})).body.checkout_path).toBe(link.body.checkout_path);
        const token=link.body.checkout_path.split('#')[1],path='/public/v1/payment_links/'+link.body.id;
        const publicReq=async(action='',data:unknown={},secret=token)=>{const r=await fetch(base+path+(action?'/'+action:''),{method:action?'POST':'GET',headers:{'Content-Type':'application/json','X-Link-Token':secret},body:action?JSON.stringify(data):undefined});return {status:r.status,body:await r.json()};};
        expect((await publicReq('redeem',{nonce:randomUUID()})).status).toBe(410);expect((await publicReq('',{},'x'.repeat(43))).status).toBe(404);
        expect((await req('/v1/payment_links/'+link.body.id+'/actions',{method:'POST',body:{action:'activate',version:1,reason:'Fictional link activation'}})).body.status).toBe('ACTIVE');
        const nonce=randomUUID();const concurrent=await Promise.all([publicReq('redeem',{nonce}),publicReq('redeem',{nonce})]);expect(concurrent.map(r=>r.status)).toEqual([200,200]);expect(concurrent[0]!.body.id).toBe(concurrent[1]!.body.id);
        expect((await publicReq('redeem',{nonce:randomUUID()})).status).toBe(409);expect((await publicReq('confirm',{nonce,amount_minor:'1'})).status).toBe(400);
        const confirmed=await publicReq('confirm',{nonce});expect(confirmed.body.status).toBe('PROCESSING');const intent=await req('/v1/payment_intents/'+confirmed.body.id+'/inspection');await runtime.execution.process(activeTenant!,intent.body.attempts[0].operation_id);
        expect((await publicReq('status',{nonce})).body.status).toBe('SUCCEEDED');expect((await req('/v1/payment_links')).body.items[0].lifecycle).toBe('PAID');
        const serialized=JSON.stringify((await req('/v1/payment_links')).body);expect(serialized).not.toContain(token);expect(serialized).not.toContain('token_cipher');
        expect((await req('/v1/payment_links',{method:'POST',body:{...body,return_path:'//evil.example'}})).status).toBe(400);
        expect((await req('/v1/payment_links',{method:'POST',body:{...body,expires_at:new Date(Date.now()-1).toISOString()}})).status).toBe(400);
      });
    });
    it('expires checkout sessions without dispatching or freeing unknown charge reservations',async()=>{
      await withTenant('ten_checkout_expiry',async()=>{
        const p=await req('/v1/payment_intents',{method:'POST',body:{merchant_id:activeMerchant,amount_minor:'4900',currency:'USD',external_reference:'TEST_EXPIRED',payment_method_token:'tok_sim_success',channel:'WEB_CHECKOUT'}});expect(p.status).toBe(201);
        const admin=new TenantDatabase('execution',container.getConnectionUri());try{await admin.pool.query('ALTER TABLE execution.checkout_sessions DISABLE TRIGGER append_only');await admin.pool.query("UPDATE execution.checkout_sessions SET expires_at=now()-interval '1 minute' WHERE intent_id=$1",[p.body.id]);await admin.pool.query('ALTER TABLE execution.checkout_sessions ENABLE TRIGGER append_only');}finally{await admin.close();}
        expect((await req('/v1/payment_intents/'+p.body.id+'/confirm',{method:'POST',body:{}})).status).toBe(410);expect((await req('/v1/payment_intents/'+p.body.id+'/inspection')).body.attempts).toHaveLength(0);
      });
    });

    it('retains link capacity during unknown outcomes and recovers the original simulator effect',async()=>{
      await withTenant('ten_link_unknown',async()=>{
        const l=await req('/v1/payment_links',{method:'POST',body:{merchant_id:activeMerchant,amount_minor:'4900',currency:'USD',description:'Fictional unknown checkout',external_reference:'TEST_UNKNOWN_LINK',expires_at:new Date(Date.now()+3600000).toISOString(),max_payments:1,return_path:'/',method:'card',scenario:'timeout_success'}});expect(l.status).toBe(200);
        await req('/v1/payment_links/'+l.body.id+'/actions',{method:'POST',body:{action:'activate',version:1,reason:'Synthetic recovery journey'}});
        const path='/public/v1/payment_links/'+l.body.id,secret=l.body.checkout_path.split('#')[1];const run=async(action:string,nonce:string)=>{const r=await fetch(base+path+'/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Link-Token':secret},body:JSON.stringify({nonce})});return {status:r.status,body:await r.json()};};
        const nonce=randomUUID();await run('redeem',nonce);const p=await run('confirm',nonce),detail=await req('/v1/payment_intents/'+p.body.id+'/inspection'),op=detail.body.attempts[0].operation_id;await runtime.execution.process(activeTenant!,op);expect((await req('/v1/operations/'+op)).body.outcome).toBe('UNKNOWN');expect((await run('redeem',randomUUID())).status).toBe(409);expect((await req('/v1/operations/'+op+'/recover',{method:'POST',body:{reason:'Unauthorized recovery'}})).status).toBe(403);const recoveryKey=randomUUID(),recoveryOptions={method:'POST',subject:'00000000-0000-4000-8000-000000000106',idempotency:recoveryKey,body:{reason:'Independent recovery inquiry'}};expect((await req('/v1/operations/'+op+'/recover',recoveryOptions)).body.outcome).toBe('SUCCEEDED');expect((await req('/v1/operations/'+op+'/recover',recoveryOptions)).body.outcome).toBe('SUCCEEDED');expect((await req('/v1/payment_intents/'+p.body.id+'/inspection')).body.timeline.filter(e=>e.kind==='RECOVERY_REQUESTED')).toHaveLength(1);expect((await run('status',nonce)).body.status).toBe('SUCCEEDED');expect((await req('/v1/payment_summary')).body.counts).toMatchObject({total_intents:'1',succeeded:'1',unknown:'0'});
      });
    });
    it('refuses an expired active link before allocating any payment',async()=>{
      await withTenant('ten_link_expiry',async()=>{
        const l=await req('/v1/payment_links',{method:'POST',body:{merchant_id:activeMerchant,amount_minor:'4900',currency:'USD',description:'Fictional expiring link',external_reference:'TEST_LINK_EXPIRY',expires_at:new Date(Date.now()+1500).toISOString(),max_payments:1,return_path:'/',method:'card'}});expect(l.status).toBe(200);expect((await req('/v1/payment_links/'+l.body.id+'/actions',{method:'POST',body:{action:'activate',version:1,reason:'Expiry boundary fixture'}})).status).toBe(200);await new Promise(r=>setTimeout(r,1600));const res=await fetch(base+'/public/v1/payment_links/'+l.body.id+'/redeem',{method:'POST',headers:{'Content-Type':'application/json','X-Link-Token':l.body.checkout_path.split('#')[1]},body:JSON.stringify({nonce:randomUUID()})});expect(res.status).toBe(410);expect((await req('/v1/payment_summary')).body.counts.total_intents).toBe('0');expect((await req('/v1/payment_links')).body.items[0].lifecycle).toBe('EXPIRED');
      });
    });

    it('serializes confirmations of historical duplicate references without rewriting either intent',async()=>{
      await withTenant('ten_legacy_payment_reference',async()=>{
        const original=await create(),second='pi_'+randomUUID().replaceAll('-','');const admin=new TenantDatabase('execution',container.getConnectionUri());try{await admin.pool.query("INSERT INTO execution.payment_intents(id,tenant_id,merchant_id,legal_cell_id,amount_minor,currency,status,external_reference,trace_id,payment_method_token,channel) SELECT $1,tenant_id,merchant_id,legal_cell_id,amount_minor,currency,'REQUIRES_CONFIRMATION',external_reference,trace_id,payment_method_token,channel FROM execution.payment_intents WHERE id=$2",[second,original.id]);}finally{await admin.close();}
        const replies=await Promise.all([original.id,second].map(id=>req('/v1/payment_intents/'+id+'/confirm',{method:'POST',body:{}})));expect(replies.map(r=>r.status).sort()).toEqual([202,409]);const accepted=replies.find(r=>r.status===202)!;expect(accepted.body.updated_at).toBe((await req('/v1/payment_intents/'+accepted.body.id)).body.updated_at);const records=(await req('/v1/payment_intents?limit=25')).body.items;expect(records).toHaveLength(2);expect(records.filter(r=>r.status==='REQUIRES_CONFIRMATION')).toHaveLength(1);expect(records.filter(r=>r.status==='PROCESSING')).toHaveLength(1);
      });
    });

    it('records simulated insufficient funds without capture or a success journal',async()=>{
      const p=await create('tok_sim_insufficient_funds');const confirmed=await req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}});expect(confirmed.status).toBe(202);await runtime.execution.process('ten_demo',confirmed.body.operation_id);const inspection=await req('/v1/payment_intents/'+p.id+'/inspection');expect(inspection.status).toBe(200);expect(inspection.body.payment).toMatchObject({status:'FAILED',amount_captured_minor:'0'});expect(inspection.body.attempts[0].outcome_reason).toBe('simulated_insufficient_funds');expect(inspection.body.ledger.items).toHaveLength(0);
    });

    it('accepts delayed authentication callbacks without inventing a financial conflict',async()=>{
      const p=await create('tok_sim_requires_action');const confirmed=await req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}});await runtime.execution.process('ten_demo',confirmed.body.operation_id);expect((await req('/v1/payment_summary?q='+p.id)).body.counts).toMatchObject({unknown:'0',attention:'1'});expect((await req('/v1/payment_intents?q='+p.id+'&limit=25')).body.items[0].outcome_unknown).toBe(false);expect((await req('/v1/payment_intents/'+p.id+'/complete_authentication',{method:'POST',body:{}})).body.status).toBe('SUCCEEDED');const op=await req('/v1/operations/'+confirmed.body.operation_id);const stale={event_id:'TEST_STALE_AUTH_'+randomUUID(),tenant_id:'ten_demo',attempt_ref:op.body.provider_attempt_ref,amount_minor:'4900',currency:'USD',outcome:'REQUIRES_CUSTOMER_ACTION'};const raw=JSON.stringify(stale);expect((await runtime.execution.webhook(raw,signWebhook(raw,'provider-test'))).accepted).toBe(true);await runtime.execution.processInbox('ten_demo');const inspection=await req('/v1/payment_intents/'+p.id+'/inspection');expect(inspection.body.payment).toMatchObject({status:'SUCCEEDED',under_review:false});expect(inspection.body.attempts[0].conflicted).toBe(false);
    });

    it('recovers all 18 historical accounting relationships by read-only effect matching without reposting',async()=>{
      await withTenant('ten_phase1_history',async()=>{
        const payments:string[]=[],operations:string[]=[];
        for(let n=0;n<9;n++){
          const p=await paid();payments.push(p.id);operations.push(p.op);
          const refund=await req('/v1/refunds',{method:'POST',body:{payment_intent:p.id,amount_minor:'1500',reason:'Fictional Phase 1 historical regression'}});expect(refund.status).toBe(202);
          await runtime.execution.process(activeTenant!,refund.body.operation_id);operations.push(refund.body.operation_id);
        }
        const admin=new TenantDatabase('finance',container.getConnectionUri());
        try{
          const snapshot=async()=>({journals:(await admin.pool.query("SELECT to_jsonb(j) v FROM finance.journals j WHERE tenant_id=$1 ORDER BY id",[activeTenant])).rows,entries:(await admin.pool.query("SELECT to_jsonb(j) v FROM finance.journal_entries j WHERE tenant_id=$1 ORDER BY id",[activeTenant])).rows});
          // Reproduce the historical emitter shape without deleting or disabling immutable links.
          // The simulator has produced real persisted sandbox evidence; old events omitted payment_intent.
          const facts=(await admin.pool.query("SELECT payload FROM execution.outbox WHERE tenant_id=$1 AND event_type IN ('payment.capture.confirmed.v1','sandbox.refund.confirmed.v1') ORDER BY created_at,event_id",[activeTenant])).rows;
          expect(facts).toHaveLength(18);
          for(const fact of facts){const oldEvent=structuredClone(fact.payload);delete oldEvent.payload.payment_intent;await runtime.finance.acceptEvent(oldEvent);}
          const before=await snapshot();expect(before.journals).toHaveLength(18);
          const seen=new Set<string>();
          for(const payment of payments){const detail=await req('/v1/payment_intents/'+payment+'/inspection');expect(detail.status).toBe(200);expect(detail.body.ledger.items).toHaveLength(4);for(const entry of detail.body.ledger.items){expect(entry.relationship_source).toBe('HISTORICAL_EFFECT_KEY');seen.add(entry.operation_id);}expect(detail.body.payment).toMatchObject({status:'SUCCEEDED',amount_captured_minor:'4900',amount_refunded_minor:'1500'});}
          expect([...seen].sort()).toEqual(operations.sort());expect(await snapshot()).toEqual(before);
          expect((await admin.pool.query('SELECT * FROM finance.journal_links WHERE tenant_id=$1',[activeTenant])).rows).toHaveLength(0);
          const ownerTenant=activeTenant;activeTenant='ten_negative';try{expect((await req('/v1/payment_intents/'+payments[0]+'/inspection',{subject:'00000000-0000-4000-8000-000000000104'})).status).toBe(404);}finally{activeTenant=ownerTenant;}
        }finally{await admin.close();}
      });
    });

    it('enforces separate technical permission and redacts alternate read surfaces without trusting request claims',async()=>{
      const draft=await create();expect(draft).not.toHaveProperty('metadata');
      const cancelled=await req('/v1/payment_intents/'+draft.id+'/cancel',{method:'POST',body:{}});expect(cancelled.status).toBe(200);expect(JSON.stringify(cancelled.body)).not.toMatch(/"(trace_id|metadata|payload|detail|payment_method_token)":/);
      const p=await paid();await runtime.relay('ten_demo');
      const path='/v1/payment_intents/'+p.id;
      for(const subject of ['00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-000000000102','00000000-0000-4000-8000-000000000106']){
        expect((await req(path+'/technical',{subject,headers:{'X-Permissions':'payments.technical.read'}})).status).toBe(403);
        for(const read of [path+'/inspection',path+'/timeline','/v1/operations/'+p.op,'/v1/events',path]){
          const result=await req(read,{subject});expect(result.status).toBe(200);expect(JSON.stringify(result.body)).not.toMatch(/"(trace_id|metadata|payload|detail|policy_snapshot|explanation|payment_method_token)":/);
        }
      }
      const developer='00000000-0000-4000-8000-000000000199',admin=new TenantDatabase('control',container.getConnectionUri());try{await admin.pool.query("INSERT INTO control.users(id,zoiko_id_subject,email) VALUES('usr_phase1_dev',$1,'phase1@fictional.invalid')",[developer]);await admin.pool.query("INSERT INTO control.memberships(user_id,tenant_id,role) VALUES('usr_phase1_dev','ten_demo','merchant_developer')");}finally{await admin.close();}
      const authorized=await req(path+'/technical',{subject:developer});expect(authorized.status).toBe(200);expect(authorized.body.technical_permission).toBe('payments.technical.read');expect(authorized.body.timeline.some(e=>e.trace_id)).toBe(true);expect(JSON.stringify(authorized.body)).not.toContain('tok_sim_success');
      const oldTenant=activeTenant;activeTenant='ten_negative';try{const foreign=await req(path+'/technical',{subject:developer});expect([403,404]).toContain(foreign.status);}finally{activeTenant=oldTenant;}
      expect((await fetch(base+path+'/technical')).status).toBe(401);
    });

    it('protects link history internals on every response while retaining business access and authorized technical reads',async()=>{
      await withTenant('ten_link_security',async()=>{
        const commandKey=randomUUID(),body={merchant_id:activeMerchant,amount_minor:'4900',currency:'USD',description:'Fictional authorization fixture',external_reference:'TEST_LINK_SECURITY',expires_at:new Date(Date.now()+3600000).toISOString(),max_payments:1,return_path:'/',method:'card'};
        const created=await req('/v1/payment_links',{method:'POST',body,idempotency:commandKey});expect(created.status).toBe(200);const path='/v1/payment_links/'+created.body.id;
        const activated=await req(path+'/actions',{method:'POST',body:{action:'activate',version:1,reason:'Fictional internal activation note'}});expect(activated.status).toBe(200);expect(activated.body.status).toBe('ACTIVE');for(const response of [created,activated])expect(JSON.stringify(response.body)).not.toMatch(/"(detail|trace_id|token_hash|token_cipher)":/);
        const developer='00000000-0000-4000-8000-000000000198',db=new TenantDatabase('control',container.getConnectionUri());
        try{
          await db.pool.query("INSERT INTO control.users(id,zoiko_id_subject,email) VALUES('usr_link_security_dev',$1,'link-security@fictional.invalid')",[developer]);await db.pool.query("INSERT INTO control.memberships(user_id,tenant_id,role) VALUES('usr_link_security_dev',$1,'merchant_developer')",[activeTenant]);
          const original=(await db.pool.query('SELECT * FROM execution.link_history WHERE link_id=$1 ORDER BY version',[created.body.id])).rows;expect(original).toHaveLength(2);expect(original.every(x=>x.trace_id&&x.detail)).toBe(true);
          for(const subject of ['00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-000000000106']){
            const detail=await req(path,{subject,headers:{'X-Permissions':'payments.technical.read'}});expect(detail.status).toBe(200);expect(detail.body.checkout_path).toBe(created.body.checkout_path);expect(detail.body.history.map(x=>x.action)).toEqual(['CREATED','ACTIVATE']);expect(detail.body.history.every(x=>x.actor&&x.at)).toBe(true);expect(JSON.stringify(detail.body)).not.toMatch(/"(detail|trace_id|token_hash|token_cipher)":/);
            const list=await req('/v1/payment_links',{subject});expect(list.status).toBe(200);expect(list.body.items.some(x=>x.id===created.body.id)).toBe(true);expect(JSON.stringify(list.body)).not.toMatch(/"(detail|trace_id|token_hash|token_cipher)":/);
          }
          const permitted=await req(path,{subject:developer});expect(permitted.status).toBe(200);expect(permitted.body.history[1].detail.reason).toBe('Fictional internal activation note');expect(permitted.body.history.every(x=>x.trace_id)).toBe(true);expect(permitted.body).not.toHaveProperty('token_cipher');expect(permitted.body).not.toHaveProperty('token_hash');
          const replay=await req('/v1/payment_links',{method:'POST',body,idempotency:commandKey});expect(replay.status).toBe(200);expect(replay.body.id).toBe(created.body.id);expect(JSON.stringify(replay.body)).not.toMatch(/"(detail|trace_id)":/);
          for(const suffix of ['/history','/related'])expect((await req(path+suffix)).status).toBe(404);
          const tenant=activeTenant;activeTenant='ten_negative';try{expect((await req(path,{subject:'00000000-0000-4000-8000-000000000104'})).status).toBe(404);}finally{activeTenant=tenant;}
          expect((await db.pool.query('SELECT * FROM execution.link_history WHERE link_id=$1 ORDER BY version',[created.body.id])).rows).toEqual(original);
        }finally{await db.close();}
      });
    });

    it('redacts journal traces while preserving financial reads, entries, tenant isolation and immutable records',async()=>{
      await withTenant('ten_journal_security',async()=>{
        const payment=await paid();await runtime.relay(activeTenant!);const db=new TenantDatabase('finance',container.getConnectionUri());
        try{
          const original=(await db.pool.query('SELECT * FROM finance.journals WHERE tenant_id=$1 ORDER BY id',[activeTenant])).rows;expect(original).toHaveLength(1);expect(original[0].trace_id).toBeTruthy();
          for(const subject of [financeSubject,approverSubject]){
            const response=await req('/v1/finance/journals',{subject,headers:{'X-Permissions':'payments.technical.read'}});expect(response.status).toBe(200);const journal=response.body.items.find(x=>x.id===original[0].id);expect(journal).toMatchObject({effect_key:'capture:'+payment.op,approval_status:original[0].approval_status});expect(journal.entries).toHaveLength(2);expect(journal.entries.every(x=>x.amount_minor==='4900'&&x.currency==='USD')).toBe(true);expect(JSON.stringify(response.body)).not.toMatch(/"trace_id":/);
            for(const suffix of ['/'+journal.id,'/'+journal.id+'/history','/'+journal.id+'/related'])expect((await req('/v1/finance/journals'+suffix,{subject})).status).toBe(404);
          }
          expect((await req('/v1/finance/journals')).status).toBe(403);
          const developer='00000000-0000-4000-8000-000000000197';await db.pool.query("INSERT INTO control.users(id,zoiko_id_subject,email) VALUES('usr_journal_security_dev',$1,'journal-security@fictional.invalid')",[developer]);await db.pool.query("INSERT INTO control.memberships(user_id,tenant_id,role) VALUES('usr_journal_security_dev',$1,'merchant_developer')",[activeTenant]);expect((await req('/v1/finance/journals',{subject:developer})).status).toBe(403);
          const detail=await req('/v1/payment_intents/'+payment.id+'/inspection');expect(detail.status).toBe(200);expect(detail.body.ledger.items).toHaveLength(2);expect(detail.body.ledger.items.every(x=>x.id===original[0].id)).toBe(true);expect(JSON.stringify(detail.body.ledger)).not.toMatch(/"trace_id":/);
          const tenant=activeTenant;activeTenant='ten_negative';try{const foreign=await req('/v1/finance/journals',{subject:financeSubject});expect([403,200]).toContain(foreign.status);if(foreign.status===200)expect(foreign.body.items.some(x=>x.id===original[0].id)).toBe(false);}finally{activeTenant=tenant;}
          expect((await db.pool.query('SELECT * FROM finance.journals WHERE tenant_id=$1 ORDER BY id',[activeTenant])).rows).toEqual(original);
        }finally{await db.close();}
      });
    });
    describe('Priority 1 evidence-bound operational recovery',()=>{
      const reviewer='00000000-0000-4000-8000-000000000106',checker=approverSubject;
      const path=(op:string)=>'/v1/operations/'+op+'/recovery_resolution';
      const ctx=(subject=reviewer)=>({actor:{tenantId:activeTenant!,sub:subject,role:'payops_approver' as const,credential:'oidc' as const},traceId:'priority1-fictional-test'});
      async function scenario(token='tok_sim_timeout_success',final=true){
        const payment=await create(token),command=await req('/v1/payment_intents/'+payment.id+'/confirm',{method:'POST',body:{}});expect(command.status).toBe(202);const operation=command.body.operation_id;
        if(token==='tok_sim_success')await runtime.execution.escalate(activeTenant!,operation);
        await runtime.execution.process(activeTenant!,operation);await runtime.execution.escalate(activeTenant!,operation);await runtime.relay(activeTenant!);
        if(final)await runtime.execution.inquire(activeTenant!,operation);await runtime.relay(activeTenant!);
        return {payment:payment.id,operation};
      }
      async function propose(op:string){return req(path(op),{method:'POST',subject:reviewer,body:{action:'propose',reason:'Review matching fictional SIM inquiry evidence'}});}
      async function approve(op:string,proposal:string,key=randomUUID()){return req(path(op),{method:'POST',subject:checker,idempotency:key,body:{action:'approve',proposal_id:proposal,reason:'Independent evidence-bound fictional recovery approval'}});}
      async function flags(op:string){return runtime.databases[1]!.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT outcome,recovery_escalated,conflicted FROM execution.operations WHERE id=${op}`)).rows[0]);}
      async function financeHeld(){return runtime.databases[3]!.tenant(activeTenant!,async tx=>Boolean((await tx.execute(sql`SELECT finance.has_execution_hold(${activeTenant!}) AS held`)).rows[0]?.held));}
      async function receipt(op:string){return (await req('/v1/operations/'+op)).body;}
      async function observe(op:string,outcome:'UNKNOWN'|'FAILED'|'SUCCEEDED',amount='4900',currency='USD'){
        const r=await receipt(op);return runtime.execution.observe(activeTenant!,op,{attempt_ref:r.provider_attempt_ref,outcome,amount_minor:amount,currency},'INQUIRY');
      }
      it('keeps a late successful escalation held until independent review, then resolves both hold sources without changing financial rows',async()=>{
        await withTenant('ten_recovery_release',async()=>{
          const s=await scenario();expect(await flags(s.operation)).toMatchObject({outcome:'SUCCEEDED',recovery_escalated:true,conflicted:false});expect(await runtime.execution.financialHold(ctx())).toBe(true);expect(await financeHeld()).toBe(true);
          const snapshot=()=>runtime.databases[3]!.tenant(activeTenant!,async tx=>({journals:(await tx.execute(sql`SELECT * FROM finance.journals ORDER BY id`)).rows,entries:(await tx.execute(sql`SELECT * FROM finance.journal_entries ORDER BY id`)).rows,holds:(await tx.execute(sql`SELECT * FROM finance.execution_holds ORDER BY resource`)).rows}));await reconcileAll();expect((await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:today()}})).status).toBe(409);const before=await snapshot();expect(before.holds).toHaveLength(1);
          const p=await propose(s.operation);expect(p.status).toBe(200);expect(p.body).toMatchObject({action:'PROPOSED',resolved:false,tenant_financial_hold:true});expect(await financeHeld()).toBe(true);
          const a=await approve(s.operation,p.body.id);expect(a.status).toBe(200);expect(a.body).toMatchObject({action:'APPROVED',resolved:true,tenant_financial_hold:false});expect(await financeHeld()).toBe(false);expect((await req('/v1/finance/corex_batches',{method:'POST',subject:financeSubject,body:{business_date:today()}})).status).toBe(201);expect(await snapshot()).toEqual(before);
          expect((await req('/v1/payment_intents/'+s.payment)).body).toMatchObject({status:'SUCCEEDED',amount_captured_minor:'4900'});expect(await flags(s.operation)).toMatchObject({recovery_escalated:true});
          const history=await req(path(s.operation),{subject:checker});expect(history.status).toBe(200);expect(history.body.decisions.map(x=>x.action)).toEqual(['PROPOSED','APPROVED']);expect(history.body.decisions.every(x=>x.actor&&x.reason&&x.created_at&&x.proof_id)).toBe(true);
        });
      });
      it('keeps UNKNOWN, declined and response-only success held; explicit recovery obtains an authoritative inquiry proof',async()=>{
        for(const [name,token,final]of [['unknown','tok_sim_timeout_success',false],['declined','tok_sim_timeout_declined',true],['response','tok_sim_success',false]]as const){
          await withTenant('ten_recovery_'+name,async()=>{
            const s=await scenario(token,final);expect((await propose(s.operation)).status).toBe(409);expect(await runtime.execution.financialHold(ctx())).toBe(true);expect(await financeHeld()).toBe(true);
            if(name==='response'){
              const r=await req('/v1/operations/'+s.operation+'/recover',{method:'POST',subject:reviewer,body:{reason:'Obtain independent terminal simulator lookup'}});expect(r.status).toBe(200);
              const p=await propose(s.operation);expect(p.status).toBe(200);expect((await approve(s.operation,p.body.id)).body.resolved).toBe(true);
            }
          });
        }
      });
      it('retains holds for unverified callbacks and rejects mismatched amount, currency and provider references',async()=>{
        for(const kind of ['signature','amount','currency','reference'])await withTenant('ten_recovery_bad_'+kind,async()=>{
          const s=await scenario('tok_sim_timeout_success',false),r=await receipt(s.operation);
          if(kind==='signature'){
            const body=JSON.stringify({event_id:'TEST_BAD_'+randomUUID(),tenant_id:activeTenant,attempt_ref:r.provider_attempt_ref,outcome:'SUCCEEDED',amount_minor:'4900',currency:'USD'});await expect(runtime.execution.webhook(body,'bad-signature')).rejects.toMatchObject({status:400});
          }else if(kind==='reference')await expect(runtime.execution.observe(activeTenant!,s.operation,{attempt_ref:'sim_op_'+'0'.repeat(32),outcome:'SUCCEEDED',amount_minor:'4900',currency:'USD'},'INQUIRY')).rejects.toMatchObject({status:409});
          else await observe(s.operation,'SUCCEEDED',kind==='amount'?'4901':'4900',kind==='currency'?'EUR':'USD');
          expect((await propose(s.operation)).status).toBe(409);expect(await financeHeld()).toBe(true);
        });
      });
      it('requires real reviewer permissions, separate actors, a current proposal basis and the original tenant',async()=>{
        await withTenant('ten_recovery_permissions',async()=>{
          const s=await scenario();expect((await req(path(s.operation),{subject:'00000000-0000-4000-8000-000000000101',headers:{'X-Permissions':'payments.recovery.review'}})).status).toBe(403);
          expect((await req(path(s.operation),{method:'POST',subject:reviewer,body:{action:'propose',reason:'x',tenant_id:'ten_negative'}})).status).toBe(400);for(const body of [null,[],{action:'propose',reason:''}])expect((await req(path(s.operation),{method:'POST',subject:reviewer,body})).status).toBe(400);expect((await req(path(s.operation),{method:'POST',subject:reviewer})).status).toBe(400);
          const p=await propose(s.operation);expect(p.status).toBe(200);
          expect((await req(path(s.operation),{method:'POST',subject:reviewer,body:{action:'approve',proposal_id:p.body.id,reason:'Self approval denied'}})).status).toBe(403);
          const refund=await req('/v1/refunds',{method:'POST',body:{payment_intent:s.payment,amount_minor:'100',reason:'Fictional material fact change'}});expect(refund.status).toBe(202);await runtime.execution.process(activeTenant!,refund.body.operation_id);
          expect((await approve(s.operation,p.body.id)).status).toBe(409);
          const admin=new TenantDatabase('control',container.getConnectionUri());try{await admin.pool.query("INSERT INTO control.memberships(user_id,tenant_id,role) SELECT id,'ten_negative','finance_approver' FROM control.users WHERE zoiko_id_subject=$1 ON CONFLICT DO NOTHING",[checker]);}finally{await admin.close();}const tenant=activeTenant;activeTenant='ten_negative';try{expect((await req(path(s.operation),{subject:checker})).status).toBe(404);}finally{activeTenant=tenant;}
          expect(await financeHeld()).toBe(true);
        });
      });
      it('makes concurrent approvals and cached retries idempotent, while stale UNKNOWN and workers cannot overwrite success',async()=>{
        await withTenant('ten_recovery_duplicates',async()=>{
          const s=await scenario(),p=await propose(s.operation),key=randomUUID();const approvals=await Promise.all([approve(s.operation,p.body.id,key),approve(s.operation,p.body.id,key),approve(s.operation,p.body.id)]);expect(approvals.map(x=>x.status)).toEqual([200,200,200]);expect(new Set(approvals.map(x=>x.body.id)).size).toBe(1);
          await Promise.all([observe(s.operation,'UNKNOWN'),observe(s.operation,'SUCCEEDED'),runtime.execution.escalate(activeTenant!,s.operation),runtime.execution.process(activeTenant!,s.operation)]);
          expect(await flags(s.operation)).toMatchObject({outcome:'SUCCEEDED',conflicted:false});expect(await financeHeld()).toBe(false);
          const history=await req(path(s.operation),{subject:checker});expect(history.body.decisions.filter(x=>x.action==='APPROVED')).toHaveLength(1);
          await observe(s.operation,'FAILED');expect(await flags(s.operation)).toMatchObject({outcome:'SUCCEEDED',conflicted:true});expect(await runtime.execution.financialHold(ctx())).toBe(true);expect(await financeHeld()).toBe(true);
          const cached=await approve(s.operation,p.body.id,key);expect(cached.status).toBe(200);expect(cached.body).toMatchObject({action:'APPROVED',resolved:false,tenant_financial_hold:true});expect((await approve(s.operation,p.body.id)).status).toBe(409);
        });
      });
      it('never releases other escalated operations, or a later amount conflict, and keeps decisions append-only',async()=>{
        await withTenant('ten_recovery_other_holds',async()=>{
          const first=await scenario(),second=await scenario('tok_sim_timeout_success',false),p=await propose(first.operation);expect((await approve(first.operation,p.body.id)).body).toMatchObject({resolved:true,tenant_financial_hold:true});expect(await financeHeld()).toBe(true);
          const db=runtime.databases[1]!;await expect(db.tenant(activeTenant!,tx=>tx.execute(sql`UPDATE execution.recovery_resolutions SET reason='rewrite' WHERE operation_id=${first.operation}`))).rejects.toThrow();await expect(db.tenant(activeTenant!,tx=>tx.execute(sql`DELETE FROM execution.recovery_resolutions WHERE operation_id=${first.operation}`))).rejects.toThrow();
          await runtime.execution.inquire(activeTenant!,second.operation);const p2=await propose(second.operation);expect((await approve(second.operation,p2.body.id)).body.tenant_financial_hold).toBe(false);
          await observe(first.operation,'SUCCEEDED','4901');expect(await financeHeld()).toBe(true);
        });
      });
      it('accepts only verified matching callback success and makes duplicate/out-of-order delivery harmless',async()=>{
        await withTenant('ten_recovery_callback',async()=>{
          const s=await scenario('tok_sim_timeout_success',false),op=await receipt(s.operation),message={event_id:'TEST_RECOVERY_'+randomUUID(),tenant_id:activeTenant!,attempt_ref:op.provider_attempt_ref,amount_minor:'4900',currency:'USD',outcome:'SUCCEEDED'},raw=JSON.stringify(message);
          await runtime.execution.webhook(raw,signWebhook(raw,'provider-test'));await runtime.execution.processInbox(activeTenant!);const p=await propose(s.operation);expect(p.status).toBe(200);expect((await approve(s.operation,p.body.id)).body.resolved).toBe(true);
          await runtime.execution.webhook(raw,signWebhook(raw,'provider-test'));await runtime.execution.processInbox(activeTenant!);expect(await financeHeld()).toBe(false);
          const old=JSON.stringify({...message,event_id:'TEST_OLD_'+randomUUID(),outcome:'UNKNOWN'});await runtime.execution.webhook(old,signWebhook(old,'provider-test'));await runtime.execution.processInbox(activeTenant!);expect(await flags(s.operation)).toMatchObject({outcome:'SUCCEEDED',conflicted:false});expect(await financeHeld()).toBe(false);
        });
      });
      it('rejects the original maker, database-bypassed self approval and cross-tenant proof reads',async()=>{
        await withTenant('ten_recovery_database',async()=>{
          const p=await req('/v1/payment_intents',{method:'POST',subject:reviewer,body:{merchant_id:activeMerchant,amount_minor:'4900',currency:'USD',external_reference:'TEST_MAKER_'+randomUUID(),payment_method_token:'tok_sim_timeout_success'}});expect(p.status).toBe(201);
          const q=await req('/v1/payment_intents/'+p.body.id+'/confirm',{method:'POST',subject:reviewer,body:{}});await runtime.execution.process(activeTenant!,q.body.operation_id);await runtime.execution.escalate(activeTenant!,q.body.operation_id);await runtime.execution.inquire(activeTenant!,q.body.operation_id);
          expect((await propose(q.body.operation_id)).status).toBe(403);
          const proposal=await req(path(q.body.operation_id),{method:'POST',subject:checker,body:{action:'propose',reason:'Independent maker separation'}});expect(proposal.status).toBe(200);expect((await req(path(q.body.operation_id),{method:'POST',subject:reviewer,body:{action:'approve',proposal_id:proposal.body.id,reason:'Maker cannot approve'}})).status).toBe(403);
          const admin=new TenantDatabase('execution',container.getConnectionUri());try{
            const saved=(await admin.pool.query('SELECT * FROM execution.recovery_resolutions WHERE id=$1',[proposal.body.id])).rows[0];
            await expect(admin.tenant(activeTenant!,tx=>tx.execute(sql`INSERT INTO execution.recovery_resolutions(id,tenant_id,operation_id,action,proposal_id,proof_id,basis_hash,actor,reason,trace_id) VALUES(${'rrv_'+randomUUID().replaceAll('-','')},${activeTenant!},${q.body.operation_id},'APPROVED',${saved.id},${saved.proof_id},${saved.basis_hash},${saved.actor},'bypassed self approval','test')`))).rejects.toMatchObject({cause:{message:expect.stringMatching(/independent/)}});
            await expect(admin.pool.query('UPDATE execution.recovery_resolutions SET reason=$1 WHERE id=$2',['rewrite',saved.id])).rejects.toThrow(/immutable|append|change/i);
          }finally{await admin.close();}
          const result=await runtime.databases[1]!.tenant('ten_negative',async tx=>(await tx.execute(sql`SELECT execution.recovery_resolved(${activeTenant!},${q.body.operation_id}) AS resolved,execution.active_financial_hold(${activeTenant!}) AS held`)).rows[0]);expect(result).toMatchObject({resolved:false,held:true});
        });
      });

    });

    describe('Phase 2 inspection and filter acceptance',()=>{
      it('rejects unsupported, empty, duplicated and malformed filters consistently',async()=>{
        for(const path of ['/v1/payment_intents','/v1/payment_summary'])for(const query of ['bogus=1','attention=yes','unknown=maybe','limit=','limit=1e1','limit=101','sort=status','direction=reverse','from=0000-01-01','from=2026-02-30','from=2026-12-07&to=2026-12-06','q=first&q=second','status=SUCCEEDED&status=FAILED','cursor=not-a-cursor','from=','currency=INR','metadata=secret']){const result=await req(path+'?'+query);expect(result.status,query).toBe(400);expect(result.body.type).toMatch(/invalid_(filter|cursor)/);}
        expect((await req('/v1/payment_intents?limit=1&attention=false&unknown=false&sort=amount_minor&direction=asc')).status).toBe(200);
      });
      it('links pending, approved and rejected refund requests to immutable timeline decisions and original captured money',async()=>{
        await withTenant('ten_p2_inspection',async()=>{
          const created=await req('/v1/payment_intents',{method:'POST',body:{merchant_id:activeMerchant,amount_minor:'20000',currency:'USD',external_reference:'TEST_REFUND_INSPECTION',payment_method_token:'tok_sim_success'}}),payment=created.body.id;
          const charge=await req('/v1/payment_intents/'+payment+'/confirm',{method:'POST',body:{}});await runtime.execution.process(activeTenant!,charge.body.operation_id);
          const request=await req('/v1/refunds',{method:'POST',body:{payment_intent:payment,amount_minor:'10000',reason:'Fictional partial return'}});expect(request.status).toBe(202);
          const inspection=()=>req('/v1/payment_intents/'+payment+'/inspection');let view=await inspection();expect(view.body.refund_requests[0]).toMatchObject({id:request.body.id,amount_minor:'10000',currency:'USD',approval_status:'PENDING_APPROVAL',approval_required:true,assigned_approver:null});expect(view.body.refund_requests[0].history[0].action).toBe('REFUND_REQUESTED');expect(view.body.refund_balance.available_minor).toBe('10000');
          const approved=await req('/v1/refund_requests/'+request.body.id+'/actions',{method:'POST',subject:approverSubject,body:{action:'approve',version:1,reason:'Independent fictional partial return approval'}});expect(approved.status).toBe(200);await runtime.execution.process(activeTenant!,approved.body.operation_id);
          view=await inspection();expect(view.body.payment).toMatchObject({status:'SUCCEEDED',amount_captured_minor:'20000',amount_refunded_minor:'10000'});expect(view.body.refund_requests[0]).toMatchObject({approval_status:'APPROVED',execution_status:'SUCCEEDED',refund_id:approved.body.refund_id});expect(view.body.refund_requests[0].history[1]).toMatchObject({action:'REFUND_APPROVED',reason:'Independent fictional partial return approval',actor:approverSubject});expect(view.body.refund_balance.available_minor).toBe('10000');expect(view.body.financial_hold.active).toBe(false);
          const second=await req('/v1/refunds',{method:'POST',body:{payment_intent:payment,amount_minor:'10000',reason:'Second fictional request'}});expect(second.status).toBe(202);expect((await req('/v1/refund_requests/'+second.body.id+'/actions',{method:'POST',subject:approverSubject,body:{action:'reject',version:1,reason:'Fictional duplicate return rejected'}})).status).toBe(200);
          view=await inspection();expect(view.body.refund_requests.find(x=>x.id===second.body.id)).toMatchObject({approval_status:'REJECTED',refund_id:null,execution_status:null});expect(view.body.refund_balance.available_minor).toBe('10000');expect(JSON.stringify(view.body)).not.toContain('trace_id');
          const totals=await req('/v1/payment_summary?q=TEST_REFUND_INSPECTION&limit=1');expect(totals.body.totals).toEqual([{currency:'USD',captured_minor:'20000',refunded_minor:'10000',net_captured_minor:'10000'}]);expect(totals.body.scope).toBe('FULL_FILTERED_HISTORY');
          const {paymentSummary}=await import('../../../modules/execution/dist/application/payment-queries.js');for(const zone of ['Pacific/Kiritimati','Pacific/Honolulu']){const summary=await runtime.databases[1]!.tenant(activeTenant!,async tx=>{await tx.execute(sql`SELECT set_config('TimeZone',${zone},true)`);return paymentSummary(tx,{q:'TEST_REFUND_INSPECTION',from:today(),to:today()});});expect(summary.counts.total_intents).toBe('1');expect(summary.totals).toEqual(totals.body.totals);}
          const tenant=activeTenant;activeTenant='ten_negative';try{expect((await inspection()).status).not.toBe(200);}finally{activeTenant=tenant;}
        });
      });
    });

    it.skipIf(!process.env.P2_PLAYWRIGHT_MODULE)('runs desktop and mobile browser payment acceptance against persisted fictional engine records',async()=>{
      const {pathToFileURL}=await import('node:url'),{mkdir,writeFile}=await import('node:fs/promises');
      const {chromium}=await import(pathToFileURL(process.env.P2_PLAYWRIGHT_MODULE!).href),{paymentBrowserServer}=await import('../../../scripts/pilot/payment-browser-test-server.mjs');
      const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true}),results:unknown[]=[];
      try{await withTenant('ten_p2_browser_acceptance',async()=>{
        const server=await paymentBrowserServer({tenant:activeTenant!,forward:async(path,method,raw,headers)=>{
          const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json','X-Tenant-Id':activeTenant!,Authorization:'Bearer '+await token(),...(headers['idempotency-key']?{'Idempotency-Key':String(headers['idempotency-key'])}:{}),...(headers['x-link-token']?{'X-Link-Token':String(headers['x-link-token'])}:{})},body:raw||undefined});return {status:response.status,body:await response.json()};
        }});
        try{for(const [size,width,height]of [['desktop',1440,1000],['mobile',390,844]] as const){
          for(const [preset,expected]of [['credit_success','Test payment succeeded'],['decline','Test payment failed'],['authentication','Test payment succeeded'],['timeout','Test payment succeeded'],['pending','Payment processing']] as const){
            const context=await browser.newContext({viewport:{width,height}}),page=await context.newPage();
            try{await page.goto(server.url+'/__p2.html');await page.getByLabel('Merchant ID').fill(activeMerchant);await page.getByLabel('Order / invoice reference').fill('TEST_BROWSER_'+size+'_'+preset+'_'+randomUUID());await page.getByLabel('Test payment method',{exact:true}).selectOption(preset);await page.getByRole('button',{name:'Pay test payment'}).click();await page.getByRole('heading',{name:'Payment processing',exact:true}).waitFor();const payment=await page.locator('dd').first().innerText();
              const op=await runtime.databases[1]!.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT id FROM execution.operations WHERE intent_id=${payment}`)).rows[0]);await runtime.execution.process(activeTenant!,String(op.id));
              await page.reload();await page.getByRole('button',{name:'Refresh checkout status'}).waitFor();
              if(preset==='authentication'){await page.getByRole('button',{name:'Complete test authentication'}).click();}
              else if(preset==='timeout'){await runtime.execution.inquire(activeTenant!,String(op.id));await page.getByRole('button',{name:'Refresh checkout status'}).click();}
              else await page.getByRole('button',{name:'Refresh checkout status'}).click();
              await page.getByRole('heading',{name:expected,exact:true}).waitFor();
              if(preset==='pending'){await page.close();const reopened=await context.newPage();await reopened.goto(server.url+'/__p2.html');await reopened.getByRole('heading',{name:'Payment processing',exact:true}).waitFor();expect(await reopened.locator('dd').first().innerText()).toBe(payment);await reopened.screenshot({path:acceptanceArtifacts+'/checkout-'+size+'-'+preset+'.png',fullPage:true});}
              else await page.screenshot({path:acceptanceArtifacts+'/checkout-'+size+'-'+preset+'.png',fullPage:true});
              results.push({size,journey:preset,payment,expected,persisted:true,refresh:true});
            }finally{await context.close();}
          }
          const created=await req('/v1/payment_links',{method:'POST',body:{merchant_id:activeMerchant,amount_minor:'4900',currency:'USD',description:'Fictional cancel checkout',external_reference:'TEST_CANCEL_'+size,expires_at:new Date(Date.now()+3600000).toISOString(),max_payments:1,method:'card'}});expect(created.status).toBe(200);const link=created.body,token=String(link.checkout_path).split('#')[1],nonce=randomUUID();expect((await req('/v1/payment_links/'+link.id+'/actions',{method:'POST',body:{action:'activate',version:1,reason:'Fictional browser cancellation test'}})).status).toBe(200);
          const publicPost=async(action:string)=>{const r=await fetch(base+'/public/v1/payment_links/'+link.id+'/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Link-Token':token},body:JSON.stringify({nonce})});return r.json();};await publicPost('redeem');
          const context=await browser.newContext({viewport:{width,height}}),page=await context.newPage();await context.addInitScript(({id,nonce})=>localStorage.setItem('checkout:'+id,nonce),{id:link.id,nonce});await page.goto(server.url+link.checkout_path);await page.getByRole('button',{name:'Cancel undispatched payment'}).click();await page.getByText('CANCELED',{exact:true}).waitFor();await page.screenshot({path:acceptanceArtifacts+'/cancel-'+size+'.png',fullPage:true});results.push({size,journey:'public cancellation',expected:'CANCELED'});await context.close();
          const capture=await req('/v1/payment_intents',{method:'POST',body:{merchant_id:activeMerchant,amount_minor:'20000',currency:'USD',external_reference:'TEST_BROWSER_REFUND_'+size,payment_method_token:'tok_sim_success'}}),confirmed=await req('/v1/payment_intents/'+capture.body.id+'/confirm',{method:'POST',body:{}});await runtime.execution.process(activeTenant!,confirmed.body.operation_id);
          const refund=await req('/v1/refunds',{method:'POST',body:{payment_intent:capture.body.id,amount_minor:'10000',reason:'Fictional browser return'}}),approved=await req('/v1/refund_requests/'+refund.body.id+'/actions',{method:'POST',subject:approverSubject,body:{action:'approve',version:1,reason:'Independent browser refund approval'}});expect(approved.status).toBe(200);await runtime.execution.process(activeTenant!,approved.body.operation_id);await runtime.relay(activeTenant!);
          const reviewContext=await browser.newContext({viewport:{width,height}}),review=await reviewContext.newPage();await review.goto(server.url+'/__p2.html?screen=inspection&payment='+capture.body.id);await review.getByRole('region',{name:'Financial state breakdown'}).waitFor();await review.getByRole('region',{name:'Refund approval requests'}).waitFor();await review.locator('summary').filter({hasText:'Request decisions'}).click();await review.getByText('Independent browser refund approval',{exact:true}).waitFor();await review.getByRole('region',{name:'Payment summary'}).getByText('Partially refunded',{exact:true}).waitFor();expect(await review.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);await review.screenshot({path:acceptanceArtifacts+'/refund-history-'+size+'.png',fullPage:true});results.push({size,journey:'refund approval history and partial refund',expected:'original Succeeded; partial refund independently Approved and Succeeded'});await review.goto(server.url+'/__p2.html?screen=inspection-before&payment='+capture.body.id);await review.getByRole('region',{name:'Refund approval requests'}).waitFor();expect(await review.getByRole('region',{name:'Financial state breakdown'}).count()).toBe(0);await review.screenshot({path:'docs/reports/artifacts/2026-12-07-phase2-final/inspection-before-'+size+'.png',fullPage:true});results.push({size,journey:'before UI reproduction against the same persisted refund record',expected:'earlier component without explicit state breakdown',historical_original_capture:false});await reviewContext.close();
          const records=await browser.newContext({viewport:{width,height}}),table=await records.newPage();await table.goto(server.url+'/__p2.html?screen=records&limit=1&sort=amount_minor&direction=asc&currency=USD');await table.getByRole('table',{name:'Persisted sandbox payment intents'}).waitFor();expect(await table.locator('tbody tr').count()).toBe(1);await table.getByRole('button',{name:'Next page',exact:true}).click();await table.waitForURL(/cursor=/);await table.reload();await table.getByRole('table',{name:'Persisted sandbox payment intents'}).waitFor();expect(await table.locator('tbody tr').count()).toBe(1);await table.getByRole('button',{name:'View details',exact:true}).first().click();await table.getByRole('region',{name:'Payment summary'}).waitFor();await table.screenshot({path:acceptanceArtifacts+'/inspection-'+size+'.png',fullPage:true});results.push({size,journey:'filters pagination refresh inspection',expected:'persisted records'});await records.close();
        }
          const profile='/private/tmp/zoiko-phase2-browser-'+randomUUID(),options={executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,viewport:{width:1440,height:1000}};
          let persistent=await chromium.launchPersistentContext(profile,options);try{let page=await persistent.newPage();await page.goto(server.url+'/__p2.html');await page.getByLabel('Merchant ID').fill(activeMerchant);await page.getByLabel('Order / invoice reference').fill('TEST_BROWSER_RESTART_'+randomUUID());await page.getByLabel('Test payment method',{exact:true}).selectOption('pending');await page.getByRole('button',{name:'Pay test payment'}).click();await page.getByRole('heading',{name:'Payment processing',exact:true}).waitFor();const payment=await page.locator('dd').first().innerText();await persistent.close();persistent=await chromium.launchPersistentContext(profile,options);page=await persistent.newPage();await page.goto(server.url+'/__p2.html');await page.getByRole('heading',{name:'Payment processing',exact:true}).waitFor();expect(await page.locator('dd').first().innerText()).toBe(payment);await page.screenshot({path:acceptanceArtifacts+'/browser-process-reopen.png',fullPage:true});results.push({size:'desktop',journey:'actual Chrome process close and reopen',payment,expected:'same persisted payment; no replacement command'});}finally{await persistent.close();}
        }finally{await server.close();}
      });await mkdir(acceptanceArtifacts,{recursive:true});await writeFile(acceptanceArtifacts+'/browser-results.json',JSON.stringify({authentication:'test-only fixture login bridge; engine JWT and tenant checks remain active',financial_data:'actual disposable PostgreSQL records',external_provider:false,journeys:results},null,2));}
      finally{await browser.close();}
    },180000);

    describe('Priority 2 migration-free reliability',()=>{
      it('emits one logical failure/cancellation event and never success for these outcomes',async()=>{
        await withTenant('ten_p2_events',async()=>{
          expect((await runtime.databases[0]!.pool.query("SELECT to_regclass('control.payment_notification_attempts') AS relation")).rows[0].relation).toBeNull();
          const p=await create('tok_sim_decline'),r=await req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}});
          await runtime.execution.process(activeTenant!,r.body.operation_id);await runtime.execution.process(activeTenant!,r.body.operation_id);
          const c=await create(),key=randomUUID();for(let i=0;i<2;i++)expect((await req('/v1/payment_intents/'+c.id+'/cancel',{method:'POST',body:{},idempotency:key})).status).toBe(200);
          const events=await runtime.databases[1]!.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT event_type,aggregate_id FROM execution.outbox WHERE event_type IN ('payment.failed.v1','payment.canceled.v1','payment.capture.confirmed.v1')`)).rows);
          expect(events.filter(e=>e.event_type==='payment.failed.v1')).toHaveLength(1);expect(events.filter(e=>e.event_type==='payment.canceled.v1')).toHaveLength(1);expect(events.filter(e=>e.event_type==='payment.capture.confirmed.v1')).toHaveLength(0);
        });
      });
      it('serializes concurrent authentication commands against one persisted simulator instruction',async()=>{
        await withTenant('ten_p2_auth',async()=>{
          const {ExecutionService,SimAdapter}=await import('@zoiko/execution');
          const adapter=new SimAdapter(appConfig.simulatorUrl,'sim-test');let calls=0,entered!:()=>void,release!:()=>void;
          const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r),authenticate=adapter.authenticate.bind(adapter);
          adapter.authenticate=async(t,ref)=>{calls++;entered();await gate;return authenticate(t,ref);};
          const execution=new ExecutionService(runtime.databases[1]!,{provider:adapter,dataKey:appConfig.dataKey,authorize:(ctx,input)=>runtime.control.canExecute(ctx,input)});
          const ctx={actor:{tenantId:activeTenant!,sub:'00000000-0000-4000-8000-000000000101',role:'merchant_admin' as const,credential:'oidc' as const},traceId:randomUUID()};
          const p=await create('tok_sim_requires_action'),r=await req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}});await runtime.execution.process(activeTenant!,r.body.operation_id);
          const first=execution.completeAuthentication(ctx,p.id,'p2-auth-a');try{await started;expect((await execution.completeAuthentication(ctx,p.id,'p2-auth-b')).status).toBe('REQUIRES_CUSTOMER_ACTION');}finally{release();}
          expect((await first).status).toBe('SUCCEEDED');expect((await execution.completeAuthentication(ctx,p.id,'p2-auth-a')).status).toBe('SUCCEEDED');expect((await execution.completeAuthentication(ctx,p.id,'p2-auth-b')).status).toBe('SUCCEEDED');expect(calls).toBe(1);
        });
      });
      it('rejects signed callbacks with missing event identity without changing the payment outcome',async()=>{
        await withTenant('ten_p2_event_identity',async()=>{
          const p=await create('tok_sim_pending'),r=await req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}});await runtime.execution.process(activeTenant!,r.body.operation_id);const op=await req('/v1/operations/'+r.body.operation_id);
          for(const event_id of ['', ' ', ' event ']){const raw=JSON.stringify({event_id,tenant_id:activeTenant,attempt_ref:op.body.provider_attempt_ref,amount_minor:'4900',currency:'USD',outcome:'SUCCEEDED'});await expect(runtime.execution.webhook(raw,signWebhook(raw,'provider-test'))).rejects.toMatchObject({status:400});}
          const numeric=JSON.stringify({event_id:'TEST_NUMERIC_MINOR',tenant_id:activeTenant,attempt_ref:op.body.provider_attempt_ref,amount_minor:4900,currency:'USD',outcome:'SUCCEEDED'});await expect(runtime.execution.webhook(numeric,signWebhook(numeric,'provider-test'))).rejects.toMatchObject({status:400});
          expect(await runtime.execution.processInbox(activeTenant!)).toBe(0);expect((await req('/v1/payment_intents/'+p.id)).body).toMatchObject({status:'PROCESSING',amount_captured_minor:'0',under_review:false});
        });
      });
      it('recovers a lost authentication reply by inquiry without re-authenticating or duplicating capture',async()=>{
        await withTenant('ten_p2_auth_lost',async()=>{
          const {ExecutionService,SimAdapter}=await import('@zoiko/execution'),adapter=new SimAdapter(appConfig.simulatorUrl,'sim-test'),authenticate=adapter.authenticate.bind(adapter);let calls=0;
          adapter.authenticate=async(t,ref)=>{calls++;await authenticate(t,ref);throw Error('Fictional lost transport acknowledgement');};
          const execution=new ExecutionService(runtime.databases[1]!,{provider:adapter,dataKey:appConfig.dataKey,authorize:(ctx,input)=>runtime.control.canExecute(ctx,input)}),ctx={actor:{tenantId:activeTenant!,sub:'00000000-0000-4000-8000-000000000101',role:'merchant_admin' as const,credential:'oidc' as const},traceId:randomUUID()};
          const p=await create('tok_sim_requires_action'),r=await req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}});await runtime.execution.process(activeTenant!,r.body.operation_id);
          expect((await req('/v1/payment_intents/'+p.id+'/cancel',{method:'POST',body:{}})).status).toBe(409);
          await expect(execution.completeAuthentication(ctx,p.id,'auth-lost')).rejects.toMatchObject({status:503});expect((await req('/v1/payment_intents/'+p.id)).body.status).toBe('REQUIRES_CUSTOMER_ACTION');
          expect((await execution.completeAuthentication(ctx,p.id,'auth-lost')).status).toBe('SUCCEEDED');expect(calls).toBe(1);
          const events=await runtime.databases[1]!.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT event_id FROM execution.outbox WHERE aggregate_id=${r.body.operation_id} AND event_type='payment.capture.confirmed.v1'`)).rows);expect(events).toHaveLength(1);
        });
      });
      it('serializes duplicate confirmations and emits checkout expiry without inventing a financial failure',async()=>{
        await withTenant('ten_p2_confirm_expiry',async()=>{
          const p=await create(),responses=await Promise.all([req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}}),req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}})]);expect(responses.map(r=>r.status).sort()).toEqual([202,409]);
          const linked=await req('/v1/payment_links',{method:'POST',body:{merchant_id:activeMerchant,amount_minor:'4900',currency:'USD',description:'Fictional expiry test',external_reference:'TEST_EXPIRY',expires_at:new Date(Date.now()+2500).toISOString(),max_payments:1,method:'card'}});expect(linked.status).toBe(200);await req('/v1/payment_links/'+linked.body.id+'/actions',{method:'POST',body:{action:'activate',version:1,reason:'Fictional short checkout expiry'}});
          const response=await fetch(base+'/public/v1/payment_links/'+linked.body.id+'/redeem',{method:'POST',headers:{'Content-Type':'application/json','X-Link-Token':String(linked.body.checkout_path).split('#')[1]},body:JSON.stringify({nonce:randomUUID()})}),draft={body:await response.json()};expect(response.status).toBe(200);await new Promise(r=>setTimeout(r,2600));
          expect(await runtime.execution.expireCheckouts(activeTenant!)).toBe(1);expect(await runtime.execution.expireCheckouts(activeTenant!)).toBe(0);
          const view=await req('/v1/payment_intents/'+draft.body.id);expect(view.body).toMatchObject({status:'REQUIRES_CONFIRMATION',amount_captured_minor:'0'});expect((await req('/v1/payment_intents/'+draft.body.id+'/confirm',{method:'POST',body:{}})).status).toBe(410);
          const events=await runtime.databases[1]!.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT event_type FROM execution.outbox WHERE aggregate_id=${draft.body.id}`)).rows);expect(events.filter(e=>e.event_type==='payment.checkout.expired.v1')).toHaveLength(1);expect(events.filter(e=>e.event_type==='payment.failed.v1')).toHaveLength(0);
        });
      });
      it('defers held success without consuming retries, signs delivery retries and stops after the existing budget',async()=>{
        await withTenant('ten_p2_delivery',async()=>{
          const {ControlService}=await import('@zoiko/control');const receivedIds:string[]=[],signatures:boolean[]=[];let secret='';
          const server=createServer(async(request,response)=>{let raw='';for await(const chunk of request)raw+=chunk;receivedIds.push(String(request.headers['x-zoiko-event-id']));signatures.push(verifyWebhook(raw,String(request.headers['x-zoiko-signature']),secret));response.statusCode=receivedIds.length===1?503:200;response.end();});
          const url=await listen(server),ctx={actor:{tenantId:activeTenant!,sub:'00000000-0000-4000-8000-000000000101',role:'merchant_admin' as const,credential:'oidc' as const},traceId:randomUUID()};
          const control=new ControlService(runtime.databases[0]!,{dataKey:'a'.repeat(64),allowedOrigins:[url]},undefined,(tenant,e)=>runtime.execution.notificationEligibility(tenant,e));
          try{
            secret=String((await control.createWebhook(ctx,url)).signing_secret);const created=await create('tok_sim_timeout_success'),confirmed=await req('/v1/payment_intents/'+created.id+'/confirm',{method:'POST',body:{}}),p={id:created.id,op:confirmed.body.operation_id};await runtime.execution.process(activeTenant!,p.op);await runtime.execution.escalate(activeTenant!,p.op);await runtime.execution.inquire(activeTenant!,p.op);
            const e=await runtime.databases[1]!.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT payload FROM execution.outbox WHERE aggregate_id=${p.op} AND event_type='payment.capture.confirmed.v1'`)).rows[0]!.payload);
            await control.queueEvent(e);await control.queueEvent(e);
            await runtime.execution.escalate(activeTenant!,p.op);
            expect(await control.deliverWebhooks(activeTenant!)).toBe(0);expect(receivedIds).toHaveLength(0);expect((await control.webhookDeliveries(ctx)).items[0]).toMatchObject({attempts:0,status:'PENDING'});
            // A separate failure event exercises HTTP retries without releasing the original financial hold.
            const failure={...e,event_id:randomUUID(),event_type:'payment.failed.v1',aggregate_id:'fictional-notification-retry'};await control.queueEvent(failure);expect(await control.deliverWebhooks(activeTenant!)).toBe(1);
            await runtime.databases[0]!.tenant(activeTenant!,tx=>tx.execute(sql`UPDATE control.webhook_deliveries SET available_at=now() WHERE event_id=${failure.event_id}`));expect(await control.deliverWebhooks(activeTenant!)).toBe(1);expect(receivedIds).toEqual([failure.event_id,failure.event_id]);expect(signatures).toEqual([true,true]);
            const exhausted={...failure,event_id:randomUUID()};await control.queueEvent(exhausted);await runtime.databases[0]!.tenant(activeTenant!,tx=>tx.execute(sql`UPDATE control.webhook_deliveries SET attempts=5,lease_until=now()-interval '1 second' WHERE event_id=${exhausted.event_id}`));expect(await control.deliverWebhooks(activeTenant!)).toBe(0);expect(receivedIds).toHaveLength(2);
            const deliveries=(await control.webhookDeliveries(ctx)).items;expect(deliveries.find(x=>x.event_id===failure.event_id)).toMatchObject({attempts:2,status:'DELIVERED'});expect(deliveries.find(x=>x.event_id===exhausted.event_id)).toMatchObject({attempts:5,status:'FAILED'});expect(await runtime.execution.financialHold(ctx)).toBe(true);
          }finally{await new Promise<void>(r=>server.close(()=>r()));}
        });
      });
      it('recovers persisted Temporal workflows after SIGKILL with concurrent replacement workers and delayed callbacks',async()=>{
        const {createRequire}=await import('node:module'),{spawn}=await import('node:child_process'),{mkdir,writeFile}=await import('node:fs/promises');
        const require=createRequire(import.meta.url),{GenericContainer,Wait}=createRequire(require.resolve('@testcontainers/postgresql'))('testcontainers'),{Client,Connection}=createRequire(new URL('../../worker/package.json',import.meta.url))('@temporalio/client');
        const temporal=await new GenericContainer('temporalio/temporal:1.5.1').withCommand(['server','start-dev','--ip','0.0.0.0','--namespace','p2-acceptance','--db-filename','/tmp/temporal.db']).withExposedPorts(7233).withWaitStrategy(Wait.forListeningPorts()).withStartupTimeout(90000).start();
        const address='127.0.0.1:'+temporal.getMappedPort(7233),connection=await Connection.connect({address}),client=new Client({connection,namespace:'p2-acceptance'}),evidence:unknown[]=[];
        try{for(const held of [false,true])await withTenant('ten_p2_temporal_'+(held?'held':'normal'),async()=>{
          const p=await create('tok_sim_timeout_success'),r=await req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}}),op=r.body.operation_id,taskQueue='p2-acceptance-'+randomUUID();
          if(held){await runtime.execution.process(activeTenant!,op);await runtime.execution.escalate(activeTenant!,op);}
          const children:ReturnType<typeof spawn>[]=[],records:unknown[]=[];
          const start=(crash:boolean)=>{
            const child=spawn(process.execPath,['scripts/pilot/payment-reliability-worker.mjs'],{cwd:process.cwd(),env:{...process.env,P2_TEST_EXECUTION_DB:appConfig.executionUrl,P2_TEST_CONTROL_DB:appConfig.controlUrl,P2_TEST_TENANT:activeTenant!,P2_TEST_QUEUE:taskQueue,P2_TEST_TEMPORAL:address,P2_TEST_SIM:appConfig.simulatorUrl,P2_TEST_CRASH_WINDOW:crash?'1':'0'},stdio:['ignore','pipe','pipe']});children.push(child);let output='',errors='';let lines='';child.stdout!.on('data',b=>{const text=String(b);output+=text;lines+=text;let end:number;while((end=lines.indexOf('\n'))>=0){const line=lines.slice(0,end);lines=lines.slice(end+1);try{records.push(JSON.parse(line));}catch{/* SDK output omitted. */}}});child.stderr!.on('data',b=>{errors+=String(b);});
            const until=async(event:string)=>{for(let i=0;i<300;i++){if(output.includes('"event":"'+event+'"')){return;}if(child.exitCode!==null)throw Error('Worker exited: '+errors.slice(-1500));await new Promise(r=>setTimeout(r,100));}throw Error('Worker did not reach '+event+': '+errors.slice(-1500));};return {child,until};
          };
          try{
            const first=start(true);await first.until('WORKER_READY');const handle=await client.workflow.start('PaymentOperationWorkflow',{taskQueue,workflowId:op,args:[{tenant:activeTenant,operation:op}]});const runId=handle.firstExecutionRunId;await first.until('ACTIVITY_COMMITTED_BEFORE_ACK');
            const exited=new Promise<void>(resolve=>first.child.once('exit',()=>resolve()));first.child.kill('SIGKILL');await exited;expect((await handle.describe()).status.name).toBe('RUNNING');
            const second=start(false),third=start(false);await Promise.all([second.until('WORKER_READY'),third.until('WORKER_READY')]);
            const operation=await req('/v1/operations/'+op),raw=JSON.stringify({event_id:'TEST_TEMPORAL_'+randomUUID(),tenant_id:activeTenant,attempt_ref:operation.body.provider_attempt_ref,amount_minor:'4900',currency:'USD',outcome:'SUCCEEDED'});
            await runtime.execution.webhook(raw,signWebhook(raw,'provider-test'));await runtime.execution.webhook(raw,signWebhook(raw,'provider-test'));await runtime.execution.processInbox(activeTenant!);
            expect(await handle.result()).toBe('SUCCEEDED');expect((await handle.describe()).runId).toBe(runId);
            const stale=JSON.stringify({...JSON.parse(raw),event_id:'TEST_TEMPORAL_STALE_'+randomUUID(),outcome:'UNKNOWN'});await runtime.execution.webhook(stale,signWebhook(stale,'provider-test'));await runtime.execution.processInbox(activeTenant!);
            expect((await req('/v1/payment_intents/'+p.id)).body).toMatchObject({status:'SUCCEEDED',under_review:false});await runtime.relay(activeTenant!);
            const facts=await simDb.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT count(*)::int AS count FROM simulator.effects WHERE attempt_ref=${operation.body.provider_attempt_ref}`)).rows[0]);expect(facts.count).toBe(1);
            const journals=await runtime.databases[3]!.tenant(activeTenant!,async tx=>(await tx.execute(sql`SELECT count(*)::int AS count FROM finance.journals WHERE effect_key=${'capture:'+op}`)).rows[0]);expect(journals.count).toBe(1);
            const ctx={actor:{tenantId:activeTenant!,sub:'test',role:'payops_approver' as const,credential:'oidc' as const},traceId:'restart-hold'};expect(await runtime.execution.financialHold(ctx)).toBe(held);
            const history=await handle.fetchHistory();expect(records.some(e=>(e as {event?:string;attempt?:number}).event==='ACTIVITY_EXECUTED'&&Number((e as {attempt?:number}).attempt)>=2)).toBe(true);evidence.push({scenario:held?'existing hold preserved':'timeout recovery',operation:op,workflow_id:op,run_id:runId,worker_events:records,activity_timeouts:history.events.filter(e=>e.activityTaskTimedOutEventAttributes).length,activity_starts:history.events.filter(e=>e.activityTaskStartedEventAttributes).length,final_status:'SUCCEEDED',simulator_effects:facts.count,capture_journals:journals.count,financial_hold:held,external_provider:false});
          }finally{for(const child of children)if(child.exitCode===null)child.kill('SIGKILL');}
        });await mkdir(acceptanceArtifacts,{recursive:true});await writeFile(acceptanceArtifacts+'/temporal-restart.json',JSON.stringify(evidence,null,2));}
        finally{await connection.close();await temporal.stop();}
      },180000);
      it('rolls back a SIGKILL during callback acknowledgement and recovers in a fresh process without schema changes',async()=>{
        await withTenant('ten_p2_temporal_callback',async()=>{
          const {spawn}=await import('node:child_process');const {writeFile}=await import('node:fs/promises');const p=await create('tok_sim_pending'),r=await req('/v1/payment_intents/'+p.id+'/confirm',{method:'POST',body:{}});await runtime.execution.process(activeTenant!,r.body.operation_id);
          const op=await req('/v1/operations/'+r.body.operation_id),raw=JSON.stringify({event_id:'TEST_P2_ATOMIC',tenant_id:activeTenant,attempt_ref:op.body.provider_attempt_ref,amount_minor:'4900',currency:'USD',outcome:'SUCCEEDED'});await runtime.execution.webhook(raw,signWebhook(raw,'provider-test'));
          const admin=new TenantDatabase('finance',container.getConnectionUri()),lock=await admin.pool.connect(),db=new URL(appConfig.executionUrl);db.searchParams.set('application_name','p2-callback-crash');
          const start=()=>{const child=spawn(process.execPath,['scripts/pilot/payment-reliability-worker.mjs'],{cwd:process.cwd(),env:{...process.env,P2_TEST_MODE:'callback',P2_TEST_EXECUTION_DB:db.href,P2_TEST_CONTROL_DB:appConfig.controlUrl,P2_TEST_TENANT:activeTenant!,P2_TEST_QUEUE:'p2-acceptance-callback',P2_TEST_TEMPORAL:'127.0.0.1:9999',P2_TEST_SIM:appConfig.simulatorUrl},stdio:['ignore','pipe','pipe']});let output='',error='';child.stdout!.on('data',b=>output+=String(b));child.stderr!.on('data',b=>error+=String(b));return {child,done:new Promise<string>((resolve,reject)=>{child.once('exit',code=>code===0?resolve(output):reject(Error('Callback child exited: '+error.slice(-1000))));})};};
          let first:ReturnType<typeof start>|undefined;
          try{
            await lock.query('BEGIN');await lock.query('LOCK TABLE execution.webhook_inbox IN SHARE MODE');first=start();void first.done.catch(()=>{});
            let blocked=false;for(let i=0;i<150;i++){const state=await admin.pool.query("SELECT 1 FROM pg_stat_activity WHERE application_name='p2-callback-crash' AND wait_event_type='Lock' AND query LIKE 'UPDATE execution.webhook_inbox%'");if(state.rowCount){blocked=true;break;}await new Promise(r=>setTimeout(r,100));}expect(blocked).toBe(true);
            const dead=new Promise<void>(resolve=>first!.child.once('exit',()=>resolve()));first.child.kill('SIGKILL');await dead;
            expect((await admin.pool.query("SELECT count(*)::int AS n FROM execution.provider_evidence WHERE operation_id=$1 AND source='WEBHOOK'",[r.body.operation_id])).rows[0].n).toBe(0);await lock.query('ROLLBACK');
            const recovered=await start().done;expect(recovered).toContain('CALLBACK_RECOVERED');expect(JSON.parse(recovered.trim()).count).toBe(1);expect(await runtime.execution.processInbox(activeTenant!)).toBe(0);expect((await req('/v1/payment_intents/'+p.id)).body.status).toBe('SUCCEEDED');
            await writeFile(acceptanceArtifacts+'/callback-process-recovery.json',JSON.stringify({crash_pid:first.child.pid,operation:r.body.operation_id,blocked_at:'inbox acknowledgement',webhook_evidence_after_kill:0,recovery:JSON.parse(recovered.trim()),duplicate_replay:0,schema_changes:false},null,2));
          }finally{first?.child.kill('SIGKILL');await lock.query('ROLLBACK');lock.release();await admin.close();}
        });
      },45000);
    });

});
