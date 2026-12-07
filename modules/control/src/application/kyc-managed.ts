import {TenantDatabase,sql,id,hash,canonical,seal,unseal,Problem,type Database,type RequestContext} from '@zoiko/shared-kernel';
import type {KycProfile} from '../domain/kyc.js';
import {SumsubSandboxAdapter,ProviderHttpError,managedKinds,mapManagedEvidence,object,verifySumsubSignature,safeHostedLink,providerTime,type SumsubConfig,type ManagedKind,type Json} from './sumsub-sandbox.js';
import type {ExternalJob} from './kyc-external.js';
interface Session {generation:number;id:string;tenant_id:string;application_id:string;submission_version:number;subject_id:string;applicant_type:'individual'|'company';external_id:string;level_name:string;consent_id:string;state:string;applicant_id:string|null;link_cipher:string|null;link_expires_at:string|null;link_started_at:string|null;expires_at:string;last_poll_at:string|null;polls:number;create_attempts:number;link_attempts:number;lease_token:string|null;lease_until:string|null;evidence:Json;report_cipher:string|null}
const namedOwner=(p:KycProfile)=>p.persons.find(x=>x.name.trim().toUpperCase()===p.legal_name.trim().toUpperCase());
export function managedFixture(p:KycProfile,subject:string){const person=p.persons.find(x=>x.id===subject)??(subject==='business'&&p.entity_type==='INDIVIDUAL'?namedOwner(p):undefined);return hash(canonical({name:person?.name??p.legal_name,reference:person?.identity_reference??p.registration_id,country:p.country,type:subject==='business'&&p.entity_type!=='INDIVIDUAL'?'company':'individual'}));}
const related=['OWNERSHIP','DIRECTOR','AUTHORITY'];
export class ManagedKycPipeline {
 constructor(private readonly db:TenantDatabase,private readonly config:SumsubConfig|undefined,private readonly dataKey:string,private readonly transport?:typeof fetch){}
 availability(tenant:string){return managedKinds.map(kind=>({kind,adapter:'SUMSUB_SANDBOX',mode:'sandbox',configured:Boolean(this.config?.authorizedTenants.includes(tenant)),authorized_provider_connected:false,status:this.config?'SANDBOX_LEVEL_AND_CONSENT_REQUIRED':'SUMSUB_SANDBOX_ACCESS_REQUIRED',normal_identifier_outcome:'INCONCLUSIVE',confidence:null}));}
 private requireConfig(tenant:string){if(/^0+$/.test(this.dataKey))throw new Problem(503,'private_kyc_storage_required','Private encryption storage is required before provider capture');if(!this.config)throw new Problem(503,'sumsub_sandbox_access_required','Authorized Sumsub sandbox credentials and entitled verification levels are required');if(!this.config.authorizedTenants.includes(tenant))throw new Problem(403,'provider_tenant_not_authorized','This tenant is not authorized for this provider');return this.config;}
 private async audit(db:Database,s:Session,action:string,detail:Json={},actor='kyc-worker'){
  await db.execute(sql`INSERT INTO control.kyc_history(id,tenant_id,application_id,actor,action,application_version,detail) SELECT ${id('kh')},tenant_id,id,${actor},${action},version,${JSON.stringify({session_id:s.id,submission_version:s.submission_version,correlation_id:s.id,provider:'SUMSUB_SANDBOX',...detail})}::jsonb FROM control.kyc_applications WHERE id=${s.application_id}`);
 }
 async start(db:Database,ctx:RequestContext,a:{id:string;submitted_version:number|null;status:string},p:KycProfile,subject:string){
  const config=this.requireConfig(ctx.actor.tenantId);
  if(!a.submitted_version||!['UNDER_REVIEW','VERIFICATION_PENDING'].includes(a.status))throw new Problem(409,'submit_before_provider_capture','Submit the application before starting provider verification');
  if(subject!=='business'&&!p.persons.some(x=>x.id===subject))throw new Problem(400,'invalid_verification_subject','Select an associated person or business');
  if(!config.fixtureHashes.includes(managedFixture(p,subject)))throw new Problem(403,'authorized_provider_fixture_required','Only provider-approved fictional test fixtures are enabled');
  const consent=(await db.execute(sql`SELECT id,scopes FROM control.kyc_external_consents WHERE application_id=${a.id} AND submission_version=${a.submitted_version} AND provider='SUMSUB_SANDBOX' AND policy_version='EXTERNAL_SANDBOX_2' AND revoked_at IS NULL AND expires_at>now() ORDER BY granted_at DESC LIMIT 1 FOR UPDATE`)).rows[0];
  if(!consent)throw new Problem(409,'external_consent_required','Grant explicit Sumsub sandbox capture consent for this submission');
  const applicantType=subject==='business'&&p.entity_type!=='INDIVIDUAL'?'company':'individual';
  if(subject==='business'&&p.entity_type==='INDIVIDUAL'&&!namedOwner(p))throw new Problem(400,'individual_owner_identity_required','Add the individual merchant as an associated person with matching legal name');
  const level=applicantType==='company'?config.companyLevel:config.individualLevel;
  if(level.features.some(kind=>!Array.isArray(consent.scopes)||!consent.scopes.includes(kind)))throw new Problem(409,'consent_scope_incomplete','Consent must cover every product in the configured hosted verification level');
  if(!level.features.length)throw new Problem(503,'provider_level_not_enabled','The required verification products must be enabled in the sandbox level');
  const sid=id('ks'),external='zk_'+hash(canonical([ctx.actor.tenantId,a.id,a.submitted_version,subject])).slice(0,48);
  await db.execute(sql`INSERT INTO control.kyc_provider_sessions(id,tenant_id,application_id,submission_version,subject_id,provider,applicant_type,external_id,level_name,consent_id,state) VALUES(${sid},${ctx.actor.tenantId},${a.id},${a.submitted_version},${subject},'SUMSUB_SANDBOX',${applicantType},${external},${level.name},${String(consent.id)},'REQUESTED') ON CONFLICT(tenant_id,application_id,submission_version,subject_id,provider) DO NOTHING`);
  const session=(await db.execute(sql`SELECT * FROM control.kyc_provider_sessions WHERE application_id=${a.id} AND submission_version=${a.submitted_version} AND subject_id=${subject}`)).rows[0] as unknown as Session;
  if((session.link_expires_at&&Date.parse(session.link_expires_at)<=Date.now()||!session.link_cipher&&session.link_started_at&&Date.parse(session.link_started_at)<Date.now()-1800000)&&session.link_attempts<3)await db.execute(sql`UPDATE control.kyc_provider_sessions SET link_cipher=NULL,link_expires_at=NULL,link_started_at=NULL,last_poll_at=NULL,report_cipher=NULL WHERE id=${session.id}`);
  await this.audit(db,session,'provider.capture_requested',{subject_id:subject},ctx.actor.sub);return session.id;
 }
 async view(db:Database,aid:string){return (await db.execute(sql`SELECT id,submission_version,subject_id,provider,state,applicant_id,level_name,polls,created_at,expires_at,link_expires_at,evidence FROM control.kyc_provider_sessions WHERE application_id=${aid} ORDER BY created_at DESC LIMIT 100`)).rows;}
 async launch(ctx:RequestContext,aid:string,sid:string){
  if(ctx.actor.credential!=='oidc'||ctx.actor.role!=='merchant_admin')throw new Problem(403,'provider_capture_forbidden','Only the authorized merchant administrator can open provider capture');
  return this.db.tenant(ctx.actor.tenantId,async db=>{
   const s=(await db.execute(sql`SELECT * FROM control.kyc_provider_sessions WHERE id=${sid} AND application_id=${aid} FOR UPDATE`)).rows[0] as unknown as Session|undefined;
   if(!s)throw new Problem(404,'resource_not_found','Provider session not found');
   const a=(await db.execute(sql`SELECT status,submitted_version FROM control.kyc_applications WHERE id=${aid}`)).rows[0];
   const c=(await db.execute(sql`SELECT id FROM control.kyc_external_consents WHERE id=${s.consent_id} AND revoked_at IS NULL AND expires_at>now()`)).rows[0];
   if(!c||a?.submitted_version!==s.submission_version||!['VERIFICATION_PENDING','UNDER_REVIEW'].includes(String(a.status))||Date.parse(s.expires_at)<=Date.now())throw new Problem(409,'provider_session_expired','Session or consent is expired, revoked or superseded');
   if(!s.link_cipher||!s.link_expires_at||Date.parse(s.link_expires_at)<=Date.now())throw new Problem(409,'provider_capture_not_ready','The worker has not yet prepared a valid capture link');
   await this.audit(db,s,'provider.capture_link_viewed',{},ctx.actor.sub);
   return {url:safeHostedLink(unseal(s.link_cipher,this.dataKey)),expires_at:s.link_expires_at,provider:'SUMSUB_SANDBOX',live_enabled:false};
  });
 }
 async verify(job:ExternalJob,p:KycProfile):Promise<Json>{
  const base={provider:'SUMSUB_SANDBOX',environment:'sandbox',simulated:false,source:'UNAVAILABLE',outcome:'INCONCLUSIVE',checked_at:new Date().toISOString(),live_eligible:false};
  if(!this.config)return {...base,code:'sumsub_sandbox_access_required'};
  if(!this.config.authorizedTenants.includes(job.tenant_id))return {...base,code:'provider_tenant_not_authorized'};
  const subject=related.includes(job.kind)?'business':job.subject_id;
  const config=this.config,level=subject==='business'&&p.entity_type!=='INDIVIDUAL'?config.companyLevel:config.individualLevel;
  if(!level.features.includes(job.kind as ManagedKind))return {...base,code:'provider_product_not_enabled'};
  const pending=(code:string)=>({...base,pending:true,code,retry_after:30});
  const claim=await this.db.tenant(job.tenant_id,async db=>{
   const a=(await db.execute(sql`SELECT status,submitted_version FROM control.kyc_applications WHERE id=${job.application_id} FOR UPDATE`)).rows[0];
   const j=(await db.execute(sql`SELECT status,lease_token,application_id,submission_version,request_id FROM control.kyc_jobs WHERE id=${job.id} FOR UPDATE`)).rows[0];
   if(a?.status!=='VERIFICATION_PENDING'||a.submitted_version!==job.submission_version||j?.status!=='RUNNING'||j.lease_token!==job.lease_token||j.application_id!==job.application_id||j.submission_version!==job.submission_version||j.request_id!==job.request_id)return {code:'superseded_submission'};
   const s=(await db.execute(sql`SELECT * FROM control.kyc_provider_sessions WHERE application_id=${job.application_id} AND submission_version=${job.submission_version} AND subject_id=${subject} FOR UPDATE`)).rows[0] as unknown as Session|undefined;
   if(!s)return {code:'provider_capture_session_required'};
   const c=(await db.execute(sql`SELECT id,scopes FROM control.kyc_external_consents WHERE id=${s.consent_id} AND revoked_at IS NULL AND expires_at>now() FOR UPDATE`)).rows[0];
   if(!c||!Array.isArray(c.scopes)||!c.scopes.includes(job.kind))return {code:'external_consent_required'};
   if(s.level_name!==level.name)return {code:'provider_level_changed_resubmission_required'};
   if(Date.parse(s.expires_at)<=Date.now()||s.polls>=2880){await db.execute(sql`UPDATE control.kyc_provider_sessions SET state='EXPIRED' WHERE id=${s.id}`);return {code:'provider_session_expired'};}
   if(s.state==='REQUESTED'&&s.create_attempts>=3)return {code:'provider_create_retry_budget_exhausted'};
   if(s.lease_until&&Date.parse(s.lease_until)>Date.now())return {waiting:true};
   if(s.last_poll_at&&Date.parse(s.last_poll_at)>Date.now()-25000){if(s.report_cipher)return {cached:s};return {waiting:true};}
   const token=id('lease');await db.execute(sql`UPDATE control.kyc_provider_sessions SET lease_token=${token},lease_until=now()+interval '120 seconds',state=CASE WHEN state='REQUESTED' THEN 'CREATING' ELSE state END,polls=polls+1,create_attempts=create_attempts+CASE WHEN state='REQUESTED' THEN 1 ELSE 0 END,last_poll_at=now() WHERE id=${s.id}`);
   await this.audit(db,s,'provider.request_started',{operation:s.applicant_id?'POLL':s.state==='REQUESTED'?'CREATE':'RECOVER'});
   return {session:s,token};
  });
  if(claim.code)return {...base,code:claim.code};if(claim.cached)return this.mapReport(job,p,claim.cached,JSON.parse(unseal(claim.cached.report_cipher!,this.dataKey)));if(claim.waiting)return pending('provider_session_busy_or_poll_deferred');
  const s=claim.session!,token=claim.token!,adapter=new SumsubSandboxAdapter(config,this.transport);
  let state=s.state,result:Json;
  try{
   let data:Json;
   if(!s.applicant_id){
    const fixedInfo:Json=s.applicant_type==='company'?{companyInfo:{companyName:p.legal_name,registrationNumber:p.registration_id,country:'IND'}}:{country:'IND'};
    if(!config.fixtureHashes.includes(managedFixture(p,subject)))throw new ProviderHttpError('authorized_provider_fixture_required');
    data=s.state==='REQUESTED'?await adapter.create(s.external_id,level,s.applicant_type,fixedInfo):await adapter.lookup(s.external_id);
    if(typeof data.id!=='string'||! /^[a-f0-9]{24}$/.test(data.id)||data.externalUserId!==s.external_id||data.type!==s.applicant_type)throw new ProviderHttpError('provider_applicant_binding_invalid');
    s.applicant_id=data.id;
    await this.db.tenant(job.tenant_id,async db=>{await db.execute(sql`UPDATE control.kyc_provider_sessions SET applicant_id=${s.applicant_id},state='CAPTURE' WHERE id=${s.id} AND lease_token=${token} AND generation=${s.generation}`);await this.audit(db,s,'provider.applicant_bound',{applicant_id:s.applicant_id});});
   }else{data=await adapter.data(s.applicant_id);if(data.id!==s.applicant_id||data.externalUserId!==s.external_id)throw new ProviderHttpError('provider_applicant_binding_invalid');}
   if(!s.link_cipher&&!s.link_started_at&&s.link_attempts<3){
    await this.db.tenant(job.tenant_id,async db=>{await db.execute(sql`UPDATE control.kyc_provider_sessions SET link_started_at=now(),link_attempts=link_attempts+1 WHERE id=${s.id} AND lease_token=${token} AND generation=${s.generation}`);await this.audit(db,s,'provider.capture_link_requested');});
    const link=await adapter.link(s.external_id,level),url=safeHostedLink(link.url);
    await this.db.tenant(job.tenant_id,db=>db.execute(sql`UPDATE control.kyc_provider_sessions SET link_cipher=${seal(url,this.dataKey)},link_expires_at=now()+interval '30 minutes' WHERE id=${s.id} AND lease_token=${token} AND generation=${s.generation}`));
   }
   const status=await adapter.status(s.applicant_id);
   if(status.levelName!==level.name)throw new ProviderHttpError('provider_level_mismatch');
   if(status.reviewStatus!=='completed'){state='PENDING';result=pending('provider_awaiting_capture_or_review');}
   else{
    const steps=await adapter.steps(s.applicant_id);
    let aml:Json={};if(level.features.includes('SANCTIONS'))try{aml=await adapter.aml(s.applicant_id);}catch(error){aml={_error:error instanceof ProviderHttpError?error.code:'provider_screening_unavailable'};}
    const beneficiaries=object(object(data.info).companyInfo).beneficiaries;
    if(Array.isArray(beneficiaries))for(let offset=0;offset<Math.min(30,beneficiaries.length);offset+=5){await Promise.all(beneficiaries.slice(offset,offset+5).map(async item=>{const b=object(item);if(typeof b.applicantId==='string'&&!object(b.applicant).id)try{b.applicant=await adapter.data(b.applicantId);}catch{b.applicant={};}}));}
    const report={data,status,steps,aml};
    await this.db.tenant(job.tenant_id,db=>db.execute(sql`UPDATE control.kyc_provider_sessions SET report_cipher=${seal(JSON.stringify(report),this.dataKey)} WHERE id=${s.id} AND lease_token=${token} AND generation=${s.generation}`));
    result=this.mapReport(job,p,s,report);state=result.pending===true?'CAPTURE':'COMPLETE';
   }
  }catch(error){const code=error instanceof ProviderHttpError?error.code:'provider_processing_unavailable';state=s.applicant_id?'PENDING':['provider_rate_limited','provider_local_rate_limited'].includes(code)?'REQUESTED':'UNKNOWN';
   if(['provider_rate_limited','provider_local_rate_limited'].includes(code))await this.db.tenant(job.tenant_id,db=>db.execute(sql`UPDATE control.kyc_provider_sessions SET link_started_at=NULL WHERE id=${s.id} AND lease_token=${token} AND generation=${s.generation} AND link_cipher IS NULL AND link_attempts<3`));result=error instanceof ProviderHttpError&&['provider_access_denied','provider_not_visible','provider_applicant_binding_invalid','provider_level_mismatch','authorized_provider_fixture_required','provider_create_retry_budget_exhausted'].includes(error.code)?{...base,code}:pending(code);}
  const committed=await this.db.tenant(job.tenant_id,async db=>{const changed=await db.execute(sql`UPDATE control.kyc_provider_sessions SET state=${state},evidence=${JSON.stringify({code:result.code,reviewed_at:result.reviewed_at,reference:result.reference,response_digest:result.response_digest,risk_flags:result.risk_flags})}::jsonb,lease_token=NULL,lease_until=NULL WHERE id=${s.id} AND lease_token=${token} AND generation=${s.generation} RETURNING id`);if(!changed.rows.length){await this.audit(db,s,'provider.response_discarded',{generation:s.generation,code:'provider_session_generation_changed'});return false;}await this.audit(db,s,'provider.request_completed',{generation:s.generation,state,code:result.code,source:result.source});return true;});
  return committed?result:pending('provider_session_generation_changed');
 }
 private mapReport(job:ExternalJob,p:KycProfile,s:Session,report:{data:Json;status:Json;steps:Json;aml:Json}):Json{
  const {data,status,steps,aml}=report,level=s.applicant_type==='company'?this.config!.companyLevel:this.config!.individualLevel;
  const person=p.persons.find(x=>x.id===job.subject_id)??(job.subject_id==='business'&&p.entity_type==='INDIVIDUAL'?namedOwner(p):undefined),subjects=job.kind==='AUTHORITY'&&job.subject_id==='business'?p.persons.filter(x=>x.role==='SIGNATORY'):[person];
  const outcomes=subjects.map(person=>mapManagedEvidence(job.kind as ManagedKind,{name:person?.name??p.legal_name,identityReference:person?.identity_reference,address:person?.address??p.address,registration:p.registration_id,ownership:person?.ownership_percent,role:person?.role,website:p.contact?.website,declaredPeople:p.persons.map(x=>({name:x.name,identityReference:x.identity_reference,ownership:x.ownership_percent}))},data,status,steps,aml,level));
  const mapped=outcomes.find(x=>x.outcome!=='PASSED')??outcomes[0]??{outcome:'INCONCLUSIVE',code:'associated_party_missing',risk_flags:[]};
  return {...mapped,provider:'SUMSUB_SANDBOX',environment:'sandbox',checked_at:new Date().toISOString(),simulated:true,source:'PROVIDER_SANDBOX',assurance:'SANDBOX_TEST_ONLY',live_eligible:false,session_id:s.id,session_generation:s.generation,reference:status.reviewId,reviewed_at:status.reviewDate,verified_until:new Date(Number.isFinite(providerTime(status.reviewDate))?Math.min(Date.now()+7*86400000,providerTime(status.reviewDate)+7*86400000):Date.now()).toISOString(),response_digest:hash(canonical([data._response_digest,status._response_digest,steps._response_digest,aml._response_digest]))};
 }
 async callback(raw:Buffer,signature:unknown,algorithm:unknown){
  if(!this.config||raw.length>65536||!verifySumsubSignature(raw,signature,algorithm,this.config.webhookSecret))throw new Problem(401,'invalid_signature','Invalid provider webhook signature');
  let payload:Json;try{payload=object(JSON.parse(raw.toString('utf8')));}catch{throw new Problem(400,'invalid_callback','Invalid provider callback');}
  const at=providerTime(payload.createdAtMs??payload.createdAt);
  if(payload.sandboxMode!==true||typeof payload.applicantId!=='string'||!/^[a-f0-9]{24}$/.test(payload.applicantId)||typeof payload.externalUserId!=='string'||!/^zk_[a-f0-9]{48}$/.test(payload.externalUserId)||!Number.isFinite(at)||at>Date.now()+300000||at<Date.now()-86400000)throw new Problem(400,'invalid_callback','Only fresh, bound sandbox events are accepted');
  if(payload.testMode===true)return {accepted:true,test_event:true,authoritative:false};
  const digest=hash(raw.toString('utf8')),eventKey=hash(canonical([payload.applicantId,payload.type,payload.correlationId,payload.createdAtMs,payload.createdAt]));
  for(const tenant of this.config.authorizedTenants){const found=await this.db.tenant(tenant,async db=>{
   const s=(await db.execute(sql`SELECT * FROM control.kyc_provider_sessions WHERE external_id=${String(payload.externalUserId)} AND applicant_id=${String(payload.applicantId)}`)).rows[0] as unknown as Session|undefined;if(!s)return false;
   const application=(await db.execute(sql`SELECT * FROM control.kyc_applications WHERE id=${s.application_id} FOR UPDATE`)).rows[0];
   const locked=await db.execute(sql`SELECT * FROM control.kyc_provider_sessions WHERE id=${s.id} FOR UPDATE`);
   Object.assign(s,locked.rows[0]);
   const inserted=await db.execute(sql`INSERT INTO control.kyc_provider_inbox(provider,event_key,tenant_id,session_id,digest) VALUES('SUMSUB_SANDBOX',${eventKey},${tenant},${s.id},${digest}) ON CONFLICT DO NOTHING RETURNING event_key`);
   if(!inserted.rows.length){const prior=(await db.execute(sql`SELECT digest FROM control.kyc_provider_inbox WHERE provider='SUMSUB_SANDBOX' AND event_key=${eventKey}`)).rows[0];if(prior?.digest!==digest)throw new Problem(409,'webhook_replay_conflict','The event identity was reused with different content');}
   if(inserted.rows.length){
    const lastCallback=locked.rows[0]?.last_callback_at;
    const stale=application?.submitted_version!==s.submission_version||(lastCallback&&new Date(String(lastCallback)).getTime()>=at)||(typeof s.evidence.reviewed_at==='string'&&providerTime(s.evidence.reviewed_at)>at);
    if(stale){await this.audit(db,s,'provider.webhook_stale',{event_key:eventKey});return true;}
    await db.execute(sql`UPDATE control.kyc_provider_sessions SET generation=generation+1,lease_token=NULL,lease_until=NULL,evidence='{}'::jsonb,state='PENDING',report_cipher=NULL,last_poll_at=NULL,last_callback_at=${new Date(at).toISOString()}::timestamptz WHERE id=${s.id}`);
    if(application?.submitted_version===s.submission_version&&['APPROVED','UNDER_REVIEW'].includes(String(application.status))){
     await db.execute(sql`UPDATE control.kyc_applications SET status='VERIFICATION_PENDING',version=version+1,updated_at=now() WHERE id=${s.application_id}`);
     await db.execute(sql`UPDATE control.merchants SET status='ONBOARDING' WHERE id=${String(application.merchant_id)}`);

     await this.audit(db,s,'provider.recheck_required',{event_key:eventKey,previous_status:application.status});
    }
    if(application?.submitted_version===s.submission_version&&['APPROVED','UNDER_REVIEW','VERIFICATION_PENDING'].includes(String(application.status))){
     const invalidated=await db.execute(sql`UPDATE control.kyc_jobs SET status='WAITING',available_at=now(),lease_token=NULL,lease_until=NULL,result=jsonb_build_object('provider','SUMSUB_SANDBOX','source','UNAVAILABLE','outcome','INCONCLUSIVE','code','provider_callback_recheck_required','environment','sandbox','simulated',false,'request_id',request_id) WHERE application_id=${s.application_id} AND submission_version=${s.submission_version} AND kind<>'DOCUMENT' AND (result->>'provider'='SUMSUB_SANDBOX' OR subject_id=${s.subject_id} AND kind IN ('IDENTITY','LIVENESS','FACE_MATCH','DOCUMENT_AUTHENTICITY','SANCTIONS','OWNERSHIP','ADDRESS','AUTHORITY','DIRECTOR','EDD','WEBSITE')) AND status IN ('RUNNING','WAITING','PASSED','FAILED','INCONCLUSIVE','ERROR') RETURNING id,attempts,request_id`);
     for(const j of invalidated.rows)await db.execute(sql`INSERT INTO control.kyc_job_history(id,tenant_id,job_id,attempt,action,actor,detail) VALUES(${id('kjh')},${tenant},${String(j.id)},${Number(j.attempts)},'PROVIDER_INVALIDATED','provider-callback',${JSON.stringify({session_id:s.id,generation:s.generation+1,submission_version:s.submission_version,correlation_id:String(j.request_id),event_key:eventKey})}::jsonb)`);
    }
    await db.execute(sql`UPDATE control.kyc_jobs SET available_at=now() WHERE application_id=${s.application_id} AND submission_version=${s.submission_version} AND status='WAITING'`);await this.audit(db,s,'provider.webhook_received',{event_key:eventKey});}return true;
  });if(found)return {accepted:true,authoritative:false};}
  throw new Problem(404,'provider_session_not_found','No bound sandbox provider session');
 }
}
