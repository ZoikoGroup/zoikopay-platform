import { VERIFIED } from './countryRegistry.js';
/** Draft tax collection metadata. Format validation is never verification or eligibility. */
export function countryTax(country: string) {
 const entries: Record<string, {label:string; help:string; placeholder:string; pattern:RegExp; source:string; document:string}> = {
 US:{label:'Employer Identification Number (EIN)',help:'Find this on your Letter 147C or SS-4 Confirmation Letter from the IRS.',placeholder:'00-0000000',pattern:/^\d{2}-?\d{7}$/,source:'https://www.irs.gov/businesses/employer-identification-number',document:'IRS EIN confirmation letter (CP 575 or 147C)'},
 GB:{label:'Unique Taxpayer Reference (UTR)',help:'Find your UTR on tax returns or documents from HMRC.',placeholder:'10-digit UTR',pattern:/^\d{10}(?![\s\S])/,source:'https://www.gov.uk/find-utr-number',document:'HMRC letter showing your UTR'},
 CA:{label:'Business number (BN)',help:'Enter the nine-digit business number issued by the Canada Revenue Agency.',placeholder:'9-digit BN',pattern:/^\d{9}$/,source:'https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/business-registration/business-number-program-account.html',document:'CRA business number confirmation'}
 };
 const verified = VERIFIED[country]?.tax;
 if (!entries[country] && verified) return {label:verified.label,help:'Enter the '+verified.label+' shown on your tax registration documents.',placeholder:verified.example ?? verified.label,pattern:verified.pattern ?? /^[\s\S]{1,100}$/,source:verified.source,document:verified.label+' registration document'};
 return entries[country] ?? {label:'Business tax identification number',help:'Enter the business tax reference issued in your country, if applicable.',placeholder:'Tax identification number',pattern:/^[\s\S]{1,100}$/,source:'',document:'Tax registration document'};
}
/** Draft business registration metadata by country and legal structure. Format validation is never verification.
 * Only identifiers with a published national format are pattern-checked; every other entry accepts free text. */
export function countryRegistration(country: string, entity: string) {
 const any = /^[\s\S]{1,100}$/;
 const generic = {label:'Business registration number', pattern:any, document:'Business registration certificate'};
 if (country === 'IN') return ({
  COMPANY:{label:'Corporate Identification Number (CIN)', pattern:/^[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}$/, document:'Certificate of incorporation (CIN)'},
  LLP:{label:'LLP Identification Number (LLPIN)', pattern:/^[A-Z]{3}-[0-9]{4}$/, document:'LLP certificate of incorporation (LLPIN)'},
  PARTNERSHIP:{label:'Partnership firm registration number', pattern:any, document:'Partnership deed or registration certificate'},
  TRUST:{label:'Trust registration number', pattern:any, document:'Trust deed or registration certificate'},
  SOLE_PROPRIETOR:{label:'Business registration reference (Udyam, shop licence or similar)', pattern:any, document:'Business existence proof'}
 } as Record<string, typeof generic>)[entity] ?? generic;
 if (country === 'GB' && ['COMPANY','LLP'].includes(entity)) return {label:'Company registration number (CRN)', pattern:/^(?:[0-9]{8}|[A-Z]{2}[0-9]{6}|R[0-9]{7})$/, document:'Certificate of incorporation (Companies House)'};
 if (country === 'US' && entity !== 'INDIVIDUAL') return {label:'State business registration (file) number', pattern:any, document:'State formation or registration document'};
 if (country === 'CA' && entity === 'COMPANY') return {label:'Corporation number', pattern:any, document:'Certificate of incorporation'};
 const verified = VERIFIED[country]?.registration;
 if (!['IN','GB','US','CA'].includes(country) && verified && entity !== 'INDIVIDUAL') return {label:verified.label, pattern:verified.pattern ?? any, document:verified.register ? 'Registration extract or certificate from '+verified.register : generic.document};
 return generic;
}
