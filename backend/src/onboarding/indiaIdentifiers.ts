/**
 * Indian identifier rules beyond the basic format. Format and check digits catch typing mistakes; they never prove a
 * number exists or belongs to the applicant (that needs an authoritative lookup).
 */
export const PAN_FORMAT = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
/** PAN holder status (4th character) per the Income Tax Department. */
export const PAN_STATUS: Readonly<Record<string, string>> = Object.freeze({
    P: 'individual', C: 'company', H: 'Hindu undivided family', F: 'firm or LLP', A: 'association of persons',
    T: 'trust', B: 'body of individuals', L: 'local authority', J: 'artificial juridical person', G: 'government',
});
/** Accepted holder statuses for the business PAN of each business structure. */
export const BUSINESS_PAN_STATUS: Readonly<Record<string, readonly string[]>> = Object.freeze({
    INDIVIDUAL: ['P'], SOLE_PROPRIETOR: ['P'], COMPANY: ['C'], LLP: ['F'], PARTNERSHIP: ['F'], TRUST: ['T'],
});
/** A person's own PAN always has holder status P. */
export const PERSON_PAN_STATUS: readonly string[] = ['P'];
export function panStatusMatches(pan: string, accepted: readonly string[]): boolean {
    return PAN_FORMAT.test(pan) && accepted.includes(pan[3] ?? '');
}

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const GSTIN_FORMAT = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
/** 15th character of a GSTIN: base-36 check character over the first 14 (weights 1,2 alternating, digits summed). */
export function gstinCheckCharacter(first14: string): string | undefined {
    let sum = 0;
    for (let i = 0; i < 14; i++) {
        const v = GSTIN_CHARS.indexOf(first14[i] ?? '');
        if (v < 0) return undefined;
        const product = v * (i % 2 === 0 ? 1 : 2);
        sum += Math.floor(product / 36) + (product % 36);
    }
    return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}
export function gstinChecksumValid(gstin: string): boolean {
    return GSTIN_FORMAT.test(gstin) && gstinCheckCharacter(gstin.slice(0, 14)) === gstin[14];
}
