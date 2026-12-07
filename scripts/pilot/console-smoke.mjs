import { randomUUID } from 'node:crypto';
// Local-only integration check. Uses documented fictional identities; never prints tokens.
import assert from 'node:assert/strict';
const base=process.env.CONSOLE_URL??'http://localhost:4000';
if(!['localhost','127.0.0.1'].includes(new URL(base).hostname))throw new Error('This demo is restricted to the local console');
let cookie='';
async function call(path,method='GET',body,key){const response=await fetch(base+path,{method,headers:{Origin:'http://localhost:5173','Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...(key?{'Idempotency-Key':key}:{})},body:body===undefined?undefined:JSON.stringify(body)});const set=response.headers.get('set-cookie');if(set)cookie=set.split(';')[0];return {status:response.status,body:await response.json()};}
const proxy=(path,method='GET',body,key)=>call('/api/v1/engine/proxy?path='+encodeURIComponent(path),method,body,key);
async function login(consoleUser){cookie='';assert.equal((await call('/auth/login','POST',{username:consoleUser,password:'Zoiko@123'})).status,200);assert.equal((await call('/api/v1/me')).body.data.workspaceMode,'sandbox-engine');const result=await call('/api/v1/engine/session');assert.equal(result.status,200);assert.equal(result.body.data.connected,true);assert.equal(result.body.data.authentication,'console-session');assert.equal(result.body.data.token,undefined);}

try{
 await login('ops.agent');const creationKey=randomUUID();const body={merchant_id:'mer_demo',amount_minor:'4900',currency:'USD',external_reference:'CONSOLE-'+randomUUID().slice(0,8),payment_method_token:'tok_sim_success'};
 const payment=await proxy('/v1/payment_intents','POST',body,creationKey);assert.equal(payment.status,201);assert.equal(payment.body.meta.source,'sandbox-service');const id=payment.body.data.id;
 assert.equal((await proxy('/v1/payment_intents','POST',body,creationKey)).body.data.id,id);
 const confirmed=await proxy('/v1/payment_intents/'+id+'/confirm','POST',{},randomUUID());assert.equal(confirmed.status,202);
 let succeeded=false;for(let i=0;i<40;i++){const r=await proxy('/v1/payment_intents/'+id);assert.equal(r.status,200);if(r.body.data.status==='SUCCEEDED'){succeeded=true;break;}await new Promise(resolve=>setTimeout(resolve,500));}assert.equal(succeeded,true);
 assert.equal((await call('/api/v1/payments')).status,503);assert.equal((await proxy('/internal/audit')).status,403);
 console.info('PASS: one console login creates and confirms an actual sandbox payment; idempotent retry, worker result, fixture blocking and audit permission verified');
 await call('/auth/logout','POST',{});
 await login('fin.controller.a');for(const path of ['/v1/finance/journals','/v1/finance/balances','/v1/finance/exceptions']){const r=await proxy(path);assert.equal(r.status,200);assert.equal(r.body.meta.source,'sandbox-service');}
 console.info('PASS: Finance views read actual sandbox journals, balances and reconciliation exceptions');await call('/auth/logout','POST',{});
 await login('merchant.dev');for(const path of ['/v1/api_keys','/v1/events','/v1/webhook_deliveries','/v1/sandbox'])assert.equal((await proxy(path)).status,200);
 console.info('PASS: Developer views read actual key metadata, events, webhook deliveries and sandbox configuration');
}finally{if(cookie)await call('/auth/logout','POST',{});}
