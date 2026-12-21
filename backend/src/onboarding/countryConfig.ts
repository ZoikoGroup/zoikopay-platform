/** Collection profiles are not regulatory approval or external verification. */
export const COUNTRY_CONFIG_VERSION = 'GLOBAL_COLLECTION_1';
export type BankField = { key: 'ifsc' | 'aba' | 'sortCode' | 'institution' | 'transit' | 'iban' | 'bic'; label: string; pattern: RegExp };
export interface CountryConfig {
 code: string; version: string; collection: boolean; submission: boolean;
 routing: BankField[]; identityTypes: string[]; sources: string[];
 provider: 'EXISTING_INDIA' | 'NOT_CONFIGURED'; ownershipNote: string;
}
const entries: Record<string, Omit<CountryConfig,'code'|'version'>> = {
 IN: {collection:true,submission:true,routing:[{key:'ifsc',label:'IFSC',pattern:/^[A-Z]{4}0[A-Z0-9]{6}$/}],identityTypes:['PASSPORT','DRIVING_LICENSE','VOTER_ID','OTHER'],sources:['https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=11566'],provider:'EXISTING_INDIA',ownershipNote:'Existing India entity-specific ownership and control policy applies.'},
 US: {collection:true,submission:false,routing:[{key:'aba',label:'ABA routing number',pattern:/^\d{9}$/}],identityTypes:['DRIVING_LICENSE','STATE_ID','PASSPORT','OTHER'],sources:['https://www.fincen.gov/resources/statutes-and-regulations/cdd-rule-faqs/','https://www.irs.gov/businesses/employer-identification-number'],provider:'NOT_CONFIGURED',ownershipNote:'Policy review must cover applicable ownership and control identification, including the covered-institution 25% ownership rule; this is not a universal merchant threshold.'},
 GB: {collection:true,submission:false,routing:[{key:'sortCode',label:'Sort Code',pattern:/^\d{6}$/}],identityTypes:['PASSPORT','DRIVING_LICENSE','RESIDENCE_PERMIT','OTHER'],sources:['https://www.gov.uk/guidance/verifying-your-identity-for-companies-house','https://www.gov.uk/find-utr-number','https://www.gov.uk/government/publications/people-with-significant-control-summary-guidance/summary-guidance-for-companies-register-of-people-with-significant-control-pscs'],provider:'NOT_CONFIGURED',ownershipNote:'Directors, significant control and applicable AML ownership rules require approved local policy.'},
 CA: {collection:true,submission:false,routing:[{key:'institution',label:'Institution number',pattern:/^\d{3}$/},{key:'transit',label:'Transit number',pattern:/^\d{5}$/}],identityTypes:['PASSPORT','DRIVING_LICENSE','OTHER'],sources:['https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/business-registration/business-number-program-account.html','https://fintrac-canafe.canada.ca/guidance-directives/client-clientele/bor-eng'],provider:'NOT_CONFIGURED',ownershipNote:'Beneficial ownership and control requirements require approved Canadian compliance policy.'}
};
export function countryConfig(code: string): CountryConfig {
 return {code,version:COUNTRY_CONFIG_VERSION,...(entries[code]??{collection:false,submission:false,routing:[],identityTypes:['PASSPORT','OTHER'],sources:[],provider:'NOT_CONFIGURED' as const,ownershipNote:'No approved country policy. Draft collection only.'})};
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
