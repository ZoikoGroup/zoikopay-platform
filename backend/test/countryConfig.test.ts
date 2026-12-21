import {describe,it,expect} from 'vitest';
import {countryConfig,validAba,validIban} from '../src/onboarding/countryConfig.js';
import {profileSchema,requirements,issues,supportsVerification,entityTypes} from '../src/onboarding/policy.js';
import {randomUUID} from 'node:crypto';
import {cipher} from '../src/onboarding/repository.js';
function blankProfile(){return profileSchema.parse({country:'IN',entity:'SOLE_PROPRIETOR',gstApplies:false,address:{},operatingAddress:null,people:[{id:randomUUID(),address:{},roles:['REPRESENTATIVE','OWNER'],ownership:100}],support:{address:null,showPhone:false},bank:{},capabilities:[],pep:null,complexOwnership:null,category:'',extras:{fraud:'BASELINE',tax:false,climate:false}});}
import {countries} from '../src/onboarding/countries.js';
describe('global collection policy',()=>{
 for(const country of ['US','GB'])for(const entity of entityTypes)it(`${country} ${entity}: TEST sandbox policy allows submission once complete (Q42 42.22)`,()=>{
  const p=profileSchema.parse({...blankProfile(),country,entity,bank:{holder:'Fictional',account:'12345678',ifsc:'',name:'Test bank'}});
  expect(requirements(p).length).toBeGreaterThan(0);expect(supportsVerification(p)).toBe(true);expect(countryConfig(country).submission).toBe(true);
  expect(issues(p,true).some(i=>i.path==='country')).toBe(false);expect(issues(p,true).length).toBeGreaterThan(0);
  expect(requirements(p).every(r=>r.basis===country+'_SANDBOX_ONBOARDING_1')).toBe(true);
  expect(requirements(p).some(r=>r.key.startsWith('PAN:'))).toBe(false);
 });
 for(const country of ['CA'])for(const entity of entityTypes)it(`${country} ${entity}: evidence is collection-only and cannot enable submission`,()=>{
  const p=profileSchema.parse({...blankProfile(),country,entity,bank:{holder:'Fictional',account:'12345678',ifsc:'',name:'Test bank'}});
  expect(requirements(p).length).toBeGreaterThan(0);expect(supportsVerification(p)).toBe(false);
  expect(issues(p,true).some(i=>i.path==='country')).toBe(true);
  expect(requirements(p).every(r=>r.basis.endsWith(':DRAFT_COLLECTION'))).toBe(true);
  expect(requirements(p).some(r=>r.key.startsWith('PAN:'))).toBe(false);
 });
 it('all other countries remain fail-closed',()=>{for(const c of countries){if(['IN','US','GB','CA'].includes(c.code))continue;const p={...blankProfile(),country:c.code};expect(countryConfig(c.code).submission).toBe(false);expect(requirements(p)).toEqual([]);expect(issues(p,true).some(i=>i.path==='country')).toBe(true);}});
 it('preserves India verification support and PAN evidence',()=>{expect(supportsVerification(blankProfile())).toBe(true);expect(requirements(blankProfile()).some(r=>r.key==='PAN:business')).toBe(true);});
 it('validates routing checksums and does not treat format as verification',()=>{
  expect(validAba('021000021')).toBe(true);expect(validAba('021000022')).toBe(false);expect(validAba('000000000')).toBe(false);
  expect(validIban('GB82WEST12345698765432')).toBe(true);expect(validIban('GB83WEST12345698765432')).toBe(false);
  const p=profileSchema.parse({...blankProfile(),country:'US',bank:{holder:'',account:'',ifsc:'',aba:'021000022'}});
  expect(issues(p).some(i=>i.path==='bank.aba')).toBe(true);
 });
 it('retains separate routing fields and draft identifiers on parse/resume',()=>{
  const p=profileSchema.parse({...blankProfile(),country:'CA',taxIdentifiers:{CA:'123456789',US:'12-3456789'},bank:{holder:'Fictional',account:'12345678',ifsc:'',name:'Fictional bank',institution:'001',transit:'12345'}});
  expect(profileSchema.parse(JSON.parse(JSON.stringify(p)))).toEqual(p);
  expect(issues(p)).toEqual([]);
 });
 it('rejects residence-specific identity mismatch and invalid personal data',()=>{
  const p=profileSchema.parse({...blankProfile(),country:'GB'});p.people[0]!.residenceCountry='US';p.people[0]!.identityType='VOTER_ID';p.people[0]!.identityReference='TEST';p.people[0]!.email='bad';
  expect(issues(p).map(i=>i.path)).toContain('people.0.identityType');expect(issues(p).map(i=>i.path)).toContain('people.0.email');
 });
});

it('encrypts additive global bank data with tenant-bound authenticated encryption',()=>{
 const c=cipher('12'.repeat(32));const p=profileSchema.parse({...blankProfile(),country:'GB',bank:{holder:'Fictional',account:'12345678',ifsc:'',iban:'GB82WEST12345698765432',bic:'NWBKGB2L'}});
 const envelope=c.seal(p,'tenant-a:application-a');expect(envelope).not.toContain('GB82WEST');expect(c.open(envelope,'tenant-a:application-a')).toEqual(p);expect(()=>c.open(envelope,'tenant-b:application-a')).toThrow();
});
