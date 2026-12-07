const issuer=process.env.PILOT_OIDC_ISSUER ?? 'http://localhost:8181/realms/zoikopay-pilot';
const base=`http://localhost:${process.env.PILOT_PORT??4100}`;
const response=await fetch(`${issuer}/protocol/openid-connect/token`,{method:'POST',body:new URLSearchParams({grant_type:'password',client_id:'zoikopay-pilot-cli',username:'admin',password:'pilot-local-demo'})});
if(!response.ok)throw new Error('Local demo issuer unavailable; check pilot:up and realm import');
const {access_token:token}=await response.json();
for(const [path,expected] of [['/v1/me',200],['/v1/payment_intents/pi_demo_stage1',200],['/v1/payment_intents/pi_negative_stage1',404]]) {
 const result=await fetch(base+path,{headers:{Authorization:`Bearer ${token}`}});
 if(result.status!==expected)throw new Error(`${path}: expected ${expected}, got ${result.status}`);
 console.info(JSON.stringify({path,status:result.status,trace_id:result.headers.get('x-trace-id')}));
}
console.info('Stage 1 demo passed: authenticated access and audited cross-tenant denial. No payment executed.');
