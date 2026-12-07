import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {call} from './sandbox-client.mjs';
const {secret_key:key,merchant_id:merchant}=JSON.parse(await readFile('.sandbox/test-keys.json','utf8')).keys.billing;
const compose=['compose','-f','infra/pilot/compose.yaml','--profile','app'];
function docker(args){const r=spawnSync('docker',[...compose,...args],{encoding:'utf8'});if(r.status!==0)throw new Error('Docker recovery test command failed');return r.stdout;}
const pi=await call('/v1/payment_intents',{key,method:'POST',idempotency:randomUUID(),body:{merchant_id:merchant,amount_minor:'4900',currency:'USD',external_reference:'RECOVERY-'+randomUUID().slice(0,8),payment_method_token:'tok_sim_timeout_success'}});
const op=await call(`/v1/payment_intents/${pi.id}/confirm`,{key,method:'POST',idempotency:randomUUID(),body:{}});if(!/^op_[a-f0-9]{32}$/.test(op.operation_id))throw new Error('Unexpected operation ID');
let killed=false;
try {
 for(let n=0;n<400;n++){const state=await call('/v1/operations/'+op.operation_id,{key});if(state.outcome==='UNKNOWN'){docker(['kill','--signal','SIGKILL','worker']);killed=true;break;}if(state.outcome==='SUCCEEDED')throw new Error('Worker finished before crash injection; rerun recovery test');await new Promise(r=>setTimeout(r,20));}
 if(!killed)throw new Error('Did not reach persisted UNKNOWN checkpoint');
 const stored=await call('/v1/operations/'+op.operation_id,{key});if(stored.outcome!=='UNKNOWN')throw new Error('Expected unresolved operation after worker crash');
 console.info('PASS: worker was killed after the provider effect; database kept UNKNOWN');
 docker(['start','worker']);killed=false;
 let recovered=false;for(let n=0;n<120;n++){const state=await call('/v1/payment_intents/'+pi.id,{key});if(state.status==='SUCCEEDED'){recovered=true;break;}await new Promise(r=>setTimeout(r,500));}
 if(!recovered)throw new Error('Temporal recovery did not complete');
 const count=docker(['exec','-T','postgres','psql','-U','pilot_admin','-d','zoikopay_pilot','-At','-c',`SELECT count(*) FROM simulator.effects WHERE tenant_id='ten_demo' AND attempt_ref='sim_${op.operation_id}' AND kind='CHARGE'`]).trim();if(count!=='1')throw new Error('Unexpected provider economic effect count');
 console.info('PASS: Temporal resumed after restart, resolved through inquiry and kept one provider charge');
} finally {if(killed)docker(['start','worker']);}
