/** Synthetic OCR transport fixtures. No genuine document or provider evidence. */
import { describe, it, expect } from 'vitest';
import { fixture } from './verificationFixture.js';
import { assessOcr, ocrBinding, currentOcrMatches, type OcrDocument, type OcrEngine } from '../src/onboarding/ocr.js';
import { localOcrEngine } from '../src/onboarding/ocrEngine.js';
import { approvalIssues } from '../src/onboarding/service.js';
import { countries } from '../src/onboarding/countries.js';
const p = { ...fixture().get().profile, registration: '12345678', taxIdentifiers: { GB:'0123456789' }, bank: { holder:'Fictional Shoes', account:'0000000000', ifsc:'' } };
const d: OcrDocument = { slot:'BUSINESS:business',type:'INCORPORATION_CERTIFICATE',hash:'synthetic-document-hash',mime:'image/png',content:'AA==',scan:'CLEAN' };
const engine = (text = ['Business name: Fictional Shoes','Registration number: 12345678'], confidence = 1): OcrEngine => ({extract:async()=>({language:'en',pages:1,lines:text.map(text=>({text,confidence}))})});
describe('OCR consistency without authenticity',()=>{
 it('extracts names and registration and stores only value-free matching evidence',async()=>{
  const result = await assessOcr(engine(),p,d);
  expect(result).toMatchObject({status:'MATCH',authenticity:'NOT_ASSESSED'});
  expect(result.fields.map(f=>f.status)).toEqual(['MATCH','MATCH']);
  expect(JSON.stringify(result)).not.toContain('Fictional Shoes');expect(JSON.stringify(result)).not.toContain('12345678');
  expect(currentOcrMatches(p,{...d,ocr:result})).toBe(true);
  expect(currentOcrMatches({...p,registration:'12345679'},{...d,ocr:result})).toBe(false);
  expect(currentOcrMatches(p,{...d,hash:'replacement',ocr:result})).toBe(false);
 });
 it.each(Array.from({length:8},(_,i)=>i))('blocks a single registration character mismatch at index %s',async index=>{
  const changed=[...p.registration];changed[index]='9';
  const r=await assessOcr(engine(['Business name: Fictional Shoes','Registration number: '+changed.join('')]),p,d);
  expect(r.status).toBe('MISMATCH');expect(r.fields[1]?.evidence?.position).toBe(index+1);
 });
 it('does not repair O/0 or I/1',async()=>expect((await assessOcr(engine(['Business name: Fictional Shoes','Registration number: I2345678']),p,d)).status).toBe('MISMATCH'));
 it('does not ignore low confidence just because characters match',async()=>expect((await assessOcr(engine(undefined,0.9),p,d)).status).toBe('REVIEW_REQUIRED'));
 it('never picks the convenient one of duplicate fields',async()=>expect((await assessOcr(engine(['Business name: Fictional Shoes','Registration number: 12345678','Registration number: 12345679']),p,d)).status).toBe('REVIEW_REQUIRED'));
 it('handles empty/unreadable text and unsupported language as unresolved',async()=>{
  expect((await assessOcr(engine([]),p,d)).status).toBe('REVIEW_REQUIRED');
  expect((await assessOcr(localOcrEngine(),p,d)).status).toBe('UNAVAILABLE');
 });
 it('does not call OCR until the security scan is clean',async()=>{let called=false;const e:OcrEngine={extract:async()=>{called=true;throw Error('must not run')}};expect((await assessOcr(e,p,{...d,scan:'UNAVAILABLE'})).status).toBe('UNAVAILABLE');expect(called).toBe(false)});
 it('blocks Aadhaar upload types before extraction',async()=>expect((await assessOcr(engine(),p,{...d,type:'AADHAAR'})).status).toBe('PRIVACY_BLOCK'));
 it('handles engine errors and invalid output without leaking raw exception data',async()=>{const e:OcrEngine={extract:async()=>{throw Error('private document text')}};const r=await assessOcr(e,p,d);expect(r.status).toBe('UNAVAILABLE');expect(JSON.stringify(r)).not.toContain('private')});
 it('extracts ISO dates and exact identity references',async()=>{
  const person={id:'person',name:'Fictional Person',identityReference:'A1234567',dob:'1990-01-01'};
  const profile={...p,people:[{...p.people[0],...person}]} as typeof p;
  const r=await assessOcr(engine(['Name: Fictional Person','Passport number: A1234567','Date of birth: 1990-01-01','Expiry date: 2099-01-01']),profile,{...d,slot:'IDENTITY:person',expiry:'2099-01-01'});
  expect(r.status).toBe('MATCH');
  expect((await assessOcr(engine(['Name: Fictional Person','Passport number: A1234567','Date of birth: 01/01/1990']),profile,{...d,slot:'IDENTITY:person'})).status).toBe('REVIEW_REQUIRED');
 });
 it('extracts country-specific bank and tax fields without dropping leading zeros',async()=>{
  const bank=await assessOcr(engine(['Account holder: Fictional Shoes','Account number: 0000000001']),p,{...d,slot:'BANK:business'});expect(bank.status).toBe('MISMATCH');
  const tax=await assessOcr(engine(['Name: Fictional Shoes','UTR: 0123456789']),p,{...d,slot:'TAX:business'});expect(tax.status).toBe('MATCH');
 });
 it('supports multilingual explicit labels without translating or fuzzy matching names',async()=>{
  expect((await assessOcr(engine(['Raison sociale: Fictional Shoes','Numéro d’immatriculation: 12345678']),p,d)).status).toBe('MATCH');
  expect((await assessOcr(engine(['नाम: Fictional Shoes','पंजीकरण संख्या: 12345678']),p,d)).status).toBe('MATCH');
 });
 it('never approves an application because OCR matched',async()=>{
  const f=fixture();const app=f.get();const r=await assessOcr(engine(),p,d);
  app.documents=[{...d,id:'fictional',filename:'synthetic.png',active:true,version:1,ocr:r,scan:'CLEAN'}];
  expect(approvalIssues(app)).toBe(true);
 });
 it('keeps OCR binding country-specific across all 249 existing configurations',()=>{
  expect(countries).toHaveLength(249);const bindings=new Set(countries.map(c=>ocrBinding({...p,country:c.code},d)));expect(bindings.size).toBe(249);
 });
});

