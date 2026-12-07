import request from 'supertest';
import {it,expect,vi} from 'vitest';
import {makeTestApp,ORIGIN} from './helpers.js';
import {consoleAssertion,loadConsoleBridgeKey} from '../src/services/consoleBridge.js';
import {mkdtemp,chmod,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';
const key='a'.repeat(64);
function fetcher(){return vi.fn<typeof fetch>(async(url,init)=>{
 const headers=init?.headers as Record<string,string>,auth=headers.Authorization??'';
 if(String(url).endsWith('/v1/me')){const jwt=auth.slice('ConsoleSession '.length),claims=JSON.parse(Buffer.from(jwt.split('.')[1]!,'base64url').toString());return new Response(JSON.stringify({tenant_id:headers['X-Tenant-Id'],subject:claims.sub,role:'merchant_admin',credential:'oidc'}));}
 if(String(url).endsWith('/v1/readiness'))return new Response(JSON.stringify({environment:'sandbox',simulated:true,live:{enabled:false},provider:{id:'SIM',environment:'sandbox',simulated:true}}));
 return new Response(JSON.stringify({items:[]}));
});}
it('connects from the console session without password requests and never returns the assertion',async()=>{
 const transport=fetcher(),t=makeTestApp({config:{workspaceMode:'sandbox-engine',engine:{url:'http://localhost:4100',issuer:'http://localhost:8181/realms/zoikopay-pilot',consoleBridgeKey:key}},engineFetch:transport}),cookie=t.loginAs('merchant.owner');
 const r=await request(t.app).get('/api/v1/engine/session').set('Cookie',cookie);expect(r.status).toBe(200);expect(r.body.data).toMatchObject({connected:true,tenant:'ten_northwind',subject:'console:00000000-0000-4000-8000-000000000010',authentication:'console-session'});
 expect(JSON.stringify(r.body)).not.toContain(key);expect(r.body.data.token).toBeUndefined();expect(transport.mock.calls.some(([url])=>String(url).includes('/token'))).toBe(false);
 const proxy=await request(t.app).get('/api/v1/engine/proxy').query({path:'/v1/payment_intents'}).set('Cookie',cookie).set('X-Tenant-Id','ten_foreign');expect(proxy.status).toBe(200);expect(transport.mock.calls.at(-1)?.[1]?.headers).toMatchObject({'X-Tenant-Id':'ten_northwind'});
 transport.mockClear();await request(t.app).post('/auth/logout').set('Cookie',cookie).set('Origin',ORIGIN).send({});expect((await request(t.app).get('/api/v1/engine/session').set('Cookie',cookie)).status).toBe(401);expect(transport).not.toHaveBeenCalled();
});
it('rejects anonymous access, tenant escape and secondary credentials in session-auth mode',async()=>{
 const transport=fetcher(),t=makeTestApp({config:{workspaceMode:'sandbox-engine',engine:{url:'http://localhost:4100',issuer:'http://localhost:8181/realms/zoikopay-pilot',consoleBridgeKey:key}},engineFetch:transport});
 expect((await request(t.app).get('/api/v1/engine/session')).status).toBe(401);expect(transport).not.toHaveBeenCalled();const cookie=t.loginAs('merchant.owner');
 expect((await request(t.app).post('/api/v1/engine/connect').set('Cookie',cookie).set('Origin',ORIGIN).send({tenant:'ten_alder'})).status).toBe(403);
 expect((await request(t.app).post('/api/v1/engine/connect').set('Cookie',cookie).set('Origin',ORIGIN).send({username:'admin',password:'ignored',tenant:'ten_northwind'})).status).toBe(400);
 expect(transport).not.toHaveBeenCalled();
});
it('keeps membership denials instead of creating access for an unmapped account',async()=>{
 const transport=vi.fn<typeof fetch>(async()=>new Response('{}',{status:403})),t=makeTestApp({config:{workspaceMode:'sandbox-engine',engine:{url:'http://localhost:4100',issuer:'http://localhost:8181/realms/zoikopay-pilot',consoleBridgeKey:key}},engineFetch:transport});
 expect((await request(t.app).get('/api/v1/engine/session').set('Cookie',t.loginAs('ops.agent'))).status).toBe(403);
});
it('creates a stable private key file and rejects unsafe permissions',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'zoiko-console-session-')),file=join(dir,'key');try{const first=await loadConsoleBridgeKey(file);expect(await loadConsoleBridgeKey(file)).toBe(first);expect((await stat(file)).mode&0o077).toBe(0);await chmod(file,0o644);await expect(loadConsoleBridgeKey(file)).rejects.toThrow();}finally{await rm(dir,{recursive:true,force:true});}
});
it('assertions contain no password, role or user-selected identity and expire in sixty seconds',()=>{
 const assertion=consoleAssertion(key,'00000000-0000-4000-8000-000000000010',1000000,'ten_northwind');const claims=JSON.parse(Buffer.from(assertion.split('.')[1]!,'base64url').toString());expect(claims).toMatchObject({sub:'console:00000000-0000-4000-8000-000000000010',tenant:'ten_northwind',iat:1000,exp:1060});expect(claims.role).toBeUndefined();expect(claims.password).toBeUndefined();
});
it('connects the legacy sandbox merchant only to ten_demo and denies tenant escape',async()=>{
 const transport=fetcher(),t=makeTestApp({config:{workspaceMode:'sandbox-engine',engine:{url:'http://localhost:4100',issuer:'http://localhost:8181/realms/zoikopay-pilot',consoleBridgeKey:key}},engineFetch:transport}),cookie=t.loginAs('sandbox.merchant');
 const r=await request(t.app).get('/api/v1/engine/session').set('Cookie',cookie);expect(r.status).toBe(200);expect(r.body.data).toMatchObject({tenant:'ten_demo',role:'merchant_admin',subject:'console:00000000-0000-4000-8000-000000000019'});
 transport.mockClear();expect((await request(t.app).post('/api/v1/engine/connect').set('Cookie',cookie).set('Origin',ORIGIN).send({tenant:'ten_northwind'})).status).toBe(403);expect(transport).not.toHaveBeenCalled();
});
