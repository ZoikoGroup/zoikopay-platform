import { countryConfig, validAba, validIban } from './countryConfig.js';
import { subdivisions, usesSsn } from './representative.js';
import { countryTax } from './countryTax.js';
import { countries } from './countries.js';
import { z } from 'zod';
export const POLICY = 'IN_SANDBOX_ONBOARDING_1';
/** TEST sandbox submission for the US and UK, like India (lead approval, OPEN_QUESTIONS Q42 42.22). No provider is connected. */
export const LOCAL_POLICIES: Record<string, string> = { US: 'US_SANDBOX_ONBOARDING_1', GB: 'GB_SANDBOX_ONBOARDING_1' };
export const policyFor = (p: Pick<Profile, 'country'>) => LOCAL_POLICIES[p.country] ?? POLICY;
export const TERMS = 'ZOIKO_SANDBOX_TERMS_1';
export const entityTypes = ['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'] as const;
const text = (n = 500) => z.string().trim().max(n).default('');
const address = z.object({ line1: text(), line2: text(), city: text(100), region: text(100), postal: text(20) }).strict();
export const personSchema = z.object({ id: z.string().uuid(), name: text(150), residenceCountry: z.string().refine(c => countries.some(x => x.code === c), 'Choose a valid residence country').optional(), phoneCountry: z.string().refine(c => countries.some(x => x.code === c), 'Choose a valid phone country').optional(), identityMethod: z.enum(['GOVERNMENT_ID','SSN_LAST4']).optional(), ssnLast4: z.string().regex(/^$|^[0-9]{4}$/, 'Enter exactly four digits').optional(), owns25Percent: z.boolean().optional(), onlyOwner25Percent: z.boolean().optional(), nameParts: z.object({ first: text(150), last: text(150) }).strict().optional(), email: text(254), phone: text(30), title: text(100), dob: text(10), address, pan: text(30), identityType: z.enum(['PASSPORT', 'DRIVING_LICENSE', 'VOTER_ID', 'STATE_ID', 'RESIDENCE_PERMIT', 'OTHER']).default('OTHER'), identityReference: text(100), ownership: z.number().min(0).max(100).default(0), roles: z.array(z.enum(['REPRESENTATIVE', 'OWNER', 'DIRECTOR', 'PARTNER', 'TRUSTEE', 'SETTLOR', 'BENEFICIARY', 'CONTROLLER'])).max(7) }).strict();
export const profileSchema = z.object({ country: z.string().refine(code => countries.some(c => c.code === code), 'Choose a valid country'), taxIdentifiers: z.record(z.string().refine(code => countries.some(c => c.code === code), 'Invalid tax jurisdiction'), z.string().trim().max(100).refine(value => !Array.from(value).some(char => char.charCodeAt(0) < 32), 'Invalid tax reference')).optional(), entity: z.enum(entityTypes), businessStructure: z.enum(['SINGLE_MEMBER_LLC','MULTI_MEMBER_LLC','PARTNERSHIP','PRIVATE_CORPORATION','UK_LTD','UK_PLC','UK_LLP','IN_PRIVATE_LIMITED','IN_PUBLIC_LIMITED','IN_OPC','IN_LLP','IN_SOLE_PROPRIETOR']).optional(), stateOfFormation: text(100).optional(), vatNumber: text(20).optional(), udyam: text(19).optional(), pscConfirmed: z.boolean().optional(), legalName: text(150), publicName: text(150), pan: text(30), gstApplies: z.boolean(), gstin: text(30), registration: text(100), address, operatingAddress: address.nullable(), phone: text(30), website: text(2048), category: z.enum(['', 'SOFTWARE', 'CLOTHING', 'CONSULTING', 'RETAIL', 'DIGITAL', 'FOOD', 'PROFESSIONAL', 'REGULATED']), description: text(2000), people: z.array(personSchema).max(30), support: z.object({ email: text(254), phone: text(30), website: text(2048), address: address.nullable(), showPhone: z.boolean() }).strict(), descriptor: text(22), shortDescriptor: text(10), bank: z.object({ holder: text(150), account: text(30), ifsc: text(20), name: text(150).optional(), routingCountry: z.string().refine(c => countries.some(x => x.code === c), 'Choose a valid bank country').optional(), aba: text(9).optional(), sortCode: text(6).optional(), institution: text(3).optional(), transit: text(5).optional(), iban: text(34).optional(), bic: text(11).optional(), accountType: z.enum(['CHECKING','SAVINGS']).optional() }).strict(), capabilities: z.array(z.enum(['CARD_PAYMENTS', 'WEB_CHECKOUT', 'CROSS_BORDER'])).max(3), pep: z.boolean().nullable(), complexOwnership: z.boolean().nullable(), sourceOfFunds: text(2000), beneficiaryClass: text(2000), extraPreferences: z.object({ fraud: z.enum(['BASELINE','STANDARD','PLUS','PRO']).optional(), taxCategory: z.enum(['','Software','Clothing and accessories','Consulting services','Retail','Digital products','Food and drink','Professional services']).optional(), climateBasisPoints: z.union([z.literal(0),z.literal(50),z.literal(100),z.literal(150)]).optional(), deferClimate: z.boolean().optional(), thresholdMinor: z.string().regex(/^\d{0,15}$/).optional() }).strict().optional(), extras: z.object({ fraud: z.literal('BASELINE'), tax: z.literal(false), climate: z.literal(false) }).strict() }).strict();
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
export const supportsVerification = (p: Profile) => Boolean(LOCAL_POLICIES[p.country]) || p.country === 'IN' && !['SINGLE_MEMBER_LLC','MULTI_MEMBER_LLC'].includes(p.businessStructure ?? '');
export function requirements(p: Profile): Requirement[] {
    if (!supportsVerification(p) || LOCAL_POLICIES[p.country]) {
        if (!countryConfig(p.country).collection || p.country === 'IN') return [];
        // US and UK: their TEST sandbox policy. Others: an internal draft collection checklist, not an approved jurisdictional CDD policy.
        const rows: Requirement[] = [];
        const basis = LOCAL_POLICIES[p.country] ?? countryConfig(p.country).version+':DRAFT_COLLECTION';
        const add = (kind:string, subject:string, name:string, types:string[], checks:string[]) => rows.push({key:kind+':'+subject,subject,name,types,checks,basis});
        const us = p.country === 'US', uk = p.country === 'GB';
        if (!isIndividual(p)) add('BUSINESS','business',us?'Articles of incorporation or organization':uk?'Certificate of incorporation':'Business registration certificate',us?['FORMATION_DOCUMENT','REGISTRATION']:uk?['CERT_INCORPORATION','REGISTRATION']:['REGISTRATION'],['BUSINESS']);
        if (uk && ['COMPANY','LLP'].includes(p.entity)) add('CONSTITUTION','business',p.entity==='LLP'?'LLP agreement':'Articles of association',['ARTICLES_OF_ASSOCIATION','CONSTITUTION'],['BUSINESS']);
        add('TAX','business',us?'IRS EIN confirmation letter (CP 575 or 147C)':uk?'HMRC letter showing your UTR':'Tax registration document',us?['EIN_LETTER','TAX_RETURN']:uk?['HMRC_LETTER','TAX_RETURN']:['TAX_RETURN'],['BUSINESS']);
        if (uk && p.vatNumber) add('VAT','business','VAT registration certificate',['VAT_CERTIFICATE'],['BUSINESS']);
        add('ADDRESS','business','Business address proof',uk?['UTILITY_BILL','BANK_STATEMENT','COUNCIL_TAX_BILL']:['UTILITY_BILL','BANK_STATEMENT','GOVERNMENT_ADDRESS'],['ADDRESS']);
        add('BANK','business','Bank account proof',us?['BANK_STATEMENT','VOIDED_CHECK']:uk?['BANK_STATEMENT']:['BANK_STATEMENT','CANCELLED_CHEQUE'],['BANK']);
        for (const person of p.people) {
            const accepted=countryConfig(person.residenceCountry??p.country).identityTypes;
            add('IDENTITY',person.id,(person.name||'Person')+' — identity',accepted.includes(person.identityType)?[person.identityType]:accepted,['IDENTITY','SANCTIONS','DOCUMENT_AUTHENTICITY']);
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
        add('BUSINESS', 'business', 'Business existence proof', p.entity === 'SOLE_PROPRIETOR' ? businessProof : ['REGISTRATION'], ['BUSINESS']);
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
        add('IDENTITY', person.id, (person.name || 'Account representative') + ' — identity', [person.identityType], ['IDENTITY', 'SANCTIONS', 'DOCUMENT_AUTHENTICITY']);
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
export function issues(p: Profile, submission = false): Issue[] {
    const out: Issue[] = [];
    if(p.bank.routingCountry && p.bank.routingCountry!==p.country)out.push({path:'bank.routingCountry',message:'Confirm settlement details for the selected business country. Cross-country settlement requires an approved provider route.'});
    p.people.forEach((person,i) => {
        const residence = person.residenceCountry ?? p.country;
        if (person.identityMethod === 'SSN_LAST4' && !usesSsn(p.country,residence)) out.push({path:`people.${i}.identityMethod`,message:'Use a government-issued identity document for this country.'});
        if (person.identityMethod === 'SSN_LAST4' && !/^[0-9]{4}$/.test(person.ssnLast4 ?? '')) out.push({path:`people.${i}.ssnLast4`,message:'Enter exactly four digits.'});
        if (submission && residence !== p.country) out.push({path:`people.${i}.residenceCountry`,message:'Cross-country residence verification requires an approved provider route before submission.'});
        if (person.phone && !/^\+[1-9][0-9]{7,14}$/.test(person.phone)) out.push({path:`people.${i}.phone`,message:'Enter a valid phone number with country code.'});
        if (submission && person.owns25Percent !== undefined && person.owns25Percent !== (person.ownership >= 25)) out.push({path:`people.${i}.ownership`,message:'Update the ownership percentage or declaration so they agree.'});
    });
    if (!supportsVerification(p) || LOCAL_POLICIES[p.country]) {
        const config = countryConfig(p.country);
        const check = (value:string|undefined,path:string,pattern:RegExp,label:string) => {if(value && !pattern.test(value))out.push({path,message:'Enter a valid '+label+'. Format is not verification.'});};
        check(p.phone,'phone',/^\+[1-9][0-9]{7,14}$/,'international phone number');
        check(p.bank.aba,'bank.aba',/^\d{9}$/,'ABA routing number');
        if(p.bank.aba && !validAba(p.bank.aba))out.push({path:'bank.aba',message:'ABA routing checksum is invalid.'});
        for(const field of config.routing)check(p.bank[field.key],'bank.'+field.key,field.pattern,field.label);
        if(p.bank.iban && !validIban(p.bank.iban))out.push({path:'bank.iban',message:'IBAN checksum or format is invalid.'});
        check(p.bank.bic,'bank.bic',/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/,'SWIFT/BIC');
        p.people.forEach((person,i)=>{
            if(person.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(person.email))out.push({path:`people.${i}.email`,message:'Enter a valid email address.'});
            if(person.dob && (!/^\d{4}-\d{2}-\d{2}$/.test(person.dob) || !Number.isFinite(Date.parse(person.dob)) || new Date(person.dob).toISOString().slice(0,10)!==person.dob || person.dob>=new Date().toISOString().slice(0,10)))out.push({path:`people.${i}.dob`,message:'Enter a valid past date of birth.'});
            if(person.identityReference&&!countryConfig(person.residenceCountry??p.country).identityTypes.includes(person.identityType))out.push({path:`people.${i}.identityType`,message:'Choose an accepted identity document for the residence country.'});
        });
        const value = p.taxIdentifiers?.[p.country] ?? '';
        if (value && !countryTax(p.country).pattern.test(value)) out.push({path:'taxIdentifiers.' + p.country,message:'Enter a valid ' + countryTax(p.country).label + '. Format is not verification.'});
        // US and UK: everything an application there needs, listed on Review and checked on submit.
        if (submission) for (const i of localIssues(p, true)) if (!out.some(o => o.path === i.path)) out.push(i);
        if (submission && !supportsVerification(p)) out.push({path:p.country === 'IN' ? 'businessStructure' : 'country',message:'This country and business structure support draft saving only. An approved local policy and authorized verification providers are required before submission.'});
        return out;
    }
    const need = (v: unknown, path: string, message: string) => { if (submission && (!v || typeof v === 'string' && !v.trim()))
        out.push({ path, message }); };
    need(p.legalName, 'legalName', 'Enter the legal business name.');
    need(p.pan, 'pan', 'Enter PAN.');
    need(p.description, 'description', 'Describe what you sell.');
    need(p.category, 'category', 'Choose a business category.');
    const pan = (value: string, path: string) => { if (value && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(value))
        out.push({ path, message: 'Enter PAN in the format ABCPV1234D. Format is not verification.' }); };
    pan(p.pan, 'pan');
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
        if (p.gstin && p.pan && p.gstin.slice(2, 12) !== p.pan)
            out.push({ path: 'gstin', message: 'GSTIN must contain the business PAN.' });
    }
    if (['PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'].includes(p.entity))
        need(p.registration, 'registration', 'Enter the business registration reference.');
    // India registry numbers: CIN for companies, LLPIN for LLPs, optional Udyam (MSME). Format is not verification.
    const registry = p.registration.replace(/\s/g, '').toUpperCase();
    if (registry && p.entity === 'COMPANY' && !/^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/.test(registry))
        out.push({ path: 'registration', message: 'Enter the 21-character CIN, for example U12345MH2020PTC123456. Format is not verification.' });
    if (registry && p.entity === 'LLP' && !/^[A-Z]{3}-\d{4}$/.test(registry))
        out.push({ path: 'registration', message: 'Enter the LLPIN, for example AAA-1234. Format is not verification.' });
    if (p.udyam && !/^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/.test(p.udyam.trim().toUpperCase()))
        out.push({ path: 'udyam', message: 'Enter the Udyam number, for example UDYAM-MH-12-1234567. Format is not verification.' });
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
    } need(x.name, `people.${i}.name`, 'Enter the person’s legal name.'); need(x.pan, `people.${i}.pan`, 'Enter this person’s PAN.'); pan(x.pan, `people.${i}.pan`); addr(x.address, `people.${i}.address`); need(x.identityReference, `people.${i}.identityReference`, 'Enter the selected identity reference.'); phone(x.phone, `people.${i}.phone`); if (x.email && !z.email().safeParse(x.email).success)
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
/** Per-country formats for the draft collection checks below. Format is not verification. */
interface LocalRules {
    postal: RegExp; postalMessage: string;
    phone: RegExp; phoneMessage: string;
    regions?: string[]; regionRequired: boolean;
    /** Tax and registration numbers, plus country-specific ownership rules. */
    business(p: Profile, required: boolean, need: (v: unknown, path: string, message: string) => void, out: Issue[]): void;
    bank(p: Profile, need: (v: unknown, path: string, message: string) => void, out: Issue[]): void;
}
const LOCAL_RULES: Record<string, LocalRules> = {
    US: {
        postal: /^\d{5}(-\d{4})?$/, postalMessage: 'Enter a 5-digit ZIP code, for example 94103 or 94103-1234.',
        phone: /^\+1[2-9]\d{9}$/, phoneMessage: 'Enter a US phone number with +1, for example +12015550123.',
        regions: subdivisions.US, regionRequired: true,
        business(p, required, need, out) {
            const ein = p.taxIdentifiers?.US ?? '';
            need(p.legalName, 'legalName', 'Enter the legal business name shown on your IRS documents.');
            if (!isIndividual(p)) {
                need(ein, 'taxIdentifiers.US', 'Enter the business EIN.');
                need(p.stateOfFormation, 'stateOfFormation', 'Choose the state where the business was incorporated or organized.');
                if (required && !p.people.some(x => x.roles.includes('CONTROLLER')))
                    out.push({ path: 'people', message: 'Add at least one person with significant control, for example the CEO, and mark them as controller.' });
            } else if (required && !ein && !p.people.some(x => x.roles.includes('OWNER') && x.identityMethod === 'SSN_LAST4' && /^\d{4}$/.test(x.ssnLast4 ?? ''))) {
                out.push({ path: 'taxIdentifiers.US', message: 'Enter an EIN, or give the owner’s last 4 SSN digits in Account representative.' });
            }
            if (p.stateOfFormation && !(subdivisions.US ?? []).includes(p.stateOfFormation)) out.push({ path: 'stateOfFormation', message: 'Choose a US state.' });
        },
        bank(p, need, out) {
            need(p.bank.aba, 'bank.aba', 'Enter the 9-digit ABA routing number.');
            need(p.bank.accountType, 'bank.accountType', 'Choose checking or savings.');
            if (p.bank.account && !/^\d{4,17}$/.test(p.bank.account)) out.push({ path: 'bank.account', message: 'Use 4–17 account digits.' });
        },
    },
    GB: {
        postal: /^(GIR 0AA|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})$/i, postalMessage: 'Enter a UK postcode, for example SW1A 1AA.',
        phone: /^\+44[1-9]\d{8,9}$/, phoneMessage: 'Enter a UK phone number with +44, for example +442071234567.',
        regionRequired: false,
        business(p, required, need, out) {
            need(p.legalName, 'legalName', 'Enter the legal business name shown at Companies House.');
            need(p.taxIdentifiers?.GB, 'taxIdentifiers.GB', 'Enter the 10-digit UTR from HMRC.');
            const registered = ['COMPANY', 'LLP'].includes(p.entity);
            if (registered) need(p.registration, 'registration', 'Enter the Company Registration Number from Companies House.');
            if (p.registration && registered && !/^((SC|NI|OC|SO|NC|R)\d{6}|\d{8})$/i.test(p.registration.replace(/\s/g, '')))
                out.push({ path: 'registration', message: 'Enter an 8-character Company Registration Number, for example 12345678 or SC123456.' });
            if (p.vatNumber && !/^GB(\d{9}|\d{12})$/i.test(p.vatNumber.replace(/\s/g, '')))
                out.push({ path: 'vatNumber', message: 'Enter a VAT number as GB and 9 digits, for example GB123456789.' });
            if (required && p.entity === 'COMPANY' && !p.people.some(x => x.roles.includes('DIRECTOR')))
                out.push({ path: 'people', message: 'Add the company directors.' });
            if (required && registered && !p.people.some(x => x.ownership > 25 || x.roles.includes('CONTROLLER')))
                out.push({ path: 'people', message: 'Add each person with significant control (over 25% of shares or votes, or who controls the board).' });
            if (required && registered && p.pscConfirmed !== true)
                out.push({ path: 'pscConfirmed', message: 'Confirm the people listed match the PSC register at Companies House.' });
        },
        bank(p, need, out) {
            need(p.bank.sortCode, 'bank.sortCode', 'Enter the 6-digit sort code.');
            if (p.bank.account && !/^\d{8}$/.test(p.bank.account)) out.push({ path: 'bank.account', message: 'Use the 8-digit account number.' });
        },
    },
};
const isIndividual = (p: Profile) => ['INDIVIDUAL', 'SOLE_PROPRIETOR'].includes(p.entity);

/**
 * Draft collection checks for a country in LOCAL_RULES (United States, United
 * Kingdom), TEST only. Formats always; with `required` also every field that
 * country's application needs, listed on Review. None of this enables
 * submission: supportsVerification stays India only until a local policy and
 * provider are approved (Q42).
 */
export function localIssues(p: Profile, required: boolean): Issue[] {
    const rules = LOCAL_RULES[p.country];
    if (!rules) return [];
    const out: Issue[] = [];
    const need = (v: unknown, path: string, message: string) => { if (required && (!v || typeof v === 'string' && !v.trim())) out.push({ path, message }); };
    const phone = (v: string | undefined, path: string) => { if (v && !rules.phone.test(v)) out.push({ path, message: rules.phoneMessage }); };
    const addr = (a: Profile['address'] | null | undefined, prefix: string, mandatory: boolean) => {
        if (!a) return;
        if (mandatory) for (const k of ['line1', 'city', ...(rules.regionRequired ? ['region'] as const : []), 'postal'] as const) need(a[k], prefix + '.' + k, 'Complete this address field.');
        if (a.postal && !rules.postal.test(a.postal.trim())) out.push({ path: prefix + '.postal', message: rules.postalMessage });
        if (a.region && rules.regions && !rules.regions.includes(a.region)) out.push({ path: prefix + '.region', message: 'Choose a state from the list.' });
    };
    rules.business(p, required, need, out);
    addr(p.address, 'address', true);
    addr(p.operatingAddress, 'operatingAddress', true);
    addr(p.support.address, 'support.address', false);
    need(p.phone, 'phone', 'Enter the business phone number.');
    phone(p.phone, 'phone');
    phone(p.support.phone, 'support.phone');
    need(p.category, 'category', 'Choose a business category.');
    need(p.description, 'description', 'Describe what you sell.');
    if (required && p.people.filter(x => x.roles.includes('REPRESENTATIVE')).length !== 1) out.push({ path: 'people', message: 'Identify exactly one account representative.' });
    p.people.forEach((x, i) => {
        const at = 'people.' + i, resident = (x.residenceCountry ?? p.country) === p.country;
        need(x.name, at + '.name', 'Enter the person’s legal name.');
        if (resident) addr(x.address, at + '.address', true);
        if ((x.phoneCountry ?? x.residenceCountry ?? p.country) === p.country) phone(x.phone, at + '.phone');
        if (x.roles.includes('REPRESENTATIVE')) {
            need(x.email, at + '.email', 'Enter the representative’s email.');
            need(x.phone, at + '.phone', 'Enter the representative’s phone.');
            need(x.dob, at + '.dob', 'Enter the representative’s date of birth.');
            const adult = /^\d{4}-\d{2}-\d{2}$/.test(x.dob) ? String(Number(x.dob.slice(0, 4)) + 18) + x.dob.slice(4) : '';
            if (adult && adult > new Date().toISOString().slice(0, 10))
                out.push({ path: at + '.dob', message: 'The representative must be at least 18 years old.' });
        }
        if (x.identityMethod !== 'SSN_LAST4') need(x.identityReference, at + '.identityReference', p.country === 'US' ? 'Enter a government ID number, or use the last 4 SSN digits.' : 'Enter the government ID number.');
    });
    if (p.people.reduce((n, x) => n + x.ownership, 0) > 100) out.push({ path: 'people', message: 'Total ownership cannot exceed 100%.' });
    if (required && isIndividual(p) && p.people.filter(x => x.roles.includes('OWNER') && x.ownership === 100).length !== 1)
        out.push({ path: 'people', message: 'Identify the owner with 100% ownership.' });
    need(p.support.email, 'support.email', 'Enter customer support email.');
    need(p.bank.holder, 'bank.holder', 'Enter the bank account holder.');
    need(p.bank.account, 'bank.account', 'Enter the bank account number.');
    rules.bank(p, need, out);
    need(p.descriptor, 'descriptor', 'Add a recognisable statement descriptor.');
    if (p.descriptor && !/^[A-Za-z][A-Za-z0-9 .-]{4,21}$/.test(p.descriptor)) out.push({ path: 'descriptor', message: 'Use 5–22 Latin letters, digits, spaces, dots or hyphens.' });
    if (required && !p.capabilities.length) out.push({ path: 'capabilities', message: 'Choose a payment option.' });
    if (required && (p.pep === null || p.complexOwnership === null)) out.push({ path: 'declarations', message: 'Complete the ownership and political exposure declarations.' });
    return out;
}
/** United States checks (kept for callers and tests). */
export const usIssues = (p: Profile, required: boolean) => localIssues({ ...p, country: 'US' }, required);
export function reusable(p: Profile, from: Requirement, to: Requirement) {
    if (from.key === to.key || from.key.startsWith('BUSINESS_SECOND') || to.key.startsWith('BUSINESS_SECOND'))
        return false;
    if (from.key.startsWith('PAN:') && to.key.startsWith('PAN:')) {
        const value = (s: string) => s === 'business' ? p.pan : p.people.find(x => x.id === s)?.pan;
        return Boolean(value(from.subject) && value(from.subject) === value(to.subject));
    }
    return from.subject === to.subject && from.key.startsWith('IDENTITY:') && to.key.startsWith('ADDRESS:') && ['PASSPORT', 'DRIVING_LICENSE', 'VOTER_ID', 'STATE_ID', 'RESIDENCE_PERMIT'].includes(p.people.find(x => x.id === from.subject)?.identityType ?? '');
}

/** Versioned sandbox journey. Legacy step names remain readable, but extras are not required. */
export const onboardingSteps = ['businessType', 'businessStructure', 'tax', 'business', 'representative', 'owners', 'products', 'bank', 'public', 'descriptor', 'documents', 'security', 'extras', 'fraud', 'taxExtra', 'climate', 'review'] as const;
export const countryPolicies = countries.map(country => ({ ...country, draftAvailable: true, available: country.code === 'IN' || Boolean(LOCAL_POLICIES[country.code]), collection: countryConfig(country.code).collection, collectionVersion: countryConfig(country.code).version, provider: countryConfig(country.code).provider, policy: country.code === 'IN' ? POLICY : LOCAL_POLICIES[country.code] ?? null }));
/** `complete`: also count required US/UK fields, for the progress ticks (Continue only blocks on formats there). */
export function issuesForStep(p: Profile, step: string, complete = false): Issue[] {
    const local = Boolean(LOCAL_POLICIES[p.country]);
    const all = issues(p, supportsVerification(p) && (!local || complete)); // Unsupported jurisdictions can navigate and save drafts only.
    // US and UK: format mistakes (postcode, phone, account digits) show on each step; required fields are listed on Review.
    if (local || !supportsVerification(p)) for (const i of localIssues(p, false)) if (!all.some(o => o.path === i.path)) all.push(i);
    const prefixes: Record<string, string[]> = { businessType: ['country','entity'], businessStructure: ['entity'], tax: ['pan','gstin','legalName','registration','taxIdentifiers','stateOfFormation','vatNumber','udyam'], business: ['address','operatingAddress','phone','website'], owners: ['people','beneficiaryClass','pscConfirmed'], representative: ['people'], products: ['category','description','capabilities','declarations','sourceOfFunds'], bank: ['bank'], public: ['support'], descriptor: ['descriptor','shortDescriptor'] };
    return all.filter(i => {
        if (!((prefixes[step] ?? []).some(prefix => i.path === prefix || i.path.startsWith(prefix + '.')))) return false;
        if (step === 'representative') { const match = /^people\.(\d+)\./.exec(i.path); return match ? Boolean(p.people[Number(match[1])]?.roles.includes('REPRESENTATIVE')) : i.message.includes('representative'); }
        return true;
    });
}
