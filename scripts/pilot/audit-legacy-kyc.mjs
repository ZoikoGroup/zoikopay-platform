import {readFile,writeFile,mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {TenantDatabase} from '../../packages/shared-kernel/dist/index.js';
import {ControlService} from '../../modules/control/dist/public/index.js';
import {legacyReverificationFailure} from '../../modules/control/dist/application/kyc-binding.js';
const original=JSON.parse(await readFile('.sandbox/validation/kyc-approved-before.json','utf8')).applications;
assert.equal(original.length,24,'Expected the preserved 24-record audit population');
const url=new URL(process.env.PILOT_CONTROL_URL??'postgres://zp_control:local-dev-only-control@localhost:55433/zoikopay_pilot');
assert.ok(['localhost','127.0.0.1'].includes(url.hostname)&&url.pathname==='/zoikopay_pilot','Local isolated sandbox only');
url.searchParams.set('options','-c default_transaction_read_only=on');
const db=new TenantDatabase('control',url.href),service=new ControlService(db,{dataKey:'0'.repeat(64),allowedOrigins:[]}),results=[];
try{for(const a of original){
 const held=await db.tenant(a.tenant_id,tx=>legacyReverificationFailure(tx,a.id,a.submitted_version));
 assert.equal(held,'legacy_authorized_reverification_required',a.id+' must remain held');
 const outcome=await service.canExecute({actor:{sub:'sandbox-readonly-audit',role:'payops_analyst',tenantId:a.tenant_id,credential:'oidc'},traceId:'legacy-audit-'+a.id},{merchant_id:a.merchant_id,amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'});
 assert.equal(outcome.decision,'DENY',a.id+' must not gain eligibility');
 results.push({application_id:a.id,tenant_id:a.tenant_id,classification:'REVERIFICATION_REQUIRED',legacy_hold:held,eligibility:outcome,real_verification:false});
}}finally{await db.close();}
const report={at:new Date().toISOString(),environment:'sandbox',read_only:true,inspected:results.length,denied:results.length,live_enabled:false,results};
await mkdir('.sandbox/validation',{recursive:true,mode:0o700});await writeFile('.sandbox/validation/kyc-legacy-eligibility-proof.json',JSON.stringify(report,null,2)+'\n',{mode:0o600});
console.info('PASS: all 24 original legacy approvals remain held and payment-ineligible; read-only checks only.');
