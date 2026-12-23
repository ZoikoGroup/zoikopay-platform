/**
 * Country-wise verification provider coverage registry (Phase 1, TEST only).
 *
 * Describes which provider *could* perform each verification check in each country, from official provider
 * documentation researched on 2026-12-15. It is planning data, not a capability claim: no provider is configured,
 * no contract or level entitlement has been confirmed, and nothing here can start, pass or approve a check.
 * Separate from the locked onboarding country configuration (countryConfig.ts / countryRegistry.ts), which it
 * does not change.
 */
import { countries } from './countries.js';

export const COVERAGE_VERSION = 'PROVIDER_COVERAGE_1';
export const COVERAGE_RESEARCHED = '2026-12-15';

/** Check kinds produced by onboarding requirements (policy.ts). */
export const checkKinds = ['IDENTITY', 'DOCUMENT_AUTHENTICITY', 'ADDRESS', 'SANCTIONS', 'BUSINESS', 'OWNERSHIP', 'AUTHORITY', 'BANK', 'PAN', 'GST', 'EDD'] as const;
export type CheckKind = typeof checkKinds[number];
export type ProviderId = 'SUMSUB' | 'CASHFREE_SECUREID' | 'CKYCR';
/** NOT_CONFIGURED: no authorised sandbox credentials. DEFERRED: owner decision to postpone. */
export type ProviderStatus = 'NOT_CONFIGURED' | 'DEFERRED';
/**
 * AUTOMATED: the provider documents an automated check for this country.
 * LINKED_APPLICANTS: ownership is verified through each owner/director as a separate individual applicant.
 * PROVIDER_MANUAL: the provider documents manual processing by its own staff.
 * REVIEWER_ONLY: no provider check; an approved internal review procedure is required.
 * NOT_COVERED: no documented provider route.
 */
export type Route = 'AUTOMATED' | 'LINKED_APPLICANTS' | 'PROVIDER_MANUAL' | 'REVIEWER_ONLY' | 'NOT_COVERED';

export interface ProviderProfile {
    id: ProviderId; name: string; environment: 'sandbox'; status: ProviderStatus;
    checks: CheckKind[];
    /** Countries where the provider must not be used, with the reason. */
    excluded: Record<string, string>;
    /** Names of the secrets required (never values). Supplied only as private files outside the repository. */
    credentials: string[];
    webhook: string;
    dataResidency: string;
    sources: string[];
    blockers: string[];
}

