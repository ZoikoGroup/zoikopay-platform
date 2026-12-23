import { compareIdentifier } from './matching.js';
/**
 * Aadhaar safeguards (Phase 4). Only the last 4 digits of an Aadhaar number are ever collected or stored.
 *
 * - Aadhaar Act s.29 and the Aadhaar (Sharing of Information) Regulations restrict storage and display of Aadhaar
 *   numbers; RBI KYC Master Direction para 16 (Explanation 1) requires the number to be redacted on copies.
 * - Direct Aadhaar card image uploads are refused (owner decision D3). The only Aadhaar route is an authorised
 *   DigiLocker flow, which returns a masked number.
 * - Detection here is defence in depth for text-bearing content. It cannot read text inside images or compressed
 *   PDF streams; that limitation is a recorded production blocker.
 */
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];

/** Verhoeff checksum, used by UIDAI for the final Aadhaar digit. */
export function verhoeffValid(digits: string): boolean {
    if (!/^\d+$/.test(digits)) return false;
    let c = 0;
    const reversed = [...digits].reverse();
    for (let i = 0; i < reversed.length; i++) c = D[c]?.[P[i % 8]?.[Number(reversed[i])] ?? 0] ?? -1;
    return c === 0;
}

/** A full 12-digit Aadhaar number: does not start with 0 or 1 and has a valid Verhoeff check digit. */
export function isFullAadhaar(value: string): boolean {
    const digits = value.replace(/[\s-]/g, '');
    return /^[2-9]\d{11}$/.test(digits) && verhoeffValid(digits);
}

/** True when text contains something shaped like a full Aadhaar number (spaces or hyphens allowed between groups). */
export function containsFullAadhaar(text: string): boolean {
    for (const m of text.matchAll(/(?<!\d)([2-9]\d{3})[ -]?(\d{4})[ -]?(\d{4})(?!\d)/g)) if (verhoeffValid(m.slice(1, 4).join(''))) return true;
    return false;
}

/** Document types that can never be uploaded: Aadhaar images, and evidence that only an authorised DigiLocker flow may create. */
export const NON_UPLOADABLE_TYPES: readonly string[] = ['AADHAAR', 'DIGILOCKER_AADHAAR'];
export const AADHAAR_UPLOAD_REFUSAL = 'Aadhaar card images cannot be uploaded. Use DigiLocker verification when it is available, or choose another accepted identity document.';

/** Evidence type used for an Aadhaar identity: satisfied only by a DigiLocker identity check, never by an upload. */
export const DIGILOCKER_AADHAAR = 'DIGILOCKER_AADHAAR';
export const identityEvidenceType = (type: string) => type === 'AADHAAR' ? DIGILOCKER_AADHAAR : type;
/** A requirement whose every accepted type is non-uploadable is met by its provider check, not by a document. */
export const providerOnlyEvidence = (types: readonly string[]) => types.length > 0 && types.every(t => NON_UPLOADABLE_TYPES.includes(t));
/** Fields whose digits are legitimately long numbers (accounts, phones, postal codes) are not scanned. */
const numericKeys = /phone|account|iban|aba|routing|sort|bsb|ifsc|swift|bic|postal|ownership|version|^id$|Id$|registration|taxIdentifiers|gstin|^pan$/i;
/** Paths of free-text profile fields that contain a full Aadhaar number. */
export function fullAadhaarPaths(value: unknown, path = ''): string[] {
    if (typeof value === 'string') return containsFullAadhaar(value) ? [path] : [];
    if (Array.isArray(value)) return value.flatMap((v, i) => fullAadhaarPaths(v, path + '.' + i));
    if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => numericKeys.test(k) ? [] : fullAadhaarPaths(v, path ? path + '.' + k : k));
    return [];
}
export type NumberMatch = 'MATCH' | 'MISMATCH' | 'UNMASKED_AADHAAR' | 'MISSING';
/**
 * Compare a provider-returned document number with what was collected. For Aadhaar the provider value must be masked
 * (8 masked characters then 4 digits) and only the last 4 digits are compared; an unmasked value is refused and must
 * not be stored. Other documents compare the full normalised reference.
 */
export function identityNumberMatches(identityType: string, stored: string, provided: string | undefined): NumberMatch {
    if (!provided || !stored) return 'MISSING';
    const compact = provided.replace(/[\s-]/g, '');
    if (identityType === 'AADHAAR') {
        if (/^\d{12}$/.test(compact)) return 'UNMASKED_AADHAAR';
        const masked = /^[xX*•]{8}(\d{4})$/.exec(compact);
        return masked && /^\d{4}$/.test(stored) && masked[1] === stored ? 'MATCH' : 'MISMATCH';
    }
    return compareIdentifier('DOCUMENT_NUMBER', stored, provided).status;
}
