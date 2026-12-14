/** Draft tax collection metadata. Format validation is never verification or eligibility. */
export function countryTax(country: string) {
 const entries: Record<string, {label:string; help:string; placeholder:string; pattern:RegExp; source:string}> = {
 US:{label:'Employer Identification Number (EIN)',help:'Find this on your Letter 147C or SS-4 Confirmation Letter from the IRS.',placeholder:'00-0000000',pattern:/^\d{2}-?\d{7}$/,source:'https://www.irs.gov/businesses/employer-identification-number'},
 GB:{label:'Unique Taxpayer Reference (UTR)',help:'Find your UTR on tax returns or documents from HMRC.',placeholder:'10-digit UTR',pattern:/^\d{10}$/,source:'https://www.gov.uk/find-utr-number'},
 CA:{label:'Business number (BN)',help:'Enter the nine-digit business number issued by the Canada Revenue Agency.',placeholder:'9-digit BN',pattern:/^\d{9}$/,source:'https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/business-registration/business-number-program-account.html'}
 };
 return entries[country] ?? {label:'Business tax identification number',help:'Enter the business tax reference issued in your country, if applicable.',placeholder:'Tax identification number',pattern:/^[\s\S]{1,100}$/,source:''};
}
