import {describe,it,expect,vi} from 'vitest';
import {createHmac} from 'node:crypto';
import {SumsubSandboxAdapter,mapManagedEvidence,safeHostedLink,sumsubSignature,verifySumsubSignature,managedKinds,type Json,type ManagedKind,type SumsubConfig,type SubjectEvidence,type SumsubLevel,providerTime} from './sumsub-sandbox.js';
const applicant='a'.repeat(24),now=()=>new Date().toISOString();
const config=():SumsubConfig=>({appToken:'sbx:offline-test-token',secret:'s'.repeat(32),webhookSecret:'w'.repeat(32),authorizedTenants:['ten_demo'],fixtureHashes:[],individualLevel:{name:'individual-test',features:[...managedKinds]},companyLevel:{name:'company-test',features:[...managedKinds]}});
const green={reviewResult:{reviewAnswer:'GREEN'}};
function evidence(){return {subject:{name:'Fictional Person',identityReference:'TEMPLATE123',address:'Fictional street, India',registration:'TEMPLATE_REG',ownership:25,website:'https://example.test'},data:{id:applicant,info:{firstName:'Fictional',lastName:'Person',idDocs:[{number:'TEMPLATE123',country:'IND',validUntil:'2030-01-01'}],addresses:[{formattedAddress:'Fictional street, India'}]}},status:{levelName:'individual-test',reviewStatus:'completed',reviewId:'review-fixture',reviewDate:now(),...green},steps:{IDENTITY:{...green,imageReviewResults:{one:{reviewAnswer:'GREEN'}}},SELFIE:green,PROOF_OF_RESIDENCE:green,QUESTIONNAIRE:green},aml:{id:'aml-fixture',targetEntityId:applicant,review:{reviewAnswer:'GREEN'},hits:[]},level:config().individualLevel};}
function map(kind:ManagedKind,patch:Partial<{subject:SubjectEvidence;data:Json;status:Json;steps:Json;aml:Json;level:SumsubLevel}>={}){const e={...evidence(),...patch};return mapManagedEvidence(kind,e.subject,e.data,e.status,e.steps,e.aml,e.level);}
describe('Sumsub sandbox-only transport contracts (offline HTTP)',()=>{
 it('rejects production tokens',()=>expect(()=>new SumsubSandboxAdapter({...config(),appToken:'prod:blocked'})).toThrow('sumsub_sandbox_token_required'));
 it('signs exact method, URI, timestamp and bytes',async()=>{
  const transport=vi.fn(async(_url:Parameters<typeof fetch>[0],_init?:Parameters<typeof fetch>[1])=>(void _url,void _init,new Response('{}')));
  await new SumsubSandboxAdapter(config(),transport).create('zk_fixture',config().individualLevel,'individual',{country:'IND'});
  const [url,init]=transport.mock.calls[0]!,headers=init!.headers as Record<string,string>,body=String(init!.body);
  expect(url).toBe('https://api.sumsub.com/resources/applicants?levelName=individual-test');expect(init!.redirect).toBe('error');
  expect(headers['X-App-Access-Sig']).toBe(sumsubSignature(config().secret,headers['X-App-Access-Ts']!,'POST','/resources/applicants?levelName=individual-test',body));
  expect(JSON.parse(body)).toEqual({externalUserId:'zk_fixture',type:'individual',fixedInfo:{country:'IND'}});
 });
 it.each([401,403,404,429,500])('sanitizes HTTP %s without leaking provider data',async status=>{const adapter=new SumsubSandboxAdapter(config(),async()=>new Response('SECRET RESPONSE',{status}));await expect(adapter.status(applicant)).rejects.not.toThrow('SECRET RESPONSE');});
 it('bounds response sizes and rejects malformed JSON',async()=>{for(const body of ['not-json','x'.repeat(262145)])await expect(new SumsubSandboxAdapter(config(),async()=>new Response(body)).status(applicant)).rejects.toMatchObject({code:'provider_response_invalid'});});
 it.each(['http://in.sumsub.com/websdk/p/token','https://in.sumsub.com.evil.test/websdk/p/token','https://user:secret@in.sumsub.com/websdk/p/token','https://localhost/websdk/p/token','https://in.sumsub.com/other/token'])('rejects unsafe capture link %s',url=>expect(()=>safeHostedLink(url)).toThrow());
 it('accepts a protected provider-hosted link',()=>expect(safeHostedLink('https://in.sumsub.com/websdk/p/fictional')).toBe('https://in.sumsub.com/websdk/p/fictional'));
 it('verifies raw webhook bytes and rejects tampering and SHA1',()=>{const raw=Buffer.from('{"sandboxMode":true}'),secret='s'.repeat(32),sig=createHmac('sha256',secret).update(raw).digest('hex');expect(verifySumsubSignature(raw,sig,'HMAC_SHA256_HEX',secret)).toBe(true);expect(verifySumsubSignature(Buffer.from('{}'),sig,'HMAC_SHA256_HEX',secret)).toBe(false);expect(verifySumsubSignature(raw,sig,'HMAC_SHA1_HEX',secret)).toBe(false);});
 it('parses documented UTC timestamps as well as epoch milliseconds',()=>{expect(providerTime('2026-01-01 10:00:00.123')).toBe(Date.parse('2026-01-01T10:00:00.123Z'));expect(providerTime('2026-01-01T10:00:00Z')).toBe(Date.parse('2026-01-01T10:00:00Z'));expect(providerTime('1767261600000')).toBe(1767261600000);});
});
describe('check-specific evidence; no overall-GREEN shortcut',()=>{
 it.each(['IDENTITY','LIVENESS','FACE_MATCH','DOCUMENT_AUTHENTICITY','ADDRESS','SANCTIONS','EDD'] as ManagedKind[])('maps explicit %s evidence',kind=>expect(map(kind)).toMatchObject({outcome:'PASSED'}));
 it.each(['IDENTITY','LIVENESS','FACE_MATCH','DOCUMENT_AUTHENTICITY','ADDRESS','EDD'] as ManagedKind[])('keeps %s incomplete when its steps are absent',kind=>expect(map(kind,{steps:{}})).toMatchObject({outcome:'INCONCLUSIVE'}));
 it('does not infer enablement from a GREEN review',()=>expect(map('IDENTITY',{level:{name:'individual-test',features:[]}})).toMatchObject({code:'provider_product_not_enabled'}));
 it('rejects a different verification level or stale result',()=>{expect(map('IDENTITY',{status:{...evidence().status,levelName:'different'}}).outcome).toBe('INCONCLUSIVE');expect(map('IDENTITY',{status:{...evidence().status,reviewDate:'2020-01-01'}}).outcome).toBe('INCONCLUSIVE');});
 it('handles retryable rejection as waiting for correction',()=>expect(map('IDENTITY',{status:{...evidence().status,reviewResult:{reviewAnswer:'RED',reviewRejectType:'RETRY'}}})).toMatchObject({pending:true,code:'provider_resubmission_required'}));
 it('handles final provider rejection without fabricating approval',()=>expect(map('IDENTITY',{status:{...evidence().status,reviewResult:{reviewAnswer:'RED',reviewRejectType:'FINAL'}}})).toMatchObject({outcome:'FAILED'}));
 it('detects mismatched and expired identity evidence',()=>{expect(map('IDENTITY',{subject:{...evidence().subject,identityReference:'OTHER_NUMBER'}}).outcome).toBe('INCONCLUSIVE');const e=evidence();e.data.info.idDocs[0]!.validUntil='2020-01-01';expect(map('IDENTITY',{data:e.data}).outcome).toBe('INCONCLUSIVE');});
 it('does not treat a clear identity check as sanctions clearance',()=>expect(map('SANCTIONS',{aml:{}}).outcome).toBe('INCONCLUSIVE'));
 it('keeps unresolved or true-positive screening hits in independent review',()=>{for(const matchStatus of ['unknown','potential_match','true_positive'])expect(map('SANCTIONS',{aml:{...evidence().aml,hits:[{review:{matchStatus},riskLabels:['pep']}],review:{reviewAnswer:'RED'}}})).toMatchObject({outcome:'INCONCLUSIVE',risk_flags:['PEP']});});
 it('accepts only explicitly adjudicated false positives from a bound AML case',()=>{expect(map('SANCTIONS',{aml:{...evidence().aml,hits:[{review:{matchStatus:'false_positive'}}]}}).outcome).toBe('PASSED');expect(map('SANCTIONS',{aml:{...evidence().aml,targetEntityId:'other'}}).outcome).toBe('INCONCLUSIVE');});
 it.each(['OWNERSHIP','DIRECTOR','AUTHORITY'] as ManagedKind[])('binds %s to actual associated-party identity and role',kind=>{
  const e=evidence(),position=kind==='OWNERSHIP'?'ubo':kind==='DIRECTOR'?'director':'authorizedSignatory';
  const data:Json={id:applicant,info:{companyInfo:{companyName:'Fictional Company',registrationNumber:'TEMPLATE_REG',beneficiaries:[{types:[position],shareSize:25,applicant:{info:e.data.info,review:{reviewStatus:'completed',...green}}}]}}};
  expect(map(kind,{data,steps:{COMPANY:green}}).outcome).toBe('PASSED');expect(map(kind,{data,steps:{}}).outcome).toBe('INCONCLUSIVE');expect(map(kind,{data,steps:{COMPANY:green},subject:{...e.subject,identityReference:'OTHER_NUMBER'}}).outcome).toBe('INCONCLUSIVE');
 });
 it('does not accept an unreviewed company registry/name claim',()=>{const data={id:applicant,info:{companyInfo:{companyName:'Fictional Person',registrationNumber:'TEMPLATE_REG'}}};expect(map('BUSINESS',{data,steps:{COMPANY:green}}).outcome).toBe('PASSED');expect(map('BUSINESS',{data,steps:{COMPANY:{}}}).outcome).toBe('INCONCLUSIVE');});
});
