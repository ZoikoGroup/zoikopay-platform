import { describe, it, expect } from 'vitest';
import { verificationSubject, submissionIssues, profile, requirements, MockVerificationProvider, expectedFields } from './kyc.js';
import { decodeDocument, inspectDocument, mockMime } from '../application/kyc-documents.js';
const fixture = () => ({ due_diligence:{capabilities:['CARD_PAYMENTS'],category:'RETAIL',annual_turnover_minor:'0',complex_ownership:false,politically_exposed:false,source_of_funds:'',business_model:''}, legal_name: 'ABC Shoes Sandbox', entity_type: 'COMPANY', address: 'Synthetic address, India', country: 'IN', activity: 'Fictional footwear sales', tax_pan: 'TESTPAN_ABC', gst_applicable: true, gstin: 'TESTGST_ABC', registration_id: 'TESTREG_ABC', persons: [{ id: 'person_owner', name: 'Fictional Owner', role: 'OWNER', ownership_percent: 100, tax_pan:'TESTPAN_PERSON',address:'Fictional residential address, India',identity_reference: 'TESTID_OWNER' }, { id: 'person_signatory', name: 'Fictional Signatory', role: 'SIGNATORY', ownership_percent: 0, tax_pan:'TESTPAN_PERSON',address:'Fictional residential address, India',identity_reference: 'TESTID_SIGNER' }], bank: { holder: 'ABC Shoes Sandbox', account: 'TESTBANK_ABC', ifsc: 'TESTIFSC_ABC' }, contact:{email:'support@example.test',phone:'+91 90000 00000',website:''},consent: true });
describe('KYC evidence and provider boundaries', () => {
  it('binds personal PAN evidence and provider checks to the named person',async()=>{
    const p=profile(fixture()),person=p.persons[0]!;
    expect(expectedFields(p,'PAN',person.id)).toEqual({legal_name:person.name,tax_pan:person.tax_pan});
    expect(expectedFields(p,'ADDRESS',person.id)).toEqual({name:person.name,address:person.address});
    const normal={...p,persons:[{...person,tax_pan:'ABCDE1234F'}]};
    expect(await new MockVerificationProvider().verify('PAN',verificationSubject(normal,'PAN',person.id),'req')).toMatchObject({provider:'NOT_CONFIGURED',outcome:'INCONCLUSIVE',simulated:false});
    expect(submissionIssues({...p,contact:undefined,persons:[{...person,tax_pan:undefined,address:undefined}]})).toEqual(expect.arrayContaining(['Add PAN for '+person.name+'.','Add the complete address for '+person.name+'.','Add an authorized signatory.']));
  });
  it('persists support contacts and rejects unsafe or malformed contact details',()=>{
    const contact={email:'support@example.test',phone:'+91 90000 00000',website:'https://example.test'};
    expect(profile({...fixture(),contact}).contact).toEqual(contact);
    for(const patch of [{email:'invalid'},{phone:'abc'},{website:'javascript:alert(1)'},{website:'https://user:password@example.test'}])expect(()=>profile({...fixture(),contact:{...contact,...patch}})).toThrow();
    expect(profile({...fixture(),contact:undefined}).contact).toBeUndefined();
  });
  it('requires people, consent, synthetic identifiers and conditional evidence', () => { const p = profile(fixture()); expect(requirements(p)).toHaveLength(14); expect(() => profile({ ...fixture(), consent: false })).toThrow(); expect(profile({...fixture(),tax_pan:' abcde1234f '}).tax_pan).toBe('ABCDE1234F'); expect(() => profile({ ...fixture(), persons: [] })).toThrow(); expect(requirements({ ...p, gst_applicable: false })).not.toContainEqual({ kind: 'GST', subject_id: 'business' }); });
  it('rejects duplicate people and ownership above 100 percent', () => { const p = fixture(); expect(() => profile({ ...p, persons: [p.persons[0], p.persons[0], p.persons[1]] })).toThrow(); });
  it('validates byte signatures and bounds', () => { expect(() => decodeDocument('image/png', Buffer.from('not an image').toString('base64'))).toThrow(); expect(() => decodeDocument('text/html', Buffer.from('<html>').toString('base64'))).toThrow(); expect(() => decodeDocument(mockMime, '@@')).toThrow(); });
  it('labels synthetic extraction and never claims authenticity', async () => { const b = Buffer.from(JSON.stringify({ synthetic: true, fields: { legal_name: 'ABC' }, scenario: 'PASS' })); const r = await inspectDocument(mockMime, decodeDocument(mockMime, b.toString('base64'))); expect(r.scan).toEqual({ engine: 'SYNTHETIC_ONLY', status: 'CLEAN', simulated: true }); expect(r.extraction.authenticity).toBe('NOT_ESTABLISHED'); });
  it('retains alteration, unreadable and malware signals', async () => { for (const scenario of ['ALTERED', 'UNREADABLE', 'MALWARE']) { const r = await inspectDocument(mockMime, Buffer.from(JSON.stringify({ synthetic: true, fields: { legal_name: 'ABC' }, scenario }))); if (scenario === 'ALTERED') expect(r.findings).toContain('synthetic_alteration_signal'); if (scenario === 'UNREADABLE') expect(r.extraction.text).toBe(''); if (scenario === 'MALWARE') expect(r.scan.status).toBe('INFECTED'); } });
  it('does not treat provider outages or unknown checks as passes', async () => { const adapter = new MockVerificationProvider(), p = profile(fixture()); expect((await adapter.verify('PAN', p, 'stable')).outcome).toBe('PASSED'); expect((await adapter.verify('BANK', { ...p, bank: { ...p.bank, holder: 'Unrelated Person' } }, 'stable')).code).toBe('bank_holder_mismatch'); expect((await adapter.verify('PAN', { ...p, tax_pan: 'TESTPAN_FAIL' }, 'stable')).outcome).toBe('FAILED'); expect((await adapter.verify('PAN', { ...p, tax_pan: 'TESTPAN_UNKNOWN' }, 'stable')).outcome).toBe('INCONCLUSIVE'); await expect(adapter.verify('PAN', { ...p, tax_pan: 'TESTPAN_TIMEOUT' }, 'stable')).rejects.toThrow(); });
  it('validates malformed people and registration IDs without allowing real identifiers',()=>{
    for(const persons of [[null],[{role:'SIGNATORY'},null]])expect(()=>profile({...fixture(),persons})).toThrow();
    expect(()=>profile({...fixture(),registration_id:'TESTREG_'})).toThrow();
  });
  it('binds ownership and authority evidence to declared people, and treats IFSC failure as a failed mock check',async()=>{
    const p=profile(fixture());expect(expectedFields(p,'OWNERSHIP','business')).toMatchObject({owners:'person_owner:100'});expect(expectedFields(p,'AUTHORITY','business')).toMatchObject({signatories:'person_signatory'});
    const adapter=new MockVerificationProvider();expect((await adapter.verify('OWNERSHIP',{...p,persons:[p.persons[0]!] },'req')).outcome).toBe('PASSED');
    expect((await adapter.verify('OWNERSHIP',{...p,persons:[{...p.persons[0]!,ownership_percent:0}]},'req')).outcome).toBe('INCONCLUSIVE');
    expect((await adapter.verify('BANK',{...p,bank:{...p.bank,ifsc:'TESTIFSC_FAIL'}},'req')).outcome).toBe('FAILED');
    expect((await adapter.verify('BANK',{...p,bank:{...p.bank,holder:p.persons[0]!.name}},'req')).code).toBe('bank_holder_mismatch');
  });
  it('rejects malformed synthetic uploads before creating document jobs',()=>{
    for(const input of ['{','null','{"synthetic":true,"fields":[]}','{"synthetic":false,"fields":{}}'])expect(()=>decodeDocument(mockMime,Buffer.from(input).toString('base64'))).toThrow();
  });

  it('bounds compressed image dimensions before invoking external tools',()=>{
    const png=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.write('IHDR',12);png.writeUInt32BE(50000,16);png.writeUInt32BE(50000,20);expect(()=>decodeDocument('image/png',png.toString('base64'))).toThrow();
    expect(()=>decodeDocument('image/jpeg',Buffer.from([255,216,255,217]).toString('base64'))).toThrow();
  });

  it('accepts normal-format onboarding details but never turns an unconfigured provider into verification success',async()=>{
    const p=profile({...fixture(),tax_pan:'ABCDE1234F',gstin:'27ABCDE1234F1Z5',registration_id:'U12345MH2020PTC123456',bank:{holder:'ABC Shoes Sandbox',account:'123456789012',ifsc:'ABCD0123456'},persons:[{...fixture().persons[0]!,identity_reference:'OWNER-DOCUMENT-001'},{...fixture().persons[1]!,identity_reference:'SIGNATORY-DOCUMENT-001'}]});
    const provider=new MockVerificationProvider();for(const kind of ['PAN','GST','BANK','BUSINESS','IDENTITY','OWNERSHIP'])expect(await provider.verify(kind,p,'request')).toMatchObject({outcome:'INCONCLUSIVE',provider:'NOT_CONFIGURED',simulated:false,code:'verification_provider_not_configured'});
  });

});
