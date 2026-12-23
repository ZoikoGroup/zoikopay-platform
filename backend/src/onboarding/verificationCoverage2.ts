/**
 * Provider coverage registry, version 2 (owner decision B5, 2026-12-15).
 *
 * Version 1 (`verificationCoverage.ts`, PROVIDER_COVERAGE_1) stays unchanged and remains the base for every country and
 * check. Version 2 only supersedes listed requirement rows: Indian business evidence that has no confirmed provider
 * endpoint. Those rows become REVIEWER_ONLY: eligible for controlled manual review, which stays disabled until
 * Compliance approves a procedure that names the supersession explicitly (see verificationGate.ts).
 *
 * What version 2 never changes:
 * - Company CIN verification (Cashfree /cin) and every other provider-routed check stay provider-only.
 * - IDENTITY, SANCTIONS, DOCUMENT_AUTHENTICITY, ADDRESS, PAN, GST and BANK are not superseded anywhere.
 * - Blocked jurisdictions stay blocked; a supersession never applies there.
 */
import { COVERAGE_VERSION as VERSION_1, DEFAULT_RESTRICTIONS, providerCoverage, type CheckCoverage, type CheckKind, type CountryCoverage, type Restriction } from './verificationCoverage.js';

export const COVERAGE_VERSION_2 = 'PROVIDER_COVERAGE_2';
export const COVERAGE_2_APPROVAL = { decision: 'B5', approvedBy: 'Owner', approvedAt: '2026-12-15', supersedes: VERSION_1 } as const;

/** A requirement row of an application: the slot prefix (e.g. CONSTITUTION in CONSTITUTION:business) and the entity. */
export interface RequirementContext { row: string; entity?: string }
export interface Supersession {
    id: string; country: string; kind: CheckKind; rows: readonly string[]; entities?: readonly string[];
    route: 'REVIEWER_ONLY'; manualEligibility: 'SUBJECT_TO_COMPLIANCE_APPROVAL';
    replaces: string; reason: string;
}
const s = (x: Omit<Supersession, 'route' | 'manualEligibility' | 'country' | 'kind'>): Supersession => ({ ...x, country: 'IN', kind: 'BUSINESS', route: 'REVIEWER_ONLY', manualEligibility: 'SUBJECT_TO_COMPLIANCE_APPROVAL' });
/** Evidence basis: the Cashfree Secure ID OpenAPI (vrsv2) lists /cin but no LLPIN, partnership, trust or constitution endpoint. */
export const SUPERSESSIONS: readonly Supersession[] = Object.freeze([
    s({ id: 'IN_BUSINESS_LLPIN', rows: ['BUSINESS'], entities: ['LLP'], replaces: 'AUTOMATED (CASHFREE_SECUREID)', reason: 'LLP Identification Number (LLPIN): no confirmed provider endpoint.' }),
    s({ id: 'IN_BUSINESS_PARTNERSHIP', rows: ['BUSINESS'], entities: ['PARTNERSHIP'], replaces: 'AUTOMATED (CASHFREE_SECUREID)', reason: 'Partnership deed or firm registration: no confirmed provider endpoint.' }),
    s({ id: 'IN_BUSINESS_SOLE_PROPRIETOR', rows: ['BUSINESS', 'BUSINESS_SECOND'], entities: ['SOLE_PROPRIETOR'], replaces: 'AUTOMATED (CASHFREE_SECUREID)', reason: 'Sole-proprietor registration proofs: no integrated provider endpoint.' }),
    s({ id: 'IN_BUSINESS_TRUST', rows: ['BUSINESS'], entities: ['TRUST'], replaces: 'AUTOMATED (CASHFREE_SECUREID)', reason: 'Trust registration: no confirmed provider endpoint.' }),
    s({ id: 'IN_CONSTITUTION', rows: ['CONSTITUTION'], replaces: 'AUTOMATED (CASHFREE_SECUREID)', reason: 'Constitution and governing documents: document review; no provider endpoint.' }),
]);

export interface RouteV2 extends CheckCoverage { version: string; supersession?: string }
export function supersessionFor(country: string, kind: string, requirement?: RequirementContext): Supersession | undefined {
    if (!requirement) return undefined;
    return SUPERSESSIONS.find(x => x.country === country && x.kind === kind && x.rows.includes(requirement.row) && (!x.entities || (requirement.entity !== undefined && x.entities.includes(requirement.entity))));
}
/** The route for one check of one requirement row. Without a requirement context, version 1 applies (fail-closed for manual review). */
export function routeFor(country: string, kind: string, requirement?: RequirementContext, restrictions: Readonly<Record<string, Restriction>> = DEFAULT_RESTRICTIONS): RouteV2 | undefined {
    const base = providerCoverage(country, restrictions).checks.find(c => c.kind === kind);
    if (!base) return undefined;
    const sup = supersessionFor(country, kind, requirement);
    if (!sup || restrictions[country]?.level === 'BLOCK_VERIFICATION') return { ...base, version: VERSION_1 };
    return { kind: base.kind, route: 'REVIEWER_ONLY', provider: null, note: sup.reason, version: COVERAGE_VERSION_2, supersession: sup.id };
}
/** Version 1 country coverage plus the version 2 supersessions that apply to that country. */
export function providerCoverage2(country: string, restrictions: Readonly<Record<string, Restriction>> = DEFAULT_RESTRICTIONS): CountryCoverage & { registryVersion: string; supersessions: Supersession[] } {
    const base = providerCoverage(country, restrictions);
    const blocked = restrictions[country]?.level === 'BLOCK_VERIFICATION';
    return { ...base, registryVersion: COVERAGE_VERSION_2, supersessions: blocked ? [] : SUPERSESSIONS.filter(x => x.country === country) };
}
