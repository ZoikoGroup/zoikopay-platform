import {canonical,hash} from '@zoiko/shared-kernel';
import type {KycProfile} from '../domain/kyc.js';
export const bankBinding=(merchant:string,submission:number,p:KycProfile)=>hash(canonical({merchant,submission,holder:p.bank.holder.trim().toUpperCase(),account:p.bank.account.trim(),ifsc:p.bank.ifsc.trim().toUpperCase()}));
/** Presentation of persisted evidence, never an activation or authenticity decision. */
export function bankVerification(p:KycProfile,a:{merchant_id:string;submitted_version:number|null},jobs:{id:unknown;kind:unknown;status:unknown;submission_version:unknown;result:unknown}[],proofFailure:string|null,now=Date.now()){
 const masked_account=p.bank.account?'••••'+p.bank.account.slice(-4):null;
 const base={masked_account,ifsc_provided:Boolean(p.bank.ifsc),live_settlement_enabled:false,settlement_activation:'RESTRICTED',source:'NOT_VERIFIED',account_ownership_confirmed:false};
 if(!p.bank.account||!p.bank.ifsc||!p.bank.holder)return {...base,status:'NOT_PROVIDED',reason:'Complete settlement account details.'};
 const synthetic=p.bank.account.startsWith('TESTBANK_')&&p.bank.ifsc.startsWith('TESTIFSC_');
 if(!synthetic&&(!/^\d{6,20}$/.test(p.bank.account)||!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(p.bank.ifsc)))return {...base,status:'FAILED',reason:'Correct the account number or IFSC format.'};
 const job=jobs.find(j=>j.kind==='BANK'&&j.submission_version===a.submitted_version),r=(job?.result??{}) as Record<string,unknown>;
 if(!job)return {...base,status:'PROVIDED',reason:'Details saved; ownership verification has not completed.'};
 const common={...base,job_id:job.id,source:r.source??r.provider??'NOT_VERIFIED',reference:r.reference??null,checked_at:r.checked_at??null,submission_version:a.submitted_version};
 if(['QUEUED','WAITING','RUNNING'].includes(String(job.status)))return {...common,status:job.status==='RUNNING'?'PROCESSING':'PENDING',reason:'Awaiting the account-bound verification result.'};
 if(typeof r.verified_until==='string'&&Date.parse(r.verified_until)<=now)return {...common,status:'EXPIRED',reason:'A fresh account-ownership check is required.'};
 if(job.status==='FAILED')return {...common,status:'FAILED',reason:'Account verification did not pass. Review the submitted details.'};
 if(job.status==='PASSED'&&r.provider==='ZOIKO_MOCK')return {...common,status:'SIMULATED',reason:'Local simulator only; this does not verify a real bank account.'};
 if(job.status==='PASSED'&&r.source==='PROVIDER_SANDBOX'&&!proofFailure&&r.bank_binding===bankBinding(a.merchant_id,a.submitted_version!,p))return {...common,status:'SANDBOX_VERIFIED',reason:'Account-bound provider sandbox response recorded; no live settlement authorization.'};
 return {...common,status:'BLOCKED_EXTERNAL_DEPENDENCY',reason:'Current authorized account verification is required; an upload or format check is insufficient.'};
}
