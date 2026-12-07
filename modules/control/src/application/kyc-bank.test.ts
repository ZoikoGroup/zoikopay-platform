import {it,expect} from 'vitest';
import {bankVerification,bankBinding} from './kyc-bank.js';
import type {KycProfile} from '../domain/kyc.js';
const p={bank:{holder:'Fictional Business',account:'1234567890',ifsc:'YESB0000001'}} as KycProfile,a={merchant_id:'mer_test',submitted_version:2};
const job=(status:string,result:object={},submission_version=2)=>[{id:'job_bank',kind:'BANK',status,submission_version,result}];
it('separates provided, pending, failed and blocked bank evidence without enabling settlement',()=>{
 expect(bankVerification(p,a,[],null)).toMatchObject({status:'PROVIDED',masked_account:'••••7890',live_settlement_enabled:false});
 for(const state of ['QUEUED','WAITING'])expect(bankVerification(p,a,job(state),null).status).toBe('PENDING');
 expect(bankVerification(p,a,job('RUNNING'),null).status).toBe('PROCESSING');expect(bankVerification(p,a,job('FAILED'),null).status).toBe('FAILED');
 expect(bankVerification(p,a,job('INCONCLUSIVE',{code:'provider_credentials_missing'}),null).status).toBe('BLOCKED_EXTERNAL_DEPENDENCY');
});
it('requires exact account/submission binding and provider receipt, preserving simulated provenance',()=>{
 const result={source:'PROVIDER_SANDBOX',provider:'CASHFREE_SANDBOX',bank_binding:bankBinding(a.merchant_id,2,p)};
 expect(bankVerification(p,a,job('PASSED',result),null).status).toBe('SANDBOX_VERIFIED');
 expect(bankVerification(p,a,job('PASSED',result),'receipt_missing').status).toBe('BLOCKED_EXTERNAL_DEPENDENCY');
 expect(bankVerification({...p,bank:{...p.bank,account:'9876543210'}},a,job('PASSED',result),null).status).toBe('BLOCKED_EXTERNAL_DEPENDENCY');
 expect(bankVerification(p,a,job('PASSED',result,1),null).status).toBe('PROVIDED');
 expect(bankVerification(p,a,job('PASSED',{provider:'ZOIKO_MOCK',simulated:true}),null).status).toBe('SIMULATED');
 expect(bankVerification(p,a,job('PASSED',{...result,verified_until:'2020-01-01'}),null).status).toBe('EXPIRED');
});
