/**
 * Country eligibility, jurisdiction restrictions and controlled manual review (Phase 5, TEST only).
 *
 * Fail-closed rules:
 * - A provider may run a check only where the coverage registry names that provider for that check in that country
 *   (and, for people, in their residence country), the provider is not excluded there, and the jurisdiction is not
 *   blocked.
 * - Manual review applies only to checks no provider can perform (registry route REVIEWER_ONLY), never to SANCTIONS,
 *   never in a blocked jurisdiction, and only under a Compliance-approved policy. With no policy file every manual
 *   policy is disabled.
 * - Restrictions default to the Phase 1 table and can be replaced by a Compliance-reviewed private file.
 */
import { z } from 'zod';
import type { Application } from './service.js';
import { countries } from './countries.js';
import { privateConfigFile } from './providerSecurity.js';
import { DEFAULT_RESTRICTIONS, checkKinds, type CheckKind, type Restriction, type RestrictionLevel } from './verificationCoverage.js';
import { SUPERSESSIONS, routeFor, type RequirementContext } from './verificationCoverage2.js';
import { PROVIDERS_3, routePlan, type ProviderId3 } from './verificationCoverage3.js';

/** Mandatory controls that no manual procedure can ever replace, whatever a governance file says. */
export const NEVER_MANUAL: readonly CheckKind[] = Object.freeze(['SANCTIONS', 'IDENTITY', 'DOCUMENT_AUTHENTICITY', 'PAN', 'GST']);

export interface ManualPolicy {
    id: string; kind: CheckKind; countries: string[];
    status: 'DISABLED' | 'APPROVED';
    approvalReference: string; approvedBy: string; approvedAt: string;
    /**
     * Registry v2 supersessions this procedure covers (e.g. IN_CONSTITUTION). A superseded row needs a policy that
     * names it; a policy with a scope covers only those rows, and a policy without one covers only v1 reviewer-only routes.
     */
    scope?: string[];
}
export interface Governance {
    restrictions: Readonly<Record<string, Restriction>>;
    /** Who reviewed the restriction table. Defaults are pending compliance review. */
    restrictionsReview: { status: 'PENDING_COMPLIANCE_REVIEW' | 'COMPLIANCE_APPROVED'; reference?: string };
    manualPolicies: readonly ManualPolicy[];
    /** Architecture only. Empty/disabled means no merchant can receive automated approval. */
    automatedApprovalPolicies: readonly AutomatedApprovalPolicy[];
    /** Restriction levels that require an enhanced due diligence check before approval. */
    eddLevels: readonly RestrictionLevel[];
}

export interface AutomatedApprovalPolicy {
    id: string;
    status: 'DISABLED' | 'APPROVED';
    countries: string[];
    entityTypes: string[];
    /** Every listed check must be authoritative provider evidence; manual evidence never satisfies it. */
    mandatoryKinds: CheckKind[];
    approvalReference: string;
    approvedBy: string;
    approvedAt: string;
}
export const DEFAULT_GOVERNANCE: Governance = Object.freeze({
    restrictions: DEFAULT_RESTRICTIONS,
    restrictionsReview: { status: 'PENDING_COMPLIANCE_REVIEW' as const },
    manualPolicies: Object.freeze([]) as readonly ManualPolicy[],
    automatedApprovalPolicies: Object.freeze([]) as readonly AutomatedApprovalPolicy[],
    eddLevels: Object.freeze(['ENHANCED_DUE_DILIGENCE'] as RestrictionLevel[]),
});

const iso = z.string().refine(c => countries.some(x => x.code === c), 'Unknown country');
const governanceFile = z.object({
    version: z.string().min(1).max(50),
    reviewedBy: z.string().min(3).max(100),
    reviewedAt: z.iso.date(),
    approvalReference: z.string().min(10).max(200),
    restrictions: z.record(iso, z.object({ level: z.enum(['BLOCK_VERIFICATION', 'ENHANCED_DUE_DILIGENCE', 'INCREASED_MONITORING']), reason: z.string().min(5).max(300), source: z.url().startsWith('https://'), asOf: z.iso.date() }).strict()),
    eddLevels: z.array(z.enum(['BLOCK_VERIFICATION', 'ENHANCED_DUE_DILIGENCE', 'INCREASED_MONITORING'])).max(3),
    manualPolicies: z.array(z.object({
        id: z.string().regex(/^[A-Z0-9_-]{3,50}$/), kind: z.enum(checkKinds), countries: z.array(iso).min(1).max(249),
        status: z.enum(['DISABLED', 'APPROVED']), approvalReference: z.string().min(10).max(200), approvedBy: z.string().min(3).max(100), approvedAt: z.iso.date(),
        scope: z.array(z.enum(SUPERSESSIONS.map(x => x.id) as [string, ...string[]])).min(1).optional(),
    }).strict()).max(200),
    automatedApprovalPolicies: z.array(z.object({
        id: z.string().regex(/^[A-Z0-9_-]{3,50}$/),
        status: z.enum(['DISABLED', 'APPROVED']),
        countries: z.array(iso).min(1).max(249),
        entityTypes: z.array(z.enum(['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'])).min(1).max(6),
        mandatoryKinds: z.array(z.enum(checkKinds)).min(1).max(checkKinds.length),
        approvalReference: z.string().min(10).max(200),
        approvedBy: z.string().min(3).max(100),
        approvedAt: z.iso.date(),
    }).strict()).max(50).optional().default([]),
}).strict();