it('refuses Aadhaar content hidden in an otherwise allowed image type without storing extraction text',async()=>{const r=await assessOcr(engine(['AADHAAR','Name: Fictional Shoes']),p,d);expect(r.status).toBe('PRIVACY_BLOCK');expect(r.fields).toEqual([]);expect(JSON.stringify(r)).not.toContain('Fictional Shoes')});

it('does not silently skip a required identifier when the merchant has not supplied it',async()=>{
 const profile={...p,bank:{...p.bank,account:''}};
 const result=await assessOcr(engine(['Account holder: Fictional Shoes','Account number: 0000000000']),profile,{...d,slot:'BANK:business'});
 expect(result.status).toBe('REVIEW_REQUIRED');expect(result.fields.find(x=>x.field==='account')?.status).toBe('MISSING');
});

it('compares country-specific Canadian routing digits without dropping leading zeros',async()=>{
 const profile={...p,country:'CA',bank:{...p.bank,institution:'001',transit:'01234'}};
 const result=await assessOcr(engine(['Account holder: Fictional Shoes','Account number: 0000000000','Institution number: 001','Transit number: 01235']),profile,{...d,slot:'BANK:business'});
 expect(result.status).toBe('MISMATCH');expect(result.fields.find(x=>x.field==='bank_transit')?.evidence?.position).toBe(5);
});

it.each(['GST:business','BUSINESS:business','BUSINESS_SECOND:business'])('compares GSTIN for GST certificates in requirement %s',async slot=>{
 const profile={...p,country:'IN',gstApplies:true,gstin:'27ABCCV1234D1Z5'};
 const result=await assessOcr(engine(['Business name: Fictional Shoes','GSTIN: 27ABCCV1234D1Z6']),profile,{...d,slot,type:'GST_CERTIFICATE'});
 expect(result.status).toBe('MISMATCH');expect(result.fields.find(x=>x.field==='gstin')?.evidence?.position).toBe(15);
});
