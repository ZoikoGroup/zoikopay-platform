import {beforeAll,afterAll,it,expect} from 'vitest';
import {PostgreSqlContainer,type StartedPostgreSqlContainer} from '@testcontainers/postgresql';
import {migrate} from '../dist/migrate.js';
import {ExecutionService} from '@zoiko/execution';
import {simulatorDescriptor,type ProviderAdapter} from '@zoiko/contracts';
import {TenantDatabase,id,sql,type RequestContext} from '@zoiko/shared-kernel';
let container:StartedPostgreSqlContainer,db:TenantDatabase,service:ExecutionService;
const ctx=(sub='maker',role:RequestContext['actor']['role']='merchant_admin',tenant='ten_demo'):RequestContext=>({actor:{sub,role,tenantId:tenant,credential:'oidc'},traceId:id('trace')});
const provider:ProviderAdapter={descriptor:simulatorDescriptor,health:async()=>({provider_id:'SIM',environment:'sandbox',version:'test',status:'HEALTHY',latency_ms:0}),execute:async(_tenant,r)=>({attempt_ref:r.attempt_ref,outcome:'SUCCEEDED',amount_minor:r.amount_minor,currency:r.currency}),inquire:async()=>null,authenticate:async()=>{throw Error('Not used');}};
beforeAll(async()=>{container=await new PostgreSqlContainer('postgres:16.6-alpine').withDatabase('zoikopay_pilot').withUsername('pilot_admin').withPassword('local-dev-only-admin').start();await migrate(container.getConnectionUri());const u=new URL(container.getConnectionUri());u.username='zp_execution_ts';u.password='local-dev-only-execution';db=new TenantDatabase('execution',u.href);service=new ExecutionService(db,{provider,authorize:async()=>({decision:'ALLOW',reason:'isolated test',legal_cell_id:'cell_demo'})});},120000);
afterAll(async()=>{await db?.close();await container?.stop();});
async function payment(capture=true){const p=await service.create(ctx(),{merchant_id:'mer_demo',amount_minor:'2000',currency:'USD',external_reference:id('test'),payment_method_token:'tok_sim_success'},id('request'));if(capture){const confirmed=await service.confirm(ctx(),p.id,id('request'));await service.process('ten_demo',confirmed.operation_id);}return p.id;}
it('persists an idempotent simulated dispute, enforces independent outcome and leaves payment accounting unchanged',async()=>{
 const pid=await payment(),before=await service.payment(ctx(),pid),key=id('request'),body={payment_id:pid,reason:'PRODUCT_NOT_RECEIVED',simulated:true};
 const dispute=await service.openDispute(ctx(),body,key);expect(await service.openDispute(ctx(),body,key)).toEqual(dispute);
 await expect(service.openDispute(ctx(),body,id('request'))).rejects.toMatchObject({code:'active_dispute_exists'});
 await expect(service.openDispute(ctx(),{...body,reason:'DUPLICATE'},key)).rejects.toMatchObject({code:'idempotency_mismatch'});
 const response={version:1,action:'respond',response_reference:'TESTEVIDENCE_DELIVERY',simulated:true};
 await service.actOnDispute(ctx(),dispute.id,response,id('request'));
 await expect(service.actOnDispute(ctx('maker','payops_approver'),dispute.id,{version:2,action:'win',simulated:true},id('request'))).rejects.toMatchObject({code:'independent_dispute_operator_required'});
 await service.actOnDispute(ctx('independent','payops_approver'),dispute.id,{version:2,action:'win',simulated:true},id('request'));
 const saved=await service.dispute(ctx(),dispute.id);expect(saved).toMatchObject({status:'WON',version:3,simulated:true,financial_effects:false});expect(saved.history).toHaveLength(3);
 expect(await service.payment(ctx(),pid)).toEqual(before);
 await expect(service.dispute(ctx('outsider','merchant_admin','ten_negative'),dispute.id)).rejects.toMatchObject({status:404});
 expect((await service.disputes(ctx('outsider','merchant_admin','ten_negative'))).items).toHaveLength(0);
 await expect(db.tenant('ten_demo',tx=>tx.execute(sql`DELETE FROM execution.sandbox_dispute_history WHERE dispute_id=${dispute.id}`))).rejects.toThrow();
});
it('rejects uncaptured payments, real-mode requests, non-human access and stale transitions',async()=>{
 const pending=await payment(false);await expect(service.openDispute(ctx(),{payment_id:pending,reason:'FRAUDULENT',simulated:true},id('request'))).rejects.toMatchObject({code:'payment_not_disputable'});
 await expect(service.openDispute(ctx(),{payment_id:pending,reason:'FRAUDULENT',simulated:false},id('request'))).rejects.toMatchObject({code:'invalid_dispute'});
 await expect(service.disputes({...ctx(),actor:{...ctx().actor,credential:'api-key'}})).rejects.toMatchObject({status:403});
 const dispute=await service.openDispute(ctx(),{payment_id:await payment(),reason:'DUPLICATE',simulated:true},id('request'));
 await expect(service.actOnDispute(ctx(),dispute.id,{version:1,action:'respond',response_reference:'real proof',simulated:true},id('request'))).rejects.toMatchObject({code:'invalid_response_reference'});
 await service.actOnDispute(ctx(),dispute.id,{version:1,action:'accept',simulated:true},id('request'));
 await expect(service.actOnDispute(ctx(),dispute.id,{version:1,action:'accept',simulated:true},id('request'))).rejects.toMatchObject({code:'stale_dispute'});
});
it('allows only one active dispute under concurrent creation',async()=>{
 const body={payment_id:await payment(),reason:'DUPLICATE',simulated:true};const results=await Promise.allSettled([service.openDispute(ctx(),body,id('request')),service.openDispute(ctx(),body,id('request'))]);expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
});
it('rejects late responses while allowing acceptance of an expired exercise',async()=>{
 const d=await service.openDispute(ctx(),{payment_id:await payment(),reason:'FRAUDULENT',simulated:true},id('request'));
 const admin=new TenantDatabase('execution',container.getConnectionUri());try{await admin.pool.query("UPDATE execution.sandbox_disputes SET response_due_at=now()-interval '1 day' WHERE id=$1",[d.id]);}finally{await admin.close();}
 await expect(service.actOnDispute(ctx(),d.id,{version:1,action:'respond',response_reference:'TESTEVIDENCE_LATE',simulated:true},id('request'))).rejects.toMatchObject({code:'dispute_deadline_passed'});
 expect(await service.actOnDispute(ctx(),d.id,{version:1,action:'accept',simulated:true},id('request'))).toMatchObject({status:'ACCEPTED'});
});
