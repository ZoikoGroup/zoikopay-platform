import {onboardingEvidence,onboardingFieldErrors,personRelationships,syntheticOnboarding} from '@zoiko/contracts';
import {cddPeople,ownershipScope} from './kyc-policy.js';
import { capabilities, type DueDiligence } from './kyc-risk.js';
import { Problem } from '@zoiko/shared-kernel';
export const entityTypes = ['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'] as const;
export interface Person {relationship?:typeof personRelationships[number]; control_person?:boolean;senior_managing_official?:boolean; id: string; name: string; role: 'OWNER' | 'DIRECTOR' | 'SIGNATORY'; ownership_percent: number; identity_reference: string; identity_type?:'OTHER'|'VOTER_ID'|'DRIVING_LICENSE'|'PASSPORT'; date_of_birth?:string; passport_file_number?:string; tax_pan?: string; address?: string }
export interface KycProfile {
  legal_name: string; entity_type: typeof entityTypes[number]; address: string; country: 'IN'; activity: string;
  tax_pan: string; gst_applicable: boolean; gstin: string; registration_id: string;
  due_diligence?:DueDiligence;
  verification_channel?:'HOSTED'|'DIRECT';
  registration_type?:'CIN'|'UDYAM'|'OTHER';
  contact?: { email: string; phone: string; website: string };
  persons: Person[]; bank: { holder: string; account: string; ifsc: string }; consent: boolean;
}
export const documentKinds = ['PAN', 'IDENTITY', 'BUSINESS', 'GST', 'OWNERSHIP', 'BANK', 'AUTHORITY', 'ADDRESS', 'EDD','SELFIE','BUSINESS_SECOND','CONSTITUTION'] as const;
export function profile(input: unknown,options:{draft?:boolean}={}): KycProfile {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Problem(400, 'invalid_profile', 'Provide a merchant profile');
  const p = input as KycProfile;
  const draft=options.draft===true;
  if(draft){p.address??='';p.activity??='';p.tax_pan??='';p.registration_id??='';p.gstin??='';p.gst_applicable??=false;p.persons??=[];p.bank??={holder:'',account:'',ifsc:''};p.bank.holder??='';p.bank.account??='';p.bank.ifsc??='';}

  const bounded = (v: unknown, min: number, max: number) => typeof v === 'string' && v.trim().length >= min && v.length <= max;
  if (!bounded(p.legal_name, 2, 160) || !entityTypes.includes(p.entity_type) || p.country !== 'IN' || !bounded(p.address, draft?0:5, 500) || !bounded(p.activity, draft?0:3, 500)) throw new Problem(400, 'invalid_profile', 'Legal name, Indian entity type, address and activity are required');
  const normalize=(value:unknown)=>typeof value==='string'?value.trim().toUpperCase():'';
  p.tax_pan=normalize(p.tax_pan);p.gstin=normalize(p.gstin);p.registration_id=normalize(p.registration_id);
  if(!(draft&&!p.tax_pan)&&!/^(?:TESTPAN_[A-Z0-9_]{2,40}|[A-Z]{5}[0-9]{4}[A-Z])$/.test(p.tax_pan))throw new Problem(400,'invalid_pan','PAN must have five letters, four digits and one letter, or a complete TESTPAN_ reference');
  if(typeof p.gst_applicable!=='boolean'||(p.gst_applicable&&!(draft&&!p.gstin)&&!/^(?:TESTGST_[A-Z0-9_]{2,40}|[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[A-Z0-9])$/.test(p.gstin)))throw new Problem(400,'invalid_gst','Enter a 15-character GSTIN or a complete TESTGST_ reference');
  if(p.gst_applicable&&p.gstin&&p.tax_pan&&!p.gstin.startsWith('TESTGST_')&&!p.tax_pan.startsWith('TESTPAN_')&&p.gstin.slice(2,12)!==p.tax_pan)throw new Problem(400,'gst_pan_mismatch','GSTIN must contain the submitted business PAN');
  if(!bounded(p.registration_id,0,80)||(p.registration_id!==''&&!/^[A-Z0-9][A-Z0-9 /_.-]{1,79}$/.test(p.registration_id)))throw new Problem(400,'invalid_registration','Enter a complete business registration reference');
  if(p.registration_id==='TESTREG_')throw new Problem(400,'invalid_registration','Complete the registration reference; TESTREG_ alone is not valid');
  if (!Array.isArray(p.persons) || p.persons.length < (draft?0:1) || p.persons.length > 30 || !draft&&!p.persons.some(x => x && x.role === 'SIGNATORY')) throw new Problem(400, 'invalid_people', 'Provide owners and an authorized signatory');
  const ids = new Set<string>();
  for (const person of p.persons) { if (!person || typeof person !== 'object' || !/^person_[a-z0-9_]{1,40}$/.test(person.id) || ids.has(person.id) || !bounded(person.name, draft?0:2, 160) || !['OWNER', 'DIRECTOR', 'SIGNATORY'].includes(person.role) || !Number.isFinite(person.ownership_percent) || person.ownership_percent < 0 || person.ownership_percent > 100 || !bounded(person.identity_reference,0,80)||person.identity_reference==='TESTID_'||/^[0-9]{12}$/.test(person.identity_reference)) throw new Problem(400, 'invalid_people', 'Invalid or duplicate associated person'); ids.add(person.id); }
  if(!draft&&cddPeople(p).some(person=>!bounded(person.identity_reference,2,80)))throw new Problem(400,'invalid_people','Provide identity references for signatories and required beneficial owners/controllers');
  if (p.persons.reduce((n, x) => n + x.ownership_percent, 0) > 100) throw new Problem(400, 'invalid_ownership', 'Declared ownership cannot exceed 100 percent');
  if(!p.bank||typeof p.bank!=='object'||!bounded(p.bank.holder,draft?0:2,160))throw new Problem(400,'invalid_bank_holder','Enter the settlement account holder name');
  p.bank.account=normalize(p.bank.account);p.bank.ifsc=normalize(p.bank.ifsc);
  if(!(draft&&!p.bank.account)&&!/^(?:TESTBANK_[A-Z0-9_]{2,40}|[0-9]{6,20})$/.test(p.bank.account))throw new Problem(400,'invalid_bank_account','Enter a bank account number or a complete TESTBANK_ reference');
  if(!(draft&&!p.bank.ifsc)&&!/^(?:TESTIFSC_[A-Z0-9_]{2,30}|[A-Z]{4}0[A-Z0-9]{6})$/.test(p.bank.ifsc))throw new Problem(400,'invalid_ifsc','Enter an 11-character IFSC or a complete TESTIFSC_ reference');
  if(p.consent!==true)throw new Problem(400,'consent_required','Confirm you are authorized to submit the application');

  for(const person of p.persons){
    if(person.relationship!==undefined&&!personRelationships.includes(person.relationship))throw new Problem(400,'invalid_relationship','Select a supported entity relationship');
    if([person.control_person,person.senior_managing_official].some(v=>v!==undefined&&typeof v!=='boolean'))throw new Problem(400,'invalid_control_declaration','Control and senior-management declarations must be boolean');
    if(person.tax_pan!==undefined){person.tax_pan=normalize(person.tax_pan);if(person.tax_pan&&!/^(?:TESTPAN_[A-Z0-9_]{2,40}|[A-Z]{5}[0-9]{4}[A-Z])$/.test(person.tax_pan))throw new Problem(400,'invalid_person_pan','Enter a valid PAN for each associated person');}
    if(person.address!==undefined&&!bounded(person.address,0,500))throw new Problem(400,'invalid_person_address','Person address exceeds the supported length');
  }
  let contact: KycProfile['contact'];
  if(p.contact!==undefined){
    const c=p.contact;
    if(!c||typeof c!=='object'||!bounded(c.email,draft?0:3,254)||!(draft&&!c.email)&&! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)||!bounded(c.phone,draft?0:7,24)||!(draft&&!c.phone)&&! /^\+?[0-9 ()-]{7,24}$/.test(c.phone)||!bounded(c.website,0,500))throw new Problem(400,'invalid_contact','Provide a valid support email, phone and optional HTTPS website');
    if(c.website){let url:URL;try{url=new URL(c.website);}catch{throw new Problem(400,'invalid_contact','Website must be an HTTPS URL');}if(url.protocol!=='https:'||url.username||url.password)throw new Problem(400,'invalid_contact','Website must be an HTTPS URL without credentials');}
    contact={email:c.email.trim(),phone:c.phone.trim(),website:c.website.trim()};
  }
  let due:DueDiligence|undefined;
  if(p.due_diligence!==undefined){
    const d=p.due_diligence;
    if(!d||!Array.isArray(d.capabilities)||!draft&&!d.capabilities.length||d.capabilities.length>3||new Set(d.capabilities).size!==d.capabilities.length||d.capabilities.some(c=>!capabilities.includes(c))||!['RETAIL','SERVICES','DIGITAL','REGULATED'].includes(d.category)||typeof d.annual_turnover_minor!=='string'||!/^\d{1,16}$/.test(d.annual_turnover_minor)||typeof d.complex_ownership!=='boolean'||typeof d.politically_exposed!=='boolean'||!bounded(d.source_of_funds,0,2000)||!bounded(d.business_model,0,2000))throw new Problem(400,'invalid_due_diligence','Provide capabilities, business category, annual INR turnover in minor units and risk declarations');
    if(d.annual_export_turnover_minor!==undefined&&(typeof d.annual_export_turnover_minor!=='string'||!/^\d{1,16}$/.test(d.annual_export_turnover_minor)))throw new Problem(400,'invalid_export_turnover','Export turnover must be an INR minor-unit amount');
    due={...(d.annual_export_turnover_minor!==undefined?{annual_export_turnover_minor:d.annual_export_turnover_minor}:{}),capabilities:[...d.capabilities],category:d.category,annual_turnover_minor:d.annual_turnover_minor,complex_ownership:d.complex_ownership,politically_exposed:d.politically_exposed,source_of_funds:d.source_of_funds.trim(),business_model:d.business_model.trim()};
  }
  if(p.verification_channel!==undefined&&!['HOSTED','DIRECT'].includes(p.verification_channel))throw new Problem(400,'invalid_verification_channel','Select hosted or direct verification');
  if(p.registration_type!==undefined&&!['CIN','UDYAM','OTHER'].includes(p.registration_type))throw new Problem(400,'invalid_registration_type','Select a supported registration type');
  for(const person of p.persons){
    if(person.identity_type!==undefined&&!['OTHER','VOTER_ID','DRIVING_LICENSE','PASSPORT'].includes(person.identity_type))throw new Problem(400,'invalid_identity_type','Select a supported identity document');
    if(person.date_of_birth!==undefined&&(!/^\d{4}-\d{2}-\d{2}$/.test(person.date_of_birth)||!Number.isFinite(Date.parse(person.date_of_birth))||new Date(person.date_of_birth).toISOString().slice(0,10)!==person.date_of_birth||Date.parse(person.date_of_birth)>Date.now()))throw new Problem(400,'invalid_birth_date','Enter a valid date of birth');
    if(person.passport_file_number!==undefined&&!/^[A-Z0-9]{6,25}$/.test(person.passport_file_number))throw new Problem(400,'invalid_passport_file','Enter the passport application file number');
  }
  return { ...(p.verification_channel?{verification_channel:p.verification_channel}:{}),...(p.registration_type?{registration_type:p.registration_type}:{}), ...(due?{due_diligence:due}:{}), ...(contact?{contact}:{}), legal_name: p.legal_name.trim(), entity_type: p.entity_type, address: p.address.trim(), country: p.country, activity: p.activity.trim(), tax_pan: p.tax_pan, gst_applicable: p.gst_applicable, gstin: p.gst_applicable ? p.gstin : '', registration_id: p.registration_id, persons: p.persons.map(x => ({ ...(x.relationship?{relationship:x.relationship}:{}),control_person:x.control_person??false,senior_managing_official:x.senior_managing_official??false,id: x.id, name: x.name.trim(), role: x.role, ownership_percent: x.ownership_percent, identity_reference: x.identity_reference,...(x.identity_type?{identity_type:x.identity_type}:{}),...(x.date_of_birth?{date_of_birth:x.date_of_birth}:{}),...(x.passport_file_number?{passport_file_number:x.passport_file_number}:{}), ...(x.tax_pan?{tax_pan:x.tax_pan}:{}), ...(x.address?{address:x.address.trim()}:{}) })), bank: { holder: p.bank.holder.trim(), account: p.bank.account, ifsc: p.bank.ifsc }, consent: true };
}
export function requirements(p:KycProfile){return onboardingEvidence(p);}
export class VerificationUnavailable extends Error { constructor(readonly code: string) { super(code); } }
export interface VerificationResult { outcome: 'PASSED' | 'FAILED' | 'INCONCLUSIVE'; provider: 'ZOIKO_MOCK'|'NOT_CONFIGURED'; simulated: boolean; code: string; checked_at: string }
export interface VerificationProvider { readonly id: string; verify(kind: string, p: KycProfile, requestId: string): Promise<VerificationResult> }
export function syntheticVerification(kind:string,p:KycProfile):boolean{
  if(!['PAN','GST','BUSINESS','IDENTITY','BANK','OWNERSHIP','ADDRESS','AUTHORITY','DIRECTOR','WEBSITE','SANCTIONS','EDD'].includes(kind))return false;
  if(['ADDRESS','AUTHORITY','DIRECTOR','WEBSITE','SANCTIONS','EDD'].includes(kind))return syntheticProfile(p);
  return kind==='PAN'?p.tax_pan.startsWith('TESTPAN_'):kind==='GST'?p.gstin.startsWith('TESTGST_'):kind==='BANK'?p.bank.account.startsWith('TESTBANK_')&&p.bank.ifsc.startsWith('TESTIFSC_'):kind==='BUSINESS'?p.registration_id.startsWith('TESTREG_')||p.entity_type==='SOLE_PROPRIETOR'&&!p.registration_id&&syntheticOnboarding(p):p.persons.length>0&&p.persons.every(x=>x.identity_reference.startsWith('TESTID_'));
}
export function syntheticProfile(p:KycProfile){return syntheticOnboarding(p);}
export class MockVerificationProvider implements VerificationProvider {
  readonly id = 'ZOIKO_MOCK';
  async verify(kind: string, p: KycProfile, _requestId: string): Promise<VerificationResult> {
    if(!['PAN','GST','BUSINESS','IDENTITY','BANK','OWNERSHIP','ADDRESS','AUTHORITY','DIRECTOR','WEBSITE','SANCTIONS','EDD'].includes(kind))throw new Problem(400,'unsupported_verification','Unsupported verification type');
    if(kind==='IDENTITY'&&!p.persons.length)throw new Problem(400,'identity_subject_required','Identity verification requires a person');
    if(!_requestId)throw new Problem(400,'verification_reference_required','A persisted request reference is required');
    if(!syntheticVerification(kind,p))return {outcome:'INCONCLUSIVE',provider:'NOT_CONFIGURED',simulated:false,code:'verification_provider_not_configured',checked_at:new Date().toISOString()};
    const value = kind === 'PAN' ? p.tax_pan : kind === 'GST' ? p.gstin : kind === 'BANK' ? p.bank.account+' '+p.bank.ifsc : kind === 'BUSINESS' ? p.registration_id : p.persons.map(x => x.identity_reference).join(',');
    if (value.includes('TIMEOUT')) throw new VerificationUnavailable('synthetic_provider_timeout');
    const ownershipMissing = kind === 'OWNERSHIP' && !ownershipScope(p).complete;
    const holderMismatch = kind === 'BANK' && ![p.legal_name, ...(['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type)?p.persons.filter(x => x.role === 'OWNER' || x.role === 'SIGNATORY').map(x => x.name):[])].some(name => name.trim().toLowerCase() === p.bank.holder.trim().toLowerCase());
    const outcome = holderMismatch || ownershipMissing ? 'INCONCLUSIVE' : value.includes('FAIL') ? 'FAILED' : value.includes('UNKNOWN') ? 'INCONCLUSIVE' : 'PASSED';
    return { outcome, provider: 'ZOIKO_MOCK', simulated: true, code: ownershipMissing ? 'ownership_not_declared' : holderMismatch ? 'bank_holder_mismatch' : outcome === 'PASSED' ? 'synthetic_match' : outcome === 'FAILED' ? 'synthetic_mismatch' : 'synthetic_unknown', checked_at: new Date().toISOString() };
  }
}
export function expectedFields(p: KycProfile, kind: string, subject: string): Record<string, string> {
  const person = p.persons.find(x => x.id === subject);
  return kind==='EDD'?{legal_name:p.legal_name,source_of_funds:p.due_diligence?.source_of_funds??'',business_model:p.due_diligence?.business_model??''}:kind==='ADDRESS'?{name:person?.name??p.legal_name,address:person?.address??p.address}:kind === 'PAN' ? { legal_name: person?.name??(['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type)?p.persons.find(x=>x.tax_pan===p.tax_pan)?.name:undefined)??p.legal_name, tax_pan: person?.tax_pan??(subject==='business'?p.tax_pan:'') } : kind === 'BANK' ? { holder: p.bank.holder, account: p.bank.account, ifsc: p.bank.ifsc } : kind === 'GST' ? { legal_name: p.legal_name, gstin: p.gstin } : kind === 'IDENTITY' ? { name: person?.name ?? '', identity_reference: person?.identity_reference ?? '' } : ['BUSINESS','BUSINESS_SECOND','CONSTITUTION'].includes(kind) ? { legal_name: p.legal_name, registration_id: p.registration_id } : kind === 'OWNERSHIP' ? {legal_name:p.legal_name,...(p.entity_type==='TRUST'?{trust_parties:p.persons.filter(x=>x.relationship&&x.relationship!=='OTHER').map(x=>x.name+':'+x.relationship+':'+x.ownership_percent).sort().join(',')}:{}),owners:p.persons.filter(x=>x.role==='OWNER').map(x=>x.id+':'+x.ownership_percent).sort().join(','),...(p.persons.some(x=>x.control_person||x.senior_managing_official)?{control_declarations:p.persons.filter(x=>x.control_person||x.senior_managing_official).map(x=>x.id+':control='+Boolean(x.control_person)+':senior='+Boolean(x.senior_managing_official)).sort().join(',')}:{})} : kind === 'AUTHORITY' ? {legal_name:p.legal_name,signatories:p.persons.filter(x=>x.role==='SIGNATORY').map(x=>x.id).sort().join(',')} : { legal_name: p.legal_name };
}

/** Bind every person check to its own declared subject, never the business PAN. */
export function verificationSubject(p:KycProfile,kind:string,subject:string):KycProfile {
  if(subject==='business'){const owner=['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type)&&kind==='PAN'?p.persons.find(x=>x.tax_pan===p.tax_pan):undefined;return owner?{...p,entity_type:'INDIVIDUAL',legal_name:owner.name}:p;}
  const person=p.persons.find(x=>x.id===subject);
  if(!person)throw new Problem(409,'verification_subject_missing','Verification subject no longer exists');
  return {...p,persons:[person],...(kind==='PAN'?{entity_type:'INDIVIDUAL' as const,legal_name:person.name,tax_pan:person.tax_pan??''}:{})};
}
/** Drafts can be saved while these additional submission details are completed. */
export function submissionIssues(p:KycProfile):string[]{
 const errors=onboardingFieldErrors(p);
 if(!p.due_diligence){for(const key of ['capabilities','category','annual_turnover_minor','politically_exposed','complex_ownership'])delete errors[key];errors.due_diligence='Complete the business risk profile and requested capabilities.';}
 if(!p.contact){delete errors['contact.email'];delete errors['contact.phone'];errors.contact='Add the business support email and phone.';}
 for(const person of cddPeople(p)){if(!person.tax_pan)errors['person.'+person.id+'.tax_pan']='Add PAN for '+person.name+'.';if(!person.address||person.address.trim().length<5)errors['person.'+person.id+'.address']='Add the complete address for '+person.name+'.';}
 if(p.due_diligence?.capabilities.includes('WEB_CHECKOUT')&&!p.contact?.website)errors['contact.website']='Provide an HTTPS business website for website checkout.';
 return [...new Set(Object.values(errors))];
}
