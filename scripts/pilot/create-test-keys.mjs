import {mkdir,readFile,writeFile,rename,chmod} from 'node:fs/promises';
import {resolve} from 'node:path';
import {base,oidc,call} from './sandbox-client.mjs';
await mkdir('.sandbox',{recursive:true,mode:0o700});await chmod('.sandbox',0o700);
const file='.sandbox/test-keys.json';let saved={api_base_url:base,livemode:false,keys:{}};
try{saved=JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
for(const [name,username,merchant] of [['billing','admin','mer_demo'],['external_merchant','other','mer_negative']]) {
 if(saved.keys[name]) {try{await call('/v1/me',{key:saved.keys[name].secret_key});continue;}catch{/* Revoked or reset database: issue a fresh test credential. */}}
 const result=await call('/v1/api_keys',{token:await oidc(username),method:'POST',body:{label:name+' local sandbox',mode:'sandbox'}});
 saved.keys[name]={key_id:result.id,secret_key:result.secret_key,publishable_key:result.publishable_key,merchant_id:merchant};
 await writeFile(file+'.tmp',JSON.stringify(saved,null,2)+'\n',{mode:0o600});await rename(file+'.tmp',file);await chmod(file,0o600);
}
console.info('Zoiko sandbox test keys ready: billing and external_merchant');
console.info(`Private credentials: ${resolve(file)} (keep secret keys on your server)`);
console.info('These Zoiko test keys do not authenticate to Stripe or Razorpay.');
