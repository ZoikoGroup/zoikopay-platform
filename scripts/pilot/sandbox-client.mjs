export const base=process.env.PILOT_API_URL??'http://localhost:4100';
export async function oidc(username='admin') {
 const issuer=process.env.PILOT_OIDC_ISSUER??'http://localhost:8181/realms/zoikopay-pilot';
 const r=await fetch(issuer+'/protocol/openid-connect/token',{method:'POST',body:new URLSearchParams({grant_type:'password',client_id:'zoikopay-pilot-cli',username,password:'pilot-local-demo'})});
 if(!r.ok)throw new Error(`Local identity sign-in failed (${r.status}); check Keycloak and demo profiles`);return (await r.json()).access_token;
}
export async function call(path,{token,key,method='GET',body,idempotency,headers:extra={}}={}) {
 const headers={'Content-Type':'application/json',...extra};if(token)headers.Authorization='Bearer '+token;if(key)headers['X-Api-Key']=key;if(idempotency)headers['Idempotency-Key']=idempotency;
 const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});const data=await response.json();
 if(!response.ok)throw new Error(`${method} ${path}: ${response.status} ${data.type??data.title??'request refused'}`);return data;
}
