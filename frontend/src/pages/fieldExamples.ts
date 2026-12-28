/**
 * Fictional sample values shown under number fields ("Example: …"), so people can see the expected format.
 * Every sample passes the form's own format check. They are not real accounts, people or businesses.
 */
import { BUSINESS_PAN_STATUS, IBAN, PAN_FORMAT, VERIFIED, callingCodes, gstinCheckCharacter, ibanCountry } from '../contracts/onboarding';

const PHONE: Record<string, string> = { IN: '9876543210', US: '2025550123', GB: '7700900123', CA: '6135550123' };
const POSTAL: Record<string, string> = { IN: '500001', US: '94105', GB: 'SW1A 1AA', CA: 'K1A 0B1' };
const ACCOUNT: Record<string, string> = { IN: '123456789012', US: '000123456789', GB: '12345678', CA: '1234567' };
const TAX: Record<string, string> = { US: '12-3456789', GB: '1234567890', CA: '123456789' };
const ROUTING: Record<string, string> = { ifsc: 'ABCD0123456', aba: '123456780', sortCode: '123456', institution: '001', transit: '12345' };

/** A sample PAN whose 4th character (holder status) fits the business structure. */
export function panExample(entity = 'INDIVIDUAL') {
    return `ABC${BUSINESS_PAN_STATUS[entity]?.[0] ?? 'P'}S2346Y`;
}

/** A sample GSTIN built on the given PAN (or a sample one), with a correct check character. */
export function gstinExample(pan: string, entity: string) {
    const base = '36' + (PAN_FORMAT.test(pan) ? pan : panExample(entity)) + '1Z';
    return base + (gstinCheckCharacter(base) ?? '');
}

export function phoneExample(country: string) {
    const code = callingCodes[country];
    return code ? `+${code}${PHONE[country] ?? '123456789'}` : undefined;
}

export function postalExample(country: string) {
    return POSTAL[country];
}

export function identityExample(identityType: string, country: string) {
    if (identityType === 'AADHAAR') return '1234';
    if (identityType === 'PASSPORT') return country === 'IN' ? 'A1234567' : ['US', 'GB'].includes(country) ? '123456789' : undefined;
    if (identityType === 'VOTER_ID' && country === 'IN') return 'ABC1234567';
    if (identityType === 'DRIVING_LICENSE') return country === 'IN' ? 'TS0920200001234' : country === 'GB' ? 'MORGA753116SM9IJ' : undefined;
    return undefined;
}

/** The sample for a business-form field path, or undefined when the field has no fixed number format. */
export function fieldExample(path: string, profile: { country: string; entity: string; pan?: string; people?: { identityType?: string; residenceCountry?: string }[] }) {
    const { country, entity } = profile;
    if (path === 'pan') return panExample(entity);
    if (/^people\.\d+\.pan$/.test(path)) return panExample('INDIVIDUAL');
    if (path === 'gstin') return gstinExample(profile.pan ?? '', entity);
    if (path === 'phone' || /^people\.\d+\.phone$/.test(path)) return phoneExample(country);
    if (path.endsWith('.postal')) return postalExample(country);
    if (path.startsWith('taxIdentifiers.')) return TAX[country] ?? VERIFIED[country]?.tax?.example;
    if (path === 'registration') {
        if (country === 'IN') return ({ COMPANY: 'U72900TG2020PTC123456', LLP: 'AAB-1234' } as Record<string, string>)[entity];
        if (country === 'GB') return ['COMPANY', 'LLP'].includes(entity) ? '12345678' : undefined;
        if (['US', 'CA'].includes(country)) return undefined;
        return entity === 'INDIVIDUAL' ? undefined : VERIFIED[country]?.registration?.example;
    }
    if (path === 'bank.account') return ACCOUNT[country] ?? VERIFIED[country]?.account?.example;
    if (path === 'bank.iban') { const c = ibanCountry(country); return c ? IBAN[c]?.example : undefined; }
    if (path === 'bank.bic') return `ABCD${country}2L`;
    if (path.startsWith('bank.local.')) return VERIFIED[country]?.routing?.find(r => r.key === path.slice('bank.local.'.length))?.example;
    if (path.startsWith('bank.')) return ROUTING[path.slice('bank.'.length)];
    const identity = /^people\.(\d+)\.identityReference$/.exec(path);
    if (identity) { const person = profile.people?.[Number(identity[1])]; return identityExample(person?.identityType ?? '', person?.residenceCountry ?? country); }
    return undefined;
}
