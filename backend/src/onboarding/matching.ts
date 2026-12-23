/**
 * Strict matching engine for verification results (TEST only).
 *
 * Official identifiers are compared character by character after a documented, field-specific canonical form.
 * There is no fuzzy matching, no correction of the merchant's value and no override: one differing character is a
 * MISMATCH and blocks automatic approval. Results carry the field and a machine reason only; submitted and verified
 * values are never logged, stored or returned by this module.
 */

/**
 * Canonical forms. Only presentation that the issuing scheme itself ignores is removed:
 * - CASE_INSENSITIVE_COMPACT: Unicode NFKC, all whitespace removed, ASCII upper case. For schemes defined in upper-case
 *   letters and digits where spacing is presentational (PAN, GSTIN, CIN, LLPIN, IFSC, IBAN, SWIFT/BIC).
 * - DIGITS_COMPACT: NFKC, whitespace removed, nothing else. Leading zeros and every digit are significant.
 * - TRIMMED_EXACT: NFKC and surrounding whitespace removed. Case, hyphens, slashes and inner characters are significant.
 */
export type CanonicalForm = 'CASE_INSENSITIVE_COMPACT' | 'DIGITS_COMPACT' | 'TRIMMED_EXACT';
export const IDENTIFIER_FORMS = Object.freeze({
    PAN: 'CASE_INSENSITIVE_COMPACT', GSTIN: 'CASE_INSENSITIVE_COMPACT', CIN: 'CASE_INSENSITIVE_COMPACT', LLPIN: 'CASE_INSENSITIVE_COMPACT',
    IFSC: 'CASE_INSENSITIVE_COMPACT', IBAN: 'CASE_INSENSITIVE_COMPACT', BIC: 'CASE_INSENSITIVE_COMPACT',
    BANK_ACCOUNT: 'DIGITS_COMPACT', ROUTING_NUMBER: 'DIGITS_COMPACT',
    REGISTRATION: 'TRIMMED_EXACT', TAX_ID: 'TRIMMED_EXACT', DOCUMENT_NUMBER: 'TRIMMED_EXACT',
} as const satisfies Record<string, CanonicalForm>);
export type IdentifierKind = keyof typeof IDENTIFIER_FORMS;

export type MatchStatus = 'MATCH' | 'MISMATCH' | 'MISSING';
/**
 * Mismatch evidence for reviewers and the audit trail: where the canonical forms first differ (1-based) and their
 * lengths. Enough to show that a mismatch is real and where, never enough to reconstruct either value.
 */
export interface MismatchEvidence { position: number; submittedLength: number; returnedLength: number }
export interface MatchResult { field: string; status: MatchStatus; reason: string; evidence?: MismatchEvidence }

function evidence(a: string, b: string): MismatchEvidence {
    const x = [...a], y = [...b];
    let i = 0;
    while (i < x.length && i < y.length && x[i] === y[i]) i++;
    return { position: i + 1, submittedLength: x.length, returnedLength: y.length };
}
const mismatch = (field: string, a: string, b: string): MatchResult => ({ field, status: 'MISMATCH', reason: key(field) + '_mismatch', evidence: evidence(a, b) });

export function canonical(kind: IdentifierKind, value: unknown): string {
    if (typeof value !== 'string') return '';
    const v = value.normalize('NFKC');
    switch (IDENTIFIER_FORMS[kind]) {
        case 'CASE_INSENSITIVE_COMPACT': return v.replace(/\s/g, '').toUpperCase();
        case 'DIGITS_COMPACT': return v.replace(/\s/g, '');
        case 'TRIMMED_EXACT': return v.trim();
    }
}

export const key = (field: string) => field.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * Exact identifier comparison. MISSING when either side is empty: a value the source did not return is never a match.
 */
export function compareIdentifier(kind: IdentifierKind, submitted: unknown, verified: unknown, field: string = kind): MatchResult {
    const a = canonical(kind, submitted), b = canonical(kind, verified);
    if (!a || !b) return { field, status: 'MISSING', reason: key(field) + '_not_returned' };
    return a === b ? { field, status: 'MATCH', reason: key(field) + '_matched' } : mismatch(field, a, b);
}

/**
 * Legal names: NFKC, surrounding whitespace removed, inner whitespace runs collapsed to one space, compared without
 * case. Punctuation, word order, abbreviations and legal suffixes are significant: "Pvt Ltd" and "Private Limited"
 * do not match. Any other difference is a substantive mismatch for review, never an automatic pass.
 */
export function canonicalName(value: unknown): string {
    return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase() : '';
}
export function compareName(submitted: unknown, verified: unknown, field = 'name'): MatchResult {
    const a = canonicalName(submitted), b = canonicalName(verified);
    if (!a || !b) return { field, status: 'MISSING', reason: key(field) + '_not_returned' };
    return a === b ? { field, status: 'MATCH', reason: key(field) + '_matched' } : mismatch(field, a, b);
}

/** Calendar dates (date of birth, expiry) as ISO YYYY-MM-DD; any other form is MISSING, never coerced. */
export function compareDate(submitted: unknown, verified: unknown, field = 'date'): MatchResult {
    const iso = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : '';
    const a = iso(submitted), b = iso(verified);
    if (!a || !b) return { field, status: 'MISSING', reason: key(field) + '_not_returned' };
    return a === b ? { field, status: 'MATCH', reason: key(field) + '_matched' } : mismatch(field, a, b);
}

/**
 * Combined decision for one check: MATCH only when every required field matched. The first mismatch, else the first
 * missing field, is the reason. Order of `results` is the order of importance.
 */
export function allMatched(results: readonly MatchResult[]): MatchResult & { mismatches: string[] } {
    const mismatches = results.filter(r => r.status === 'MISMATCH').map(r => r.field);
    const first = results.find(r => r.status === 'MISMATCH') ?? results.find(r => r.status === 'MISSING');
    if (!results.length) return { field: 'none', status: 'MISSING', reason: 'no_fields_compared', mismatches };
    return first ? { ...first, mismatches } : { field: 'all', status: 'MATCH', reason: 'all_fields_matched', mismatches };
}
