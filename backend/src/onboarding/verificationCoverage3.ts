/**
 * Provider coverage registry, version 3: ordered provider plans and controlled fallback (TEST only).
 *
 * Versions 1 (PROVIDER_COVERAGE_1, locked) and 2 (B5 supersessions) are unchanged and remain the base. Version 3 adds:
 * - Trulioo (Normalized API v3, KYB Business Verification) as the first business-registry route outside India.
 * - Veriff as a controlled identity fallback after Sumsub outside India.
 * - An ordered plan per check: primary provider first, then fallbacks that may run only after a documented technical,
 *   coverage or inconclusive outcome, never after a decision (pass, fail, mismatch, sanctions or fraud finding).
 *
 * Neither new provider publishes a per-country entitlement list we can rely on: their routes are
 * ENTITLEMENT_REQUIRED, and each runtime refuses any country missing from its private, approved configuration.
 * India keeps decision D2: no Sumsub, Trulioo or Veriff for Indian merchants or Indian residents until legal and
 * compliance approval. Blocked jurisdictions stay blocked. Every provider is NOT_CONFIGURED.
 */
import { PROVIDERS, DEFAULT_RESTRICTIONS, type CheckKind, type ProviderId, type ProviderProfile, type Restriction } from './verificationCoverage.js';
import { routeFor, providerCoverage2, type RequirementContext, type RouteV2 } from './verificationCoverage2.js';

export const COVERAGE_VERSION_3 = 'PROVIDER_COVERAGE_3';
export const COVERAGE_3_BASIS = { request: 'Worldwide automated KYC/KYB verification (owner request 2026-12-16)', supersedes: 'PROVIDER_COVERAGE_2', researched: '2026-12-16' } as const;

export type ProviderId3 = ProviderId | 'TRULIOO' | 'VERIFF';
const INDIA_D2 = 'Owner decision D2 (2026-12-15) applied to every non-India provider: not for Indian merchants until legal and compliance approval (RBI payment-data localisation).';

export const PROVIDERS_3: Record<ProviderId3, Omit<ProviderProfile, "id"> & { id: ProviderId3 }> = {
    ...PROVIDERS,
    TRULIOO: {
        id: 'TRULIOO', name: 'Trulioo (KYB Business Verification, Normalized API v3)', environment: 'sandbox', status: 'NOT_CONFIGURED',
        checks: ['BUSINESS', 'OWNERSHIP'],
        excluded: { IN: INDIA_D2 },
        credentials: ['OAuth2 client ID (sandbox account)', 'OAuth2 client secret', 'Package ID'],
        webhook: 'None mounted: business-verify callback signing is not documented. Synchronous verify plus GET /v3/verifications/transactionrecord/{id}.',
        dataResidency: 'Hosted in the region chosen for the account (US, EU, APAC, CA hosts published); India not published',
        sources: [
            'https://developer.trulioo.com/reference/authentication',
            'https://developer.trulioo.com/docs/kyb-business-verification',
            'https://developer.trulioo.com/reference/verify',
            'https://developer.trulioo.com/reference/getverificationtransactionrecord',
            'https://developer.trulioo.com/docs/ubo-discovery',
        ],
        blockers: [
            'Sandbox is selected by the issued API client only (no separate host); the sandbox nature of the issued client must be recorded by the operator.',
            'Request mode field (VerificationType) is documented with the single value "Demo"; its production meaning is unconfirmed.',
            'Per-country KYB coverage is account-specific ("195+ countries" marketing); only countries listed by /v3/configuration/countrycodes for the package and approved in configuration may run.',
            'UBO Discovery requires explicit package/country entitlement and complete exact-matched ownership evidence; disabled by default.',
            'No documented idempotency key; 409 (account limit) and 429 are treated as transient.',
        ],
    },
    VERIFF: {
        id: 'VERIFF', name: 'Veriff (identity, controlled fallback)', environment: 'sandbox', status: 'NOT_CONFIGURED',
        checks: ['IDENTITY', 'DOCUMENT_AUTHENTICITY'],
        excluded: { IN: INDIA_D2 },
        credentials: ['API key (test integration)', 'Shared secret key (test integration)'],
        webhook: 'POST /api/v1/onboarding/providers/veriff/callback: HMAC-SHA256 of the raw body (X-HMAC-SIGNATURE); a callback only schedules a decision read',
        dataResidency: 'Not published per region in the sources read',
        sources: ['https://devdocs.veriff.com/'],
        blockers: [
            'Fallback only: used after a documented technical, coverage or inconclusive Sumsub outcome; never after a decision.',
            'Per-country document coverage and test-integration behaviour must be confirmed for the account.',
            'A second identity processor needs its own data-processing agreement and privacy notice before any use.',
        ],
    },
};

/** ENTITLEMENT_REQUIRED: documented product; per-country availability depends on the account and approved configuration. */
export type PlanBasis = RouteV2['route'] | 'ENTITLEMENT_REQUIRED';
export interface PlannedProvider { provider: ProviderId3; role: 'PRIMARY' | 'FALLBACK'; basis: PlanBasis; note: string }
export interface RoutePlan {
    country: string; kind: string; version: typeof COVERAGE_VERSION_3;
    /** The v2 route (v1 plus B5 supersessions) this plan starts from. */
    base: RouteV2;
    providers: PlannedProvider[];
    /** REVIEWER_ONLY rows (manual policy required) and NOT_COVERED rows have no provider. */
    route: RouteV2['route'];
}

const IDENTITY_FALLBACK: readonly string[] = ['IDENTITY', 'DOCUMENT_AUTHENTICITY'];
/** Kinds that must never switch provider: a screening alert or EDD decision is never re-asked elsewhere. */
export const NO_FALLBACK_KINDS: readonly string[] = Object.freeze(['SANCTIONS', 'EDD', 'AUTHORITY']);

