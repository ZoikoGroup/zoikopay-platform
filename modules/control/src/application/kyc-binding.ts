import {onboardingPolicyVersion} from '@zoiko/contracts';
import {canonical,hash,sql,type Database} from '@zoiko/shared-kernel';
/** Safe immutable decision material: identifiers and digests, never decrypted PII. */
export async function decisionMaterial(db:Database,applicationId:string,submission:number){
 const application=(await db.execute(sql`SELECT profile_cipher,policy_version FROM control.kyc_applications WHERE id=${applicationId}`)).rows[0];
 const evidence=(await db.execute(sql`SELECT id,application_version,kind,subject_id,content_hash,source_document_id,status,expires_on,validity_policy,document_type,issued_on,document_expires_on FROM control.kyc_documents WHERE application_id=${applicationId} AND status<>'SUPERSEDED' ORDER BY id`)).rows;
 const checks=(await db.execute(sql`SELECT id,kind,subject_id,document_id,request_id,submission_version,status,result FROM control.kyc_jobs WHERE application_id=${applicationId} AND submission_version=${submission} ORDER BY id`)).rows.map(({result,...safe})=>({...safe,result_digest:hash(canonical(result)),source:(result as Record<string,unknown>|null)?.source??(result as Record<string,unknown>|null)?.provider??'NOT_CONFIGURED'}));
 const snapshot={policy_version:application?.policy_version,profile_digest:hash(String(application?.profile_cipher)),submission_version:submission,evidence,checks};
 return {snapshot,digest:hash(canonical(snapshot))};
}
export async function approvalBindingFailure(db:Database,applicationId:string,submission:number){
 const row=(await db.execute(sql`SELECT detail FROM control.kyc_history WHERE application_id=${applicationId} AND action='review.approve' ORDER BY application_version DESC,at DESC LIMIT 1`)).rows[0];
 const detail=row?.detail as Record<string,unknown>|undefined;
 if(!detail?.decision_digest)return 'merchant_kyc_approval_binding_missing';
 if(detail.submission_version!==submission)return 'merchant_kyc_approval_submission_changed';
 return detail.decision_digest===(await decisionMaterial(db,applicationId,submission)).digest?null:'merchant_kyc_approval_evidence_changed';
}

/** An immutable legacy hold can only be satisfied by fresh provider evidence, never local simulation. */
export async function legacyReverificationFailure(db:Database,application:string,submission:number){
 const hold=(await db.execute(sql`SELECT application_id FROM control.kyc_reverification_holds WHERE application_id=${application}`)).rows[0];if(!hold)return null;
 const missing=(await db.execute(sql`SELECT id FROM control.kyc_jobs WHERE application_id=${application} AND submission_version=${submission} AND kind<>'DOCUMENT' AND (status<>'PASSED' OR coalesce(result->>'source','')<>'PROVIDER_SANDBOX') LIMIT 1`)).rows;
 const count=(await db.execute(sql`SELECT count(*)::int AS n FROM control.kyc_jobs WHERE application_id=${application} AND submission_version=${submission} AND kind<>'DOCUMENT'`)).rows[0];
 return missing.length||!Number(count?.n)?'legacy_authorized_reverification_required':null;
}

export async function onboardingSubmissionFailure(db:Database,applicationId:string,submission:number){
 const row=(await db.execute(sql`SELECT requirements_snapshot FROM control.kyc_submissions WHERE application_id=${applicationId} AND version=${submission}`)).rows[0];const requirements=row?.requirements_snapshot;
 return Array.isArray(requirements)&&requirements.length&&requirements.every(r=>r?.onboarding_policy_version===onboardingPolicyVersion)?null:'merchant_onboarding_policy_review_required';
}
