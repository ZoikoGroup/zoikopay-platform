import {cashfreeAuthHeaders,type CashfreeTwoFactor} from './cashfree-auth.js';
import {cashfreeProduct,mapCashfreeProduct,type CaptureImage} from './cashfree-products.js';
/** Fixed-host sandbox transport; invoked by the persisted external KYC job pipeline. */
import { createHash } from 'node:crypto';
import { openSync, fstatSync, readFileSync, closeSync, constants } from 'node:fs';

export type ExternalCheck = 'PAN'|'GST'|'BUSINESS'|'BANK'|'IDENTITY'|'SANCTIONS'|'LIVENESS'|'DOCUMENT_AUTHENTICITY'|'FACE_MATCH';
export interface VerificationRequest {
  tenant: string; application: string; version: number; requestId: string; kind: ExternalCheck;
  consent: { provider: string; purpose: 'MERCHANT_KYC'; actor: string; grantedAt: string; expiresAt: string; testDataOnly: boolean };
  fields: Record<string,string>;capture?:CaptureImage;comparison?:CaptureImage;
}
export interface ExternalEvidence {
  provider: string; environment: 'sandbox'; source: 'PROVIDER_SANDBOX'|'UNAVAILABLE';
  outcome: 'INCONCLUSIVE'; code: string; requestId: string; reference?: string; responseDigest?: string;
  providerOutcome?: 'MATCH'|'NO_MATCH'|'REVIEW';pending?:boolean; checkedAt: string;
}
export interface ExternalVerificationAdapter { readonly id: string; verify(request: VerificationRequest): Promise<ExternalEvidence> }
export interface AttemptAudit { requestId:string; tenant:string; application:string; version:number; kind:ExternalCheck; provider:string; event:'STARTED'|'COMPLETED'; code?:string }
interface Credentials { clientId:string; clientSecret:string }
export function loadVerificationCredentials(path:string): Credentials {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||(stat.mode&0o077)!==0||stat.size>8192||stat.uid!==process.getuid?.())throw new Error('verification_credentials_file_unsafe');
    let value:Partial<Credentials>;
    try{value=JSON.parse(readFileSync(fd,'utf8')) as Partial<Credentials>;}catch{throw new Error('verification_credentials_json_invalid');}
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('verification_credentials_invalid');
    if(typeof value.clientId!=='string'||typeof value.clientSecret!=='string'||!value.clientId.trim()||!value.clientSecret.trim()||value.clientId.length>512||value.clientSecret.length>512||/[\r\n]/.test(value.clientId+value.clientSecret))throw new Error('verification_credentials_invalid');
    return {clientId:value.clientId,clientSecret:value.clientSecret};
  }finally{closeSync(fd);}
}
/** Sandbox responses are test evidence, never an approval or authentic verification. */
export class CashfreeSandboxAdapter implements ExternalVerificationAdapter {
  readonly id='CASHFREE_SANDBOX';
  constructor(private readonly config:{twoFactor?:CashfreeTwoFactor;credentials?:Credentials; authorizedTenants:readonly string[]; authorizedFixture:(r:VerificationRequest)=>boolean; audit:(event:AttemptAudit)=>Promise<void>; transport?:typeof fetch}){}
  async verify(r:VerificationRequest,inquiryReference?:string):Promise<ExternalEvidence>{
    const base={provider:this.id,environment:'sandbox' as const,outcome:'INCONCLUSIVE' as const,requestId:r.requestId,checkedAt:new Date().toISOString()};
    const unavailable=(code:string):ExternalEvidence=>({...base,source:'UNAVAILABLE',code});
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(r.requestId)||!r.application||!Number.isSafeInteger(r.version)||r.version<1)return unavailable('invalid_request_context');
    if(!this.config.authorizedTenants.includes(r.tenant))return unavailable('tenant_not_authorized');
    const c=r.consent,now=Date.now();
    if(c.provider!==this.id||c.purpose!=='MERCHANT_KYC'||!c.actor||!c.testDataOnly||!Number.isFinite(Date.parse(c.grantedAt))||Date.parse(c.grantedAt)>now||!Number.isFinite(Date.parse(c.expiresAt))||Date.parse(c.expiresAt)<=now)return unavailable('external_consent_required');
    if(inquiryReference!==undefined&&(!['PAN','BANK'].includes(r.kind)||!/^\d{1,20}$/.test(inquiryReference)))return unavailable('provider_inquiry_unavailable');
    const product=cashfreeProduct(r);if(!product)return unavailable('provider_product_or_input_unavailable');
    if(!this.config.credentials)return unavailable('provider_credentials_missing');
    if(!this.config.authorizedFixture(r))return unavailable('authorized_provider_fixture_required');
    const metadata={requestId:r.requestId,tenant:r.tenant,application:r.application,version:r.version,kind:r.kind,provider:this.id};
    // Audit must persist before any disclosure. No raw identifiers or responses in audit events.
    await this.config.audit({...metadata,event:'STARTED'});
    let result:ExternalEvidence;
    try{
      const response=await (this.config.transport??fetch)('https://sandbox.cashfree.com/verification'+(inquiryReference?(r.kind==='PAN'?'/pan/'+inquiryReference:'/bank-account?reference_id='+inquiryReference):product.route),{method:inquiryReference?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{...cashfreeAuthHeaders(this.config.credentials.clientId,this.config.twoFactor),...(product.json?{'Content-Type':'application/json'}:{}),'x-client-id':this.config.credentials.clientId,'x-client-secret':this.config.credentials.clientSecret,...(['PAN','LIVENESS','FACE_MATCH'].includes(r.kind)?{'x-api-version':'2023-12-18'}:{})},...(inquiryReference?{}:{body:product.body})});
      if(!response.ok){await response.body?.cancel();result=unavailable(response.status===429?'provider_rate_limited':response.status===401||response.status===403?'provider_access_denied':response.status>=500?'provider_temporarily_unavailable':'provider_request_rejected');}
      else{
        const reader=response.body?.getReader();if(!reader)throw new Error('empty');let bytes=0;const chunks:Uint8Array[]=[];
        for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>65536){await reader.cancel();throw new Error('oversized');}chunks.push(value);}
        const raw=Buffer.concat(chunks),data=JSON.parse(raw.toString('utf8')) as Record<string,unknown>;
        if(!data||Array.isArray(data)||typeof data!=='object')throw new Error('schema');
        const {reference,providerOutcome}=mapCashfreeProduct(r,data);
        if(inquiryReference&&reference!==inquiryReference)throw new Error('provider_reference_mismatch');
        const pending=r.kind==='BANK'&&['RECEIVED','APPROVAL_PENDING','IN_PROCESS','PROCESSING','PARTIALLY_APPROVED'].includes(String(data.account_status));
        result={...base,source:'PROVIDER_SANDBOX',code:'sandbox_evidence_requires_review',providerOutcome,...(pending?{pending:true}:{}),responseDigest:createHash('sha256').update(raw).digest('hex'),...(/^[a-zA-Z0-9_-]{1,100}$/.test(reference)?{reference}:{})};
      }
    }catch{result=unavailable('provider_transport_or_response_unknown');}
    // No automatic POST retries: timeout can mean the provider accepted the request.
    await this.config.audit({...metadata,event:'COMPLETED',code:result.code});
    return result;
  }
}
