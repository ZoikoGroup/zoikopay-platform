import request from 'supertest';
import { describe,expect,it,vi } from 'vitest';
import { makeTestApp,ORIGIN } from './helpers.js';
function upstream(){return vi.fn<typeof fetch>(async(url,_init)=>{
 if(String(url).includes('/token'))return new Response(JSON.stringify({access_token:'private-test-token',expires_in:300}),{status:200});
 if(String(url).endsWith('/v1/readiness'))return new Response(JSON.stringify({environment:'sandbox',simulated:true,live:{enabled:false},provider:{id:'SIM',environment:'sandbox',simulated:true}}),{status:200});
 if(String(url).endsWith('/v1/me'))return new Response(JSON.stringify({subject:'verified-pilot-user',tenant_id:'ten_demo',role:'merchant_admin',credential:'oidc'}),{status:200});
 if(String(url).endsWith('/v1/payment_intents'))return new Response(JSON.stringify({items:[{id:'pi_'+'a'.repeat(32),amount_minor:'4900',status:'SUCCEEDED',livemode:false}]}),{status:200});
 return new Response(JSON.stringify({title:'Permission denied by sandbox'}),{status:403});
 });}
async function connect(t:ReturnType<typeof makeTestApp>,cookie:string,tenant='ten_demo'){
 return request(t.app).post('/api/v1/engine/connect').set('Cookie',cookie).set('Origin',ORIGIN).send({username:'pilot-user',password:'ephemeral-test-password',tenant});
}
describe('actual sandbox console boundary',()=>{
 it('forwards only bounded investigation cursors and keeps unknown query paths blocked',async()=>{
  const fetcher=upstream(),t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.owner');await connect(t,cookie);fetcher.mockClear();
  const path='/v1/merchant_applications/ka_'+'a'.repeat(32)+'/investigations?cursor=safe_cursor';
  await request(t.app).get('/api/v1/engine/proxy').query({path}).set('Cookie',cookie);expect(fetcher.mock.calls.at(-1)?.[0]).toBe('http://localhost:4100'+path);
  expect((await request(t.app).get('/api/v1/engine/proxy').query({path:path+'&tenant=other'}).set('Cookie',cookie)).status).toBe(404);
 });

 it('forwards bounded KYC history searches with encoded spaces and cursors only through the allowlist',async()=>{
  const fetcher=upstream(),t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.owner');await connect(t,cookie);fetcher.mockClear();
  const path='/v1/merchant_applications/ka_'+'a'.repeat(32)+'/history?category=application&q=review+note&cursor=safe_cursor';
  await request(t.app).get('/api/v1/engine/proxy').query({path}).set('Cookie',cookie);expect(fetcher.mock.calls.at(-1)?.[0]).toBe('http://localhost:4100'+path);
  expect((await request(t.app).get('/api/v1/engine/proxy').query({path:'https://example.test/history?q=review'}).set('Cookie',cookie)).status).toBe(404);
 });
 it('requires both a console session and verified sandbox tenant binding, without exposing tokens',async()=>{
  const fetcher=upstream(),t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher});
  expect((await request(t.app).get('/api/v1/engine/session')).status).toBe(401);
  const cookie=t.loginAs('merchant.ops');
  expect((await request(t.app).get('/api/v1/me').set('Cookie',cookie)).body.data.workspaceMode).toBe('sandbox-engine');
  const connected=await connect(t,cookie);expect(connected.status).toBe(200);expect(connected.body.data).toMatchObject({connected:true,tenant:'ten_demo',subject:'verified-pilot-user'});expect(JSON.stringify(connected.body)).not.toContain('private-test-token');
  const list=await request(t.app).get('/api/v1/engine/proxy').query({path:'/v1/payment_intents'}).set('Cookie',cookie).set('X-Tenant-Id','ten_foreign').set('Authorization','Bearer forged');
  expect(list.status).toBe(200);expect(list.body.meta.source).toBe('sandbox-service');expect(list.body.data.items).toHaveLength(1);
  expect(fetcher.mock.calls.at(-1)?.[1]?.headers).toMatchObject({Authorization:'Bearer private-test-token','X-Tenant-Id':'ten_demo'});
  expect(JSON.stringify(t.services.audit.list())).not.toContain('private-test-token');
  expect((await request(t.app).post('/api/v1/engine/disconnect').set('Cookie',cookie).set('Origin',ORIGIN).send({})).body.data.connected).toBe(false);
  expect((await request(t.app).get('/api/v1/engine/proxy').query({path:'/v1/payment_intents'}).set('Cookie',cookie)).status).toBe(401);
 });
 it('rejects arbitrary URLs, query injection, unmapped tenants and missing CSRF origin',async()=>{
  const fetcher=upstream(),t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.ops');
  expect((await connect(t,cookie,'ten_foreign')).status).toBe(403);
  expect((await request(t.app).post('/api/v1/engine/connect').set('Cookie',cookie).send({username:'x',password:'y',tenant:'ten_demo'})).status).toBe(403);
  for(const path of ['http://attacker.invalid','/v1/payment_intents?tenant=ten_foreign','/v1/../internal/audit'])expect((await request(t.app).get('/api/v1/engine/proxy').query({path}).set('Cookie',cookie)).status).toBe(404);
 });
 it('denies local permissions before forwarding and retains upstream permission failures',async()=>{
  const fetcher=upstream(),t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.ops');await connect(t,cookie);fetcher.mockClear();
  expect((await request(t.app).get('/api/v1/engine/proxy').query({path:'/internal/audit'}).set('Cookie',cookie)).status).toBe(403);expect(fetcher).not.toHaveBeenCalled();
  const denied=await request(t.app).get('/api/v1/engine/proxy').query({path:'/v1/providers/health'}).set('Cookie',cookie);expect(denied.status).toBe(403);
 });
 it('blocks every legacy fixture route in actual-record mode',async()=>{
  const t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:upstream()}),cookie=t.loginAs('merchant.ops');
  expect((await request(t.app).get('/api/v1/health/live')).status).toBe(200);
  for(const path of ['/payments','/overview/kpis','/screens/ZP-BRW-015','/notifications','/search?q=payment']){const result=await request(t.app).get('/api/v1'+path).set('Cookie',cookie);expect(result.status).toBe(503);expect(result.body.code).toBe('LIVE_DATA_UNAVAILABLE');expect(result.body.meta?.source).not.toBe('fixture');}
  expect((await request(t.app).get('/api/v1/scope').set('Cookie',cookie)).body.data.merchants).toEqual([]);
 });
 it('refuses a live or unverified destination before retaining credentials',async()=>{
  const ordinary=upstream();const fetcher=vi.fn<typeof fetch>(async(url,init)=>String(url).endsWith('/v1/readiness')?new Response(JSON.stringify({environment:'live',simulated:false,live:{enabled:true}}),{status:200}):ordinary(url,init));
  const t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.ops');expect((await connect(t,cookie)).status).toBe(403);expect((await request(t.app).get('/api/v1/engine/session').set('Cookie',cookie)).body.data.connected).toBe(false);
 });
 it('expires the separate sandbox connection without forwarding its stale token',async()=>{
  let now=Date.now();const fetcher=upstream(),t=makeTestApp({now:()=>now,config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.ops');await connect(t,cookie);fetcher.mockClear();now+=301000;
  expect((await request(t.app).get('/api/v1/engine/session').set('Cookie',cookie)).body.data.connected).toBe(false);
  expect((await request(t.app).get('/api/v1/engine/proxy').query({path:'/v1/payment_intents'}).set('Cookie',cookie)).status).toBe(401);expect(fetcher).not.toHaveBeenCalled();
 });
 it('renews expired credentials server-side and keeps the verified tenant',async()=>{
  let now=Date.now();const ordinary=upstream();
  const fetcher=vi.fn<typeof fetch>(async(url,init)=>String(url).includes('/token')?new Response(JSON.stringify({access_token:'renewed-private-token',refresh_token:'private-refresh-token',expires_in:300})):ordinary(url,init));
  const t=makeTestApp({now:()=>now,config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.ops');await connect(t,cookie);fetcher.mockClear();now+=301000;
  const session=await request(t.app).get('/api/v1/engine/session').set('Cookie',cookie);
  expect(session.body.data.connected).toBe(true);expect(JSON.stringify(session.body)).not.toContain('private');
  expect(String(fetcher.mock.calls[0]?.[1]?.body)).toContain('grant_type=refresh_token');
  const list=await request(t.app).get('/api/v1/engine/proxy').query({path:'/v1/payment_intents'}).set('Cookie',cookie);expect(list.status).toBe(200);
  expect(fetcher.mock.calls.at(-1)?.[1]?.headers).toMatchObject({Authorization:'Bearer renewed-private-token','X-Tenant-Id':'ten_demo'});
 });
 it('retains the sandbox connection when authorization is temporarily unavailable during renewal',async()=>{
  let now=Date.now(),outage=false;const ordinary=upstream();
  const fetcher=vi.fn<typeof fetch>(async(url,init)=>{
   if(String(url).includes('/token'))return new Response(JSON.stringify({access_token:'private',refresh_token:'refresh-private',expires_in:300}));
   if(outage&&String(url).endsWith('/v1/me'))return new Response('{}',{status:503});
   return ordinary(url,init);
  });
  const t=makeTestApp({now:()=>now,config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.ops');await connect(t,cookie);now+=301000;outage=true;
  expect((await request(t.app).get('/api/v1/engine/session').set('Cookie',cookie)).status).toBe(503);
  outage=false;expect((await request(t.app).get('/api/v1/engine/session').set('Cookie',cookie)).body.data.connected).toBe(true);
 });
 it('disconnects when refresh is revoked or changes the verified subject',async()=>{
  for(const revoked of [true,false]){
   let now=Date.now(),renewing=false;const ordinary=upstream();
   const fetcher=vi.fn<typeof fetch>(async(url,init)=>{
    if(String(url).includes('/token')){if(renewing&&revoked)return new Response('{}',{status:400});return new Response(JSON.stringify({access_token:'private',refresh_token:'refresh-private',expires_in:300}));}
    if(renewing&&String(url).endsWith('/v1/me'))return new Response(JSON.stringify({subject:'another-user',tenant_id:'ten_demo',role:'merchant_admin',credential:'oidc'}));
    return ordinary(url,init);
   });
   const t=makeTestApp({now:()=>now,config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.ops');await connect(t,cookie);renewing=true;now+=301000;
   expect((await request(t.app).get('/api/v1/engine/session').set('Cookie',cookie)).body.data.connected).toBe(false);
   expect((await request(t.app).get('/api/v1/engine/proxy').query({path:'/v1/payment_intents'}).set('Cookie',cookie)).status).toBe(401);
  }
 });
 it('returns service-unavailable without manufacturing a payment when the backend is offline',async()=>{
  const fetcher=upstream(),t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.ops');await connect(t,cookie);fetcher.mockRejectedValue(new Error('offline'));
  const result=await request(t.app).get('/api/v1/engine/proxy').query({path:'/v1/payment_intents'}).set('Cookie',cookie);expect(result.status).toBe(503);expect(result.body.title).toBe('Sandbox backend unavailable');expect(result.body.data).toBeUndefined();
 });
 it('forwards dispute commands only through scoped allowlisted paths and requires CSRF origin',async()=>{
  const fetcher=upstream(),t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.ops');await connect(t,cookie);fetcher.mockClear();
  const path='/v1/disputes/dp_'+'a'.repeat(32)+'/actions';
  expect((await request(t.app).post('/api/v1/engine/proxy').query({path}).set('Cookie',cookie).send({version:1,action:'accept',simulated:true})).status).toBe(403);expect(fetcher).not.toHaveBeenCalled();
  await request(t.app).post('/api/v1/engine/proxy').query({path}).set('Cookie',cookie).set('Origin',ORIGIN).set('Idempotency-Key','sandbox-test-command').send({version:1,action:'accept',simulated:true});
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe('http://localhost:4100'+path);
  expect(fetcher.mock.calls.at(-1)?.[1]?.headers).toMatchObject({'X-Tenant-Id':'ten_demo',Authorization:'Bearer private-test-token','Idempotency-Key':'sandbox-test-command'});
 });
 it('requires merchant-area permission for KYC proxy routes and never forwards local tokens',async()=>{
  const fetcher=upstream(),t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),cookie=t.loginAs('merchant.owner');await connect(t,cookie);fetcher.mockClear();
  await request(t.app).get('/api/v1/engine/proxy').query({path:'/v1/merchant_applications'}).set('Cookie',cookie);
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe('http://localhost:4100/v1/merchant_applications');
  const denied=t.loginAs('merchant.ops');await connect(t,denied);fetcher.mockClear();
  expect((await request(t.app).get('/api/v1/engine/proxy').query({path:'/v1/merchant_applications'}).set('Cookie',denied)).status).toBe(403);expect(fetcher).not.toHaveBeenCalled();
 });

 it('requires separate technical permission before forwarding inspection debugging requests',async()=>{
  const ordinary=upstream(),fetcher=vi.fn<typeof fetch>(async(url,init)=>String(url).endsWith('/technical')?new Response(JSON.stringify({technical_permission:'payments.technical.read',trace_id:'safe-trace',livemode:false})):ordinary(url,init));
  const t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),path='/v1/payment_intents/pi_'+'a'.repeat(32)+'/technical';
  for(const username of ['ops.agent','merchant.owner','merchant.ops','merchant.viewer']){
   const cookie=t.loginAs(username);await connect(t,cookie);fetcher.mockClear();
   const res=await request(t.app).get('/api/v1/engine/proxy').query({path}).set('Cookie',cookie).set('X-Permissions','payments.technical.read');
   expect(res.status).toBe(403);expect(fetcher).not.toHaveBeenCalled();
  }
  const cookie=t.loginAs('merchant.dev');await connect(t,cookie);fetcher.mockClear();
  const allowed=await request(t.app).get('/api/v1/engine/proxy').query({path}).set('Cookie',cookie);expect(allowed.status).toBe(200);expect(allowed.body.data.technical_permission).toBe('payments.technical.read');
  expect((await request(t.app).get('/api/v1/engine/proxy').query({path:path+'?permission=payments.technical.read'}).set('Cookie',cookie)).status).toBe(404);
 });

 it('gates recovery review independently of business and technical read access',async()=>{
  const ordinary=upstream(),fetcher=vi.fn<typeof fetch>(async(url,init)=>String(url).endsWith('/recovery_resolution')?new Response(JSON.stringify({environment:'sandbox',resolved:false,decisions:[]})):ordinary(url,init));
  const t=makeTestApp({config:{workspaceMode:'sandbox-engine'},engineFetch:fetcher}),path='/v1/operations/op_'+'a'.repeat(32)+'/recovery_resolution';
  for(const username of ['merchant.owner','merchant.ops','merchant.viewer','merchant.finance','merchant.dev']){
   const cookie=t.loginAs(username);await connect(t,cookie);fetcher.mockClear();expect((await request(t.app).get('/api/v1/engine/proxy').query({path}).set('Cookie',cookie).set('X-Permissions','payments.recovery.review')).status).toBe(403);expect(fetcher).not.toHaveBeenCalled();
  }
  for(const username of ['ops.agent','fin.controller.a']){const cookie=t.loginAs(username);await connect(t,cookie);expect((await request(t.app).get('/api/v1/engine/proxy').query({path}).set('Cookie',cookie)).status).toBe(200);}
 });

});
