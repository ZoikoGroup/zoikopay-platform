import {createHash} from 'node:crypto';
import type {CaptureImage} from './cashfree-products.js';
import {managedFixture,type ManagedKycPipeline} from './kyc-managed.js';
import {TenantDatabase,sql,hash,canonical,id,type Database} from '@zoiko/shared-kernel';
import {CashfreeSandboxAdapter,type ExternalCheck,type ExternalEvidence,type VerificationRequest} from './verification-sandbox.js';
import type {CashfreeRuntimeConfig} from './verification-config.js';
import {verificationSubject,type KycProfile} from '../domain/kyc.js';
export interface ExternalJob {tenant_id:string;application_id:string;submission_version:number;id:string;request_id:string;kind:string;subject_id:string;lease_token:string}
export const cashfreeKinds=['PAN','GST','BUSINESS','BANK','IDENTITY','LIVENESS','FACE_MATCH'] as const;
export function cashfreeFields(kind:string,p:KycProfile):Record<string,string>{
 const person=p.persons[0];
 return kind==='PAN'?{pan:p.tax_pan,name:p.legal_name,expected_type:['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type)?'Individual':'Business'}:kind==='GST'?{gstin:p.gstin,name:p.legal_name}:kind==='BUSINESS'?(p.registration_type==='UDYAM'?{registration_type:'UDYAM',udyam:p.registration_id,name:p.legal_name}:{cin:p.registration_id,name:p.legal_name}):kind==='BANK'?{account:p.bank.account,ifsc:p.bank.ifsc,name:p.bank.holder}:kind==='IDENTITY'?{identity_type:person?.identity_type??'OTHER',reference:person?.identity_reference??'',name:person?.name??'',dob:person?.date_of_birth??'',file_number:person?.passport_file_number??''}:{};
}
export const fixtureHash=(kind:string,fields:Record<string,string>)=>hash(canonical({kind,fields}));
export class ExternalKycPipeline{
 constructor(private readonly db:TenantDatabase,private readonly config:CashfreeRuntimeConfig={authorizedTenants:[],fixtureHashes:[]},private readonly transport?:typeof fetch,private readonly managed?:ManagedKycPipeline){}
 providerFor(kind:string,p:KycProfile){
  return !cashfreeKinds.includes(kind as typeof cashfreeKinds[number])||kind==='IDENTITY'&&(!p.persons[0]?.identity_type||p.persons[0].identity_type==='OTHER')||['LIVENESS','FACE_MATCH'].includes(kind)&&p.verification_channel!=='DIRECT'||kind==='BUSINESS'&&(p.registration_type==='OTHER'||p.registration_type==='UDYAM'&&p.entity_type!=='SOLE_PROPRIETOR'||p.entity_type!=='COMPANY'&&p.registration_type!=='UDYAM')?'SUMSUB_SANDBOX':'CASHFREE_SANDBOX';
 }
 availability(tenant:string,p?:KycProfile){
  const kinds=['PAN','GST','BUSINESS','BANK','IDENTITY','LIVENESS','FACE_MATCH','DOCUMENT_AUTHENTICITY','SANCTIONS','OWNERSHIP','ADDRESS','AUTHORITY','DIRECTOR','EDD','WEBSITE'];
  return kinds.map(kind=>{const provider=p?this.providerFor(kind,p):cashfreeKinds.includes(kind as typeof cashfreeKinds[number])?'CASHFREE_SANDBOX':'SUMSUB_SANDBOX';return {kind,adapter:provider,mode:'sandbox',authorized_provider_connected:false,configured:provider==='CASHFREE_SANDBOX'?Boolean(this.config.credentials&&this.config.authorizedTenants.includes(tenant)):Boolean(this.config.sumsub?.authorizedTenants.includes(tenant)),status:provider==='CASHFREE_SANDBOX'?(this.config.credentials?'SANDBOX_CONFIGURED_NOT_VERIFIED':'CREDENTIALS_REQUIRED'):(this.config.sumsub?'SANDBOX_LEVEL_AND_CONSENT_REQUIRED':'SUMSUB_SANDBOX_ACCESS_REQUIRED'),normal_identifier_outcome:'INCONCLUSIVE',confidence:null};});
 }
 async readiness(db:Database,tenant:string,aid:string,submission:number|null,version:number,p:KycProfile,plan:{kind:string;subject_id:string}[]){
  const consents=(await db.execute(sql`SELECT provider,profile_version,submission_version,scopes,revoked_at,expires_at FROM control.kyc_external_consents WHERE application_id=${aid}`)).rows;
  const sessions=(await db.execute(sql`SELECT id,subject_id,state,submission_version,expires_at FROM control.kyc_provider_sessions WHERE application_id=${aid}`)).rows;
  const jobs=(await db.execute(sql`SELECT id,kind,subject_id,status,result FROM control.kyc_jobs WHERE application_id=${aid} AND submission_version=${submission??0}`)).rows;
  const checks=plan.map(check=>{
   const subjectProfile=verificationSubject(p,check.kind,check.subject_id),provider=this.providerFor(check.kind,subjectProfile),hosted=provider==='SUMSUB_SANDBOX';
   const blockers:{code:string;owner:string;action:string}[]=[],add=(code:string,owner:string,action:string)=>blockers.push({code,owner,action});
   const credentials=hosted?Boolean(this.config.sumsub):Boolean(this.config.credentials),tenants=hosted?this.config.sumsub?.authorizedTenants??[]:this.config.authorizedTenants;
   const captureSubject=hosted&&['OWNERSHIP','DIRECTOR','AUTHORITY'].includes(check.kind)?'business':check.subject_id;
   const level=hosted?(captureSubject==='business'&&p.entity_type!=='INDIVIDUAL'?this.config.sumsub?.companyLevel:this.config.sumsub?.individualLevel):undefined;
   if(!credentials)add('PROVIDER_ACCOUNT_AND_CREDENTIALS_REQUIRED','OPERATOR','Obtain authorized '+provider+' access and mount the private sandbox configuration; no account is connected by this application.');
   if(!hosted&&!this.config.twoFactor)add('ACCOUNT_TWO_FACTOR_SETUP_REQUIRED','OPERATOR','Configure the account’s active Cashfree 2FA method: approved public IPv4 or downloaded sandbox RSA public key. API credentials alone are insufficient.');
   if(!tenants.includes(tenant))add('TENANT_NOT_AUTHORIZED','OPERATOR','Explicitly authorize this tenant for disclosure in the server-side configuration.');
   if(hosted&&(!level||!level.features.some(kind=>kind===check.kind)))add('ENTITLED_PRODUCT_AND_LEVEL_REQUIRED','PROVIDER','Enable and validate this check on the correct individual/company verification level.');
   const fixture=hosted?Boolean(this.config.sumsub?.fixtureHashes.includes(managedFixture(p,captureSubject))):['LIVENESS','FACE_MATCH'].includes(check.kind)?this.config.fixtureHashes.length>0:this.config.fixtureHashes.includes(fixtureHash(check.kind,cashfreeFields(check.kind,subjectProfile)));
   if(!fixture)add('APPROVED_TEST_FIXTURE_REQUIRED','OPERATOR','Authorize the exact provider-approved fictional fixture digest; normal personal drafts must not be used for connectivity testing.');
   const consent=consents.some(c=>c.provider===provider&&!c.revoked_at&&Date.parse(String(c.expires_at))>Date.now()&&(submission?c.submission_version===submission:c.profile_version===version)&&Array.isArray(c.scopes)&&c.scopes.includes(check.kind));
   if(!consent)add('CURRENT_SCOPED_CONSENT_REQUIRED','MERCHANT','Record provider-specific consent covering this check and current profile/submission.');
   const session=hosted?sessions.find(s=>s.subject_id===captureSubject&&s.submission_version===submission&&Date.parse(String(s.expires_at))>Date.now()&&!['EXPIRED','REVOKED'].includes(String(s.state))):undefined;
   if(hosted&&!session)add('PROVIDER_CAPTURE_SESSION_REQUIRED','MERCHANT','After submission, start and complete the authorized hosted capture session.');
   if(!hosted&&['LIVENESS','FACE_MATCH'].includes(check.kind))add('SCANNED_MEDIA_AND_DIGEST_VALIDATION_REQUIRED','MERCHANT','Direct biometric dispatch additionally requires scanned current images and exact media-digest authorization; configuration alone cannot make it ready.');
   const job=jobs.find(j=>j.kind===check.kind&&j.subject_id===check.subject_id),result=job?.result as Record<string,unknown>|undefined;
   const responseObserved=Boolean(result?.source==='PROVIDER_SANDBOX'&&result?.provider===provider&&typeof result?.reference==='string'&&(typeof result?.responseDigest==='string'||typeof result?.response_digest==='string'));
   return {...check,provider,configured:credentials&&tenants.includes(tenant),dispatch_preconditions_met:blockers.length===0,blockers,status:responseObserved?'PROVIDER_SANDBOX_RESPONSE_RECORDED':blockers.length?'BLOCKED':'AWAITING_PROVIDER_EXECUTION',evidence:job?{job_id:job.id,status:job.status,code:result?.code,source:result?.source,reference:result?.reference,assurance:result?.assurance}:null,authorized_provider_connected:false,real_verified:false,live_eligible:false};
  });
  return {environment:'sandbox',configuration_is_not_connectivity:true,real_verified:false,live_enabled:false,checks,ckycr:{status:'BLOCKED_NOT_AUTHORIZED',real_verified:false,blockers:[{code:'CKYCR_REPORTING_ENTITY_OR_AUTHORIZED_PARTNER_REQUIRED',owner:'OPERATOR',action:'Obtain registry/partner authorization for Zoiko and its permitted merchant-CDD purpose.'},{code:'CKYCR_CURRENT_API_CONTRACT_REQUIRED',owner:'PROVIDER',action:'Obtain the current authorized search/download and consent contract, sandbox fixtures and certification requirements; no public protocol is assumed.'},{code:'CKYCR_CREDENTIALS_AND_TRANSPORT_APPROVAL_REQUIRED',owner:'PROVIDER',action:'Provision the contract-required keys/certificates and approved network access.'},{code:'CKYCR_CUSTOMER_CONSENT_PROOF_REQUIRED',owner:'MERCHANT',action:'Complete the provider-required subject consent/authentication flow. The local checkbox/audit declaration is not registry authorization or proof of completed authentication.'}]}};
 }
 async registry(db:Database,aid:string){
  const receipts=(await db.execute(sql`SELECT result->>'provider' AS provider,max(completed_at) AS last_response_at FROM control.kyc_jobs WHERE application_id=${aid} AND status='PASSED' AND result->>'source'='PROVIDER_SANDBOX' AND (result ? 'response_digest' OR result ? 'responseDigest') GROUP BY result->>'provider'`)).rows;
  return ['CASHFREE_SANDBOX','SUMSUB_SANDBOX'].map(provider=>({provider,environment:'sandbox',configured:provider==='CASHFREE_SANDBOX'?Boolean(this.config.credentials):Boolean(this.config.sumsub),credentials_valid:'NOT_INDEPENDENTLY_ESTABLISHED',sandbox_access:'NOT_INDEPENDENTLY_VALIDATED',production_authorized:false,last_recorded_sandbox_response:receipts.find(x=>x.provider===provider)?.last_response_at??null,supported_checks:provider==='CASHFREE_SANDBOX'?['PAN','GST','BUSINESS','BANK','IDENTITY','LIVENESS','FACE_MATCH']:['BUSINESS','IDENTITY','ADDRESS','OWNERSHIP','DIRECTOR','AUTHORITY','SANCTIONS','LIVENESS','FACE_MATCH','DOCUMENT_AUTHENTICITY','EDD','WEBSITE'],dependencies:provider==='CASHFREE_SANDBOX'?['SECURE_ID_ACCOUNT_AND_ENTITLED_PRODUCTS','PRIVATE_CREDENTIAL_MOUNT','ACCOUNT_2FA','TENANT_AUTHORIZATION','SCOPED_CONSENT','APPROVED_FICTIONAL_FIXTURES']:['SBX_TOKEN_AND_SIGNING_SECRET','SEPARATE_WEBHOOK_SECRET','ENTITLED_INDIVIDUAL_AND_COMPANY_LEVELS','SIGNED_HTTPS_CALLBACK','TENANT_AUTHORIZATION','SCOPED_CONSENT','APPROVED_FICTIONAL_FIXTURES']}));
 }
 async view(db:Database,aid:string){return {provider:'CASHFREE_SANDBOX',policy_version:'EXTERNAL_SANDBOX_1',consents:(await db.execute(sql`SELECT id,provider,policy_version,scopes,profile_version,submission_version,actor,granted_at,expires_at,revoked_at FROM control.kyc_external_consents WHERE application_id=${aid} ORDER BY granted_at DESC LIMIT 30`)).rows,attempts:(await db.execute(sql`SELECT job_id,submission_version,provider,state,dispatches,evidence,started_at,completed_at FROM control.kyc_external_attempts WHERE application_id=${aid} ORDER BY started_at DESC LIMIT 100`)).rows};}
 async verify(job:ExternalJob,p:KycProfile,capture?:CaptureImage,comparison?:CaptureImage,fullProfile?:KycProfile):Promise<Record<string,unknown>>{
  const base={provider:'CASHFREE_SANDBOX',simulated:false,environment:'sandbox',source:'UNAVAILABLE',outcome:'INCONCLUSIVE',checked_at:new Date().toISOString()};
  const blocked=(code:string)=>({...base,code});
  if(this.providerFor(job.kind,p)==='SUMSUB_SANDBOX')return this.managed?this.managed.verify(job,fullProfile??p):{...blocked('sumsub_sandbox_access_required'),provider:'SUMSUB_SANDBOX'};
  if(['LIVENESS','FACE_MATCH'].includes(job.kind)&&!capture)return blocked('scanned_biometric_capture_required');
  if(job.kind==='FACE_MATCH'&&!comparison)return blocked('scanned_identity_photo_required');
  if(!this.config.credentials)return blocked('provider_credentials_missing');
  if(!this.config.authorizedTenants.includes(job.tenant_id))return blocked('tenant_not_authorized');
  if(job.kind==='BANK'&&![p.legal_name,...(['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type)?p.persons.filter(x=>x.role==='OWNER'||x.ownership_percent===100).map(x=>x.name):[])].some(name=>name.trim().toUpperCase()===p.bank.holder.trim().toUpperCase()))return blocked('bank_holder_not_merchant_or_proprietor');
  const fields={...cashfreeFields(job.kind,p),...(capture?{image_digest:createHash('sha256').update(capture.bytes).digest('hex')}:{}),...(comparison?{comparison_digest:createHash('sha256').update(comparison.bytes).digest('hex')}:{})};
  if(!this.config.fixtureHashes.includes(fixtureHash(job.kind,fields)))return blocked('authorized_provider_fixture_required');
  // A receipt is committed before disclosure. A recovered lease never repeats an uncertain POST.
  const prepared=await this.db.tenant(job.tenant_id,async db=>{
   const a=(await db.execute(sql`SELECT status,submitted_version FROM control.kyc_applications WHERE id=${job.application_id} FOR UPDATE`)).rows[0];
   const j=(await db.execute(sql`SELECT status,lease_token,application_id,submission_version,request_id FROM control.kyc_jobs WHERE id=${job.id} FOR UPDATE`)).rows[0];
   if(a?.status!=='VERIFICATION_PENDING'||a.submitted_version!==job.submission_version||j?.status!=='RUNNING'||j.lease_token!==job.lease_token||j.application_id!==job.application_id||j.submission_version!==job.submission_version||j.request_id!==job.request_id)return {code:'superseded_submission'};
   const c=(await db.execute(sql`SELECT * FROM control.kyc_external_consents WHERE application_id=${job.application_id} AND submission_version=${job.submission_version} AND provider='CASHFREE_SANDBOX' AND revoked_at IS NULL AND expires_at>now() ORDER BY granted_at DESC LIMIT 1 FOR UPDATE`)).rows[0];
   if(!c||!Array.isArray(c.scopes)||!c.scopes.includes(job.kind)||['IDENTITY','LIVENESS','FACE_MATCH'].includes(job.kind)&&c.policy_version!=='EXTERNAL_SANDBOX_2')return {code:'external_consent_required'};
   const prior=(await db.execute(sql`SELECT state,evidence,dispatches,inquiries,inquiry_until,started_at FROM control.kyc_external_attempts WHERE job_id=${job.id} FOR UPDATE`)).rows[0];
   const consent={provider:'CASHFREE_SANDBOX',purpose:'MERCHANT_KYC' as const,actor:String(c.actor),grantedAt:new Date(String(c.granted_at)).toISOString(),expiresAt:new Date(String(c.expires_at)).toISOString(),testDataOnly:true};
   if(prior&&['PENDING','INQUIRING'].includes(String(prior.state))){
    if(prior.state==='INQUIRING'&&prior.inquiry_until&&new Date(String(prior.inquiry_until)).getTime()>Date.now())return {evidence:{...base,pending:true,code:'provider_inquiry_in_progress'}};
    const evidence=prior.evidence as Record<string,unknown>,ref=String(evidence.reference??'');
    if(Number(prior.inquiries)>=100||new Date(String(prior.started_at)).getTime()<Date.now()-86400000)return {code:'provider_inquiry_budget_exhausted'};
    if(!['PAN','BANK'].includes(job.kind)||!/^\d{1,20}$/.test(ref))return {code:'provider_inquiry_reference_required'};
    await db.execute(sql`UPDATE control.kyc_external_attempts SET state='INQUIRING',inquiries=inquiries+1,inquiry_lease=${job.lease_token},inquiry_until=now()+interval '120 seconds' WHERE job_id=${job.id}`);
    await db.execute(sql`INSERT INTO control.kyc_job_history(id,tenant_id,job_id,attempt,action,actor,detail) SELECT ${id('kjh')},tenant_id,id,attempts,'EXTERNAL_INQUIRY_STARTED','kyc-worker',${JSON.stringify({reference:ref,provider:'CASHFREE_SANDBOX'})}::jsonb FROM control.kyc_jobs WHERE id=${job.id}`);
    return {consent,inquiryReference:ref};
   }
   if(prior?.state==='COMPLETE')return {evidence:prior.evidence as Record<string,unknown>};
   if(prior&&prior.state!=='RETRYABLE'){
    await db.execute(sql`UPDATE control.kyc_external_attempts SET state='UNKNOWN',completed_at=now() WHERE job_id=${job.id} AND state='DISPATCHING'`);
    return {code:'provider_dispatch_unknown_manual_reconciliation_required'};
   }
   if(prior&&Number(prior.dispatches)>=3)return {code:'provider_retry_budget_exhausted'};
   await db.execute(sql`INSERT INTO control.kyc_external_attempts(tenant_id,job_id,application_id,submission_version,provider,consent_id,state) VALUES(${job.tenant_id},${job.id},${job.application_id},${job.submission_version},'CASHFREE_SANDBOX',${String(c.id)},'DISPATCHING') ON CONFLICT(tenant_id,job_id) DO UPDATE SET state='DISPATCHING',dispatches=control.kyc_external_attempts.dispatches+1,started_at=now(),completed_at=NULL`);
   await db.execute(sql`INSERT INTO control.kyc_job_history(id,tenant_id,job_id,attempt,action,actor,detail) SELECT ${id('kjh')},tenant_id,id,attempts,'EXTERNAL_DISPATCH_STARTED','kyc-worker',${JSON.stringify({provider:'CASHFREE_SANDBOX',submission_version:job.submission_version,consent_id:c.id})}::jsonb FROM control.kyc_jobs WHERE id=${job.id}`);
   return {consent};
  });
  if(prepared.code)return blocked(prepared.code);
  if(prepared.evidence)return prepared.evidence;
  const adapter=new CashfreeSandboxAdapter({twoFactor:this.config.twoFactor,credentials:this.config.credentials,authorizedTenants:this.config.authorizedTenants,authorizedFixture:(r:VerificationRequest)=>this.config.fixtureHashes.includes(fixtureHash(r.kind,r.fields)),audit:async()=>{/* Durable receipt above; completion is committed below. */},transport:this.transport});
  const evidence:ExternalEvidence=await adapter.verify({tenant:job.tenant_id,application:job.application_id,version:job.submission_version,requestId:job.request_id,kind:job.kind as ExternalCheck,consent:prepared.consent!,fields,capture,comparison},prepared.inquiryReference);
  const readPending=Boolean(prepared.inquiryReference&&evidence.source==='UNAVAILABLE'&&['provider_transport_or_response_unknown','provider_rate_limited','provider_temporarily_unavailable'].includes(evidence.code));
  const result={...base,...evidence,...(prepared.inquiryReference?{reference:evidence.reference??prepared.inquiryReference}:{}),...(readPending?{pending:true}:{}),outcome:evidence.source==='PROVIDER_SANDBOX'?(evidence.providerOutcome==='MATCH'?'PASSED':evidence.providerOutcome==='NO_MATCH'?'FAILED':'INCONCLUSIVE'):'INCONCLUSIVE',assurance:'SANDBOX_TEST_ONLY',live_eligible:false,verified_until:new Date(Date.now()+7*86400000).toISOString(),simulated:evidence.source==='PROVIDER_SANDBOX',checked_at:evidence.checkedAt,code:evidence.source==='PROVIDER_SANDBOX'?'cashfree_sandbox_'+(evidence.providerOutcome??'REVIEW').toLowerCase():evidence.code};
  await this.db.tenant(job.tenant_id,async db=>{
   const state=result.pending?'PENDING':evidence.code==='provider_rate_limited'?'RETRYABLE':['provider_transport_or_response_unknown','provider_temporarily_unavailable'].includes(evidence.code)?'UNKNOWN':'COMPLETE';
   await db.execute(sql`UPDATE control.kyc_external_attempts SET state=${state},evidence=${JSON.stringify(result)}::jsonb,completed_at=now() WHERE job_id=${job.id} AND state=${prepared.inquiryReference?'INQUIRING':'DISPATCHING'} ${prepared.inquiryReference?sql`AND inquiry_lease=${job.lease_token}`:sql``}`);
   await db.execute(sql`INSERT INTO control.kyc_job_history(id,tenant_id,job_id,attempt,action,actor,detail) SELECT ${id('kjh')},tenant_id,id,attempts,'EXTERNAL_DISPATCH_COMPLETED','kyc-worker',${JSON.stringify({code:result.code,state,provider:'CASHFREE_SANDBOX',reference:evidence.reference})}::jsonb FROM control.kyc_jobs WHERE id=${job.id}`);
  });
  return result;
 }
}
