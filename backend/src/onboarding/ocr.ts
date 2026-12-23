/** OCR is a transcription/consistency aid, never authenticity or provider evidence. No extracted values persist. */
import { z } from 'zod';
import { hash } from './repository.js';
import { countryConfig, bankValue } from './countryConfig.js';
import { containsFullAadhaar, NON_UPLOADABLE_TYPES } from './aadhaar.js';
import { compareDate, compareIdentifier, compareName, type IdentifierKind, type MatchResult } from './matching.js';
import type { Profile } from './policy.js';
export const OCR_VERSION = 'ZOIKO_OCR_1';
export const ocrOutput = z.object({ language: z.string().max(12), pages: z.number().int().min(1).max(5), lines: z.array(z.object({ text: z.string().max(512), confidence: z.number().min(0).max(1) }).strict()).max(4000) }).strict();
export type OcrOutput = z.infer<typeof ocrOutput>;
export class OcrUnavailable extends Error { constructor(readonly reason: 'unsupported_country_language' | 'ocr_not_configured' | 'ocr_busy') { super(reason); } }
export interface OcrEngine { extract(mime: string, bytes: Buffer, country: string): Promise<OcrOutput | undefined> }
export interface OcrDocument { slot: string; type: string; hash: string; mime: string; content: string; scan: string; expiry?: string; issued?: string }
export interface OcrAssessment {
 version: typeof OCR_VERSION; binding: string; status: 'MATCH' | 'MISMATCH' | 'REVIEW_REQUIRED' | 'UNAVAILABLE' | 'PRIVACY_BLOCK';
 reason: string; authenticity: 'NOT_ASSESSED'; fields: (MatchResult & { confidence?: number })[];
}
export const ocrBinding = (profile: Profile, d: OcrDocument) => hash([OCR_VERSION, profile.country, profile.people.find(x => d.slot.endsWith(':' + x.id))?.residenceCountry ?? profile.country, ocrFields(profile,d), d.slot, d.type, d.hash, d.expiry ?? '', d.issued ?? '']);
type Field = { key: string; value: string; kind: IdentifierKind | 'NAME' | 'DATE' | 'ADDRESS'; aliases: string[] };
const aliases = {
 name: ['name','full name','legal name','business name','company name','registered name','account holder','nom','raison sociale','nombre','firmenname','नाम','பெயர்','పేరు','الاسم','姓名','企业名称'],
 identifier: ['document number','passport number','identity number','identification number','id number','numéro de document','passnummer','número de documento','पहचान संख्या','رقم الوثيقة','证件号码'],
 registration: ['registration number','company number','crn','cin','llpin','business registration number','numéro d’immatriculation','registernummer','número de registro','पंजीकरण संख्या','注册号'],
 tax: ['tax number','tax identification number','tax id','utr','pan','gstin','numéro fiscal','steuernummer','número fiscal','कर संख्या','税号'],
 account: ['account number','bank account','iban','numéro de compte','kontonummer','número de cuenta','खाता संख्या','رقم الحساب','账号'],
 dob: ['date of birth','dob','date de naissance','geburtsdatum','fecha de nacimiento','जन्म तिथि','تاريخ الميلاد','出生日期'],
 expiry: ['expiry date','date of expiry','expires','expiration date','date d’expiration','ablaufdatum','fecha de caducidad','समाप्ति तिथि','有效期至'],
 issued: ['issue date','date of issue','date de délivrance','ausstellungsdatum','fecha de emisión'],
 address: ['address','registered address','home address','adresse','dirección','पता','العنوان','地址'],
};
/** Country-specific submitted fields; no invention of national formats or document authenticity requirements. */
export function ocrFields(p: Profile, d: OcrDocument): Field[] {
 const [slot, subject] = d.slot.split(':'); const person = p.people.find(x => x.id === subject);
 const fields: Field[] = []; const add = (key: string, value: string | undefined, kind: Field['kind'], labels: string[], required = false) => { if (value || required) fields.push({ key, value: value ?? '', kind, aliases: labels }); };
 if (['IDENTITY','ADDRESS','PAN'].includes(slot ?? '') && subject !== 'business' && !person) return fields;
 const personal = Boolean(person); const name = personal ? person?.name : slot === 'PAN' && ['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity) ? p.people.find(x => x.roles.includes('REPRESENTATIVE'))?.name : p.legalName;
 add('name', slot === 'BANK' ? p.bank.holder : name, 'NAME', aliases.name, true);
 if (slot === 'PAN') add('pan', personal ? person?.pan : p.pan, 'PAN', ['pan','permanent account number'], true);
 else if (slot === 'GST' || slot === 'GSTIN' || d.type === 'GST_CERTIFICATE') add('gstin', p.gstin, 'GSTIN', ['gstin','gst identification number'], true);
 else if (['BUSINESS','BUSINESS_SECOND','OWNERSHIP'].includes(slot ?? '')) add('registration', p.registration, p.country === 'IN' && p.entity === 'COMPANY' ? 'CIN' : p.country === 'IN' && p.entity === 'LLP' ? 'LLPIN' : 'REGISTRATION', aliases.registration, !['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity));
 else if (slot === 'TAX') add('tax_id', p.taxIdentifiers?.[p.country], 'TAX_ID', aliases.tax, true);
 else if (slot === 'IDENTITY') { add('identity', person?.identityReference, 'DOCUMENT_NUMBER', aliases.identifier, true); add('dob', person?.dob, 'DATE', aliases.dob); }
 else if (slot === 'BANK') {
  add('account', p.bank.iban || p.bank.account, p.bank.iban ? 'IBAN' : 'BANK_ACCOUNT', aliases.account, true);
  add('ifsc', p.bank.ifsc, 'IFSC', ['ifsc','ifsc code']); add('bic', p.bank.bic, 'BIC', ['bic','swift','swift code']);
  add('routing', p.bank.aba, 'ROUTING_NUMBER', ['routing number','aba','aba routing number']); add('sort_code', p.bank.sortCode, 'ROUTING_NUMBER', ['sort code']);
  const config = countryConfig(p.bank.routingCountry ?? p.country);
  const mapped: Record<string,string> = {ifsc:'ifsc',aba:'routing',sortCode:'sort_code',iban:'account',bic:'bic'};
  for (const row of [...config.routing,...config.optionalBank]) {
   const key = mapped[row.key] ?? 'bank_' + row.key.replaceAll('.','_');
   if (fields.some(f => f.key === key)) continue;
   const required = config.routing.some(r => r.key === row.key);
   add(key,bankValue(p.bank,row.key),['institution','transit','aba','sortCode'].includes(row.key) ? 'ROUTING_NUMBER' : row.key === 'ifsc' ? 'IFSC' : row.key === 'bic' ? 'BIC' : row.key === 'iban' ? 'IBAN' : 'REGISTRATION',[row.label,row.key.replace(/^local\./,'')],required);
  }
 }
 if (slot === 'ADDRESS') { const a = person?.address ?? p.address; add('address', [a.line1,a.line2,a.city,a.region,a.postal].filter(Boolean).join(', '), 'ADDRESS', aliases.address); }
 if (d.expiry) add('expiry', d.expiry, 'DATE', aliases.expiry);
 if (d.issued) add('issued', d.issued, 'DATE', aliases.issued);
 return fields;
}
const label = (s: string) => s.normalize('NFKC').trim().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').toLowerCase();
/** Only explicit labels are extracted. Repeated/ambiguous values never select a convenient match. */
function candidates(lines: OcrOutput['lines'], names: string[]) {
 const labels = names.map(label); const values: { value: string; confidence: number }[] = [];
 for (let i = 0; i < lines.length; i++) {
  const line = lines[i]; if (!line) continue; const text = line.text.normalize('NFKC'); const colon = text.indexOf(':');
  if (colon >= 0 && labels.includes(label(text.slice(0, colon)))) values.push({ value: text.slice(colon + 1).trim(), confidence: line.confidence });
  else if (labels.includes(label(text))) { const next = lines[i + 1]; if (next && !next.text.includes(':')) values.push({ value: next.text.trim(), confidence: Math.min(line.confidence,next.confidence) }); }
 }
 return values;
}
export async function assessOcr(engine: OcrEngine | undefined, p: Profile, d: OcrDocument): Promise<OcrAssessment> {
 const base = { version: OCR_VERSION as typeof OCR_VERSION, binding: ocrBinding(p,d), authenticity: 'NOT_ASSESSED' as const, fields: [] };
 if (NON_UPLOADABLE_TYPES.includes(d.type)) return { ...base, status: 'PRIVACY_BLOCK', reason: 'aadhaar_upload_forbidden' };
 if (d.scan !== 'CLEAN') return { ...base, status: 'UNAVAILABLE', reason: 'security_scan_required' };
 if (!engine) return { ...base, status: 'UNAVAILABLE', reason: 'ocr_not_configured' };
 let output: OcrOutput;
 try { output = ocrOutput.parse(await engine.extract(d.mime, Buffer.from(d.content,'base64'), p.people.find(x => d.slot.endsWith(':' + x.id))?.residenceCountry ?? p.country)); }
 catch (error) { return { ...base, status: 'UNAVAILABLE', reason: error instanceof OcrUnavailable ? error.reason : 'ocr_engine_unavailable' }; }
 if (output.lines.some(x => /aadha+a?r|uidai|आधार/iu.test(x.text)) || output.lines.some(x => containsFullAadhaar(x.text.normalize('NFKC'))) || containsFullAadhaar(output.lines.map(x => x.text.normalize('NFKC')).join(' '))) return { ...base, status: 'PRIVACY_BLOCK', reason: 'unmasked_aadhaar_detected' };
 const wanted = ocrFields(p,d);
 if (!wanted.length || !output.lines.length) return { ...base, status: 'REVIEW_REQUIRED', reason: 'unreadable_or_unsupported_document' };
 const fields = wanted.map(f => {
  const found = candidates(output.lines,f.aliases); const one = found[0];
  if (found.length !== 1 || !one?.value) return { field: f.key, status: 'MISSING' as const, reason: found.length > 1 ? 'ambiguous_field_resubmit' : 'field_not_extracted' };
  const result = f.kind === 'NAME' || f.kind === 'ADDRESS' ? compareName(f.value,one.value,f.key) : f.kind === 'DATE' ? compareDate(f.value,one.value,f.key) : compareIdentifier(f.kind,f.value,one.value,f.key);
  // No O/0 or I/1 repair, no fuzzy match, no guessed dates. Confidence can only reduce trust.
  if (one.confidence < (['NAME','ADDRESS','DATE'].includes(f.kind) ? 0.95 : 0.99)) return { ...result, status: result.status === 'MISMATCH' ? 'MISMATCH' as const : 'MISSING' as const, reason: result.status === 'MISMATCH' ? result.reason : 'low_confidence_resubmit', confidence: one.confidence };
  return { ...result, confidence: one.confidence };
 });
 const status = fields.some(f => f.status === 'MISMATCH') ? 'MISMATCH' : fields.some(f => f.status !== 'MATCH') ? 'REVIEW_REQUIRED' : 'MATCH';
 return { ...base, fields, status, reason: status === 'MATCH' ? 'transcription_matches_not_authenticity' : status === 'MISMATCH' ? 'document_details_mismatch' : 'resubmit_or_manual_review' };
}
export function currentOcrMatches(p: Profile, d: OcrDocument & { ocr?: OcrAssessment }) {
 return d.ocr?.version === OCR_VERSION && d.ocr.status === 'MATCH' && d.ocr.authenticity === 'NOT_ASSESSED' && d.ocr.binding === ocrBinding(p,d) && d.ocr.fields.length > 0 && d.ocr.fields.every(f => f.status === 'MATCH');
}
