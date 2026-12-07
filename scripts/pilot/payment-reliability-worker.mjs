// Test-only real-process harness. Never uses the installed sandbox or production accounts.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const req=createRequire(new URL('../../apps/worker/package.json',import.meta.url));
const {Worker,NativeConnection}=req('@temporalio/worker');
const {activityInfo}=createRequire(req.resolve('@temporalio/worker'))('@temporalio/activity');
const {TenantDatabase}=await import('../../packages/shared-kernel/dist/index.js');
const {ExecutionService,SimAdapter}=await import('../../modules/execution/dist/public/index.js');
const {ControlService}=await import('../../modules/control/dist/public/index.js');
const tenant=process.env.P2_TEST_TENANT,queue=process.env.P2_TEST_QUEUE,address=process.env.P2_TEST_TEMPORAL;
for(const value of [process.env.P2_TEST_EXECUTION_DB,process.env.P2_TEST_CONTROL_DB]){const u=new URL(value);if(!['localhost','127.0.0.1'].includes(u.hostname)||u.port==='55433'||u.pathname!=='/zoikopay_pilot')throw Error('Disposable database required');}
if(!tenant?.startsWith('ten_p2_temporal_')||!queue?.startsWith('p2-acceptance-')||!/^127\.0\.0\.1:\d+$/.test(address??'')||address.endsWith(':7243'))throw Error('Isolated test namespace and queue required');
const db=new TenantDatabase('execution',process.env.P2_TEST_EXECUTION_DB),controlDb=new TenantDatabase('control',process.env.P2_TEST_CONTROL_DB);
const control=new ControlService(controlDb),execution=new ExecutionService(db,{provider:new SimAdapter(process.env.P2_TEST_SIM,'sim-test'),authorize:(ctx,input)=>control.canExecute(ctx,input)});
if(process.env.P2_TEST_MODE==='callback'){
 try{const count=await execution.processInbox(tenant);process.stdout.write(JSON.stringify({event:'CALLBACK_RECOVERED',count,pid:process.pid,at:new Date().toISOString()})+'\n');}finally{await db.close();await controlDb.close();}process.exit(0);
}
const connection=await NativeConnection.connect({address});let first=true;
const worker=await Worker.create({connection,namespace:'p2-acceptance',taskQueue:queue,workflowsPath:fileURLToPath(new URL('../../apps/worker/dist/workflows.js',import.meta.url)),activities:{
 execute:async(t,op)=>{if(t!==tenant)throw Error('Unexpected tenant');const result=await execution.process(t,op);process.stdout.write(JSON.stringify({event:'ACTIVITY_EXECUTED',attempt:activityInfo().attempt,pid:process.pid,operation:op,result,at:new Date().toISOString()})+'\n');if(first&&process.env.P2_TEST_CRASH_WINDOW==='1'){first=false;process.stdout.write(JSON.stringify({event:'ACTIVITY_COMMITTED_BEFORE_ACK',pid:process.pid,operation:op,result,at:new Date().toISOString()})+'\n');await new Promise(()=>{});}return result;},
 inquire:(t,op)=>{if(t!==tenant)throw Error('Unexpected tenant');return execution.inquire(t,op);},escalate:(t,op)=>{if(t!==tenant)throw Error('Unexpected tenant');return execution.escalate(t,op);}
}});
process.stdout.write(JSON.stringify({event:'WORKER_READY',pid:process.pid,at:new Date().toISOString()})+'\n');
process.on('SIGTERM',()=>worker.shutdown());
try{await worker.run();}finally{await connection.close();await db.close();await controlDb.close();}
