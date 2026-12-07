/* global AbortSignal */
/** Explicit local-only update for existing Keycloak realms; fresh realms import these users automatically. */
import {readFile} from 'node:fs/promises';
if(process.env.NODE_ENV==='production')throw new Error('Local sandbox only');
const base=process.env.PILOT_KEYCLOAK_URL??'http://127.0.0.1:8181';
const u=new URL(base);if(!['localhost','127.0.0.1'].includes(u.hostname)||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw new Error('Only the local Keycloak instance is supported');
const realm=JSON.parse(await readFile('infra/pilot/realm.json','utf8'));
const r=await fetch(base+'/realms/master/protocol/openid-connect/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),body:new URLSearchParams({grant_type:'password',client_id:'admin-cli',username:process.env.PILOT_KEYCLOAK_ADMIN??'pilot-local-admin',password:process.env.PILOT_KEYCLOAK_ADMIN_PASSWORD??'local-dev-only-keycloak'})});
if(!r.ok)throw new Error('Local Keycloak administration refused');
const token=await r.json();
for(const username of ['kyc_reviewer','kyc_approver']){
 const desired=realm.users.find(x=>x.username===username),path=base+'/admin/realms/zoikopay-pilot/users';
 const response=await fetch(path+'?exact=true&username='+username,{redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+token.access_token}});
 if(!response.ok)throw new Error('Local identity lookup refused');
 const existing=await response.json();
 if(existing.length){if(existing.length!==1||existing[0].id!==desired.id)throw new Error('Existing identity has another subject; refusing to rebind');continue;}
 const created=await fetch(path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+token.access_token,'Content-Type':'application/json'},body:JSON.stringify(desired)});
 if(!created.ok)throw new Error('Local sandbox identity provisioning refused');
}
console.info('Local fictional KYC reviewer and approver identities are ready. No live accounts were created.');
