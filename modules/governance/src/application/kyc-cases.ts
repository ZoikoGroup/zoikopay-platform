import {sql,id,hash,canonical,assertIdempotency,Problem,type Database,type RequestContext} from '@zoiko/shared-kernel';
export interface KycCaseContext {application_id:string;application_version:number;submission_version:number|null;context_digest:string;match_type:'EXACT_REFERENCE';match_count:number;maker:boolean}
const roles=['compliance_reviewer','compliance_approver','payops_analyst','payops_approver'];
const dispositions=['CONFIRMED_DUPLICATE','FALSE_POSITIVE','RELATED_LEGITIMATE_IDENTITY','ADDITIONAL_INFORMATION_REQUIRED','ESCALATED'];
const mask=(s:string)=>s.replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi,'[masked PAN]').replace(/\b\d{6,}\b/g,'[masked number]').replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g,'[masked email]');
/** The disposition records an investigation; it cannot waive evidence or release payment holds. */
export async function reviewKycCase(db:Database,ctx:RequestContext,basis:KycCaseContext,input:Record<string,unknown>,requestKey?:string){
 if(ctx.actor.credential!=='oidc'||!roles.includes(ctx.actor.role)||basis.maker)throw new Problem(403,'maker_checker','An independent authorized KYC reviewer is required');
 const key=assertIdempotency(requestKey),action=String(input.action??''),reason=typeof input.reason==='string'?input.reason.trim():'';
 if(!['open','claim','note','propose','confirm','escalate','request_information'].includes(action)||reason.length<5||reason.length>2000)throw new Problem(400,'case_reason_required','Choose an action and provide a documented reason');
 if(!basis.match_count)throw new Problem(409,'investigation_not_required','No current exact-reference duplicate is recorded');
 await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.actor.tenantId+':kyc-case:'+basis.application_id},0))`);
 const digest=hash(canonical({basis:{...basis,maker:undefined},input}));
 let row=(await db.execute(sql`SELECT * FROM governance.cases WHERE resource=${basis.application_id} AND reason='KYC_DUPLICATE_IDENTITY' FOR UPDATE`)).rows[0];
 if(row){const prior=(await db.execute(sql`SELECT request_hash,response FROM governance.case_history WHERE case_id=${String(row.id)} AND request_key=${key}`)).rows[0];if(prior){if(prior.request_hash!==digest)throw new Problem(409,'idempotency_conflict','This key belongs to a different investigation command');return prior.response;}}
 if(!row){if(action!=='open')throw new Problem(409,'case_missing','Open the investigation first');row=(await db.execute(sql`INSERT INTO governance.cases(id,tenant_id,resource,reason,opened_by,context) VALUES(${id('case')},${ctx.actor.tenantId},${basis.application_id},'KYC_DUPLICATE_IDENTITY',${ctx.actor.sub},${JSON.stringify({...basis,maker:undefined})}::jsonb) RETURNING *`)).rows[0]!;}
 else{
  if(input.version!==row.version)throw new Problem(409,'case_version_conflict','Refresh the investigation before deciding');
  const old=row.context as KycCaseContext;
  if((old.context_digest!==basis.context_digest||old.application_version!==basis.application_version)&&action!=='open')throw new Problem(409,'case_evidence_changed','Application or evidence changed. Reopen and investigate the current version.');
 }
 const current=row.context as KycCaseContext;
 let owner=row.owner,status=String(row.status),proposer=row.proposed_by,proposal=row.proposed_resolution,decider=row.decided_by,resolution=row.resolution;
 if(action==='open'){status='OPEN';owner=null;proposal=null;proposer=null;decider=null;resolution=null;}
 else if(action==='claim'){if(owner&&owner!==ctx.actor.sub)throw new Problem(409,'case_assigned','Another reviewer owns this case');owner=ctx.actor.sub;status='ASSIGNED';}
 else if(action==='confirm'){
  if(ctx.actor.role!=='compliance_approver'||!proposal||!proposer||proposer===ctx.actor.sub||row.opened_by===ctx.actor.sub)throw new Problem(403,'independent_case_checker_required','A different compliance approver must confirm the documented disposition');
  if(status!=='PROPOSED')throw new Problem(409,'case_not_proposed','A current disposition proposal is required');
  status='RESOLVED_WITH_HOLD';decider=ctx.actor.sub;resolution=proposal;
 }else{
  if(owner!==ctx.actor.sub)throw new Problem(403,'case_owner_required','Claim this case before recording findings');
  if(action==='propose'){if(!dispositions.includes(String(input.disposition)))throw new Problem(400,'case_disposition_required','Select a supported investigation disposition');status='PROPOSED';proposal=String(input.disposition);proposer=ctx.actor.sub;}
  if(action==='escalate'){status='ESCALATED';proposal=null;proposer=null;owner=null;}
  if(action==='request_information'){status='INFORMATION_REQUIRED';proposal=null;proposer=null;}
 }
 const version=Number(row.version)+1,context={...basis,maker:undefined};
 await db.execute(sql`UPDATE governance.cases SET version=${version},context=${JSON.stringify(context)}::jsonb,owner=${owner??null},status=${status},proposed_by=${proposer??null},proposed_resolution=${proposal??null},decided_by=${decider??null},resolution=${resolution??null} WHERE id=${String(row.id)}`);
 const response={id:row.id,version,status,application_id:basis.application_id,payment_hold_released:false,live_enabled:false};
 await db.execute(sql`INSERT INTO governance.case_history(id,tenant_id,case_id,actor,action,case_version,correlation_id,request_key,request_hash,detail,response) VALUES(${id('ch')},${ctx.actor.tenantId},${String(row.id)},${ctx.actor.sub},${action},${version},${ctx.traceId},${key},${digest},${JSON.stringify({reason:mask(reason),disposition:proposal??null,previous_status:row.status,previous_context_digest:current?.context_digest,context,authority:ctx.actor.role,payment_hold_released:false})}::jsonb,${JSON.stringify(response)}::jsonb)`);
 return response;
}
