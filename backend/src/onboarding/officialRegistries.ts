/**
 * Official company-registry adapters: architecture only (registry v3, TEST only).
 *
 * A registry adapter would compare the merchant's legal name and registration number with the government register
 * itself, character by character (matching.ts), as an independent BUSINESS source next to Trulioo and Sumsub.
 *
 * Nothing here calls a register. Every entry is NOT_CONFIGURED: each needs its own review of terms of use,
 * permitted KYB use, rate limits, data protection and an approved access key before an adapter may be written.
 * Entries list only the register's name and operator; capabilities are deliberately not asserted.
 */
import { compareIdentifier, compareName, type MatchResult } from './matching.js';

export type RegistryStatus = 'NOT_CONFIGURED';
export interface OfficialRegistry {
    country: string;
    register: string;
    operator: string;
    status: RegistryStatus;
    /** What must be confirmed before an adapter is built. */
    openQuestions: readonly string[];
}

/** What a future adapter must return. Values are never returned, stored or logged: only comparison outcomes. */
export interface RegistryLookupResult {
    outcome: 'PASSED' | 'FAILED' | 'PENDING' | 'UNAVAILABLE' | 'UNKNOWN';
    reason: string;
    /** Register's own record reference, for audit. */
    reference?: string;
    fields: { name: MatchResult; registration: MatchResult };
    /** Company status as a normalised word (e.g. active, dissolved). Anything but active goes to review. */
    companyStatus?: string;
}
export interface RegistryAdapter {
    readonly country: string;
    readonly environment: 'sandbox';
    lookup(input: { name: string; registration: string; reference: string }): Promise<RegistryLookupResult>;
}

const COMMON = ['Terms of use and whether KYB screening by a payment business is a permitted use', 'Access key and rate limits', 'Data-protection basis for sending merchant identifiers', 'Registration-number format accepted by the search'] as const;

/** Candidate registers, owner review pending. Not a statement of coverage or capability. */
export const OFFICIAL_REGISTRIES: readonly OfficialRegistry[] = Object.freeze(([
    { country: 'GB', register: 'Companies House register', operator: 'Companies House', status: 'NOT_CONFIGURED', openQuestions: [...COMMON] },
    { country: 'FR', register: 'Sirene register', operator: 'INSEE', status: 'NOT_CONFIGURED', openQuestions: [...COMMON] },
    { country: 'NO', register: 'Central Coordinating Register for Legal Entities', operator: 'Brønnøysund Register Centre', status: 'NOT_CONFIGURED', openQuestions: [...COMMON] },
    { country: 'DK', register: 'Central Business Register (CVR)', operator: 'Danish Business Authority', status: 'NOT_CONFIGURED', openQuestions: [...COMMON] },
    { country: 'AU', register: 'Australian Business Register (ABN Lookup)', operator: 'Australian Business Register', status: 'NOT_CONFIGURED', openQuestions: [...COMMON] },
    { country: 'NZ', register: 'Companies Register', operator: 'New Zealand Companies Office', status: 'NOT_CONFIGURED', openQuestions: [...COMMON] },
] satisfies OfficialRegistry[]).map(r => Object.freeze(r)));

/** The candidate register for a country, if one is listed. Never an adapter: none is configured. */
export function officialRegistryFor(country: string): OfficialRegistry | undefined {
    return OFFICIAL_REGISTRIES.find(r => r.country === country);
}
/** Adapters available to run. Always empty until a register is approved and configured. */
export const REGISTRY_ADAPTERS: ReadonlyMap<string, RegistryAdapter> = new Map();

/** Public-register contract mapping only. No live transport, runtime registration or production lookup is enabled.
 * Norway: https://data.brreg.no/enhetsregisteret/api/dokumentasjon/no/index.html (NLOD 2.0).
 * Public data reuse does not authorise access to protected identity or beneficial-owner endpoints.
 */
export const NORWAY_ENTITY_ENDPOINT = 'https://data.brreg.no/enhetsregisteret/api/enheter/';
export function mapNorwayEntity(raw: unknown, input: { name: string; registration: string }): RegistryLookupResult {
    const value = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {};
    const name = compareName(input.name, value.navn);
    const registration = compareIdentifier('REGISTRATION', input.registration, value.organisasjonsnummer, 'registration');
    const fields = { name, registration };
    if ([name, registration].some(m => m.status === 'MISMATCH')) return { outcome: 'FAILED', reason: 'registry_field_mismatch', fields };
    if ([name, registration].some(m => m.status === 'MISSING')) return { outcome: 'UNAVAILABLE', reason: 'registry_record_incomplete', fields };
    // Absence of a deletion marker alone cannot establish an active business.
    if (value.slettedato || value.konkurs !== false || value.underAvvikling !== false || value.underTvangsavviklingEllerTvangsopplosning !== false)
        return { outcome: 'PENDING', reason: 'registry_status_requires_review', fields };
    return { outcome: 'PASSED', reason: 'registry_fields_matched', reference: input.registration, companyStatus: 'active', fields };
}
