/* global AbortSignal */
// Explicit, loopback-only provisioning for existing console realms. No user rebinding or password reset.
import {readFile} from 'node:fs/promises';
if(process.env.NODE_ENV==='production')throw Error('Local sandbox only');
const base=process.env.CONSOLE_KEYCLOAK_URL??'http://localhost:8180',url=new URL(base);
if(url.protocol!=='http:'||!['localhost','127.0.0.1'].includes(url.hostname)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Only the local console identity server is supported');
const realm=JSON.parse(await readFile('deploy/compose/keycloak/zoikopay-realm.json','utf8')),desired=realm.users.find(u=>u.username==='sandbox.merchant');
if(desired?.id!=='00000000-0000-4000-8000-000000000019')throw Error('Expected fictional identity binding is missing');
const tokenReply=await fetch(base+'/realms/master/protocol/openid-connect/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),body:new URLSearchParams({grant_type:'password',client_id:'admin-cli',username:'admin',password:process.env.ZP_KEYCLOAK_ADMIN_PASSWORD??'local-dev-only-admin'})});
if(!tokenReply.ok)throw Error('Local identity administration refused');
const {access_token:token}=await tokenReply.json(),path=base+'/admin/realms/'+encodeURIComponent(realm.realm)+'/users';
const reply=await fetch(path+'?exact=true&username=sandbox.merchant',{redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+token}});
if(!reply.ok)throw Error('Local identity lookup refused');const existing=await reply.json();
if(existing.length){if(existing.length!==1||existing[0].id!==desired.id)throw Error('Existing account has another subject; refusing to rebind');}
else{const created=await fetch(base+'/admin/realms/'+encodeURIComponent(realm.realm)+'/partialImport',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({ifResourceExists:'FAIL',users:[desired]})});if(!created.ok)throw Error('Local merchant identity provisioning refused');}
const checked=await fetch(path+'?exact=true&username=sandbox.merchant',{redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+token}});if(!checked.ok)throw Error('Identity verification lookup refused');const bound=await checked.json();if(bound.length!==1||bound[0].id!==desired.id)throw Error('Provisioned identity binding differs; no workspace access has been enabled');
console.log('Dedicated local sandbox.merchant identity is ready. No existing account or password was changed.');
