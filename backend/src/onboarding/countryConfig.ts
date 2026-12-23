import { BIC_SOURCE, FATF_SOURCE, IBAN, IBAN_ALIASES, IBAN_SOURCE, ICAO_SOURCE, VERIFIED } from './countryRegistry.js';
/** Collection profiles are not regulatory approval or external verification. */
export const COUNTRY_CONFIG_VERSION = 'GLOBAL_COLLECTION_1';
/** Bank field key under profile.bank: ifsc | aba | sortCode | institution | transit | iban | bic | local.<code>. */
export type BankField = { key: string; label: string; pattern: RegExp };
export interface CountryConfig {
 code: string; version: string; collection: boolean; submission: boolean;
 routing: BankField[]; identityTypes: string[]; sources: string[];
 provider: 'EXISTING_INDIA' | 'NOT_CONFIGURED'; ownershipNote: string;
 /** Optional bank identifiers shown after the required routing fields. */
 optionalBank: BankField[];
 /** COUNTRY_POLICY: India, US, UK, Canada. VERIFIED_OVERLAY: baseline plus officially sourced values. FATF_BASELINE: baseline only. */
 basis: 'COUNTRY_POLICY' | 'VERIFIED_OVERLAY' | 'FATF_BASELINE';
 /** Domestic account number format, when published. */
 account?: { label: string; pattern: RegExp };
 /** Identity number formats by document type, when published. Format is never verification. */
 identityFormats?: Record<string, { pattern: RegExp; message: string }>;
}
const entries: Record<string, Omit<CountryConfig,'code'|'version'|'optionalBank'|'basis'>> = {
 // Aadhaar: only the last four digits are collected (masked Aadhaar); the full number is never stored.
 IN: {collection:true,submission:true,routing:[{key:'ifsc',label:'IFSC',pattern:/^[A-Z]{4}0[A-Z0-9]{6}$/}],identityTypes:['PASSPORT','DRIVING_LICENSE','VOTER_ID','AADHAAR','OTHER'],account:{label:'Use 6–20 account digits.',pattern:/^\d{6,20}$/},identityFormats:{AADHAAR:{pattern:/^\d{4}$/,message:'Enter only the last 4 digits of Aadhaar. Never enter the full Aadhaar number.'},PASSPORT:{pattern:/^[A-Z][0-9]{7}$/,message:'Enter an Indian passport number such as A1234567.'}},sources:['https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=11566'],provider:'EXISTING_INDIA',ownershipNote:'Existing India entity-specific ownership and control policy applies.'},
 US: {collection:true,submission:false,routing:[{key:'aba',label:'ABA routing number',pattern:/^\d{9}$/}],identityTypes:['PASSPORT','DRIVING_LICENSE','OTHER'],account:{label:'Use 4–17 account digits.',pattern:/^\d{4,17}$/},sources:['https://www.fincen.gov/resources/statutes-and-regulations/cdd-rule-faqs/','https://www.irs.gov/businesses/employer-identification-number'],provider:'NOT_CONFIGURED',ownershipNote:'Policy review must cover applicable ownership and control identification, including the covered-institution 25% ownership rule; this is not a universal merchant threshold.'},
 GB: {collection:true,submission:false,routing:[{key:'sortCode',label:'Sort Code',pattern:/^\d{6}$/}],identityTypes:['PASSPORT','DRIVING_LICENSE','OTHER'],account:{label:'Use the 8-digit UK account number (add a leading 0 to a 7-digit number).',pattern:/^\d{8}$/},sources:['https://www.gov.uk/guidance/verifying-your-identity-for-companies-house','https://www.gov.uk/find-utr-number','https://www.gov.uk/government/publications/people-with-significant-control-summary-guidance/summary-guidance-for-companies-register-of-people-with-significant-control-pscs'],provider:'NOT_CONFIGURED',ownershipNote:'Directors, significant control and applicable AML ownership rules require approved local policy.'},
 CA: {collection:true,submission:false,routing:[{key:'institution',label:'Institution number',pattern:/^\d{3}$/},{key:'transit',label:'Transit number',pattern:/^\d{5}$/}],identityTypes:['PASSPORT','DRIVING_LICENSE','OTHER'],account:{label:'Use 7–12 account digits.',pattern:/^\d{7,12}$/},sources:['https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/business-registration/business-number-program-account.html','https://fintrac-canafe.canada.ca/guidance-directives/client-clientele/bor-eng'],provider:'NOT_CONFIGURED',ownershipNote:'Beneficial ownership and control requirements require approved Canadian compliance policy.'}
};
const BIC: BankField = {key:'bic',label:'SWIFT/BIC',pattern:/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/};
/** IBAN country for a selectable country: itself, or the country whose IBAN the registry says it uses. */
export const ibanCountry = (code: string) => IBAN[code] ? code : IBAN_ALIASES[code] && IBAN[IBAN_ALIASES[code]] ? IBAN_ALIASES[code] : undefined;
const ibanField = (code: string): BankField[] => { const c = ibanCountry(code); const i = c ? IBAN[c] : undefined; return c && i ? [{key:'iban',label:'IBAN',pattern:new RegExp('^'+c+'[0-9]{2}[A-Z0-9]{'+(i.length-4)+'}$')}] : []; };
/** Every other selectable country: FATF baseline collection plus only officially sourced overlays. Draft only. */
function registryConfig(code: string): Omit<CountryConfig,'code'|'version'> {
 const v = VERIFIED[code];
 const own = [v?.tax?.source, v?.registration?.source, v?.nationalId?.source, ...(v?.routing ?? []).map(r => r.source), v?.account?.source].filter((x): x is string => Boolean(x));
 return {collection:true,submission:false,
  routing:(v?.routing ?? []).map(r => ({key:'local.'+r.key,label:r.label,pattern:r.pattern})),
  optionalBank:[...ibanField(code),BIC],
  ...(v?.account ? {account:{label:'Enter a valid '+v.account.label+'.',pattern:v.account.pattern}} : {}),
  identityTypes:['PASSPORT',...(v?.nationalId ? ['NATIONAL_ID'] : []),'OTHER'],
  sources:[...new Set([FATF_SOURCE,ICAO_SOURCE,BIC_SOURCE,...(ibanCountry(code) ? [IBAN_SOURCE] : []),...own])],
  provider:'NOT_CONFIGURED',
  ownershipNote:'FATF Recommendations 10, 24 and 25 baseline: identify directors, representatives and beneficial owners. The local ownership threshold, accepted documents and verification method need an approved country policy.',
  basis:v || ibanCountry(code) ? 'VERIFIED_OVERLAY' : 'FATF_BASELINE'};
}
export function countryConfig(code: string): CountryConfig {
 const fixed = entries[code];
 return fixed ? {code,version:COUNTRY_CONFIG_VERSION,...fixed,optionalBank:code==='GB'?[{key:'iban',label:'IBAN',pattern:/^GB[0-9]{2}[A-Z0-9]{18}$/},BIC]:[],basis:'COUNTRY_POLICY'} : {code,version:COUNTRY_CONFIG_VERSION,...registryConfig(code)};
}
/** Reads a bank field by its configured key (top-level or local.<code>). */
export function bankValue(bank: Record<string, unknown>, key: string): string | undefined {
 const value = key.startsWith('local.') ? (bank.local as Record<string, string> | undefined)?.[key.slice(6)] : bank[key];
 return typeof value === 'string' ? value : undefined;
}
export function validAba(value:string) {
 if(!/^\d{9}$/.test(value)||/^0+$/.test(value))return false;
 return [...value].reduce((sum,d,i)=>sum+Number(d)*([3,7,1][i%3] ?? 1),0)%10===0;
}
export function validIban(value:string) {
 if(!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value))return false;
 const digits=(value.slice(4)+value.slice(0,4)).replace(/[A-Z]/g,c=>String(c.charCodeAt(0)-55));
 let remainder=0;for(const digit of digits)remainder=(remainder*10+Number(digit))%97;return remainder===1;
}
