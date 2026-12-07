import {sql,type Database} from '@zoiko/shared-kernel';
/** Verify persisted external evidence in three bounded reads, never one query per check. */
export async function providerProofFailure(db:Database,application:string,submission:number):Promise<string|null>{
 const jobs=(await db.execute(sql`SELECT id,kind,request_id,result FROM control.kyc_jobs WHERE application_id=${application} AND submission_version=${submission} AND status='PASSED' AND (result->>'source'='PROVIDER_SANDBOX' OR result->>'provider' IN ('CASHFREE_SANDBOX','SUMSUB_SANDBOX'))`)).rows;
 if(!jobs.length)return null;
 const direct=(await db.execute(sql`SELECT e.job_id,e.evidence,c.scopes FROM control.kyc_external_attempts e JOIN control.kyc_external_consents c ON c.tenant_id=e.tenant_id AND c.id=e.consent_id WHERE e.application_id=${application} AND e.submission_version=${submission} AND e.provider='CASHFREE_SANDBOX' AND e.state='COMPLETE' AND c.application_id=e.application_id AND c.submission_version=e.submission_version AND c.provider=e.provider AND c.revoked_at IS NULL AND c.granted_at<=e.started_at AND c.expires_at>e.started_at`)).rows;
 const hosted=(await db.execute(sql`SELECT s.id,s.generation,s.evidence,c.scopes FROM control.kyc_provider_sessions s JOIN control.kyc_external_consents c ON c.tenant_id=s.tenant_id AND c.id=s.consent_id WHERE s.application_id=${application} AND s.submission_version=${submission} AND s.provider='SUMSUB_SANDBOX' AND s.state='COMPLETE' AND s.report_cipher IS NOT NULL AND c.application_id=s.application_id AND c.submission_version=s.submission_version AND c.provider=s.provider AND c.revoked_at IS NULL`)).rows;
 for(const job of jobs){
  const r=job.result as Record<string,unknown>;
  if(r.source!=='PROVIDER_SANDBOX'||r.environment!=='sandbox'||r.assurance!=='SANDBOX_TEST_ONLY'||r.simulated!==true||r.live_eligible!==false||typeof r.reference!=='string'||!r.reference||r.request_id!==job.request_id)return 'provider_evidence_provenance_invalid';
  if(r.provider==='CASHFREE_SANDBOX'){
   if(typeof r.responseDigest!=='string'||!/^[a-f0-9]{64}$/.test(r.responseDigest))return 'provider_evidence_digest_missing';
   const receipt=direct.find(e=>e.job_id===job.id),e=receipt?.evidence as Record<string,unknown>|undefined;
   if(!e||e.reference!==r.reference||e.responseDigest!==r.responseDigest||e.outcome!=='PASSED'||e.requestId!==job.request_id||!Array.isArray(receipt?.scopes)||!receipt.scopes.includes(job.kind))return 'provider_dispatch_receipt_missing_or_invalid';
  }else if(r.provider==='SUMSUB_SANDBOX'){
   if(typeof r.response_digest!=='string'||!/^[a-f0-9]{64}$/.test(r.response_digest)||typeof r.session_id!=='string')return 'provider_evidence_digest_missing';
   const receipt=hosted.find(s=>s.id===r.session_id),e=receipt?.evidence as Record<string,unknown>|undefined;
   if(!e||receipt?.generation!==r.session_generation||e.reference!==r.reference||e.response_digest!==r.response_digest||!Array.isArray(receipt?.scopes)||!receipt.scopes.includes(job.kind))return 'provider_capture_receipt_missing_or_invalid';
  }else return 'provider_evidence_provenance_invalid';
 }
 return null;
}
