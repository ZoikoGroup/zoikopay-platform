import { countryConfig, bankValue, validAba, validIban } from './countryConfig.js';
import { usesSsn } from './representative.js';
import { ageOn, usAddressIssues, validEin, validUsPhone } from './usRules.js';
import { isAdult, ukLicenceIssues, validUkPassport, validUkPhone, validUkPostcode } from './ukRules.js';
import { countryTax, countryRegistration } from './countryTax.js';
import { countries } from './countries.js';
import { z } from 'zod';
import { identityEvidenceType } from './aadhaar.js';
import { BUSINESS_PAN_STATUS, PAN_STATUS, PERSON_PAN_STATUS, gstinChecksumValid, panStatusMatches } from './indiaIdentifiers.js';
export const POLICY = 'IN_SANDBOX_ONBOARDING_1';
export const TERMS = 'ZOIKO_SANDBOX_TERMS_1';
export const entityTypes = ['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'] as const;
const text = (n = 500) => z.string().trim().max(n).default('');
/** ID numbers: stray spaces, dots or dashes typed at either end are removed ("D1234567." → "D1234567"); inner characters are kept. */
const idText = () => z.string().max(100).transform(v => v.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).default('');
const address = z.object({ line1: text(), line2: text(), city: text(100), region: text(100), postal: text(20) }).strict();
export const personSchema = z.object({ id: z.string().uuid(), name: text(150), residenceCountry: z.string().refine(c => countries.some(x => x.code === c), 'Choose a valid residence country').optional(), phoneCountry: z.string().refine(c => countries.some(x => x.code === c), 'Choose a valid phone country').optional(), identityMethod: z.enum(['GOVERNMENT_ID','SSN_LAST4']).optional(), ssnLast4: z.string().regex(/^$|^[0-9]{4}$/, 'Enter exactly four digits').optional(), owns25Percent: z.boolean().optional(), onlyOwner25Percent: z.boolean().optional(), nameParts: z.object({ first: text(150), last: text(150) }).strict().optional(), email: text(254), phone: text(30), title: text(100), dob: text(10), address, pan: text(30), identityType: z.enum(['PASSPORT', 'NATIONAL_ID', 'DRIVING_LICENSE', 'VOTER_ID', 'AADHAAR', 'OTHER']).default('OTHER'), identityReference: idText(), ownership: z.number().min(0).max(100).default(0), roles: z.array(z.enum(['REPRESENTATIVE', 'OWNER', 'DIRECTOR', 'PARTNER', 'TRUSTEE', 'SETTLOR', 'BENEFICIARY', 'CONTROLLER'])).max(7) }).strict();
export const profileSchema = z.object({ country: z.string().refine(code => countries.some(c => c.code === code), 'Choose a valid country'), taxIdentifiers: z.record(z.string().refine(code => countries.some(c => c.code === code), 'Invalid tax jurisdiction'), z.string().trim().max(100).refine(value => !Array.from(value).some(char => char.charCodeAt(0) < 32), 'Invalid tax reference')).optional(), entity: z.enum(entityTypes), businessStructure: z.enum(['SINGLE_MEMBER_LLC','MULTI_MEMBER_LLC','PARTNERSHIP','PRIVATE_CORPORATION']).optional(), legalName: text(150), publicName: text(150), pan: text(30), gstApplies: z.boolean(), gstin: text(30), registration: text(100), address, operatingAddress: address.nullable(), phone: text(30), website: text(2048), category: z.enum(['', 'SOFTWARE', 'CLOTHING', 'CONSULTING', 'RETAIL', 'DIGITAL', 'FOOD', 'PROFESSIONAL', 'REGULATED']), description: text(2000), people: z.array(personSchema).max(30), support: z.object({ email: text(254), phone: text(30), website: text(2048), address: address.nullable(), showPhone: z.boolean() }).strict(), descriptor: text(22), shortDescriptor: text(10), bank: z.object({ holder: text(150), account: text(30), ifsc: text(20), name: text(150).optional(), routingCountry: z.string().refine(c => countries.some(x => x.code === c), 'Choose a valid bank country').optional(), aba: text(9).optional(), sortCode: text(6).optional(), institution: text(3).optional(), transit: text(5).optional(), iban: text(34).optional(), bic: text(11).optional(), local: z.record(z.string().regex(/^[a-z][A-Za-z]{1,19}$/), text(40)).optional() }).strict(), capabilities: z.array(z.enum(['CARD_PAYMENTS', 'WEB_CHECKOUT', 'CROSS_BORDER'])).max(3), pep: z.boolean().nullable(), complexOwnership: z.boolean().nullable(), sourceOfFunds: text(2000), beneficiaryClass: text(2000), extraPreferences: z.object({ fraud: z.enum(['BASELINE','STANDARD','PLUS','PRO']).optional(), taxCategory: z.enum(['','Software','Clothing and accessories','Consulting services','Retail','Digital products','Food and drink','Professional services']).optional(), climateBasisPoints: z.union([z.literal(0),z.literal(50),z.literal(100),z.literal(150)]).optional(), deferClimate: z.boolean().optional(), thresholdMinor: z.string().regex(/^\d{0,15}$/).optional() }).strict().optional(), extras: z.object({ fraud: z.literal('BASELINE'), tax: z.literal(false), climate: z.literal(false) }).strict() }).strict();
export type Profile = z.infer<typeof profileSchema>;
export interface Requirement {
    key: string;
    name: string;
    subject: string;
    types: string[];
    checks: string[];
    basis: string;
    reuseCandidates?: {
        id: string;
        filename: string;
        addressConfirmation: boolean;
    }[];
}
export const businessProof = ['REGISTRATION', 'UDYAM', 'SHOP_LICENSE', 'TAX_RETURN', 'GST_CERTIFICATE', 'IEC_LICENSE', 'UTILITY_BILL'];
export const supportsVerification = (p: Profile) => p.country === 'IN' && !['SINGLE_MEMBER_LLC','MULTI_MEMBER_LLC'].includes(p.businessStructure ?? '');
export function requirements(p: Profile): Requirement[] {
    if (!supportsVerification(p)) {
        if (!countryConfig(p.country).collection || p.country === 'IN') return [];
        // Internal draft collection checklist, not an approved jurisdictional CDD policy.
        const rows: Requirement[] = [];
        const add = (kind:string, subject:string, name:string, types:string[], checks:string[]) => rows.push({key:kind+':'+subject,subject,name,types,checks,basis:countryConfig(p.country).version+':DRAFT_COLLECTION'});
        if (!['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity)) add('BUSINESS','business',countryRegistration(p.country,p.entity).document,['REGISTRATION'],['BUSINESS']);
        add('TAX','business',countryTax(p.country).document,['TAX_RETURN'],['BUSINESS']);
        add('ADDRESS','business','Business address proof',['UTILITY_BILL','BANK_STATEMENT','GOVERNMENT_ADDRESS'],['ADDRESS']);
        add('BANK','business','Bank account proof',['BANK_STATEMENT','CANCELLED_CHEQUE'],['BANK']);
        for (const person of p.people) {
            const accepted=countryConfig(person.residenceCountry??p.country).identityTypes;
            add('IDENTITY',person.id,(person.name||'Person')+' — identity',(accepted.includes(person.identityType)?[person.identityType]:accepted).map(identityEvidenceType),['IDENTITY','SANCTIONS','DOCUMENT_AUTHENTICITY']);
            add('ADDRESS',person.id,(person.name||'Person')+' — address',['GOVERNMENT_ADDRESS','UTILITY_BILL'],['ADDRESS']);
        }
        if (['PARTNERSHIP','LLP','COMPANY','TRUST'].includes(p.entity)) add('OWNERSHIP','business','Ownership and control',['OWNERSHIP_DECLARATION'],['OWNERSHIP']);
        if (p.pep || p.complexOwnership || p.capabilities.includes('CROSS_BORDER')) add('EDD','business','Additional business evidence',['EDD_EVIDENCE'],['EDD']);
        return rows;
    }
    const rows: Requirement[] = [];
    const add = (kind: string, subject: string, name: string, types: string[], checks: string[]) => rows.push({ key: kind + ':' + subject, name, subject, types, checks, basis: POLICY });
    add('PAN', 'business', 'Business PAN', ['PAN_CARD'], ['PAN']);
    if (p.entity !== 'INDIVIDUAL') {
        add('BUSINESS', 'business', countryRegistration(p.country, p.entity).document, p.entity === 'SOLE_PROPRIETOR' ? businessProof : ['REGISTRATION'], ['BUSINESS']);
        if (p.entity === 'SOLE_PROPRIETOR')
            add('BUSINESS_SECOND', 'business', 'Second distinct business proof', businessProof.filter(t => t !== 'REGISTRATION'), ['BUSINESS']);
    }
    add('ADDRESS', 'business', 'Business address', ['UTILITY_BILL', 'BANK_STATEMENT', 'GOVERNMENT_ADDRESS'], ['ADDRESS']);
    add('BANK', 'business', 'Bank account proof', ['CANCELLED_CHEQUE', 'BANK_STATEMENT'], ['BANK']);
    if (p.gstApplies)
        add('GST', 'business', 'GST certificate', ['GST_CERTIFICATE'], ['GST']);
    if (['PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'].includes(p.entity)) {
        add('CONSTITUTION', 'business', 'Governing document', ['CONSTITUTION'], ['BUSINESS']);
        add('OWNERSHIP', 'business', 'Ownership and control', ['OWNERSHIP_DECLARATION'], ['OWNERSHIP']);
        add('AUTHORITY', 'business', 'Signatory authority', ['AUTHORIZATION'], ['AUTHORITY']);
    }
    for (const person of p.people) {
        add('IDENTITY', person.id, (person.name || 'Account representative') + ' — identity', [identityEvidenceType(person.identityType)], ['IDENTITY', 'SANCTIONS', 'DOCUMENT_AUTHENTICITY']);
        add('PAN', person.id, (person.name || 'Account representative') + ' — PAN', ['PAN_CARD'], ['PAN']);
        add('ADDRESS', person.id, (person.name || 'Account representative') + ' — address', ['GOVERNMENT_ADDRESS', 'UTILITY_BILL'], ['ADDRESS']);
    }
    if (p.pep || p.complexOwnership || p.capabilities.includes('CROSS_BORDER') || p.category === 'REGULATED')
        add('EDD', 'business', 'Additional business evidence', ['EDD_EVIDENCE'], ['EDD']);
    return rows;
}
export interface Issue {
    path: string;
    message: string;
}
/** Free, offline US checks: EIN prefix, state and ZIP, US phone numbers, SSN last four, adults only. Format is not verification. */
/** Words people type into a box they meant to leave empty ("leave empty", "N/A", "none"…). They break address matching. */
const PLACEHOLDER = /^(leave\s+(it\s+)?(this\s+)?(empty|blank)|empty|blank|n\s*\/?\s*a|none|nil|null|not\s+applicable|-+|\.+)$/i;
export function placeholderIssues(p: Profile): Issue[] {
    const out: Issue[] = [];
    const scan = (a: Record<string, unknown> | null | undefined, path: string) => {
        for (const key of ['line1', 'line2', 'city', 'region', 'postal']) {
            const v = typeof a?.[key] === 'string' ? (a[key] as string).trim() : '';
            if (v && PLACEHOLDER.test(v)) out.push({ path: `${path}.${key}`, message: key === 'line2' ? `Leave this box empty instead of typing "${v}".` : `Enter the real value instead of "${v}".` });
        }
    };
    scan(p.address, 'address'); scan(p.operatingAddress, 'operatingAddress'); scan(p.support.address, 'support.address');
    p.people.forEach((person, i) => scan(person.address, `people.${i}.address`));
    return out;
}
function usIssues(p: Profile): Issue[] {
    const out: Issue[] = [];
    const ein = p.taxIdentifiers?.US ?? '';
    if (ein && /^\d{2}-?\d{7}$/.test(ein) && !validEin(ein)) out.push({ path: 'taxIdentifiers.US', message: 'This EIN starts with a number the IRS does not use. Check the EIN on your IRS letter.' });
    out.push(...usAddressIssues(p.address, 'address'), ...usAddressIssues(p.operatingAddress, 'operatingAddress'), ...usAddressIssues(p.support.address, 'support.address'));
    const usPhone = (v: string | undefined, path: string) => { if (v && v.startsWith('+1') && !validUsPhone(v)) out.push({ path, message: 'Enter a US phone number as +1 and 10 digits, for example +12025550143.' }); };
    usPhone(p.phone, 'phone'); usPhone(p.support.phone, 'support.phone');
    const today = new Date().toISOString().slice(0, 10);
    p.people.forEach((person, i) => {
        if ((person.residenceCountry ?? p.country) === 'US') out.push(...usAddressIssues(person.address, `people.${i}.address`));
        usPhone(person.phone, `people.${i}.phone`);
        if (person.identityMethod === 'SSN_LAST4' && person.ssnLast4 === '0000') out.push({ path: `people.${i}.ssnLast4`, message: 'An SSN never ends in 0000. Check the last four digits.' });
        if (person.dob && /^\d{4}-\d{2}-\d{2}$/.test(person.dob) && person.dob < today && ageOn(person.dob, today) < 18) out.push({ path: `people.${i}.dob`, message: 'This person must be at least 18 years old.' });
    });
    return out;
}
/**
 * Free, offline UK checks: postcodes, +44 phone numbers, adults only, and at submission the passport or driving licence
 * number against the name and date of birth (so a draft that changes country stays saveable). Format is not verification.
 */
function ukIssues(p: Profile, submission: boolean): Issue[] {
    const out: Issue[] = [];
    const postcode = (a: { postal?: string } | null | undefined, path: string) => { const v = (a?.postal ?? '').trim(); if (v && !validUkPostcode(v)) out.push({ path: path + '.postal', message: 'Enter a UK postcode, for example CB1 2JW.' }); };
    postcode(p.address, 'address'); postcode(p.operatingAddress, 'operatingAddress'); postcode(p.support.address, 'support.address');
    const ukPhone = (v: string | undefined, path: string) => { if (v && v.startsWith('+44') && !validUkPhone(v)) out.push({ path, message: 'Enter a UK phone number as +44 without the first 0, for example +441223555012.' }); };
    ukPhone(p.phone, 'phone'); ukPhone(p.support.phone, 'support.phone');
    const today = new Date().toISOString().slice(0, 10);
    p.people.forEach((person, i) => {
        const resident = (person.residenceCountry ?? p.country) === 'GB';
        if (resident) postcode(person.address, `people.${i}.address`);
        ukPhone(person.phone, `people.${i}.phone`);
        if (person.dob && !isAdult(person.dob, today)) out.push({ path: `people.${i}.dob`, message: 'This person must be at least 18 years old.' });
        const ref = person.identityReference ?? '';
        if (!submission) return;
        if (resident && ref && person.identityType === 'PASSPORT' && !validUkPassport(ref)) out.push({ path: `people.${i}.identityReference`, message: 'Enter the 9-digit UK passport number.' });
        if (resident && ref && person.identityType === 'DRIVING_LICENSE') out.push(...ukLicenceIssues(ref, person.name, person.dob ?? '', `people.${i}.identityReference`));
    });
    return out;
}
export function issues(p: Profile, submission = false): Issue[] {
    const out: Issue[] = [];
    out.push(...placeholderIssues(p));
    if(p.bank.routingCountry && p.bank.routingCountry!==p.country)out.push({path:'bank.routingCountry',message:'Confirm settlement details for the selected business country. Cross-country settlement requires an approved provider route.'});
    p.people.forEach((person,i) => {
        const residence = person.residenceCountry ?? p.country;
        if (person.identityMethod === 'SSN_LAST4' && !usesSsn(p.country,residence)) out.push({path:`people.${i}.identityMethod`,message:'Use a government-issued identity document for this country.'});
        if (person.identityMethod === 'SSN_LAST4' && !/^[0-9]{4}$/.test(person.ssnLast4 ?? '')) out.push({path:`people.${i}.ssnLast4`,message:'Enter exactly four digits.'});
        if (submission && residence !== p.country) out.push({path:`people.${i}.residenceCountry`,message:'Cross-country residence verification requires an approved provider route before submission.'});
        if (person.phone && !/^\+[1-9][0-9]{7,14}$/.test(person.phone)) out.push({path:`people.${i}.phone`,message:'Enter a valid phone number with country code.'});
        if (submission && person.owns25Percent !== undefined && person.owns25Percent !== (person.ownership >= 25)) out.push({path:`people.${i}.ownership`,message:'Update the ownership percentage or declaration so they agree.'});
        const format = countryConfig(residence).identityFormats?.[person.identityType];
        if (person.identityMethod !== 'SSN_LAST4' && person.identityReference && format && !format.pattern.test(person.identityReference)) out.push({path:`people.${i}.identityReference`,message:format.message});
    });
    const registration = countryRegistration(p.country, p.entity);
    if (p.entity !== 'INDIVIDUAL' && p.registration && !registration.pattern.test(p.registration)) out.push({path:'registration',message:'Enter a valid '+registration.label+'. Format is not verification.'});
    if (!supportsVerification(p)) {
        const config = countryConfig(p.country);
        const check = (value:string|undefined,path:string,pattern:RegExp,label:string) => {if(value && !pattern.test(value))out.push({path,message:'Enter a valid '+label+'. Format is not verification.'});};
        check(p.phone,'phone',/^\+[1-9][0-9]{7,14}$/,'international phone number');
        check(p.bank.aba,'bank.aba',/^\d{9}$/,'ABA routing number');
        if(p.bank.aba && !validAba(p.bank.aba))out.push({path:'bank.aba',message:'ABA routing checksum is invalid.'});
        for(const field of config.routing)check(bankValue(p.bank,field.key),'bank.'+field.key,field.pattern,field.label);
        const ibanRule=config.basis!=='COUNTRY_POLICY'?config.optionalBank.find(f=>f.key==='iban'):undefined;
        if(ibanRule&&p.bank.iban&&!ibanRule.pattern.test(p.bank.iban))out.push({path:'bank.iban',message:'Enter an IBAN for this country with the registered length. Format is not verification.'});
        if(config.account && p.bank.account && !config.account.pattern.test(p.bank.account))out.push({path:'bank.account',message:config.account.label});
        if(p.bank.iban && !validIban(p.bank.iban))out.push({path:'bank.iban',message:'IBAN checksum or format is invalid.'});
        check(p.bank.bic,'bank.bic',/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/,'SWIFT/BIC');
        p.people.forEach((person,i)=>{
            if(person.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(person.email))out.push({path:`people.${i}.email`,message:'Enter a valid email address.'});
            if(person.dob && (!/^\d{4}-\d{2}-\d{2}$/.test(person.dob) || !Number.isFinite(Date.parse(person.dob)) || new Date(person.dob).toISOString().slice(0,10)!==person.dob || person.dob>=new Date().toISOString().slice(0,10)))out.push({path:`people.${i}.dob`,message:'Enter a valid past date of birth.'});
            if(person.identityReference&&!countryConfig(person.residenceCountry??p.country).identityTypes.includes(person.identityType))out.push({path:`people.${i}.identityType`,message:'Choose an accepted identity document for the residence country.'});
        });
        const value = p.taxIdentifiers?.[p.country] ?? '';
        if (value && !countryTax(p.country).pattern.test(value)) out.push({path:'taxIdentifiers.' + p.country,message:'Enter a valid ' + countryTax(p.country).label + '. Format is not verification.'});
        if (p.country === 'US') out.push(...usIssues(p));
        if (p.country === 'GB') out.push(...ukIssues(p, submission));
        if (submission && !(p.country !== 'IN' && countryConfig(p.country).submission)) out.push({path:p.country === 'IN' ? 'businessStructure' : 'country',message:'This country and business structure support draft saving only. An approved local policy and authorized verification providers are required before submission.'});
        return out;
    }
    const need = (v: unknown, path: string, message: string) => { if (submission && (!v || typeof v === 'string' && !v.trim()))
        out.push({ path, message }); };
    need(p.legalName, 'legalName', 'Enter the legal business name.');
    need(p.pan, 'pan', 'Enter PAN.');
    need(p.description, 'description', 'Describe what you sell.');
    need(p.category, 'category', 'Choose a business category.');
    // PAN: 10 characters (5 letters, 4 digits, 1 letter). The 4th character is the holder status and must match.
    const pan = (value: string, path: string, accepted: readonly string[], holder: string) => { if (!value) return;
        if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(value)) out.push({ path, message: 'Enter PAN in the format ABCPV1234D. Format is not verification.' });
        else if (!panStatusMatches(value, accepted)) out.push({ path, message: 'The 4th character of ' + holder + ' PAN must be ' + accepted.join(' or ') + ' (' + accepted.map(c => PAN_STATUS[c]).join(' or ') + '). This PAN shows ' + (PAN_STATUS[value[3] ?? ''] ?? 'an unknown holder type') + '.' }); };
    pan(p.pan, 'pan', BUSINESS_PAN_STATUS[p.entity] ?? ['P'], 'the business');
    const addr = (a: Profile['address'], prefix: string) => { for (const k of ['line1', 'city', 'region', 'postal'] as const)
        need(a[k], prefix + '.' + k, 'Complete this address field.'); if (a.postal && !/^[1-9][0-9]{5}$/.test(a.postal))
        out.push({ path: prefix + '.postal', message: 'Enter a six-digit Indian PIN code.' }); };
    addr(p.address, 'address');
    if (p.operatingAddress)
        addr(p.operatingAddress, 'operatingAddress');
    const phone = (v: string, path: string) => { if (v && !/^\+[1-9][0-9]{7,14}$/.test(v))
        out.push({ path, message: 'Include country code, for example +919000000000.' }); };
    phone(p.phone, 'phone');
    phone(p.support.phone, 'support.phone');
    need(p.phone, 'phone', 'Enter the business phone number.');
    const url = (v: string, path: string) => { if (v) {
        try {
            const u = new URL(v);
            if (u.protocol !== 'https:' || u.username || u.password || u.hash)
                throw Error();
        }
        catch {
            out.push({ path, message: 'Use a full HTTPS website address without credentials or fragments.' });
        }
    } };
    url(p.website, 'website');
    url(p.support.website, 'support.website');
    if (p.capabilities.includes('WEB_CHECKOUT'))
        need(p.website, 'website', 'Website checkout needs a website.');
    if (p.gstApplies) {
        need(p.gstin, 'gstin', 'Enter GSTIN.');
        if (p.gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(p.gstin))
            out.push({ path: 'gstin', message: 'Enter a valid GSTIN format.' });
        else if (p.gstin && !gstinChecksumValid(p.gstin))
            out.push({ path: 'gstin', message: 'This GSTIN fails its check character. Check it for a typing mistake.' });
        if (p.gstin && p.pan && p.gstin.slice(2, 12) !== p.pan)
            out.push({ path: 'gstin', message: 'GSTIN must contain the business PAN.' });
    }
    if (['PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'].includes(p.entity))
        need(p.registration, 'registration', 'Enter the business registration reference.');
    if (submission && p.people.filter(x => x.roles.includes('REPRESENTATIVE')).length !== 1)
        out.push({ path: 'people', message: 'Identify exactly one authorised representative.' });
    if (new Set(p.people.map(x => x.id)).size !== p.people.length)
        out.push({ path: 'people', message: 'Person references must be unique.' });
    if (p.people.reduce((n, x) => n + x.ownership, 0) > 100)
        out.push({ path: 'people', message: 'Total ownership cannot exceed 100%.' });
    if (submission && ['INDIVIDUAL', 'SOLE_PROPRIETOR'].includes(p.entity) && (p.people.filter(x => x.roles.includes('OWNER') && x.ownership === 100).length !== 1))
        out.push({ path: 'people', message: 'Identify the individual or proprietor with 100% ownership.' });
    if (submission && ['PARTNERSHIP', 'LLP'].includes(p.entity) && !p.people.some(x => x.roles.includes('PARTNER')))
        out.push({ path: 'people', message: 'Add the business partners.' });
    if (submission && p.entity === 'COMPANY' && !p.people.some(x => x.roles.includes('DIRECTOR')))
        out.push({ path: 'people', message: 'Add the directors.' });
    if (submission && p.entity === 'TRUST' && (!p.people.some(x => x.roles.includes('TRUSTEE')) || !p.people.some(x => x.roles.includes('SETTLOR'))))
        out.push({ path: 'people', message: 'Identify trustees and settlors.' });
    if (submission && ['PARTNERSHIP', 'LLP', 'COMPANY'].includes(p.entity) && !p.people.some(x => x.roles.includes('OWNER') && x.ownership > 0 || x.roles.includes('CONTROLLER')))
        out.push({ path: 'people', message: 'Identify the natural owners or the person with ultimate control.' });
    if (submission && p.entity === 'TRUST' && !p.people.some(x => x.roles.includes('BENEFICIARY')) && !p.beneficiaryClass.trim())
        out.push({ path: 'beneficiaryClass', message: 'Identify the beneficiaries or their defined class.' });
    if(submission&&['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity)){const owner=p.people.find(x=>x.roles.includes('OWNER')&&x.ownership===100);if(owner?.pan&&p.pan&&owner.pan!==p.pan)out.push({path:'people',message:'The proprietor PAN must match the business PAN for this legal structure.'});}
    p.people.forEach((x, i) => { if (submission) {
        const special = x.roles.filter(r => ['DIRECTOR', 'PARTNER', 'TRUSTEE', 'SETTLOR', 'BENEFICIARY'].includes(r));
        if (special.some(r => r === 'DIRECTOR' ? p.entity !== 'COMPANY' : r === 'PARTNER' ? !['PARTNERSHIP', 'LLP'].includes(p.entity) : p.entity !== 'TRUST'))
            out.push({ path: `people.${i}.roles`, message: 'Correct the roles that do not apply to this business type.' });
    } if (x.roles.includes('REPRESENTATIVE')) {
        need(x.email, `people.${i}.email`, 'Enter the representative’s email.');
        need(x.phone, `people.${i}.phone`, 'Enter the representative’s phone.');
        need(x.dob, `people.${i}.dob`, 'Enter the representative’s date of birth.');
    } need(x.name, `people.${i}.name`, 'Enter the person’s legal name.'); need(x.pan, `people.${i}.pan`, 'Enter this person’s PAN.'); pan(x.pan, `people.${i}.pan`, PERSON_PAN_STATUS, 'a person’s'); addr(x.address, `people.${i}.address`); need(x.identityReference, `people.${i}.identityReference`, 'Enter the selected identity reference.'); phone(x.phone, `people.${i}.phone`); if (x.email && !z.email().safeParse(x.email).success)
        out.push({ path: `people.${i}.email`, message: 'Enter a valid email.' }); if (x.dob && (!/^\d{4}-\d{2}-\d{2}$/.test(x.dob) || !Number.isFinite(Date.parse(x.dob)) || x.dob >= new Date().toISOString().slice(0, 10)))
        out.push({ path: `people.${i}.dob`, message: 'Enter a valid date of birth in the past.' }); });
    if (p.support.address) addr(p.support.address, 'support.address');
    need(p.support.email, 'support.email', 'Enter customer support email.');
    if (p.support.email && !z.email().safeParse(p.support.email).success)
        out.push({ path: 'support.email', message: 'Enter a valid support email.' });
    need(p.bank.holder, 'bank.holder', 'Enter the bank account holder.');
    need(p.bank.account, 'bank.account', 'Enter the bank account number.');
    need(p.bank.ifsc, 'bank.ifsc', 'Enter IFSC.');
    if (p.bank.account && !/^\d{6,20}$/.test(p.bank.account))
        out.push({ path: 'bank.account', message: 'Use 6–20 account digits.' });
    if (p.bank.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(p.bank.ifsc))
        out.push({ path: 'bank.ifsc', message: 'Enter IFSC in the format ABCD0123456.' });
    need(p.descriptor, 'descriptor', 'Add a recognisable statement descriptor.');
    if (p.descriptor && !/^[A-Za-z][A-Za-z0-9 .-]{4,21}$/.test(p.descriptor))
        out.push({ path: 'descriptor', message: 'Use 5–22 Latin letters, digits, spaces, dots or hyphens. Provider approval is separate.' });
    if (p.shortDescriptor && !/^[A-Za-z][A-Za-z0-9 .-]{1,9}$/.test(p.shortDescriptor))
        out.push({ path: 'shortDescriptor', message: 'Use 2–10 supported characters.' });
    if (submission && !p.capabilities.length)
        out.push({ path: 'capabilities', message: 'Choose a payment option.' });
    if (new Set(p.capabilities).size !== p.capabilities.length)
        out.push({ path: 'capabilities', message: 'Payment options must be distinct.' });
    if (submission && (p.pep === null || p.complexOwnership === null))
        out.push({ path: 'declarations', message: 'Complete the ownership and political exposure declarations.' });
    if (p.pep || p.complexOwnership || p.capabilities.includes('CROSS_BORDER'))
        need(p.sourceOfFunds, 'sourceOfFunds', 'Explain the source of funds.');
    return out;
}
export function reusable(p: Profile, from: Requirement, to: Requirement) {
    if (from.key === to.key || from.key.startsWith('BUSINESS_SECOND') || to.key.startsWith('BUSINESS_SECOND'))
        return false;
    if (from.key.startsWith('PAN:') && to.key.startsWith('PAN:')) {
        const value = (s: string) => s === 'business' ? p.pan : p.people.find(x => x.id === s)?.pan;
        return Boolean(value(from.subject) && value(from.subject) === value(to.subject));
    }
    return from.subject === to.subject && from.key.startsWith('IDENTITY:') && to.key.startsWith('ADDRESS:') &&
        // Aadhaar is excluded: Aadhaar card images are never stored, so they can never confirm an address.
        ['PASSPORT', 'DRIVING_LICENSE', 'VOTER_ID'].includes(p.people.find(x => x.id === from.subject)?.identityType ?? '');
}

/** Versioned sandbox journey. Legacy step names remain readable, but extras are not required. */
export const onboardingSteps = ['businessType', 'businessStructure', 'tax', 'business', 'representative', 'owners', 'products', 'bank', 'public', 'descriptor', 'documents', 'security', 'extras', 'fraud', 'taxExtra', 'climate', 'review'] as const;
export const countryPolicies = countries.map(country => ({ ...country, draftAvailable: true, available: country.code === 'IN', collection: countryConfig(country.code).collection, collectionVersion: countryConfig(country.code).version, provider: countryConfig(country.code).provider, policy: country.code === 'IN' ? POLICY : null }));
/**
 * Whether a draft-only application (any country but India, or an unsupported structure) has filled the core
 * fields a step asks for, with no format errors. Draft-only validation checks formats only, so the sidebar uses
 * this to show progress. It never makes a draft submittable.
 */
export function draftStepComplete(p: Profile, step: string): boolean {
    if (issuesForStep(p, step).length) return false;
    const filled = (...values: (string | undefined)[]) => values.every(v => Boolean(v?.trim()));
    const rep = p.people.find(x => x.roles.includes('REPRESENTATIVE'));
    switch (step) {
        case 'tax': return filled(p.legalName) && (['INDIVIDUAL', 'SOLE_PROPRIETOR'].includes(p.entity) || filled(p.registration));
        case 'business': return filled(p.address.line1, p.address.city, p.phone);
        case 'representative': return Boolean(rep) && filled(rep?.name, rep?.email) && (rep?.identityMethod === 'SSN_LAST4' ? filled(rep.ssnLast4) : filled(rep?.identityReference));
        case 'owners': return p.people.length > 0 && p.people.every(x => filled(x.name));
        case 'products': return filled(p.category, p.description) && p.capabilities.length > 0 && p.pep !== null && p.complexOwnership !== null
            && (!(p.pep || p.complexOwnership || p.capabilities.includes('CROSS_BORDER')) || filled(p.sourceOfFunds));
        case 'bank': return filled(p.bank.holder) && (filled(p.bank.account) || filled(p.bank.iban)) && countryConfig(p.country).routing.every(f => filled(bankValue(p.bank, f.key)));
        // Support phone, and a finished address if one was started; the support email is asked on Review and submit.
        case 'public': return filled(p.support.phone) && (!p.support.address || filled(p.support.address.line1, p.support.address.city));
        case 'descriptor': return filled(p.descriptor);
        default: return false;
    }
}
export function issuesForStep(p: Profile, step: string): Issue[] {
    const all = issues(p, supportsVerification(p)); // Unsupported jurisdictions can navigate and save drafts only.
    const prefixes: Record<string, string[]> = { businessType: ['country','entity'], businessStructure: ['entity'], tax: ['pan','gstin','legalName','registration','taxIdentifiers'], business: ['address','operatingAddress','phone','website'], owners: ['people','beneficiaryClass'], representative: ['people'], products: ['category','description','capabilities','declarations','sourceOfFunds'], bank: ['bank'], public: ['support'], descriptor: ['descriptor','shortDescriptor'] };
    return all.filter(i => {
        if (!((prefixes[step] ?? []).some(prefix => i.path === prefix || i.path.startsWith(prefix + '.')))) return false;
        if (step === 'representative') { const match = /^people\.(\d+)\./.exec(i.path); return match ? Boolean(p.people[Number(match[1])]?.roles.includes('REPRESENTATIVE')) : i.message.includes('representative'); }
        return true;
    });
}
/** Removes details that cannot apply to the selected business country (draft save and resume keep working).
 * Fields always tied to a jurisdiction (PAN, GSTIN, IFSC, other routing codes, other countries' tax numbers,
 * identity types not accepted for the residence) are cleared. Address, account and registration values are
 * cleared only while they are unchanged from the previous country's draft, so new-country entries are kept. */
export function forCountry(next: Profile, previous?: Profile): Profile {
    const p = structuredClone(next);
    if (!previous || previous.country === p.country) return p;
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const blank = () => ({ line1: '', line2: '', city: '', region: '', postal: '' });
    const config = countryConfig(p.country);
    if (p.country !== 'IN') { p.pan = ''; p.gstApplies = false; p.gstin = ''; p.bank.ifsc = ''; for (const x of p.people) x.pan = ''; }
    const tax = p.taxIdentifiers?.[p.country];
    if (tax) p.taxIdentifiers = { [p.country]: tax }; else delete p.taxIdentifiers;
    const routing = new Set<string>(config.routing.map(r => r.key));
    if (!routing.has('aba')) delete p.bank.aba;
    if (!routing.has('sortCode')) delete p.bank.sortCode;
    if (!routing.has('institution')) delete p.bank.institution;
    if (!routing.has('transit')) delete p.bank.transit;
    const optional = new Set(config.optionalBank.map(f => f.key));
    if (!optional.has('iban') || same(p.bank.iban, previous.bank.iban)) delete p.bank.iban;
    if (!optional.has('bic') || same(p.bank.bic, previous.bank.bic)) delete p.bank.bic;
    if (same(p.bank.local, previous.bank.local)) delete p.bank.local;
    else if (p.bank.local) { const keep = new Set(config.routing.filter(r => r.key.startsWith('local.')).map(r => r.key.slice(6))); p.bank.local = Object.fromEntries(Object.entries(p.bank.local).filter(([k]) => keep.has(k))); }
    delete p.bank.routingCountry;
    if (same(p.bank.account, previous.bank.account)) p.bank.account = '';
    if (p.bank.name !== undefined && same(p.bank.name, previous.bank.name)) delete p.bank.name;
    if (same(p.registration, previous.registration)) p.registration = '';
    if (same(p.address, previous.address)) p.address = blank();
    if (p.operatingAddress && same(p.operatingAddress, previous.operatingAddress)) p.operatingAddress = null;
    if (p.support.address && same(p.support.address, previous.support.address)) p.support.address = null;
    for (const x of p.people) {
        const before = previous.people.find(y => y.id === x.id);
        const residence = x.residenceCountry ?? p.country;
        if (!countryConfig(residence).identityTypes.includes(x.identityType)) { x.identityType = 'OTHER'; x.identityReference = ''; }
        if (x.identityMethod === 'SSN_LAST4' && !usesSsn(p.country, residence)) { x.identityMethod = 'GOVERNMENT_ID'; delete x.ssnLast4; }
        // A home address that only followed the old business country is not kept for the new one.
        if (!x.residenceCountry && before && same(x.address, before.address)) x.address = blank();
    }
    return p;
}