/** Load a Compliance-reviewed governance file. Owner decision D4 is kept: KP and IR stay blocked whatever the file says. */
export async function loadGovernance(path?: string): Promise<Governance> {
    if (!path) return DEFAULT_GOVERNANCE;
    const file = governanceFile.parse(await privateConfigFile(path));
    for (const policy of file.manualPolicies) {
        if (policy.kind === 'SANCTIONS') throw new Error('Sanctions screening can never be replaced by manual review');
        if (NEVER_MANUAL.includes(policy.kind)) throw new Error('Mandatory ' + policy.kind + ' verification can never be replaced by manual review');
        for (const id of policy.scope ?? []) { const sup = SUPERSESSIONS.find(x => x.id === id); if (!sup || sup.kind !== policy.kind || policy.countries.some(c => c !== sup.country)) throw new Error('Manual policy scope does not match its kind or countries'); }
    }
    const restrictions: Record<string, Restriction> = {};
    for (const [code, r] of Object.entries(file.restrictions)) restrictions[code] = { ...r, review: 'PENDING_COMPLIANCE_REVIEW' };
    for (const code of ['KP', 'IR']) { const fixed = DEFAULT_RESTRICTIONS[code]; if (fixed) restrictions[code] = fixed; }
    return Object.freeze({
        restrictions: Object.freeze(restrictions),
        restrictionsReview: { status: 'COMPLIANCE_APPROVED' as const, reference: file.approvalReference },
        manualPolicies: Object.freeze(file.manualPolicies),
        automatedApprovalPolicies: Object.freeze(file.automatedApprovalPolicies),
        eddLevels: Object.freeze(file.eddLevels),
    });
}

export interface GateSubject { country: string; residence?: string; requirement?: RequirementContext }
export type GateResult = { allowed: true } | { allowed: false; reason: string };
const personKinds: CheckKind[] = ['IDENTITY', 'DOCUMENT_AUTHENTICITY', 'ADDRESS', 'SANCTIONS'];

/**
 * May this provider run this check for this merchant (and person)? Registry v3: the provider must be in the check's
 * ordered plan (primary or controlled fallback); the order itself is enforced by nextProvider at run time.
 */
export function providerGate(provider: ProviderId3, kind: string, subject: GateSubject, governance: Governance = DEFAULT_GOVERNANCE): GateResult {
    if (!countries.some(c => c.code === subject.country)) return { allowed: false, reason: 'unknown_country' };
    for (const code of [subject.country, subject.residence]) if (code && governance.restrictions[code]?.level === 'BLOCK_VERIFICATION') return { allowed: false, reason: 'jurisdiction_blocked' };
    const profile = PROVIDERS_3[provider];
    if (!profile) return { allowed: false, reason: 'provider_not_registered' };
    if (profile.excluded[subject.country]) return { allowed: false, reason: 'provider_excluded_for_country' };
    if (profile.status === 'DEFERRED') return { allowed: false, reason: 'provider_deferred' };
    const plan = routePlan(subject.country, kind, subject.requirement, governance.restrictions);
    if (!plan || !plan.providers.some(p => p.provider === provider)) return { allowed: false, reason: plan?.base.supersession ? 'superseded_to_reviewer_only' : 'provider_not_eligible_for_check' };
    if (subject.residence && subject.residence !== subject.country && personKinds.includes(kind as CheckKind)) {
        if (profile.excluded[subject.residence]) return { allowed: false, reason: 'provider_excluded_for_residence' };
        const residence = routePlan(subject.residence, kind, undefined, governance.restrictions);
        if (!residence || !residence.providers.some(p => p.provider === provider)) return { allowed: false, reason: 'provider_not_eligible_for_residence' };
    }
    return { allowed: true };
}

