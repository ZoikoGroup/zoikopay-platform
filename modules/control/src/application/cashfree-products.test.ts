import {describe,it,expect} from 'vitest';
import {cashfreeProduct,mapCashfreeProduct} from './cashfree-products.js';
import {CashfreeSandboxAdapter,type VerificationRequest} from './verification-sandbox.js';
const base=():VerificationRequest=>({tenant:'ten_test',application:'ka_test',version:1,requestId:'request_test',kind:'IDENTITY',consent:{provider:'CASHFREE_SANDBOX',purpose:'MERCHANT_KYC',actor:'test',grantedAt:new Date(Date.now()-1000).toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),testDataOnly:true},fields:{name:'Fictional Person'}});
describe('extended Cashfree products: offline documented contracts only',()=>{
 it.each([
  {type:'VOTER_ID',fields:{reference:'ABC1234567'},response:{epic_number:'ABC1234567',name:'Fictional Person'},route:'/voter-id'},
  {type:'DRIVING_LICENSE',fields:{reference:'DL-FICTIONAL',dob:'1990-01-01'},response:{dl_number:'DL-FICTIONAL',dob:'1990-01-01',details_of_driving_licence:{name:'Fictional Person'}},route:'/driving-license'},
  {type:'PASSPORT',fields:{reference:'P-FICTIONAL',file_number:'FILE123',dob:'1990-01-01'},response:{file_number:'FILE123',dob:'1990-01-01',name:'Fictional Person'},route:'/passport'},
 ])('binds $type identity responses and rejects an unrelated request',sample=>{
  const r={...base(),fields:{...base().fields,...sample.fields,identity_type:sample.type}} as VerificationRequest;
  expect(cashfreeProduct(r)?.route).toBe(sample.route);
  const response={...sample.response,status:'VALID',reference_id:123,verification_id:r.requestId};
  expect(mapCashfreeProduct(r,response).providerOutcome).toBe('MATCH');
  expect(mapCashfreeProduct(r,{...response,verification_id:'unrelated'}).providerOutcome).toBe('REVIEW');
  expect(mapCashfreeProduct(r,{...response,reference_id:undefined}).providerOutcome).toBe('REVIEW');
 });
 it('matches Udyam only against the declared registration and name',()=>{
  const r={...base(),kind:'BUSINESS',fields:{registration_type:'UDYAM',udyam:'UDYAM-FICTIONAL',name:'Fictional Person'}} as VerificationRequest;
  expect(cashfreeProduct(r)?.route).toBe('/udyam');
  const d={status:'SUCCESS',verification_id:r.requestId,reference_id:123,udyam_number:r.fields.udyam,enterprise_name:r.fields.name};
  expect(mapCashfreeProduct(r,d).providerOutcome).toBe('MATCH');expect(mapCashfreeProduct(r,{...d,enterprise_name:'Different'}).providerOutcome).toBe('REVIEW');
 });
 it.each(['LIVENESS','FACE_MATCH'] as const)('sends bounded %s media using multipart, never an invented score',kind=>{
  const capture={mime:'image/png',bytes:Buffer.from('offline-test-only')},r={...base(),kind,capture,comparison:capture};
  const product=cashfreeProduct(r)!;expect(product.json).toBe(false);expect(product.body).toBeInstanceOf(FormData);expect((product.body as FormData).get('verification_id')).toBe(r.requestId);
  const d={status:'SUCCESS',verification_id:r.requestId,reference_id:123,liveness:true,liveness_score:0.95,face_match_result:'YES',face_match_score:0.95};
  expect(mapCashfreeProduct(r,d).providerOutcome).toBe('MATCH');expect(mapCashfreeProduct(r,{...d,liveness_score:undefined,face_match_score:undefined}).providerOutcome).toBe('REVIEW');
  expect(mapCashfreeProduct(r,{...d,liveness_score:0.1,face_match_score:0.1}).providerOutcome).toBe('REVIEW');
  expect(cashfreeProduct({...r,capture:{mime:'application/pdf',bytes:Buffer.from('no')}})).toBeUndefined();
  expect(cashfreeProduct({...r,capture:{mime:'image/png',bytes:Buffer.alloc(2097153)}})).toBeUndefined();
 });
 it('requires provider-confirmed entity type on a runtime PAN request',()=>{const r={...base(),kind:'PAN',fields:{pan:'ABCPV1234D',name:'Fictional Person',expected_type:'Individual'}} as VerificationRequest;const d={valid:true,pan_status:'VALID',pan:r.fields.pan,registered_name:r.fields.name,name_match_result:'DIRECT_MATCH',reference_id:123};expect(mapCashfreeProduct(r,d).providerOutcome).toBe('REVIEW');expect(mapCashfreeProduct(r,{...d,type:'Individual'}).providerOutcome).toBe('MATCH');});
 it('inquires a pending bank result using GET and a server-owned reference only',async()=>{
  const calls:{url:string;method:string}[]=[];
  const transport:typeof fetch=async(input,init)=>{calls.push({url:String(input),method:init?.method??'GET'});return Response.json(calls.length===1?{reference_id:123,account_status:'PROCESSING'}:{reference_id:123,account_status:'VALID',account_status_code:'ACCOUNT_IS_VALID',name_at_bank:'Fictional Person',name_match_result:'DIRECT_MATCH'});};
  const adapter=new CashfreeSandboxAdapter({credentials:{clientId:'offline',clientSecret:'offline'},authorizedTenants:['ten_test'],authorizedFixture:()=>true,audit:async()=>{},transport});
  const r={...base(),kind:'BANK',fields:{account:'123456789',ifsc:'YESB0000001',name:'Fictional Person'}} as VerificationRequest;
  expect(await adapter.verify(r)).toMatchObject({pending:true,reference:'123'});expect(await adapter.verify(r,'123')).toMatchObject({providerOutcome:'MATCH',source:'PROVIDER_SANDBOX',outcome:'INCONCLUSIVE'});
  expect(calls).toEqual([{url:'https://sandbox.cashfree.com/verification/bank-account/sync',method:'POST'},{url:'https://sandbox.cashfree.com/verification/bank-account?reference_id=123',method:'GET'}]);
 });
});
