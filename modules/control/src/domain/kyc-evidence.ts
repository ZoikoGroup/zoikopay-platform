import {Problem} from '@zoiko/shared-kernel';
import {requirements,expectedFields,type KycProfile} from './kyc.js';
import {indiaPolicy,requirementBasis} from './kyc-policy.js';
export const evidencePolicy=indiaPolicy;
const syntheticMime='application/vnd.zoiko.synthetic-document+json';
const normal=(v:string)=>v.trim().replace(/\s+/g,' ').toUpperCase();
export const documentTypes:Record<string,string[]>={PAN:['PAN_CARD'],ADDRESS:['UTILITY_BILL','BANK_STATEMENT','GOVERNMENT_ADDRESS'],BANK:['BANK_STATEMENT','CANCELLED_CHEQUE'],BUSINESS:['REGISTRATION','UDYAM','SHOP_LICENSE','TAX_RETURN','UTILITY_BILL','GST_CERTIFICATE','IEC_LICENSE'],BUSINESS_SECOND:['UDYAM','SHOP_LICENSE','TAX_RETURN','UTILITY_BILL','GST_CERTIFICATE','IEC_LICENSE'],CONSTITUTION:['CONSTITUTION'],GST:['GST_CERTIFICATE'],IDENTITY:['IDENTITY_DOCUMENT'],OWNERSHIP:['OWNERSHIP_DECLARATION'],AUTHORITY:['AUTHORIZATION'],EDD:['EDD_EVIDENCE'],SELFIE:['SELFIE_CAPTURE']};
export function documentRule(p:KycProfile,kind:string,subject:string){
 if(p.country!=='IN')throw new Problem(400,'unsupported_document_jurisdiction','No approved document policy is configured for this jurisdiction');
 const person=p.persons.find(x=>x.id===subject);
 const recent=false,dated=kind==='IDENTITY'&&['PASSPORT','DRIVING_LICENSE'].includes(person?.identity_type??'');
 const options:Record<string,string[]>={PAN:['PAN card'],ADDRESS:['Recent utility bill','Recent bank statement','Accepted government address proof'],BANK:['Cancelled cheque','Recent bank statement'],BUSINESS:p.entity_type==='COMPANY'?['Certificate of incorporation']:p.entity_type==='LLP'?['LLP incorporation certificate']:p.entity_type==='PARTNERSHIP'?['Partnership registration certificate']:p.entity_type==='TRUST'?['Trust registration certificate']:['Two distinct business/activity proofs (Udyam is optional)'],BUSINESS_SECOND:['Second distinct business/activity proof'],CONSTITUTION:p.entity_type==='COMPANY'?['Memorandum and Articles of Association']:p.entity_type==='LLP'?['LLP agreement']:p.entity_type==='TRUST'?['Trust deed']:['Partnership deed'],GST:['GST registration certificate (only if applicable)'],IDENTITY:['Accepted identity document matching the declared type'],OWNERSHIP:['Ownership register / beneficial ownership declaration'],AUTHORITY:['Board resolution / signed authorization'],EDD:['Source-of-funds and business / ownership evidence'],SELFIE:['Designated provider test selfie']};
 if(kind==='ADDRESS'&&subject!=='business')options.ADDRESS=['OVD showing the current residential address','Utility bill (interim only; current OVD follow-up required)'];
 const types=kind==='ADDRESS'&&subject!=='business'?['GOVERNMENT_ADDRESS','UTILITY_BILL']:kind==='BUSINESS'&&p.entity_type!=='SOLE_PROPRIETOR'?['REGISTRATION']:documentTypes[kind]??[];
 return {requirement_basis:requirementBasis(p,kind,subject),policy:evidencePolicy,jurisdiction:'IN',kind,subject_id:subject,accepted_documents:options[kind]??[],document_types:types,issued_on_required:recent,document_expiry_required:dated,review_days:null,validity_basis:dated?'DOCUMENT_EXPIRY':'NO_ASSUMED_EXPIRY',guidance:dated?'Enter the expiry printed on the identity document.':'No arbitrary expiry is assigned. Use current evidence; enter printed expiry where applicable. Utility bills used as personal deemed-OVD address evidence must be no more than two months old and require follow-up current OVD.',ownership_context:p.due_diligence?.complex_ownership?'Complex ownership requires additional EDD evidence and independent review.':null};
}
function date(value:unknown,key:string):string|undefined{
 if(value===undefined||value===null||value==='')return;
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)throw new Problem(400,'invalid_document_date','Enter a valid '+key+' date');
 return value;
}
export function documentValidity(p:KycProfile,kind:string,subject:string,input:Record<string,unknown>,mime:string,now=new Date()){
 const rule=documentRule(p,kind,subject),type=typeof input.document_type==='string'?input.document_type:rule.document_types[0];
 if(!type||!rule.document_types.includes(type))throw new Problem(400,'document_type_not_allowed','Select a document type accepted for this requirement');
 const freshness=kind==='ADDRESS'&&subject!=='business'&&type==='UTILITY_BILL';
 const today=now.toISOString().slice(0,10),synthetic=mime===syntheticMime;
 const issued=date(input.issued_on,'issue'),printed=date(input.document_expires_on,'printed expiry');
 if(issued&&issued>today)throw new Problem(400,'future_issue_date','The issue date cannot be in the future');
 if(!synthetic&&freshness&&!issued)throw new Problem(400,'document_issue_date_required','Enter the issue date for this evidence');
 if(!synthetic&&rule.document_expiry_required&&!printed)throw new Problem(400,'document_expiry_required','Enter the expiry printed on this identity document');
 if(printed&&printed<=today)throw new Problem(400,'document_expired','Replace the expired document');
 let effective:string|null=printed??null;
 // Only the limited personal deemed-OVD utility route has this regulatory freshness window.
 if(freshness&&issued){const limit=new Date(issued+'T00:00:00Z');const originalDay=limit.getUTCDate();limit.setUTCDate(1);limit.setUTCMonth(limit.getUTCMonth()+2);const last=new Date(Date.UTC(limit.getUTCFullYear(),limit.getUTCMonth()+1,0)).getUTCDate();limit.setUTCDate(Math.min(originalDay,last));const expiry=limit.toISOString().slice(0,10);if(expiry<today)throw new Problem(400,'document_too_old','Personal deemed-OVD utility evidence must be no more than two months old');/* Freshness is checked at upload/submission, not an automatic expiry of established KYC. */}
 const requested=date(input.expires_on,'test validity');
 if(synthetic&&requested)effective=effective&&effective<requested?effective:requested;
 if(effective&&effective<=today)throw new Problem(400,'document_too_old','Replace expired evidence');
 return {document_type:type,expires_on:effective,issued_on:issued??null,document_expires_on:printed??null,validity_policy:evidencePolicy,validity_basis:synthetic?'SIMULATED_TEST_VALIDITY':freshness?'PERSONAL_DEEMED_OVD_FRESHNESS_AT_SUBMISSION':printed?'DOCUMENT_EXPIRY':'NO_ASSUMED_EXPIRY'};
}
export function canReuse(p:KycProfile,source:{kind:string;subject_id:string},target:{kind:string;subject_id:string}){
 if(!requirements(p).some(r=>r.kind===target.kind&&r.subject_id===target.subject_id))return false;
 if(source.kind==='IDENTITY'&&target.kind==='ADDRESS'&&source.subject_id===target.subject_id){const person=p.persons.find(x=>x.id===source.subject_id);return Boolean(person?.address&&['PASSPORT','DRIVING_LICENSE','VOTER_ID'].includes(person.identity_type??''));}
 if((source.subject_id==='business'||target.subject_id==='business')&&!['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type))return false;
 if(source.kind!==target.kind||!['PAN','ADDRESS'].includes(target.kind)||source.subject_id===target.subject_id)return false;
 const a=expectedFields(p,source.kind,source.subject_id),b=expectedFields(p,target.kind,target.subject_id);
 return Object.keys(a).length>0&&Object.keys(a).every(k=>normal(a[k]??'')===normal(b[k]??''))&&Object.keys(a).length===Object.keys(b).length;
}
export function documentProcessing(status:string,findings:string[],jobStatus?:string){
 if(status==='SUPERSEDED')return 'REPLACED';
 if(status==='REJECTED')return 'REJECTED';
 if(jobStatus==='ERROR')return 'PROCESSING_UNAVAILABLE';
 if(jobStatus==='FAILED'||findings.length&&status==='READY')return 'NEEDS_ATTENTION';
 if(jobStatus==='RUNNING')return 'SECURITY_CHECKS_RUNNING';
 if(status==='READY')return 'SECURITY_CHECKS_COMPLETE';
 return jobStatus==='QUEUED'?'AWAITING_SECURITY_CHECKS':'UPLOADED_AWAITING_SUBMISSION';
}