/** The approved manual policy for this check, or a refusal reason. Never for provider-covered checks or sanctions. */
export function manualPolicyFor(country: string, kind: string, governance: Governance = DEFAULT_GOVERNANCE, requirement?: RequirementContext): { policy: ManualPolicy } | { reason: string } {
    if (kind === 'SANCTIONS') return { reason: 'sanctions_never_manual' };
    if (NEVER_MANUAL.includes(kind as CheckKind)) return { reason: 'mandatory_check_never_manual' };
    if (governance.restrictions[country]?.level === 'BLOCK_VERIFICATION') return { reason: 'jurisdiction_blocked' };
    const route = routeFor(country, kind, requirement, governance.restrictions);
    // EDD added because of a restriction or screening finding is always a reviewer task.
    if (kind !== 'EDD' && route?.route !== 'REVIEWER_ONLY') return { reason: 'provider_check_required' };
    const sup = route?.supersession;
    const policy = governance.manualPolicies.find(p => p.kind === kind && p.status === 'APPROVED' && p.countries.includes(country) && (sup ? Boolean(p.scope?.includes(sup)) : !p.scope));
    return policy ? { policy } : { reason: 'manual_policy_not_approved' };
}
/** Requirement context of a check slot (e.g. CONSTITUTION:business) for registry v2. */
export const requirementOf = (slot: string, entity?: string): RequirementContext => ({ row: slot.split(':')[0] ?? '', entity });

/** Restriction-driven enhanced due diligence for the merchant country. */
export function restrictionRequiresEdd(country: string, governance: Governance = DEFAULT_GOVERNANCE): boolean {
    const r = governance.restrictions[country];
    return Boolean(r && governance.eddLevels.includes(r.level));
}

/** Architecture for future humanless approval. No policy means DISABLED and every application stays restricted. */
export function automatedApprovalPolicyFor(
    country: string,
    entityType: string,
    governance: Governance = DEFAULT_GOVERNANCE,
): { policy: AutomatedApprovalPolicy } | { reason: string } {
    if (governance.restrictions[country]?.level === 'BLOCK_VERIFICATION') return { reason: 'jurisdiction_blocked' };
    const policy = governance.automatedApprovalPolicies.find(item =>
        item.status === 'APPROVED'
        && item.countries.includes(country)
        && item.entityTypes.includes(entityType)
    );
    if (!policy) return { reason: 'automated_approval_policy_not_authorized' };
    if (policy.mandatoryKinds.includes('EDD')) return { reason: 'edd_requires_independent_review' };
    if (policy.mandatoryKinds.includes('SANCTIONS') && governance.restrictions[country]?.level === 'ENHANCED_DUE_DILIGENCE') {
        return { reason: 'enhanced_due_diligence_requires_independent_review' };
    }
    return { policy };
}

/** Pure eligibility check for a future explicitly approved automated-approval policy. Never changes application state. */
export function automatedApprovalEligible(
    app: Application,
    governance: Governance = DEFAULT_GOVERNANCE,
): { eligible: true; policy: AutomatedApprovalPolicy } | { eligible: false; reason: string } {
    const policyResult = automatedApprovalPolicyFor(app.profile.country, app.profile.entity, governance);
    if (!('policy' in policyResult)) return { eligible: false, reason: policyResult.reason };
    if (!['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(app.state)) return { eligible: false, reason: 'application_state_not_eligible' };
    if (!app.binding || app.binding === '') return { eligible: false, reason: 'binding_missing' };
    if (!app.consent?.external) return { eligible: false, reason: 'external_verification_consent_required' };
    if (!Number.isFinite(Date.parse(app.consent.expiresAt)) || Date.parse(app.consent.expiresAt) <= Date.now()) return { eligible: false, reason: 'verification_consent_expired' };
    if (governance.restrictions[app.profile.country]?.level === 'BLOCK_VERIFICATION') return { eligible: false, reason: 'jurisdiction_blocked' };
    if (app.profile.people.some(person => person.residenceCountry && governance.restrictions[person.residenceCountry]?.level === 'BLOCK_VERIFICATION')) {
        return { eligible: false, reason: 'residence_jurisdiction_blocked' };
    }

    for (const kind of policyResult.policy.mandatoryKinds) {
        const matching = app.checks.filter(check => check.kind === kind && check.binding === app.binding);
        if (!matching.length) return { eligible: false, reason: 'mandatory_check_missing' };
        if (matching.some(check => check.state !== 'PASSED' || check.source !== 'PROVIDER_SANDBOX' || check.manual || check.recovery?.exhausted)) {
            return { eligible: false, reason: 'mandatory_check_not_authoritative_provider_evidence' };
        }
    }
    if (app.checks.some(check => check.binding === app.binding && ['FAILED', 'UNKNOWN', 'UNAVAILABLE', 'PENDING'].includes(check.state))) {
        return { eligible: false, reason: 'unresolved_verification_check' };
    }
    if (app.checks.some(check => check.binding === app.binding && check.manual)) return { eligible: false, reason: 'manual_review_check_present' };
    if (app.documents.some(document => document.active && (!document.ocr || document.ocr.status !== 'MATCH'))) {
        return { eligible: false, reason: 'document_ocr_not_matched' };
    }
    if (app.checks.some(check => check.kind === 'EDD' && check.binding === app.binding)) return { eligible: false, reason: 'edd_requires_independent_review' };
    return { eligible: true, policy: policyResult.policy };
}
