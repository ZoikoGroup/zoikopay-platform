/** Presentation states preserve raw persisted worker states and never create a pass. */
export function verificationState(status:string,result:unknown,now=Date.now()):string{
 const r=(result&&typeof result==='object'?result:{}) as Record<string,unknown>,code=String(r.code??'');
 if(status==='PASSED'&&typeof r.verified_until==='string'&&Date.parse(r.verified_until)<=now)return 'EXPIRED';
 if(status==='PASSED'||status==='FAILED')return status;
 if(status==='QUEUED')return 'QUEUED';
 if(status==='RUNNING')return 'IN_PROGRESS';
 if(/unknown|inquiry_pending|uncertain/.test(code))return 'UNKNOWN';
 if(/not_configured|unavailable|credentials|not_authorized|not_entitled|consent_required|sandbox_access_required|provider_product_not_enabled|provider_level_not_enabled/.test(code))return 'UNAVAILABLE';
 if(status==='WAITING')return 'IN_PROGRESS';
 if(status==='INCONCLUSIVE'||status==='ERROR')return 'MANUAL_REVIEW';
 return 'NOT_STARTED';
}
