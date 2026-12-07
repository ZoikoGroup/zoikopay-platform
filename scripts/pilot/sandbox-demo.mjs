import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {call,oidc} from './sandbox-client.mjs';
const credentials=JSON.parse(await readFile('.sandbox/test-keys.json','utf8'));
const key=credentials.keys.billing.secret_key,merchant=credentials.keys.billing.merchant_id;
const wait=async(path,check)=>{for(let i=0;i<60;i++){const result=await call(path,{key});if(check(result))return result;await new Promise(r=>setTimeout(r,500));}throw new Error('Timed out waiting for sandbox worker: '+path);};
async function payment(token) {
 const intent=await call('/v1/payment_intents',{key,method:'POST',idempotency:randomUUID(),body:{merchant_id:merchant,amount_minor:'4900',currency:'USD',external_reference:'INV-DEMO-'+randomUUID().slice(0,8),payment_method_token:token}});
 const idempotency=randomUUID();const confirm=()=>call(`/v1/payment_intents/${intent.id}/confirm`,{key,method:'POST',idempotency,body:{}});
 const [first,retry]=await Promise.all([confirm(),confirm()]);if(first.operation_id!==retry.operation_id)throw new Error('Duplicate operation detected');
 return {intent,operation:first.operation_id};
}
const success=await payment('tok_sim_success');await wait('/v1/payment_intents/'+success.intent.id,r=>r.status==='SUCCEEDED');
console.info('PASS: repeated confirmation produced one successful operation');
const timeout=await payment('tok_sim_timeout_success');await wait('/v1/payment_intents/'+timeout.intent.id,r=>r.status==='SUCCEEDED');
const timeline=await call(`/v1/payment_intents/${timeout.intent.id}/timeline`,{key});if(!timeline.items.some(r=>r.kind==='INQUIRY'))throw new Error('Missing inquiry recovery evidence');
console.info('PASS: ambiguous timeout recovered through inquiry');
const refund=await call('/v1/refunds',{key,method:'POST',idempotency:randomUUID(),body:{payment_intent:success.intent.id,amount_minor:'1500',reason:'Sandbox partial refund'}});await wait('/v1/refunds/'+refund.id,r=>r.status==='SUCCEEDED');
const after=await call('/v1/payment_intents/'+success.intent.id,{key});if(after.status!=='SUCCEEDED'||after.amount_refunded_minor!=='1500')throw new Error('Incorrect refund totals');
console.info('PASS: $15.00 partial refund, original $49.00 charge remains succeeded');
const finance=await oidc('finance'),approver=await oidc('approver');let journals;
for(let i=0;i<40;i++){journals=await call('/v1/finance/journals',{token:finance});if(journals.items.some(j=>j.effect_key==='refund:'+refund.operation_id))break;await new Promise(r=>setTimeout(r,250));}
if(!journals.items.some(j=>j.effect_key==='refund:'+refund.operation_id))throw new Error('Financial event delivery did not complete');
const files=await call('/v1/finance/sandbox_files',{token:finance});
await call('/v1/finance/imports',{token:finance,method:'POST',body:files.settlement});await call('/v1/finance/imports',{token:finance,method:'POST',body:files.bank});
const settled=await call(`/v1/payment_intents/${success.intent.id}/settlement`,{key});if(settled.status!=='BANK_RECEIVED')throw new Error('Synthetic bank matching failed');
console.info('PASS: PSP settlement and synthetic bank evidence matched');
const batch=await call('/v1/finance/corex_batches',{token:finance,method:'POST',body:{business_date:new Date().toISOString().slice(0,10)}});await call(`/v1/finance/corex_batches/${batch.id}/approve`,{token:approver,method:'POST',body:{}});
const ack=await call(`/v1/finance/corex_batches/${batch.id}/send`,{token:finance,method:'POST',body:{}});if(ack.status!=='ACKNOWLEDGED')throw new Error('Missing CoreX stub acknowledgement');
console.info('PASS: independent Finance approval and CoreX stub acknowledgement');
console.info('Sandbox demo passed. All transactions and accounting entries are test data.');
