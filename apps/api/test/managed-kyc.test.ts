import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {PostgreSqlContainer,type StartedPostgreSqlContainer} from '@testcontainers/postgresql';
import {createHmac} from 'node:crypto';
import {migrate} from '../dist/migrate.js';
import {KycService,ControlService,type CashfreeRuntimeConfig} from '@zoiko/control';
import {TenantDatabase,id,sql,unseal,type RequestContext} from '@zoiko/shared-kernel';
import {cashfreeFields,fixtureHash} from '../../../modules/control/src/application/kyc-external.js';
import {managedFixture} from '../../../modules/control/src/application/kyc-managed.js';
import {verificationSubject,type KycProfile} from '../../../modules/control/src/domain/kyc.js';
import {managedKinds,object,type Json} from '../../../modules/control/src/application/sumsub-sandbox.js';
let container:StartedPostgreSqlContainer,db:TenantDatabase,counter=200;
const key='a'.repeat(64),ctx=(sub:string,role:RequestContext['actor']['role']='merchant_admin',tenantId='ten_demo'):RequestContext=>({actor:{sub,role,tenantId,credential:'oidc'},traceId:id('trace')});
const maker=ctx('managed-maker'),reviewer=ctx('managed-reviewer','compliance_reviewer'),checker=ctx('managed-checker','compliance_approver');
beforeAll(async()=>{container=await new PostgreSqlContainer('postgres:16.6-alpine').withDatabase('zoikopay_pilot').withUsername('pilot_admin').withPassword('local-dev-only-admin').start();await migrate(container.getConnectionUri());const url=new URL(container.getConnectionUri());url.username='zp_control';url.password='local-dev-only-control';db=new TenantDatabase('control',url.href);},120000);
afterAll(async()=>{await db?.close();await container?.stop();});
function profile():KycProfile{
 const n=++counter,tag=id('test').slice(-8),pan=(c:string,i:number)=>'ABC'+c+'Z'+String(i).padStart(4,'0')+'A';
 return {legal_name:'Fictional Company '+tag,entity_type:'COMPANY',address:'Fictional address '+tag+', India',country:'IN',activity:'Fictional retail business',tax_pan:pan('C',n),gst_applicable:false,gstin:'',registration_id:'U72900KA2020PTC'+String(n).padStart(6,'0'),registration_type:'CIN',verification_channel:'HOSTED',contact:{email:'support@example.test',phone:'+91 9000000000',website:'https://example.test'},due_diligence:{capabilities:['CARD_PAYMENTS'],category:'RETAIL',annual_turnover_minor:'0',complex_ownership:false,politically_exposed:false,source_of_funds:'',business_model:''},persons:[['owner','OWNER',100],['director','DIRECTOR',0],['signer','SIGNATORY',0]].map(([s,role,share],i)=>({id:'person_'+s,name:'Fictional '+s+' '+tag,role:role as 'OWNER'|'DIRECTOR'|'SIGNATORY',ownership_percent:Number(share),identity_reference:'DOC_'+s+'_'+tag,tax_pan:pan('P',n*10+i+1000),address:'Fictional address '+s+' '+tag+', India'})),bank:{holder:'Fictional Company '+tag,account:'123456'+String(n),ifsc:'YESB0000001'},consent:true};
}
function harness(p:KycProfile){
 const config:CashfreeRuntimeConfig={credentials:{clientId:'offline-test',clientSecret:'offline-secret'},authorizedTenants:['ten_demo'],fixtureHashes:[...['PAN','BUSINESS','BANK'].map(k=>fixtureHash(k,cashfreeFields(k,p))),...p.persons.map(person=>fixtureHash('PAN',cashfreeFields('PAN',verificationSubject(p,'PAN',person.id))))],sumsub:{appToken:'sbx:offline-'+id('token'),secret:'s'.repeat(32),webhookSecret:'w'.repeat(32),authorizedTenants:['ten_demo'],fixtureHashes:['business',...p.persons.map(x=>x.id)].map(s=>managedFixture(p,s)),companyLevel:{name:'company-full-test',features:['BUSINESS','DOCUMENT_AUTHENTICITY','SANCTIONS','OWNERSHIP','ADDRESS','AUTHORITY','DIRECTOR','EDD','WEBSITE']},individualLevel:{name:'individual-full-test',features:['IDENTITY','LIVENESS','FACE_MATCH','DOCUMENT_AUTHENTICITY','SANCTIONS','ADDRESS','EDD']}}};
 const state={statusHook:undefined as undefined|((applicant:Json)=>Promise<void>),complete:false,networkOnCreate:false,rateLimitCreate:false,omitStep:false,unreportedOwner:false,calls:[] as {method:string;url:string;body:Json}[],applicants:new Map<string,Json>(),byExternal:new Map<string,string>(),created:0};
 const green={reviewResult:{reviewAnswer:'GREEN'}};
 const transport:typeof fetch=async(input,init)=>{
  const url=new URL(String(input)),method=init?.method??'GET',body=typeof init?.body==='string'?object(JSON.parse(init.body)):{};
  state.calls.push({method,url:url.href,body});
  if(url.hostname==='sandbox.cashfree.com'){
   if(url.pathname.endsWith('/pan'))return Response.json({reference_id:123,pan:body.pan,valid:true,pan_status:'VALID',registered_name:body.name,name_match_result:'DIRECT_MATCH',type:String(body.pan)[3]==='C'?'Business':'Individual'});
   if(url.pathname.endsWith('/cin'))return Response.json({reference_id:124,verification_id:body.verification_id,status:'VALID',cin_status:'ACTIVE',cin:body.cin,company_name:p.legal_name});
   if(url.pathname.endsWith('/bank-account/sync'))return Response.json({reference_id:125,name_at_bank:p.bank.holder,name_match_result:'DIRECT_MATCH',account_status:'VALID',account_status_code:'ACCOUNT_IS_VALID'});
   throw new Error('unexpected Cashfree route');
  }
  expect(url.hostname).toBe('api.sumsub.com');expect((init?.headers as Record<string,string>)['X-App-Token']).toBe(config.sumsub!.appToken);
  if(method==='POST'&&url.pathname==='/resources/applicants'){
   if(state.rateLimitCreate){state.rateLimitCreate=false;return new Response('',{status:429});}
   const aid=(++state.created).toString(16).padStart(24,'0'),external=String(body.externalUserId),level=url.searchParams.get('levelName')!;
   const applicant={id:aid,externalUserId:external,type:body.type,level};state.applicants.set(aid,applicant);state.byExternal.set(external,aid);
   if(state.networkOnCreate){state.networkOnCreate=false;throw new Error('offline interruption after accepted creation');}
   return Response.json(applicant);
  }
  if(method==='POST'&&url.pathname.endsWith('/websdkLink'))return Response.json({url:'https://in.sumsub.com/websdk/p/offline-fixture-'+body.userId});
  if(url.pathname.startsWith('/resources/applicants/-/byExternalUserId/')){const external=decodeURIComponent(url.pathname.split('/byExternalUserId/')[1]!),aid=state.byExternal.get(external);return Response.json(aid?{exists:true,applicant:state.applicants.get(aid)}:{exists:false});}
  const aid=url.pathname.match(/applicants\/([a-f0-9]{24})/)?.[1],a=aid?state.applicants.get(aid):undefined;
  if(!a)return new Response('',{status:404});
  const session=(await db.tenant('ten_demo',tx=>tx.execute(sql`SELECT subject_id FROM control.kyc_provider_sessions WHERE external_id=${String(a.externalUserId)}`))).rows[0];
  const person=p.persons.find(x=>x.id===session?.subject_id),name=person?.name??p.legal_name;
  const personInfo=(who:KycProfile['persons'][number])=>({firstName:who.name.split(' ')[0],lastName:who.name.split(' ').slice(1).join(' '),idDocs:[{number:who.identity_reference,country:'IND',validUntil:'2030-01-01'}],addresses:[{formattedAddress:who.address}]});
  const beneficiaries=p.persons.map(who=>({types:[who.role==='OWNER'?'ubo':who.role==='DIRECTOR'?'director':'authorizedSignatory'],shareSize:who.ownership_percent,applicant:{id:'f'.repeat(24),info:personInfo(who),review:{reviewStatus:'completed',...green}}}));
  if(state.unreportedOwner)beneficiaries.push({types:['ubo'],shareSize:25,applicant:{id:'e'.repeat(24),info:{firstName:'Unreported',lastName:'Owner',idDocs:[{number:'UNREPORTED',country:'IND',validUntil:'2030-01-01'}],addresses:[]},review:{reviewStatus:'completed',...green}}});
  if(url.pathname.endsWith('/one'))return Response.json({...a,info:person?personInfo(person):{companyInfo:{companyName:name,registrationNumber:p.registration_id,website:p.contact?.website,beneficiaries},addresses:[{formattedAddress:p.address}]}});
  if(url.pathname.endsWith('/status')){const response=Response.json({levelName:a.level,reviewStatus:state.complete?'completed':'pending',reviewId:'review-'+aid,reviewDate:new Date().toISOString(),...green});if(state.statusHook){const hook=state.statusHook;state.statusHook=undefined;await hook(a);}return response;}
  if(url.pathname.endsWith('/requiredIdDocsStatus'))return Response.json(state.omitStep?{}:{IDENTITY:{...green,imageReviewResults:{doc:{reviewAnswer:'GREEN'}}},SELFIE:green,COMPANY:{...green,imageReviewResults:{reg:{reviewAnswer:'GREEN'}}},PROOF_OF_RESIDENCE:green,QUESTIONNAIRE:green});
  if(url.pathname.endsWith('/amlCase'))return Response.json({id:'aml-'+aid,targetEntityId:aid,review:{reviewAnswer:'GREEN'},hits:[]});
  throw new Error('unexpected Sumsub route');
 };
 const service=new KycService(db,{dataKey:key,cashfree:config,cashfreeTransport:transport});
 return {service,config,state};
}
async function setup(){const p=profile(),h=harness(p),created=await h.service.create(maker,{profile:p},id('request')),aid=String(created.id);let a=await h.service.get(maker,aid);
 for(const r of a.requirements){await h.service.upload(maker,aid,{version:a.version,kind:r.kind,subject_id:r.subject_id,filename:r.kind+'.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:Buffer.from(JSON.stringify({synthetic:true,document_kind:r.kind,subject_id:r.subject_id,scenario:'PASS',fields:r.expected_fields})).toString('base64'),expires_on:'2030-01-01'},id('request'));a=await h.service.get(maker,aid);}
 await h.service.externalConsent(maker,aid,{version:a.version,action:'grant',policy_version:'EXTERNAL_SANDBOX_1',test_data_only:true},id('request'));
 await h.service.externalConsent(maker,aid,{version:a.version,action:'grant',provider:'SUMSUB_SANDBOX',policy_version:'EXTERNAL_SANDBOX_2',scopes:[...managedKinds],test_data_only:true},id('request'));
 await h.service.submit(maker,aid,{version:a.version},id('request'));await drain(h.service,aid);return {...h,p,aid};
}
async function drain(service:KycService,aid:string){for(let i=0;i<250;i++){if(!await service.process('ten_demo'))break;}return service.get(maker,aid);}
async function start(h:Awaited<ReturnType<typeof setup>>,subjects=['business',...h.p.persons.map(x=>x.id)]){for(const subject_id of subjects){const a=await h.service.get(maker,h.aid);await h.service.startProviderSession(maker,h.aid,{version:a.version,subject_id},id('request'));}return drain(h.service,h.aid);}
async function wake(h:Awaited<ReturnType<typeof setup>>){await db.tenant('ten_demo',async tx=>{await tx.execute(sql`UPDATE control.kyc_provider_sessions SET last_poll_at=now()-interval '31 seconds',report_cipher=NULL,lease_until=NULL WHERE application_id=${h.aid}`);await tx.execute(sql`UPDATE control.kyc_jobs SET available_at=now() WHERE application_id=${h.aid} AND status='WAITING'`);});return drain(h.service,h.aid);}
async function signed(h:Awaited<ReturnType<typeof setup>>,patch:Json={}){const a=await h.service.get(maker,h.aid),s=a.provider_sessions[0]!,row=(await db.tenant('ten_demo',tx=>tx.execute(sql`SELECT external_id FROM control.kyc_provider_sessions WHERE id=${String(s.id)}`))).rows[0]!;const raw=Buffer.from(JSON.stringify({applicantId:s.applicant_id,externalUserId:row.external_id,sandboxMode:true,type:'applicantReviewed',createdAtMs:String(Date.now()),correlationId:id('event'),...patch}));return {raw,sig:createHmac('sha256',h.config.sumsub!.webhookSecret).update(raw).digest('hex')};}
describe('persisted managed verification lifecycle (offline authorized-provider fixtures)',()=>{
 it('completes all required checks, captures, review and sandbox eligibility without real provider access',async()=>{
  const h=await setup();let a=await start(h);expect(a.status).toBe('VERIFICATION_PENDING');expect(a.jobs.some(j=>j.status==='WAITING')).toBe(true);expect(a.provider_sessions).toHaveLength(4);
  const session=a.provider_sessions[0]!;expect(await h.service.providerLaunch(maker,h.aid,String(session.id))).toMatchObject({provider:'SUMSUB_SANDBOX',live_enabled:false});
  await expect(h.service.providerLaunch(reviewer,h.aid,String(session.id))).rejects.toMatchObject({code:'provider_capture_forbidden'});
  h.state.complete=true;a=await wake(h);expect(a.status).toBe('UNDER_REVIEW');expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);
  await h.service.review(reviewer,h.aid,{version:a.version,action:'under_review',reason:'Inspect the independently sourced sandbox fixtures'},id('request'));a=await h.service.get(checker,h.aid);
  await h.service.review(checker,h.aid,{version:a.version,action:'approve',reason:'Independent checker approves sandbox evidence only'},id('request'));a=await h.service.get(maker,h.aid);expect(a.status).toBe('APPROVED');expect(a.live_enabled).toBe(false);
  await h.service.decideCapability(checker,h.aid,{version:a.version,capability:'CARD_PAYMENTS',status:'APPROVED',reason:'Explicit sandbox card acceptance after independent KYC'},id('request'));a=await h.service.get(maker,h.aid);
  const control=new ControlService(db,{dataKey:key,allowedOrigins:[]});expect(await control.canExecute(maker,{merchant_id:String(a.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).toMatchObject({decision:'ALLOW',reason:'sandbox_simulator_only'});
  const receipt=await signed(h);await h.service.providerCallback(receipt.raw,receipt.sig,'HMAC_SHA256_HEX');expect((await h.service.get(maker,h.aid)).status).toBe('VERIFICATION_PENDING');
  expect(await control.canExecute(maker,{merchant_id:String(a.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).toMatchObject({decision:'DENY'});
 });
 it.each(['cashfree_receipt','hosted_receipt','hosted_digest','digest','assurance'] as const)('refuses external status-only approval when %s provenance is missing',async scenario=>{
  const h=await setup();await start(h);h.state.complete=true;let a=await wake(h);expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);
  await h.service.review(reviewer,h.aid,{version:a.version,action:'under_review',reason:'Independent verification evidence review'},id('request'));a=await h.service.get(checker,h.aid);
  await db.tenant('ten_demo',async tx=>{
   if(scenario==='cashfree_receipt')await tx.execute(sql`UPDATE control.kyc_external_attempts SET evidence=evidence||'{"reference":"wrong-receipt"}'::jsonb WHERE application_id=${h.aid}`);
   else if(scenario==='hosted_receipt')await tx.execute(sql`UPDATE control.kyc_provider_sessions SET report_cipher=NULL WHERE application_id=${h.aid}`);
   else if(scenario==='hosted_digest')await tx.execute(sql`UPDATE control.kyc_jobs SET result=result||jsonb_build_object('response_digest',repeat('a',64)) WHERE application_id=${h.aid} AND result->>'provider'='SUMSUB_SANDBOX'`);
   else await tx.execute(scenario==='digest'?sql`UPDATE control.kyc_jobs SET result=result||'{"responseDigest":"not-a-digest"}'::jsonb WHERE application_id=${h.aid} AND kind='PAN'`:sql`UPDATE control.kyc_jobs SET result=result||'{"simulated":false}'::jsonb WHERE application_id=${h.aid} AND kind='PAN'`);
  });
  const code=scenario==='cashfree_receipt'?'provider_dispatch_receipt_missing_or_invalid':['hosted_receipt','hosted_digest'].includes(scenario)?'provider_capture_receipt_missing_or_invalid':scenario==='digest'?'provider_evidence_digest_missing':'provider_evidence_provenance_invalid';
  await expect(h.service.review(checker,h.aid,{version:a.version,action:'approve',reason:'A PASSED flag must not override missing provider provenance'},id('request'))).rejects.toMatchObject({code});
 });
 it('rechecks provider receipts at payment execution after a sandbox approval',async()=>{
  const h=await setup();await start(h);h.state.complete=true;let a=await wake(h);
  await h.service.review(reviewer,h.aid,{version:a.version,action:'under_review',reason:'Independent fixture review'},id('request'));a=await h.service.get(checker,h.aid);await h.service.review(checker,h.aid,{version:a.version,action:'approve',reason:'Sandbox only approval with original provider receipts'},id('request'));
  await db.tenant('ten_demo',tx=>tx.execute(sql`UPDATE control.kyc_external_attempts SET evidence=evidence||'{"reference":"wrong-receipt"}'::jsonb WHERE application_id=${h.aid}`));
  const control=new ControlService(db,{dataKey:key,allowedOrigins:[]});expect(await control.canExecute(maker,{merchant_id:String(a.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).toMatchObject({decision:'DENY',reason:'provider_dispatch_receipt_missing_or_invalid'});
 });
 it.each(['cashfree_revoked','sumsub_revoked','evidence_expired'] as const)('blocks final approval immediately when %s without waiting for the expiry worker',async scenario=>{
  const h=await setup();await start(h);h.state.complete=true;let a=await wake(h);expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);
  await h.service.review(reviewer,h.aid,{version:a.version,action:'under_review',reason:'Independent sandbox review recommendation'},id('request'));a=await h.service.get(checker,h.aid);
  await db.tenant('ten_demo',tx=>scenario==='evidence_expired'?tx.execute(sql`UPDATE control.kyc_jobs SET result=result||jsonb_build_object('verified_until',now()-interval '1 minute') WHERE application_id=${h.aid} AND kind='PAN'`):tx.execute(sql`UPDATE control.kyc_external_consents SET revoked_at=now() WHERE application_id=${h.aid} AND provider=${scenario==='cashfree_revoked'?'CASHFREE_SANDBOX':'SUMSUB_SANDBOX'}`));
  await expect(h.service.review(checker,h.aid,{version:a.version,action:'approve',reason:'Must be blocked even before background expiry'},id('request'))).rejects.toMatchObject({code:'provider_evidence_expired_or_withdrawn'});
 });
 it('stores links/reports encrypted, deduplicates concurrent starts and never leaks them to reviewers',async()=>{
  const h=await setup(),a=await h.service.get(maker,h.aid),body={version:a.version,subject_id:'business'},token=id('request');
  const responses=await Promise.all([h.service.startProviderSession(maker,h.aid,body,token),h.service.startProviderSession(maker,h.aid,body,token)]);expect(responses[0]).toEqual(responses[1]);await drain(h.service,h.aid);
  const view=await h.service.get(reviewer,h.aid);expect(view.provider_sessions).toHaveLength(1);expect(JSON.stringify(view.provider_sessions)).not.toContain('https://in.sumsub.com');
  const rows=await db.tenant('ten_demo',tx=>tx.execute(sql`SELECT link_cipher FROM control.kyc_provider_sessions WHERE application_id=${h.aid}`));expect(String(rows.rows[0]?.link_cipher)).not.toContain('https://');expect(unseal(String(rows.rows[0]?.link_cipher),key)).toContain('https://in.sumsub.com/');
  await expect(h.service.get(ctx('other','merchant_admin','ten_negative'),h.aid)).rejects.toThrow();
 });
 it('recovers an accepted-but-disconnected create using GET lookup, never a second applicant POST',async()=>{
  const h=await setup();h.state.networkOnCreate=true;await start(h,['business']);expect(h.state.created).toBe(1);await wake(h);expect(h.state.created).toBe(1);const a=await h.service.get(maker,h.aid);expect(a.provider_sessions[0]?.applicant_id).toBeTruthy();expect(h.state.calls.some(c=>c.method==='GET'&&c.url.includes('/byExternalUserId/'))).toBe(true);
 });
 it('retries a known create-rate rejection without treating a timeout as rejection',async()=>{
  const h=await setup();h.state.rateLimitCreate=true;await start(h,['business']);expect(h.state.created).toBe(0);await wake(h);expect(h.state.created).toBe(1);
 });
 it('does not approve an overall GREEN with missing check-specific evidence',async()=>{
  const h=await setup();await start(h);h.state.complete=true;h.state.omitStep=true;const a=await wake(h);expect(a.status).toBe('UNDER_REVIEW');expect(a.jobs.some(j=>j.status==='INCONCLUSIVE')).toBe(true);await expect(h.service.review(checker,h.aid,{version:a.version,action:'approve',reason:'Overall green cannot override missing steps'},id('request'))).rejects.toMatchObject({code:'verification_incomplete'});
 });
 it('detects an unreported beneficial owner instead of passing a matching declared owner only',async()=>{
  const h=await setup();await start(h);h.state.complete=true;h.state.unreportedOwner=true;const a=await wake(h);expect(a.jobs.find(j=>j.kind==='OWNERSHIP')?.result).toMatchObject({outcome:'INCONCLUSIVE',code:'unreported_beneficial_owner'});expect(a.risk.flags.some(f=>f.code==='EXTERNAL_OWNERSHIP_DISCREPANCY')).toBe(true);
 });
 it('checks signature, replay, sandbox mode and revocation without trusting webhook result fields',async()=>{
  const h=await setup();await start(h,['business']);const receipt=await signed(h,{reviewResult:{reviewAnswer:'GREEN'}});
  await expect(h.service.providerCallback(receipt.raw,'bad','HMAC_SHA256_HEX')).rejects.toMatchObject({code:'invalid_signature'});
  const before=await h.service.get(maker,h.aid);await h.service.providerCallback(receipt.raw,receipt.sig,'HMAC_SHA256_HEX');await h.service.providerCallback(receipt.raw,receipt.sig,'HMAC_SHA256_HEX');
  expect((await h.service.get(maker,h.aid)).jobs.filter(j=>j.result?.provider==='SUMSUB_SANDBOX').every(j=>j.status!=='PASSED')).toBe(true);
  const count=(await db.tenant('ten_demo',tx=>tx.execute(sql`SELECT count(*)::int AS count FROM control.kyc_provider_inbox WHERE session_id=${String(before.provider_sessions[0]?.id)}`))).rows[0];expect(count?.count).toBe(1);
  const stale=await signed(h,{createdAtMs:String(Date.now()-60000)});await h.service.providerCallback(stale.raw,stale.sig,'HMAC_SHA256_HEX');expect((await h.service.get(maker,h.aid)).history.some(x=>x.action==='provider.webhook_stale')).toBe(true);
  const live=await signed(h,{sandboxMode:false});await expect(h.service.providerCallback(live.raw,live.sig,'HMAC_SHA256_HEX')).rejects.toMatchObject({code:'invalid_callback'});
  const a=await h.service.get(maker,h.aid);await h.service.externalConsent(maker,h.aid,{version:a.version,action:'revoke'},id('request'));
  await expect(h.service.providerLaunch(maker,h.aid,String(before.provider_sessions[0]?.id))).rejects.toMatchObject({code:'provider_session_expired'});
  const after=await wake(h);expect(after.jobs.some(j=>j.result?.code==='external_consent_required'||j.result?.code==='superseded_submission')).toBe(true);
 });
});

it('fences an older provider poll after a signed callback and recovers only from a fresh authenticated read',async()=>{
 const h=await setup();await start(h);h.state.complete=true;let invalidated='';
 h.state.statusHook=async applicant=>{
  await new Promise(resolve=>setTimeout(resolve,15));
  const event=await signed(h,{applicantId:applicant.id,externalUserId:applicant.externalUserId,createdAtMs:String(Date.now())});
  await h.service.providerCallback(event.raw,event.sig,'HMAC_SHA256_HEX');
  const row=(await db.tenant('ten_demo',tx=>tx.execute(sql`SELECT id,generation FROM control.kyc_provider_sessions WHERE applicant_id=${String(applicant.id)} AND application_id=${h.aid}`))).rows[0];
  invalidated=String(row?.id);expect(row?.generation).toBe(1);
  await h.service.providerCallback(event.raw,event.sig,'HMAC_SHA256_HEX');
  const duplicate=(await db.tenant('ten_demo',tx=>tx.execute(sql`SELECT generation FROM control.kyc_provider_sessions WHERE id=${invalidated}`))).rows[0];expect(duplicate?.generation).toBe(1);
 };
 let a=await wake(h);expect(invalidated).not.toBe('');
 expect(a.jobs.some(j=>j.status==='PASSED'&&j.result?.session_id===invalidated&&j.result?.session_generation===0)).toBe(false);
 expect(a.history.some(x=>x.action==='provider.response_discarded')).toBe(true);
 expect(['VERIFICATION_PENDING','UNDER_REVIEW']).toContain(a.status);
 if(a.status==='VERIFICATION_PENDING'){await db.tenant('ten_demo',async tx=>{await tx.execute(sql`UPDATE control.kyc_provider_sessions SET last_poll_at=now()-interval '31 seconds',report_cipher=NULL WHERE id=${invalidated}`);await tx.execute(sql`UPDATE control.kyc_jobs SET available_at=now() WHERE application_id=${h.aid} AND status='WAITING'`);});a=await drain(h.service,h.aid);}expect(a.status).toBe('UNDER_REVIEW');
 expect(a.jobs.filter(j=>j.result?.session_id===invalidated).every(j=>j.result?.session_generation===1)).toBe(true);
 expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);
 await h.service.review(reviewer,h.aid,{version:a.version,action:'under_review',reason:'Independent fresh-generation fixture review'},id('request'));
 a=await h.service.get(checker,h.aid);await h.service.review(checker,h.aid,{version:a.version,action:'approve',reason:'Independent current-generation sandbox fixture approval'},id('request'));
 expect((await h.service.get(maker,h.aid)).status).toBe('APPROVED');
});
