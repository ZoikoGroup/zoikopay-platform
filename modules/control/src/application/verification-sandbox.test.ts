import {describe,it,expect,vi} from 'vitest';
import {CashfreeSandboxAdapter,type VerificationRequest} from './verification-sandbox.js';
const request=():VerificationRequest=>({tenant:'tenant_test',application:'application_test',version:1,requestId:'req_test',kind:'PAN',consent:{provider:'CASHFREE_SANDBOX',purpose:'MERCHANT_KYC',actor:'merchant_test',grantedAt:new Date(Date.now()-1000).toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),testDataOnly:true},fields:{pan:'ABCPV1234D',name:'John Doe'}});
function setup(options:{credentials?:boolean;fixture?:boolean;auditFailure?:boolean;response?:Response}={}){
 const transport=vi.fn(async(_input:Parameters<typeof fetch>[0],_init?:Parameters<typeof fetch>[1])=>(void _input,void _init,options.response??new Response(JSON.stringify({pan:'ABCPV1234D',valid:true,pan_status:'VALID',registered_name:'John Doe',name_match_result:'DIRECT_MATCH',reference_id:123}))));
 const audit=vi.fn(async()=>{if(options.auditFailure)throw new Error('database unavailable');});
 const adapter=new CashfreeSandboxAdapter({credentials:options.credentials===false?undefined:{clientId:'offline-test',clientSecret:'offline-secret'},authorizedTenants:['tenant_test'],authorizedFixture:()=>options.fixture!==false,audit,transport:transport as typeof fetch});return {adapter,transport,audit};
}
describe('external verification sandbox boundary (offline contracts only)',()=>{
 it('never elevates a provider sandbox match into successful KYC',async()=>{const s=setup();const result=await s.adapter.verify(request());expect(result).toMatchObject({outcome:'INCONCLUSIVE',source:'PROVIDER_SANDBOX',providerOutcome:'MATCH'});expect(JSON.stringify(result)).not.toContain('John Doe');expect(s.audit).toHaveBeenCalledTimes(2);expect(s.transport.mock.calls[0]?.[0]).toBe('https://sandbox.cashfree.com/verification/pan');});
 it.each(['tenant','consent','fixture','credentials','unsupported'] as const)('blocks %s without sending data',async gate=>{const s=setup({credentials:gate!=='credentials',fixture:gate!=='fixture'}),r=request();if(gate==='tenant')r.tenant='other';if(gate==='consent')r.consent.testDataOnly=false;if(gate==='unsupported')r.kind='LIVENESS';expect((await s.adapter.verify(r)).source).toBe('UNAVAILABLE');expect(s.transport).not.toHaveBeenCalled();});
 it('does not disclose data if durable audit fails',async()=>{const s=setup({auditFailure:true});await expect(s.adapter.verify(request())).rejects.toThrow();expect(s.transport).not.toHaveBeenCalled();});
 it('keeps malformed responses inconclusive',async()=>{const s=setup({response:new Response('bad json')});expect((await s.adapter.verify(request())).code).toBe('provider_transport_or_response_unknown');expect(s.transport).toHaveBeenCalledTimes(1);});
 it('does not retry rate limited POST requests automatically',async()=>{const s=setup({response:new Response('secret response',{status:429})});expect((await s.adapter.verify(request())).code).toBe('provider_rate_limited');expect(s.transport).toHaveBeenCalledTimes(1);});
 it('does not accept partial name matches',async()=>{const s=setup({response:new Response(JSON.stringify({valid:true,pan_status:'VALID',pan:'ABCPV1234D',registered_name:'Someone Else',name_match_result:'GOOD_PARTIAL_MATCH'}))});expect((await s.adapter.verify(request())).providerOutcome).toBe('REVIEW');});
});

describe('Cashfree documented core response contracts (offline fixtures)',()=>{
 it.each([
  {kind:'GST' as const,fields:{gstin:'29AAICP2912R1ZR',name:'Test Company'},data:{valid:true,gst_in_status:'Active',GSTIN:'29AAICP2912R1ZR',legal_name_of_business:'Test Company'},path:'/gstin'},
  {kind:'BUSINESS' as const,fields:{cin:'U72900KA2015PTC082988',name:'Test Company'},data:{status:'VALID',cin_status:'ACTIVE',cin:'U72900KA2015PTC082988',company_name:'Test Company',verification_id:'req_test'},path:'/cin'},
  {kind:'BANK' as const,fields:{account:'26291800001191',ifsc:'YESB0000001',name:'Test Person'},data:{account_status:'VALID',account_status_code:'ACCOUNT_IS_VALID',name_at_bank:'Test Person',name_match_result:'DIRECT_MATCH'},path:'/bank-account/sync'},
 ])('maps $kind without declaring real verification success',async sample=>{
  const s=setup({response:new Response(JSON.stringify({...sample.data,reference_id:123}))}),r={...request(),kind:sample.kind,fields:Object.fromEntries(Object.entries(sample.fields).filter((entry):entry is [string,string]=>typeof entry[1]==='string'))} as VerificationRequest;
  expect(await s.adapter.verify(r)).toMatchObject({providerOutcome:'MATCH',outcome:'INCONCLUSIVE',source:'PROVIDER_SANDBOX'});
  expect(s.transport.mock.calls[0]?.[0]).toBe('https://sandbox.cashfree.com/verification'+sample.path);
 });
 it('does not convert a negative provider response into a passing result',async()=>{const s=setup({response:new Response(JSON.stringify({valid:false,reference_id:123,pan:'ABCPV1234D'}))});expect(await s.adapter.verify(request())).toMatchObject({providerOutcome:'NO_MATCH',outcome:'INCONCLUSIVE'});});
 it('bounds provider response size',async()=>{const s=setup({response:new Response(' '.repeat(65537))});expect((await s.adapter.verify(request())).code).toBe('provider_transport_or_response_unknown');});
 it('refuses an expired disclosure consent',async()=>{const s=setup(),r=request();r.consent.expiresAt=new Date(Date.now()-1000).toISOString();expect((await s.adapter.verify(r)).code).toBe('external_consent_required');expect(s.transport).not.toHaveBeenCalled();});
});