export const PROVIDERS: Record<ProviderId, ProviderProfile> = {
    SUMSUB: {
        id: 'SUMSUB', name: 'Sumsub', environment: 'sandbox', status: 'NOT_CONFIGURED',
        checks: ['IDENTITY', 'DOCUMENT_AUTHENTICITY', 'ADDRESS', 'SANCTIONS', 'BUSINESS', 'OWNERSHIP'],
        excluded: { IN: 'Owner decision 2026-12-15: not for Indian merchants until legal and compliance approval (RBI payment-data localisation; no published India data residency).' },
        credentials: ['App Token (sandbox)', 'Secret key', 'Webhook secret key'],
        webhook: 'POST /api/v1/onboarding/providers/sumsub/callback: HMAC SHA256/SHA512 over raw bytes (X-Payload-Digest, X-Payload-Digest-Alg); a callback only schedules a status refresh',
        dataResidency: 'Published regions: Indonesia, Singapore, UAE, US (India not published)',
        sources: [
            'https://docs.sumsub.com/docs/supported-documents-and-countries',
            'https://docs.sumsub.com/docs/business-verification-sources',
            'https://docs.sumsub.com/docs/how-business-verification-works',
            'https://docs.sumsub.com/docs/aml-screening',
            'https://docs.sumsub.com/docs/data-sources-and-refreshment-times',
            'https://docs.sumsub.com/reference/authentication',
            'https://docs.sumsub.com/docs/app-tokens',
            'https://docs.sumsub.com/docs/local-data-processing',
        ],
        blockers: [
            'Sandbox token prefix "sbx:" is enforced in code but not published by Sumsub; confirm against the authorised sandbox account before enabling.',
            'Per-country levels, registry tier and ongoing-monitoring entitlement depend on the contract; published coverage is not entitlement.',
            'Registry shareholder/UBO data is advertised for Global/Europe sources but not confirmed per country.',
            'Applicant deletion is documented only as deactivation; DPDP/GDPR erasure route must be confirmed.',
            'Sandbox performs no real checks; review answers are set manually.',
        ],
    },
    CASHFREE_SECUREID: {
        id: 'CASHFREE_SECUREID', name: 'Cashfree Secure ID', environment: 'sandbox', status: 'NOT_CONFIGURED',
        checks: ['PAN', 'GST', 'BUSINESS', 'BANK', 'IDENTITY'],
        excluded: {},
        credentials: ['Client ID (sandbox)', 'Client secret (sandbox)', 'Cashfree public key for X-Cf-Signature (optional)'],
        webhook: 'Not mounted yet (Phase 3): x-webhook-signature = Base64(HMAC-SHA256(timestamp + raw body, client secret)) with x-webhook-timestamp',
        dataResidency: 'India (provider); retention of verification history not published',
        sources: [
            'https://www.cashfree.com/docs/api-reference/vrs/overview',
            'https://www.cashfree.com/docs/api-reference/vrs/v2/pan/verify-pan-sync',
            'https://www.cashfree.com/docs/secure-id/know-your-business/verify-gstin',
            'https://www.cashfree.com/docs/api-reference/vrs/v2/udyam/verify-udyam',
            'https://www.cashfree.com/docs/help/secure-id/aadhaar-verification',
            'https://www.cashfree.com/docs/secure-id/digilocker/aadhaar-masking.md',
            'https://www.cashfree.com/docs/api-reference/vrs/webhook-signature-verification.md',
        ],
        blockers: [
            'Sandbox account, product activation per check and contract required.',
            'Server IP allowlisting is mandatory with Cashfree (sandbox and production).',
            'Offline Aadhaar (OKYC) and OTP Aadhaar verification are discontinued by Cashfree; identity is DigiLocker or document plus face match only.',
            'No AML/sanctions screening product documented; India sanctions screening has no approved provider.',
        ],
    },
    CKYCR: {
        id: 'CKYCR', name: 'Central KYC Records Registry (CERSAI)', environment: 'sandbox', status: 'DEFERRED',
        checks: ['IDENTITY'],
        excluded: {},
        credentials: ['CERSAI reporting-entity registration', 'Class II/III DSC per user', 'Whitelisted static IPs'],
        webhook: 'None',
        dataResidency: 'India',
        sources: ['https://www.ckycindia.in/ckyc/assets/doc/RegistrationAndTestingProcedure.pdf', 'https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=11566'],
        blockers: ['Deferred by owner decision 2026-12-15; requires a CERSAI registration decision.'],
    },
};

/** Sumsub per-country publication facts (docs.sumsub.com, extracted 2026-12-15). Every other ISO country is listed. */
const SUMSUB_NO_ID_DOCUMENTS = ['AQ', 'BV', 'EH', 'FK', 'GS', 'HM', 'IO', 'KP', 'NF', 'SJ', 'TF', 'TK', 'UM'];
/** Published page merges Cocos (Keeling) Islands with Bonaire; treated as not covered until confirmed. */
const SUMSUB_ID_UNCONFIRMED = ['CC'];
const SUMSUB_KYB_MANUAL_ONLY = ['BQ', 'CK', 'NU'];
const SUMSUB_KYB_NOT_LISTED = ['AQ', 'AS', 'AX', 'BL', 'BV', 'CC', 'CU', 'CX', 'EH', 'FK', 'FM', 'GS', 'HM', 'IO', 'KP', 'MF', 'MP', 'MS', 'NF', 'PN', 'SH', 'SJ', 'TF', 'TK', 'UM', 'VA', 'YT'];

