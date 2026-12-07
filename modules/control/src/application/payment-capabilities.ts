import {sql,type Database} from '@zoiko/shared-kernel';
import {providerProofFailure} from './provider-proof.js';
import {onboardingSubmissionFailure,approvalBindingFailure,legacyReverificationFailure} from './kyc-binding.js';
import type {KycProfile} from '../domain/kyc.js';
export const paymentCapabilityLabels={CARD_PAYMENTS:'Card payments',WEB_CHECKOUT:'Website checkout',CROSS_BORDER:'Cross-border payments'} as const;
export async function capabilityApprovalFailure(db:Database,a:{id:string;status:string;submitted_version:number|null}){
 if((await db.execute(sql`SELECT governance.kyc_case_hold(current_setting('app.tenant_id'),${a.id}) AS held`)).rows[0]?.held)return 'merchant_investigation_hold';
 if(a.status!=='APPROVED'||!a.submitted_version)return 'merchant_kyc_not_approved';
 const failure=await onboardingSubmissionFailure(db,a.id,a.submitted_version)??await approvalBindingFailure(db,a.id,a.submitted_version)??await legacyReverificationFailure(db,a.id,a.submitted_version)??await providerProofFailure(db,a.id,a.submitted_version);if(failure)return failure;
 const expired=(await db.execute(sql`SELECT id FROM control.kyc_documents WHERE application_id=${a.id} AND status<>'SUPERSEDED' AND (status<>'READY' OR expires_on<=CURRENT_DATE) UNION ALL SELECT id FROM control.kyc_jobs WHERE application_id=${a.id} AND submission_version=${a.submitted_version} AND (status<>'PASSED' OR (result->>'verified_until')::timestamptz<=now()) LIMIT 1`)).rows;
 if(expired.length)return 'merchant_kyc_evidence_invalid';
 const revoked=(await db.execute(sql`SELECT id FROM control.kyc_external_consents WHERE application_id=${a.id} AND submission_version=${a.submitted_version} AND revoked_at IS NOT NULL LIMIT 1`)).rows;
 return revoked.length?'merchant_provider_consent_revoked':null;
}
/** Separate, append-only capability decisions; never infer activation from profile selections. */
export async function paymentCapabilities(db:Database,a:{id:string;status:string;submitted_version:number|null},p:KycProfile){
 const decisions=(await db.execute(sql`SELECT DISTINCT ON (detail->>'capability') actor,detail,at FROM control.kyc_history WHERE application_id=${a.id} AND action='capability.decision' AND detail->>'submission_version'=${String(a.submitted_version??0)} ORDER BY detail->>'capability',application_version DESC,at DESC`)).rows;
 const binding=await capabilityApprovalFailure(db,a);
 const cardGranted=p.due_diligence?.capabilities.includes('CARD_PAYMENTS')&&decisions.some(d=>{const detail=d.detail as Record<string,unknown>;return detail.capability==='CARD_PAYMENTS'&&detail.status==='APPROVED';});
 return Object.entries(paymentCapabilityLabels).map(([capability,label])=>{
  const requested=p.due_diligence?.capabilities.includes(capability as keyof typeof paymentCapabilityLabels)??false;
  const row=decisions.find(d=>(d.detail as Record<string,unknown>).capability===capability),detail=row?.detail as Record<string,unknown>|undefined;
  const status=!requested?'NOT_REQUESTED':capability==='CROSS_BORDER'?(detail?.status==='REJECTED'?'REJECTED':'RESTRICTED'):detail?.status==='REJECTED'?'REJECTED':detail?.status==='RESTRICTED'?'RESTRICTED':binding?(detail?.status==='APPROVED'?'RESTRICTED':['DRAFT','INFORMATION_REQUIRED'].includes(a.status)?'REQUESTED':'UNDER_REVIEW'):detail?.status??'REQUESTED';
  return {capability,label,requested,status,activation_status:requested&&status==='APPROVED'&&!binding&&capability!=='CROSS_BORDER'&&(capability!=='WEB_CHECKOUT'||cardGranted)?'ACTIVE':'RESTRICTED',activation_environment:'LOCAL_SIMULATOR',sandbox_enabled:requested&&status==='APPROVED'&&!binding&&capability!=='CROSS_BORDER'&&(capability!=='WEB_CHECKOUT'||cardGranted),live_enabled:false,provider_authorized:false,scope:'ZOIKO_SIMULATOR_ONLY',authorization_required:capability==='CROSS_BORDER',reason:capability==='CROSS_BORDER'?'Separate acquiring-provider authorization and compliance approval are not configured':binding??detail?.reason??'A separate capability decision is required',reviewer:row?.actor??null,decided_at:row?.at??null,submission_version:a.submitted_version};
 });
}
export async function capabilityExecutionFailure(db:Database,applicationId:string,submission:number,capability='CARD_PAYMENTS'){
 const row=(await db.execute(sql`SELECT detail FROM control.kyc_history WHERE application_id=${applicationId} AND action='capability.decision' AND detail->>'capability'=${capability} AND detail->>'submission_version'=${String(submission)} ORDER BY application_version DESC,at DESC LIMIT 1`)).rows[0];
 return (row?.detail as Record<string,unknown>|undefined)?.status==='APPROVED'&&capability!=='CROSS_BORDER'?null:'merchant_capability_not_approved';
}
