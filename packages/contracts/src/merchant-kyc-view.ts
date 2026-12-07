/** Public presentation only. Never use these views to decide eligibility or alter stored evidence. */
export const internalKycRoles=['compliance_reviewer','compliance_approver','payops_analyst','payops_approver'] as const;
export const canViewInternalKyc=(role?:string)=>internalKycRoles.some(value=>value===role);
export const isMerchantRole=(role?:string)=>Boolean(role?.startsWith('merchant_'));
export const merchantHistoryActions=['application.created','profile.updated','document.uploaded','document.reused','application.submitted','application.remediation_requested','verification.queued','review.ready','review.request_information','review.approve','review.reject','review.suspend','capability.decision','external_consent.granted','external_consent.revoked','ckycr.consent_granted','ckycr.consent_revoked'] as const;
const record=(value:unknown):value is Record<string,unknown>=>Boolean(value&&typeof value==='object'&&!Array.isArray(value));
const copy=(value:unknown):unknown=>Array.isArray(value)?value.map(copy):record(value)?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,copy(v)])):value;
const privateKeys=new Set(['provider_registry','bank_binding','session_generation','risk','risk_snapshot','risk_level','risk_score','risk_category','risk_categories','risk_flags','riskFlags','riskLabels','risk_labels','risk_reason','risk_reasons','score','flags','assessment','investigation','investigation_flags','investigation_signals','decision_snapshot','decision_digest','previous_decision_id','assigned_reviewer','reviewer_workload','review_escalated','level_name','field_reviews','verification_plan','verification_readiness','enhanced_due_diligence','ownership_context']);
const applicationFields=new Set(['id','merchant_id','status','version','submitted_version','policy_version','onboarding_policy','onboarding_policy_refresh_required','payment_capabilities','reverification_hold','approval_integrity','decision_history','ownership_scope','ckycr','evidence_policy','approval_assurance','real_verification_complete','external_verification','provider_sessions','verification_adapters','submission_issues','remediation','profile','requirements','documents','jobs','attempt_history','history','environment','simulated','live_enabled','bank_verification','policy_governance']);
const listFields=new Set(['id','merchant_id','status','version','policy_version','created_at','updated_at','required_assurance','legal_name','approval_integrity','assurance','real_verification_complete']);
const operationalCodes=new Set(['provider_credentials_missing','sumsub_sandbox_access_required','verification_provider_not_configured','provider_product_not_enabled','document_scanner_unavailable','document_ocr_unavailable','verification_timeout','verification_unavailable','provider_result_unknown','provider_timeout','provider_temporarily_unavailable','provider_retry_exhausted','document_review_required']);
const documentFinding=(value:unknown)=>typeof value==='string'&&(value==='unreadable_document'||value==='manual_field_confirmation_required'||/^mismatch:(name|legal_name|tax_pan|address|holder|account|ifsc|registration_id|gstin|identity_reference)$/.test(value));
export function merchantHistoryRow<T>(value:T):T{
 if(!record(value))return value;
 const action=String(value.action??'');
 const detail=record(value.detail)?value.detail:{};
 const allowed=['document_id','document_ids','correction_document_ids','source_document_id','kind','subject_id','version','submission_version','policy_version','evidence_policy','environment','simulated','assurance','real_verification_complete','live_enabled','capability','status'];
 const safe=Object.fromEntries(allowed.filter(k=>Object.hasOwn(detail,k)).map(k=>[k,copy(detail[k])]));
 const reasons:Record<string,string>={'review.request_information':'Please update the requested information and replace the identified documents, then resubmit.','review.approve':'Sandbox approval recorded. Live payments remain disabled.','review.reject':'This application was not approved. Contact support for the next steps.','review.suspend':'Payment access is restricted. Contact support for the next steps.','application.remediation_requested':'Application reopened for updated information.'};
 if(reasons[action])safe.reason=reasons[action];
 return {...Object.fromEntries(['id','actor','action','at','application_version'].filter(k=>Object.hasOwn(value,k)).map(k=>[k,copy(value[k])])),detail:safe} as T;
}
function history(values:unknown){return Array.isArray(values)?values.filter(x=>record(x)&&merchantHistoryActions.some(action=>action===x.action)).map(merchantHistoryRow):[];}
function resultView(value:unknown){
 if(!record(value))return value;
 const keys=['provider','source','simulated','environment','assurance','checked_at','verified_until','request_id'];
 const out=Object.fromEntries(keys.filter(k=>Object.hasOwn(value,k)).map(k=>[k,copy(value[k])]));
 if(typeof value.reference==='string'&&/^[a-zA-Z0-9_.:-]{1,150}$/.test(value.reference))out.reference=value.reference;
 if(typeof value.code==='string')out.code=operationalCodes.has(value.code)?value.code:value.outcome==='PASSED'?'verification_completed':'verification_review_required';
 if(Array.isArray(value.findings))out.findings=value.findings.filter(documentFinding);
 return out;
}
function project(value:unknown,key=''):unknown{
 if(value instanceof Date)return value.toISOString();
 if(Array.isArray(value))return value.map(x=>project(x));
 if(!record(value))return value;
 // Declared business/risk-profile inputs are the merchant's own information, not internal assessment.
 if(key==='profile')return copy(value);
 const out:Record<string,unknown>={};
 const allow=typeof value.id==='string'&&value.id.startsWith('ka_')?(record(value.profile)?applicationFields:typeof value.legal_name==='string'&&typeof value.merchant_id==='string'?listFields:undefined):undefined;
 for(const [k,v]of Object.entries(value)){
  if(allow&&!allow.has(k))continue;
  if(privateKeys.has(k))continue;
  if(k==='history'||k==='decision_history'){out[k]=history(v);continue;}
  if(k==='attempt_history'){out[k]=[];continue;}
  if(k==='result'||k==='evidence'){out[k]=resultView(v);continue;}
  if(k==='findings'){out[k]=Array.isArray(v)?v.filter(documentFinding):[];continue;}
  if(k==='scan')continue;
  if(k==='bank_verification'&&record(v)){out[k]={...project(v) as object,reason:v.status==='SIMULATED'?'Local simulator only; this does not verify a real bank account.':v.status==='SANDBOX_VERIFIED'?'Account-bound provider sandbox response recorded; live settlement remains disabled.':'Complete the requested bank details and await current authorized ownership verification. Live settlement remains disabled.'};continue;}
  if(k==='ckycr'&&record(v)){out[k]={...project(v) as object,reason:'Authorized reporting-entity credentials and access are required for CKYCR retrieval.'};continue;}
  if(k==='attempts'&&Array.isArray(v)){out[k]=[];continue;}
  if(k==='reason'||k==='note'||k==='notes'||k==='comments'||k==='comment')continue;
  if(k==='approval_integrity'&&typeof v==='string'){out[k]=v==='BOUND_SANDBOX_DECISION'?v:'REVIEW_REQUIRED';continue;}
  if(k==='approval_integrity'&&record(v)){out[k]={status:v.status==='BOUND_SANDBOX_DECISION'?v.status:'REVIEW_REQUIRED',real_verification_complete:false};continue;}
  if(k==='reverification_hold'&&record(v)){out[k]={classification:'REVERIFICATION_REQUIRED',reason:'Additional verification and independent review are required. Live payments remain disabled.'};continue;}
  if(k==='correction_request'&&record(v)){out[k]={document_ids:copy(v.document_ids??[]),reason:'Please update the requested information and replace the identified documents, then resubmit.'};continue;}
  if(k==='payment_capabilities'&&Array.isArray(v)){out[k]=v.map(item=>record(item)?{...project(item) as object,reason:item.authorization_required?'Separate authorization is required. This capability remains restricted.':item.sandbox_enabled?'Approved for the local simulator only. Live payments remain disabled.':'Complete the requested information and await an independent capability decision.'}:item);continue;}
  out[k]=project(v,k);
 }
 return out;
}
/** Redacts a response copy; immutable history, risk engines and approval material stay untouched. */
export function merchantKycView<T>(value:T):T{
 const out=project(value);
 if(record(out)&&Array.isArray(out.items)&&out.items.some(x=>record(x)&&Object.hasOwn(x,'action')))out.items=history(out.items);
 return out as T;
}
/** Keep private eligibility explanations in the audit log, not merchant-facing errors. */
export function merchantProblem<T>(value:T):T{
 if(!record(value))return value;
 const type=String(value.type??''),title=String(value.title??'');
 if(/risk|screening|sanction|investigat|duplicate_identity|escalat|enhanced_approval|capability_not_available/i.test(type+' '+title))return {...value,type:'urn:zoikopay:problem:application_review_required',title:'Processing is unavailable while this application is reviewed. Complete any requested information or contact support.'} as T;
 return value;
}