export function routePlan(country: string, kind: string, requirement?: RequirementContext, restrictions: Readonly<Record<string, Restriction>> = DEFAULT_RESTRICTIONS): RoutePlan | undefined {
    const base = routeFor(country, kind, requirement, restrictions);
    if (!base) return undefined;
    const plan: RoutePlan = { country, kind, version: COVERAGE_VERSION_3, base, providers: [], route: base.route };
    const primary = (p: ProviderId3, basis: PlanBasis, note: string): PlannedProvider => ({ provider: p, role: 'PRIMARY', basis, note });
    const blocked = restrictions[country]?.level === 'BLOCK_VERIFICATION';
    if (blocked || base.supersession) { if (base.provider) plan.providers.push(primary(base.provider, base.route, base.note)); return plan; }
    if (country === 'IN') { if (base.provider) plan.providers.push(primary(base.provider, base.route, base.note)); return plan; }
    if (kind === 'BUSINESS' || kind === 'OWNERSHIP') {
        plan.providers.push(primary('TRULIOO', 'ENTITLEMENT_REQUIRED', kind === 'OWNERSHIP' ? 'UBO Discovery where the package and country entitlement are explicitly confirmed' : 'Company registry verification (name, registration number, status) where the package covers the country'));
        if (base.provider === 'SUMSUB') plan.providers.push({ provider: 'SUMSUB', role: 'FALLBACK', basis: base.route, note: base.note });
        plan.route = base.route === 'NOT_COVERED' ? 'AUTOMATED' : base.route;
        return plan;
    }
    if (base.provider) plan.providers.push(primary(base.provider, base.route, base.note));
    if (IDENTITY_FALLBACK.includes(kind) && base.provider === 'SUMSUB')
        plan.providers.push({ provider: 'VERIFF', role: 'FALLBACK', basis: 'ENTITLEMENT_REQUIRED', note: 'Controlled identity fallback after a technical, coverage or inconclusive Sumsub outcome' });
    return plan;
}

/** Outcome of an earlier attempt by a provider on the same check. */
export interface PriorAttempt { provider: string; outcome?: string; reason?: string }
/** Reasons that describe the provider or its coverage, not the merchant. Only these allow a fallback after UNAVAILABLE. */
export const TECHNICAL_REASONS: readonly string[] = Object.freeze([
    'provider_not_configured', 'service_not_configured', 'provider_authentication_failed', 'provider_request_refused', 'provider_transport_unknown',
    'country_not_entitled', 'registration_type_not_supported', 'provider_timeout', 'provider_rate_limited', 'provider_response_invalid', 'inconclusive_no_record_source',
]);

export type FallbackDecision = { allowed: true; provider: ProviderId3 } | { allowed: false; reason: string };
/**
 * Which provider may run next. The first planned provider with no attempts starts. A later provider may start only
 * when every attempt so far ended without a decision for a documented technical, coverage or inconclusive reason.
 * Any PASSED, FAILED or PENDING attempt stops the switch: a confirmed mismatch, rejection, sanctions alert or fraud
 * finding is never re-asked of another provider, and a provider still working is never raced.
 */
export function nextProvider(plan: RoutePlan, attempts: readonly PriorAttempt[], configured: (p: ProviderId3) => boolean): FallbackDecision {
    if (!plan.providers.length) return { allowed: false, reason: plan.route === 'REVIEWER_ONLY' ? 'reviewer_only' : 'not_supported' };
    if (attempts.some(a => a.outcome === 'PASSED' || a.outcome === 'FAILED')) return { allowed: false, reason: 'decision_recorded' };
    if (attempts.some(a => a.outcome === 'PENDING')) return { allowed: false, reason: 'provider_still_processing' };
    for (const [index, step] of plan.providers.entries()) {
        if (index > 0 && NO_FALLBACK_KINDS.includes(plan.kind)) return { allowed: false, reason: 'fallback_not_permitted_for_check' };
        // A provider that is not configured is a coverage gap by definition: the plan moves on without sending data.
        if (!configured(step.provider)) continue;
        const mine = attempts.filter(a => a.provider === step.provider);
        // Unavailable for a merchant-side reason (e.g. missing input): no other provider may be asked instead.
        if (mine.some(a => a.outcome === 'UNAVAILABLE' && !TECHNICAL_REASONS.includes(a.reason ?? ''))) return { allowed: false, reason: 'fallback_reason_not_technical' };
        const done = mine.some(a => a.outcome === 'UNAVAILABLE') || mine.filter(a => a.outcome === 'UNKNOWN').length >= 2;
        if (!done) return { allowed: true, provider: step.provider };
    }
    return { allowed: false, reason: plan.providers.some(p => configured(p.provider)) ? 'all_providers_exhausted' : 'not_configured' };
}

/** Version 2 country coverage plus the version 3 plan for every required check. */
export function providerCoverage3(country: string, restrictions: Readonly<Record<string, Restriction>> = DEFAULT_RESTRICTIONS) {
    const base = providerCoverage2(country, restrictions);
    const plans = base.checks.map(c => routePlan(country, c.kind, undefined, restrictions)).filter((p): p is RoutePlan => Boolean(p));
    const used = [...new Set(plans.flatMap(p => p.providers.map(x => x.provider)))];
    return {
        ...base, registryVersion: COVERAGE_VERSION_3, plans,
        providers: used.map(id => ({ id, status: PROVIDERS_3[id].status })),
        gaps: plans.filter(p => !p.providers.length && p.route === 'NOT_COVERED').map(p => p.kind as CheckKind),
        verificationAvailable: false as const,
    };
}