export type RestrictionLevel = 'BLOCK_VERIFICATION' | 'ENHANCED_DUE_DILIGENCE' | 'INCREASED_MONITORING';
export interface Restriction { level: RestrictionLevel; reason: string; source: string; asOf: string; review: 'PENDING_COMPLIANCE_REVIEW' }
const FATF = 'https://www.fatf-gafi.org/en/topics/high-risk-and-other-monitored-jurisdictions.html';
const monitored = ['AO', 'BO', 'BA', 'CM', 'HT', 'IQ', 'KE', 'KW', 'LA', 'LB', 'NP', 'PG', 'SS', 'SY', 'VE', 'VN', 'VG', 'YE'];
/**
 * Default jurisdiction restrictions (configurable; compliance must review). Owner decision 2026-12-15: block
 * verification initiation for North Korea and Iran while keeping drafts. Enforcement is added in Phase 5.
 */
export const DEFAULT_RESTRICTIONS: Readonly<Record<string, Restriction>> = Object.freeze({
    KP: { level: 'BLOCK_VERIFICATION', reason: 'FATF call for action: countermeasures', source: FATF, asOf: '2026-10-30', review: 'PENDING_COMPLIANCE_REVIEW' },
    IR: { level: 'BLOCK_VERIFICATION', reason: 'FATF call for action: countermeasures', source: FATF, asOf: '2026-10-30', review: 'PENDING_COMPLIANCE_REVIEW' },
    MM: { level: 'ENHANCED_DUE_DILIGENCE', reason: 'FATF call for action: enhanced due diligence', source: FATF, asOf: '2026-10-30', review: 'PENDING_COMPLIANCE_REVIEW' },
    ...Object.fromEntries(monitored.map(c => [c, { level: 'INCREASED_MONITORING', reason: 'FATF jurisdiction under increased monitoring', source: FATF, asOf: '2026-10-30', review: 'PENDING_COMPLIANCE_REVIEW' }])),
} as Record<string, Restriction>);

export interface CheckCoverage { kind: CheckKind; route: Route; provider: ProviderId | null; note: string }
export interface CountryCoverage {
    country: string; version: string; researched: string;
    restriction: Restriction | null;
    checks: CheckCoverage[];
    /** Required check kinds with no provider or reviewer route. */
    gaps: CheckKind[];
    /** Required check kinds that need an approved internal review procedure. */
    reviewerOnly: CheckKind[];
    providers: { id: ProviderId; status: ProviderStatus }[];
    /** Always false in Phase 1: no provider is configured and no country policy beyond India is approved. */
    verificationAvailable: false;
    reasons: string[];
}

const known = new Set<string>(countries.map(c => c.code));
/** Check kinds onboarding can require for the country (India submission policy; draft checklist elsewhere). GST and EDD are conditional. */
export function requiredChecks(country: string): CheckKind[] {
    return country === 'IN'
        ? ['IDENTITY', 'DOCUMENT_AUTHENTICITY', 'ADDRESS', 'SANCTIONS', 'BUSINESS', 'OWNERSHIP', 'AUTHORITY', 'BANK', 'PAN', 'GST', 'EDD']
        : ['IDENTITY', 'DOCUMENT_AUTHENTICITY', 'ADDRESS', 'SANCTIONS', 'BUSINESS', 'OWNERSHIP', 'BANK', 'EDD'];
}

