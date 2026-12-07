import {createHmac,timingSafeEqual,createHash} from 'node:crypto';
export const managedKinds=['IDENTITY','FACE_MATCH','LIVENESS','DOCUMENT_AUTHENTICITY','SANCTIONS','OWNERSHIP','BUSINESS','ADDRESS','AUTHORITY','DIRECTOR','EDD','WEBSITE'] as const;
export type ManagedKind=typeof managedKinds[number];
export interface SumsubLevel {name:string;features:ManagedKind[]}
export interface SumsubConfig {appToken:string;secret:string;webhookSecret:string;authorizedTenants:string[];fixtureHashes:string[];individualLevel:SumsubLevel;companyLevel:SumsubLevel}
export type Json=Record<string,unknown>;
export const object=(value:unknown):Json=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Json:{};
export const array=(value:unknown):Json[]=>Array.isArray(value)?value.map(object):[];
const normalized=(v:unknown)=>typeof v==='string'?v.trim().replace(/\s+/g,' ').toUpperCase():'';
const green=(v:unknown)=>object(object(v).reviewResult).reviewAnswer==='GREEN';
export function providerTime(value:unknown):number{if(typeof value==='number')return value;if(typeof value!=='string')return NaN;if(/^\d{13}$/.test(value))return Number(value);return Date.parse(/[Zz]$|[+-]\d{2}:?\d{2}$/.test(value)?value:value.replace(' ','T')+'Z');}
export class ProviderHttpError extends Error {constructor(readonly code:string,readonly status=0){super(code);}}
export function sumsubSignature(secret:string,ts:string,method:string,path:string,body=''){return createHmac('sha256',secret).update(ts+method+path+body).digest('hex');}
export class SumsubSandboxAdapter {
 readonly id='SUMSUB_SANDBOX';
 constructor(private readonly config:SumsubConfig,private readonly transport:typeof fetch=fetch){if(!config.appToken.startsWith('sbx:'))throw new Error('sumsub_sandbox_token_required');}
 async request(method:'GET'|'POST',path:string,payload?:unknown):Promise<Json>{
  if(!/^\/resources\/[A-Za-z0-9_/?=.%&:;-]+$/.test(path)||path.includes('..'))throw new ProviderHttpError('invalid_provider_path');
  const body=payload===undefined?'':JSON.stringify(payload),ts=String(Math.floor(Date.now()/1000));let response:Response;
  try{response=await this.transport('https://api.sumsub.com'+path,{method,redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json','X-App-Token':this.config.appToken,'X-App-Access-Ts':ts,'X-App-Access-Sig':sumsubSignature(this.config.secret,ts,method,path,body)},...(body?{body}:{})});}catch{throw new ProviderHttpError('provider_transport_unknown');}
  if(!response.ok){await response.body?.cancel();throw new ProviderHttpError(response.status===429?'provider_rate_limited':response.status===401||response.status===403?'provider_access_denied':response.status===404?'provider_not_visible':'provider_http_error',response.status);}
  const reader=response.body?.getReader();if(!reader)throw new ProviderHttpError('provider_response_invalid');const chunks:Uint8Array[]=[];let length=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>262144){await reader.cancel();throw new Error('size');}chunks.push(value);}const raw=Buffer.concat(chunks);const parsed=JSON.parse(raw.toString('utf8'));if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('schema');return {...parsed,_response_digest:createHash('sha256').update(raw).digest('hex')};}catch{throw new ProviderHttpError('provider_response_invalid');}
 }
 create(externalId:string,level:SumsubLevel,type:'individual'|'company',fixedInfo:Json){return this.request('POST','/resources/applicants?levelName='+encodeURIComponent(level.name),{externalUserId:externalId,type,fixedInfo});}
 async lookup(externalId:string){const result=await this.request('GET','/resources/applicants/-/byExternalUserId/'+encodeURIComponent(externalId));if(result.exists!==true||typeof object(result.applicant).id!=='string')throw new ProviderHttpError('provider_applicant_not_found',404);return object(result.applicant);}
 data(id:string){this.identifier(id);return this.request('GET','/resources/applicants/'+id+'/one');}
 status(id:string){this.identifier(id);return this.request('GET','/resources/applicants/'+id+'/status');}
 steps(id:string){this.identifier(id);return this.request('GET','/resources/applicants/'+id+'/requiredIdDocsStatus');}
 aml(id:string){this.identifier(id);return this.request('GET','/resources/api/applicants/'+id+'/amlCase');}
 link(externalId:string,level:SumsubLevel){return this.request('POST','/resources/sdkIntegrations/levels/-/websdkLink',{levelName:level.name,userId:externalId,ttlInSecs:1800});}
 private identifier(id:string){if(!/^[a-f0-9]{24}$/.test(id))throw new ProviderHttpError('provider_identifier_invalid');}
}
export function safeHostedLink(value:unknown):string{
 if(typeof value!=='string'||value.length>2048)throw new ProviderHttpError('provider_capture_link_invalid');
 let url:URL;try{url=new URL(value);}catch{throw new ProviderHttpError('provider_capture_link_invalid');}
 if(url.protocol!=='https:'||url.hostname!=='in.sumsub.com'||url.port||url.username||url.password||!url.pathname.startsWith('/websdk/'))throw new ProviderHttpError('provider_capture_link_invalid');return url.href;
}
export function verifySumsubSignature(raw:Buffer,signature:unknown,algorithm:unknown,secret:string){
 if(!secret||!['HMAC_SHA256_HEX','HMAC_SHA512_HEX'].includes(String(algorithm))||typeof signature!=='string'||! /^[a-f0-9]+$/.test(signature))return false;
 const expected=createHmac(algorithm==='HMAC_SHA512_HEX'?'sha512':'sha256',secret).update(raw).digest('hex');return signature.length===expected.length&&timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(expected,'hex'));
}
export interface SubjectEvidence {name:string;identityReference?:string;address?:string;registration?:string;ownership?:number;role?:string;website?:string;declaredPeople?:{name:string;identityReference:string;ownership:number}[]}
/** A provider's overall GREEN never substitutes for a missing verification step or evidence binding. */
export function mapManagedEvidence(kind:ManagedKind,subject:SubjectEvidence,data:Json,status:Json,steps:Json,aml:Json,level:SumsubLevel){
 const pending={outcome:'INCONCLUSIVE',code:'provider_evidence_incomplete',risk_flags:[] as string[]};
 if(!level.features.includes(kind))return {...pending,code:'provider_product_not_enabled'};
 if(!Number.isFinite(providerTime(status.reviewDate))||providerTime(status.reviewDate)>Date.now()+300000||providerTime(status.reviewDate)<Date.now()-7*86400000||status.levelName!==level.name||status.reviewStatus!=='completed'||typeof status.reviewId!=='string'||!status.reviewDate)return {...pending,code:'provider_review_pending',pending:status.reviewStatus!=='completed'};
 if(object(status.reviewResult).reviewAnswer==='RED'&&object(status.reviewResult).reviewRejectType==='RETRY')return {...pending,code:'provider_resubmission_required',pending:true};
 if(object(status.reviewResult).reviewAnswer==='RED')return {outcome:'FAILED',code:'provider_review_rejected',risk_flags:['PROVIDER_REJECTION']};
 if(object(status.reviewResult).reviewAnswer!=='GREEN')return pending;
 const info=object(data.info),company=object(info.companyInfo);
 const name=normalized(info.fullName)||normalized([info.firstName,info.middleName,info.lastName].filter(x=>typeof x==='string'&&x).join(' '));
 const companyName=normalized(company.companyName),sameName=(companyName||name)===normalized(subject.name);
 const pass=(code:string)=>({outcome:'PASSED',code,risk_flags:[] as string[]});
 if(kind==='SANCTIONS'){
  if(!sameName)return {...pending,code:'provider_subject_mismatch'};
  if(typeof aml.id!=='string'||aml.targetEntityId!==data.id||!Array.isArray(aml.hits))return pending;
  const hits=array(aml.hits),flags=hits.flatMap(h=>Array.isArray(h.riskLabels)?h.riskLabels.filter((x):x is string=>typeof x==='string').map(x=>/pep/i.test(x)?'PEP':/sanction/i.test(x)?'SANCTIONS_MATCH':'SCREENING_HIT'):['SCREENING_HIT']);
  if(object(aml.review).reviewAnswer==='GREEN'&&hits.every(h=>object(h.review).matchStatus==='false_positive'))return pass('provider_screening_clear');
  return {...pending,code:'screening_requires_independent_review',risk_flags:[...new Set(flags.length?flags:['SCREENING_REVIEW'])]};
 }
 if(!sameName&& !['OWNERSHIP','DIRECTOR','AUTHORITY'].includes(kind))return {...pending,code:'provider_name_mismatch'};
 if(kind==='IDENTITY'){
  const docs=array(info.idDocs);if(!green(steps.IDENTITY)||!subject.identityReference||!docs.some(d=>normalized(d.number)===normalized(subject.identityReference)&&d.country==='IND'&&(!d.validUntil||Date.parse(String(d.validUntil))>Date.now())))return {...pending,code:'identity_evidence_mismatch_or_missing'};
  return pass('provider_identity_matched');
 }
 if(kind==='LIVENESS'||kind==='FACE_MATCH')return green(steps.SELFIE)?pass('provider_liveness_passed'):pending;
 if(kind==='DOCUMENT_AUTHENTICITY'){
  const step=object(companyName?steps.COMPANY:steps.IDENTITY),images=object(step.imageReviewResults);
  const bound=companyName?Boolean(subject.registration)&&normalized(company.registrationNumber)===normalized(subject.registration):Boolean(subject.identityReference)&&array(info.idDocs).some(d=>normalized(d.number)===normalized(subject.identityReference)&&d.country==='IND');
  return bound&&green(step)&&Object.keys(images).length>0&&Object.values(images).every(x=>object(x).reviewAnswer==='GREEN')?pass('provider_document_review_passed'):pending;
 }
 if(kind==='BUSINESS')return green(steps.COMPANY)&&subject.registration&&normalized(company.registrationNumber)===normalized(subject.registration)?pass('provider_business_matched'):pending;
 if(kind==='ADDRESS')return green(steps.PROOF_OF_RESIDENCE)&&subject.address&&[...array(info.addresses),...array(company.companyAddresses).map(a=>object(a.address))].some(a=>normalized(a.formattedAddress)===normalized(subject.address))?pass('provider_address_matched'):pending;
 if(['OWNERSHIP','DIRECTOR','AUTHORITY'].includes(kind)){
  if(!green(steps.COMPANY))return pending;
  const positions=kind==='OWNERSHIP'?['ubo','shareholder']:kind==='DIRECTOR'?['director']:['representative','authorizedSignatory'];
  if(kind==='OWNERSHIP'&&subject.declaredPeople&&array(company.beneficiaries).some(b=>Array.isArray(b.types)&&b.types.includes('ubo')&&!subject.declaredPeople!.some(person=>{const child=object(object(b.applicant).info),name=normalized(child.fullName)||normalized([child.firstName,child.middleName,child.lastName].filter(x=>typeof x==='string'&&x).join(' '));return name===normalized(person.name)&&b.shareSize===person.ownership&&array(child.idDocs).some(d=>normalized(d.number)===normalized(person.identityReference));})))return {...pending,code:'unreported_beneficial_owner',risk_flags:['OWNERSHIP_DISCREPANCY']};
  const found=array(company.beneficiaries).some(b=>{
   const child=object(b.applicant),ci=object(child.info),bn=normalized(ci.fullName)||normalized([ci.firstName,ci.middleName,ci.lastName].filter(x=>typeof x==='string'&&x).join(' '));
   const ps=Array.isArray(b.types)?b.types:[];
   return bn===normalized(subject.name)&&Boolean(subject.identityReference)&&array(ci.idDocs).some(d=>normalized(d.number)===normalized(subject.identityReference)&&d.country==='IND')&&ps.some(x=>positions.includes(String(x)))&&object(child.review).reviewStatus==='completed'&&green(child.review)&&(kind!=='OWNERSHIP'||typeof b.shareSize==='number'&&b.shareSize===subject.ownership);
  });
  return found?pass('provider_associated_party_matched'):{...pending,code:'beneficial_party_evidence_missing_or_mismatched'};
 }
 if(kind==='WEBSITE')return green(steps.COMPANY)&&subject.website&&normalized(company.website)===normalized(subject.website)?pass('provider_website_review_passed'):pending;
 if(kind==='EDD')return green(steps.QUESTIONNAIRE)&&(green(steps.COMPANY)||green(steps.IDENTITY))?pass('provider_enhanced_review_passed'):pending;
 return pending;
}
