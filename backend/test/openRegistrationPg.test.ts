import express from 'express';
import request from 'supertest';
import { onboardingRoutes } from '../src/onboarding/routes.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { PgRepository } from '../src/onboarding/repository.js';
import { OnboardingService } from '../src/onboarding/service.js';
import { buildPrincipal } from '../src/authorization/principal.js';
import { profileSchema } from '../src/onboarding/policy.js';
import type { Principal } from '../src/authorization/principal.js';
const url=process.env.ONBOARDING_TEST_DATABASE_URL;
describe.skipIf(!url)('atomic registration resume (explicit disposable PostgreSQL)',()=>{
 if(url && !['localhost','127.0.0.1'].includes(new URL(url).hostname))throw Error('Use an approved local disposable database only');
 const repo=new PgRepository(url!,randomBytes(32).toString('hex'));
 const service=new OnboardingService(repo,async()=>({methods:[],confirmed:false,accountUrl:''}));
 const scope=(tenant:string):Principal=>({...buildPrincipal({sub:'fictional-owner',username:'fixture',displayName:'Fixture',loginAt:Date.now(),authTime:1,environment:'TEST'},undefined),personas:['MOWN'],permissions:new Set(['area.merchants']),scope:{kind:'merchant',tenantIds:[tenant],legalEntityIds:['fixture-entity'],merchantIds:['fictional-merchant'],environments:['TEST']}});
 const profile=()=>profileSchema.parse({country:'IN',entity:'SOLE_PROPRIETOR',legalName:'',publicName:'',pan:'',gstApplies:false,gstin:'',registration:'',address:{line1:'',line2:'',city:'',region:'',postal:''},operatingAddress:null,phone:'',website:'',category:'',description:'',people:[],support:{email:'',phone:'',website:'',address:null,showPhone:false},descriptor:'',shortDescriptor:'',bank:{holder:'',account:'',ifsc:''},capabilities:[],pep:null,complexOwnership:null,sourceOfFunds:'',beneficiaryClass:'',extras:{fraud:'BASELINE',tax:false,climate:false}});
 afterAll(()=>repo.close());
 it('serializes different create keys and preserves name, version and information-required drafts',async()=>{
  const tenant='resume-'+randomUUID(),p=scope(tenant);const create=()=>service.command(p,tenant,undefined,'create',{profile:profile()},randomUUID(),'test',{businessName:'Fictional sandbox'});
  const [a,b]=await Promise.all([create(),create()]);expect(a.id).toBe(b.id);expect(a.draftName).toBe('Fictional sandbox');expect(a.profile.legalName).toBe('');expect((await repo.list(tenant))).toHaveLength(1);
  await repo.command(tenant,p.sub,randomUUID(),'transition-1',a.id,'fixture',async current=>({app:{...current!,version:current!.version+1,state:'VERIFICATION_PENDING'},event:{name:'fixture.transition',detail:{}}}));
  await repo.command(tenant,p.sub,randomUUID(),'transition-2',a.id,'fixture',async current=>({app:{...current!,version:current!.version+1,state:'INFORMATION_REQUIRED'},event:{name:'fixture.transition',detail:{}}}));
  const resumed=await create();expect(resumed.id).toBe(a.id);expect(resumed.state).toBe('INFORMATION_REQUIRED');expect(resumed.version).toBe(3);
  expect((await repo.list(tenant))).toHaveLength(1);
  await expect(service.command({...p,sub:'different-owner'},tenant,undefined,'create',{profile:profile()},randomUUID(),'test',{businessName:'Other'})).rejects.toMatchObject({status:409});
 });
 it('the HTTP create endpoint resumes atomically and uses the server sandbox name',async()=>{
  const tenant='http-'+randomUUID(),p=scope(tenant),app=express();app.use(express.json());
  app.use((req,_res,next)=>{req.principal=p;req.requestId=randomUUID();next();});app.use(onboardingRoutes(service,undefined,()=> 'Server sandbox name'));
  const send=()=>request(app).post('/applications?tenant='+tenant).set('Idempotency-Key',randomUUID()).send({profile:profile(),businessName:'Untrusted client name'});
  const [a,b]=await Promise.all([send(),send()]);expect(a.status).toBe(201);expect(b.status).toBe(201);expect(a.body.data.id).toBe(b.body.data.id);expect(a.body.data.draftName).toBe('Server sandbox name');
  const registration=await request(app).get('/registration?tenant='+tenant);expect(registration.body.data.openApplication.id).toBe(a.body.data.id);expect(registration.body.data.businessName).toBe('Server sandbox name');
  const bypass=await request(app).post('/applications/'+randomUUID()+'/create?tenant='+tenant).set('Idempotency-Key',randomUUID()).send({profile:profile()});expect(bypass.status).toBe(400);
  expect((await repo.list(tenant))).toHaveLength(1);
 });
 it('resumes legacy duplicates without deleting or changing them and keeps tenant isolation',async()=>{
  const tenant='legacy-'+randomUUID(),p=scope(tenant);
  const a=await service.command(p,tenant,undefined,'create',{profile:profile()},randomUUID(),'fixture');
  const b=await service.command(p,tenant,undefined,'create',{profile:profile()},randomUUID(),'fixture');
  const before=await repo.list(tenant);expect(before).toHaveLength(2);
  const result=await service.command(p,tenant,undefined,'create',{profile:profile()},randomUUID(),'test',{businessName:'Legacy sandbox'});
  expect([a.id,b.id]).toContain(result.id);expect(await repo.list(tenant)).toEqual(before);
  expect((await service.openRegistration(p,tenant))?.id).toBe(result.id);
  const other='other-'+randomUUID();const created=await service.command(scope(other),other,undefined,'create',{profile:profile()},randomUUID(),'test',{businessName:'Other sandbox'});expect([a.id,b.id]).not.toContain(created.id);
 });
});