function sumsubRoute(country: string, kind: CheckKind): CheckCoverage {
    const ids = !SUMSUB_NO_ID_DOCUMENTS.includes(country) && !SUMSUB_ID_UNCONFIRMED.includes(country);
    const kyb = SUMSUB_KYB_MANUAL_ONLY.includes(country) ? 'PROVIDER_MANUAL' : SUMSUB_KYB_NOT_LISTED.includes(country) ? 'NOT_COVERED' : 'AUTOMATED';
    const of = (route: Route, note: string): CheckCoverage => ({ kind, route, provider: route === 'NOT_COVERED' || route === 'REVIEWER_ONLY' ? null : 'SUMSUB', note });
    switch (kind) {
        case 'IDENTITY': case 'DOCUMENT_AUTHENTICITY':
            return ids ? of('AUTOMATED', 'Published ID document list for this country') : of('NOT_COVERED', SUMSUB_ID_UNCONFIRMED.includes(country) ? 'Published coverage ambiguous; not confirmed' : 'No published ID documents for this country');
        case 'ADDRESS':
            return ids ? of('AUTOMATED', 'Published proof-of-address document list') : of('NOT_COVERED', 'No published proof-of-address documents');
        case 'SANCTIONS':
            return of('AUTOMATED', 'AML screening (sanctions, PEP, adverse media) is list-based, not country-limited');
        case 'BUSINESS':
            return kyb === 'AUTOMATED' ? of('AUTOMATED', 'Automated company registry source published') : kyb === 'PROVIDER_MANUAL' ? of('PROVIDER_MANUAL', 'Registry check by Sumsub staff only') : of('REVIEWER_ONLY', 'Country not on the registry sources page; company documents need internal review');
        case 'OWNERSHIP':
            return kyb === 'NOT_COVERED' ? of('REVIEWER_ONLY', 'No KYB route; ownership needs internal review') : of('LINKED_APPLICANTS', 'Each owner and director verified as a linked individual applicant (coverage depends on their residence)');
        default:
            return of('REVIEWER_ONLY', 'No documented provider check');
    }
}

function indiaRoute(kind: CheckKind): CheckCoverage {
    const cf = (note: string): CheckCoverage => ({ kind, route: 'AUTOMATED', provider: 'CASHFREE_SECUREID', note });
    switch (kind) {
        case 'PAN': return cf('PAN verification (sync)');
        case 'GST': return cf('GSTIN verification');
        case 'BUSINESS': return cf('CIN / LLPIN, GSTIN and Udyam verification');
        case 'BANK': return cf('Bank account verification (penny drop / reverse penny drop) and IFSC');
        case 'IDENTITY': return cf('DigiLocker documents with face match and liveness (no Aadhaar OTP or offline e-KYC)');
        case 'SANCTIONS': return { kind, route: 'NOT_COVERED', provider: null, note: 'No approved AML screening provider for India (Sumsub excluded pending approval; Cashfree has no documented AML product)' };
        case 'DOCUMENT_AUTHENTICITY': return { kind, route: 'NOT_COVERED', provider: null, note: 'No documented document-authenticity check from the approved India provider' };
        case 'ADDRESS': return { kind, route: 'NOT_COVERED', provider: null, note: 'Address verification not documented as a Cashfree check' };
        default: return { kind, route: 'REVIEWER_ONLY', provider: null, note: 'No documented provider check' };
    }
}

/** Coverage for one selectable country. Restrictions are injectable so a compliance-reviewed table can replace the default. */
export function providerCoverage(country: string, restrictions: Readonly<Record<string, Restriction>> = DEFAULT_RESTRICTIONS): CountryCoverage {
    if (!known.has(country)) throw new Error('Unknown country');
    const restriction = restrictions[country] ?? null;
    const required = requiredChecks(country);
    const checks = required.map(kind => country === 'IN' ? indiaRoute(kind) : restriction?.level === 'BLOCK_VERIFICATION' ? { kind, route: 'NOT_COVERED' as const, provider: null, note: 'Verification blocked for this jurisdiction' } : sumsubRoute(country, kind));
    const used = [...new Set(checks.map(c => c.provider).filter((p): p is ProviderId => p !== null))];
    const reasons = [
        ...(restriction?.level === 'BLOCK_VERIFICATION' ? ['Verification initiation is blocked for this jurisdiction (' + restriction.reason + ').'] : []),
        ...used.map(id => PROVIDERS[id].name + ' is ' + PROVIDERS[id].status.replace('_', ' ').toLowerCase() + '.'),
        ...(country === 'IN' ? [] : ['No approved local verification policy for this country.']),
    ];
    return {
        country, version: COVERAGE_VERSION, researched: COVERAGE_RESEARCHED, restriction, checks,
        gaps: checks.filter(c => c.route === 'NOT_COVERED').map(c => c.kind),
        reviewerOnly: checks.filter(c => c.route === 'REVIEWER_ONLY').map(c => c.kind),
        providers: used.map(id => ({ id, status: PROVIDERS[id].status })),
        verificationAvailable: false, reasons,
    };
}
