import type { StoredAttempt } from './verificationEvidence.js';
/**
 * Verification status vocabulary and completion metrics (registry v3, TEST only).
 *
 * A read-only view derived from each check's stored state, source, reason and the registry v3 plan. It never changes
 * a check and never counts OCR, format checks or an upload as verification. Metrics are computed only from stored
 * applications and say so; no target rate is ever reported as achieved.
 */
import type { Application } from './service.js';
import { DEFAULT_GOVERNANCE, requirementOf, type Governance } from './verificationGate.js';
import { routePlan, type ProviderId3 } from './verificationCoverage3.js';

export const VERIFICATION_STATUSES = ['VERIFIED', 'PENDING', 'MISMATCH', 'FAILED', 'NEEDS_RESUBMISSION', 'MANUAL_REVIEW', 'PROVIDER_UNAVAILABLE', 'NOT_SUPPORTED', 'NOT_CONFIGURED'] as const;
export type VerificationStatus = typeof VERIFICATION_STATUSES[number];
type Check = Application['checks'][number];

export const APPLICATION_LIFECYCLE_PHASES = [
    'DRAFT',
    'AWAITING_PROVIDER',
    'PROVIDER_UNAVAILABLE',
    'NEEDS_RESUBMISSION',
    'MANUAL_REVIEW_REQUIRED',
    'ESCALATED',
    'WAITING_INDEPENDENT_REVIEW',
    'APPROVED',
    'REJECTED',
    'SUSPENDED',
    'RESTRICTED',
    'EXPIRED',
] as const;
export type ApplicationLifecyclePhase = typeof APPLICATION_LIFECYCLE_PHASES[number];
export interface ApplicationLifecycle {
    phase: ApplicationLifecyclePhase;
    reason: string;
    updatedAt: string;
    deadlineAt?: string;
    nextActionAt?: string;
    retries: number;
}

/** Application-level status derived from current, bound verification evidence. It never infers approval. */
export function applicationLifecycle(
    app: Application,
    configured: (provider: ProviderId3) => boolean = () => false,
    now = Date.now(),
): ApplicationLifecycle {
    const updatedAt = app.updated;
    if (app.state === 'DRAFT') return { phase: 'DRAFT', reason: 'draft_saved', updatedAt, retries: 0 };
    if (app.state === 'APPROVED') return { phase: 'APPROVED', reason: 'independent_review_approved', updatedAt, retries: maxRetries(app) };
    if (app.state === 'REJECTED') return { phase: 'REJECTED', reason: 'application_rejected', updatedAt, retries: maxRetries(app) };
    if (app.state === 'SUSPENDED') return { phase: 'SUSPENDED', reason: 'application_suspended', updatedAt, retries: maxRetries(app) };
    if (app.state === 'INFORMATION_REQUIRED') return {
        phase: 'NEEDS_RESUBMISSION',
        reason: app.information ? 'information_requested' : 'current_evidence_required',
        updatedAt,
        nextActionAt: app.consent?.expiresAt,
        deadlineAt: app.consent?.expiresAt,
        retries: maxRetries(app),
    };
    if (!app.consent?.external) return { phase: 'RESTRICTED', reason: 'external_verification_consent_required', updatedAt, retries: maxRetries(app) };
    const consentDeadline = Date.parse(app.consent.expiresAt);
    if (Number.isFinite(consentDeadline) && consentDeadline <= now) return {
        phase: 'EXPIRED',
        reason: 'verification_consent_expired',
        updatedAt,
        deadlineAt: app.consent.expiresAt,
        retries: maxRetries(app),
    };

    const exhausted = app.checks.find(check => check.recovery?.exhausted);
    if (exhausted) return {
        phase: 'ESCALATED',
        reason: exhausted.reason === 'retry_exhausted' ? 'retry_budget_exhausted' : 'verification_escalated',
        updatedAt,
        deadlineAt: app.consent.expiresAt,
        nextActionAt: exhausted.recovery?.nextAttemptAt,
        retries: maxRetries(app),
    };

    const resubmission = app.checks.find(check => RESUBMISSION.includes(check.reason));
    if (resubmission) return {
        phase: 'NEEDS_RESUBMISSION',
        reason: resubmission.reason,
        updatedAt,
        deadlineAt: app.consent.expiresAt,
        nextActionAt: resubmission.recovery?.nextAttemptAt,
        retries: maxRetries(app),
    };
    const mismatch = app.checks.find(check => check.reason.includes('_mismatch'));
    if (mismatch) return {
        phase: 'RESTRICTED',
        reason: mismatch.reason,
        updatedAt,
        deadlineAt: app.consent.expiresAt,
        retries: maxRetries(app),
    };
    const failed = app.checks.find(check => check.state === 'FAILED');
    if (failed) return {
        phase: 'RESTRICTED',
        reason: failed.reason || 'verification_failed',
        updatedAt,
        deadlineAt: app.consent.expiresAt,
        retries: maxRetries(app),
    };
    const manual = app.checks.find(check => check.source === 'MANUAL_REVIEW' || REVIEW.includes(check.reason));
    if (manual) return {
        phase: 'MANUAL_REVIEW_REQUIRED',
        reason: manual.reason,
        updatedAt,
        deadlineAt: app.consent.expiresAt,
        retries: maxRetries(app),
    };

    const unavailable = app.checks.find(check => check.state === 'UNAVAILABLE' || check.state === 'UNKNOWN');
    if (unavailable) {
        const plan = routePlan(app.profile.country, unavailable.kind, requirementOf(unavailable.slot, app.profile.entity));
        const notConfigured = !plan?.providers.some(provider => configured(provider.provider));
        return {
            phase: notConfigured ? 'PROVIDER_UNAVAILABLE' : 'AWAITING_PROVIDER',
            reason: notConfigured ? 'provider_or_entitlement_unavailable' : unavailable.reason || 'provider_result_pending',
            updatedAt,
            deadlineAt: app.consent.expiresAt,
            nextActionAt: unavailable.recovery?.nextAttemptAt,
            retries: maxRetries(app),
        };
    };

    const pending = app.checks.find(check => check.state === 'PENDING');
    if (pending) return {
        phase: 'AWAITING_PROVIDER',
        reason: pending.reason || 'provider_result_pending',
        updatedAt,
        deadlineAt: app.consent.expiresAt,
        nextActionAt: pending.recovery?.nextAttemptAt,
        retries: maxRetries(app),
    };

    if (app.state === 'UNDER_REVIEW') return {
        phase: 'WAITING_INDEPENDENT_REVIEW',
        reason: 'provider_checks_verified_waiting_for_independent_review',
        updatedAt,
        deadlineAt: app.consent?.expiresAt,
        retries: maxRetries(app),
    };
    if (app.checks.length > 0 && app.checks.every(check => check.state === 'PASSED')) return {
        phase: 'WAITING_INDEPENDENT_REVIEW',
        reason: 'provider_checks_passed_waiting_for_independent_review',
        updatedAt,
        deadlineAt: app.consent?.expiresAt,
        retries: maxRetries(app),
    };
    return {
        phase: 'AWAITING_PROVIDER',
        reason: 'verification_started_waiting_for_initial_check',
        updatedAt,
        deadlineAt: app.consent?.expiresAt,
        retries: maxRetries(app),
    };
}

function maxRetries(app: Application): number {
    return app.checks.reduce((maximum, check) => Math.max(maximum, check.recovery?.attempts.length ?? check.attempts ?? 0), 0);
}

/** Outcomes the merchant must fix by submitting again (corrected value, new document or new capture). */
const RESUBMISSION = ['resubmission_requested', 'document_expired', 'verification_input_missing', 'capture_expired', 'session_expired', 'session_abandoned'];
/** Outcomes that need a compliance reviewer before anything else can happen. */
const REVIEW = ['business_status_requires_review', 'provider_review', 'pep_hit_requires_edd', 'adverse_media_hit_requires_edd', 'awaiting_linked_individuals'];
/** Coverage refusals for this merchant, as opposed to a provider fault. */
const UNSUPPORTED = ['country_not_entitled', 'registration_type_not_supported'];

/**
 * Status of one check. `authoritative` is the approval rule's own verdict (provider evidence bound to this version,
 * or a valid two-person manual review); without it a stored PASSED is shown as PENDING, never VERIFIED.
 */
export function statusOf(app: Application, check: Check, authoritative: boolean, configured: (p: ProviderId3) => boolean, governance: Governance = DEFAULT_GOVERNANCE): VerificationStatus {
    switch (check.state) {
        case 'PASSED': return authoritative ? 'VERIFIED' : 'PENDING';
        case 'FAILED':
            if (RESUBMISSION.includes(check.reason)) return 'NEEDS_RESUBMISSION';
            return /_mismatch$/.test(check.reason) ? 'MISMATCH' : 'FAILED';
        case 'PENDING':
            return check.source === 'MANUAL_REVIEW' || REVIEW.includes(check.reason) ? 'MANUAL_REVIEW' : 'PENDING';
        default: {
            if (RESUBMISSION.includes(check.reason)) return 'NEEDS_RESUBMISSION';
            const plan = routePlan(app.profile.country, check.kind, requirementOf(check.slot, app.profile.entity), governance.restrictions);
            if (!plan || !plan.providers.length) return plan?.route === 'REVIEWER_ONLY' || check.kind === 'EDD' ? 'MANUAL_REVIEW' : 'NOT_SUPPORTED';
            if (!plan.providers.some(p => configured(p.provider))) return 'NOT_CONFIGURED';
            if (UNSUPPORTED.includes(check.reason)) return 'NOT_SUPPORTED';
            return 'PROVIDER_UNAVAILABLE';
        }
    }
}

/** The provider that produced a check's current state, when known. */
export function providerOf(app: Application, check: Check): string | undefined {
    if (check.source === 'MANUAL_REVIEW') return 'MANUAL_REVIEW';
    if (check.structure) return check.structure.provider;
    if (check.evidence) return check.evidence.provider;
    const session = (app.hostedSessions ?? []).find(s => s.applicantId && s.applicantId === check.reference);
    if (session) return session.provider;
    return check.recovery?.attempts.filter(a => a.completedAt).at(-1)?.provider ?? undefined;
}

export const DASHBOARD_VERIFICATION_STATUSES = [
    'Not started',
    'Verification pending',
    'Verified',
    'Failed',
    'Resubmission required',
    'Additional review required',
    'Provider unavailable',
] as const;
export type DashboardVerificationStatus = typeof DASHBOARD_VERIFICATION_STATUSES[number];

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
    SUMSUB: 'Sumsub',
    TRULIOO: 'Trulioo',
    CASHFREE_SECUREID: 'Cashfree Secure ID',
    CASHFREE_DIGILOCKER: 'Cashfree Secure ID',
    VERIFF: 'Veriff',
    MANUAL_REVIEW: 'Compliance review',
};

export function providerDisplayName(provider?: string): string {
    if (!provider) return 'Unassigned';
    return PROVIDER_DISPLAY_NAMES[provider] ?? provider;
}

export function dashboardStatusForCheck(status: VerificationStatus): DashboardVerificationStatus {
    switch (status) {
        case 'VERIFIED': return 'Verified';
        case 'PENDING': return 'Verification pending';
        case 'NEEDS_RESUBMISSION': return 'Resubmission required';
        case 'MANUAL_REVIEW': return 'Additional review required';
        case 'FAILED':
        case 'MISMATCH':
            return 'Failed';
        case 'PROVIDER_UNAVAILABLE':
        case 'NOT_CONFIGURED':
        case 'NOT_SUPPORTED':
            return 'Provider unavailable';
    }
}

export function dashboardStatusForLifecycle(phase: ApplicationLifecyclePhase, checks: readonly { status: DashboardVerificationStatus }[]): DashboardVerificationStatus {
    switch (phase) {
        case 'DRAFT': return 'Not started';
        case 'NEEDS_RESUBMISSION':
        case 'EXPIRED':
            return 'Resubmission required';
        case 'MANUAL_REVIEW_REQUIRED':
        case 'ESCALATED':
        case 'WAITING_INDEPENDENT_REVIEW':
            return 'Additional review required';
        case 'PROVIDER_UNAVAILABLE':
            return 'Provider unavailable';
        case 'REJECTED':
        case 'SUSPENDED':
        case 'RESTRICTED':
            return 'Failed';
        case 'APPROVED':
            return checks.length > 0 && checks.every(c => c.status === 'Verified') ? 'Verified' : 'Additional review required';
        case 'AWAITING_PROVIDER':
            return 'Verification pending';
    }
}

export function latestVerificationTimestamp(app: Application): string {
    const timestamps = [
        app.updated,
        app.submitted,
        app.verificationLifecycle?.updatedAt,
        ...app.checks.map(c => c.evidence?.at),
        ...app.checks.flatMap(c => (c.recovery?.attempts ?? []).map(a => a.completedAt ?? a.startedAt)),
        ...(app.hostedSessions ?? []).flatMap(s => s.events.map(e => e.receivedAt)),
    ].filter((t): t is string => Boolean(t && Number.isFinite(Date.parse(t))));
    return timestamps.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? app.updated;
}

export function dashboardVerificationView(
    app: Application,
    lifecycle: ApplicationLifecycle,
    checks: readonly { slot: string; kind: string; status: VerificationStatus; provider: string | null }[],
    options?: { mockMode?: boolean },
) {
    const appSimulated = Boolean(
        options?.mockMode ||
        app.checks.some(c => c.simulated || c.mode === 'MOCK_SIMULATION') ||
        app.hostedSessions?.some(s => s.simulated || s.mode === 'MOCK_SIMULATION'),
    );
    const checkItems = checks.map(c => {
        const raw = app.checks.find(x => x.slot === c.slot && x.kind === c.kind);
        const updatedAt = raw?.evidence?.at ?? raw?.recovery?.attempts.at(-1)?.completedAt ?? app.updated;
        const itemSimulated = Boolean(raw?.simulated || raw?.mode === 'MOCK_SIMULATION' || (options?.mockMode && c.provider));
        return {
            slot: c.slot,
            kind: c.kind,
            status: dashboardStatusForCheck(c.status),
            provider: c.provider,
            providerName: providerDisplayName(c.provider ?? undefined),
            updatedAt,
            ...(itemSimulated ? { simulated: true, mode: 'MOCK_SIMULATION' as const, disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED' as const } : {}),
        };
    });
    const overallStatus = dashboardStatusForLifecycle(lifecycle.phase, checkItems);
    const primaryProvider = checkItems.find(c => c.provider)?.provider ?? null;
    return {
        status: overallStatus,
        provider: primaryProvider,
        providerName: providerDisplayName(primaryProvider ?? undefined),
        latestUpdateAt: latestVerificationTimestamp(app),
        ...(appSimulated ? { simulated: true, mode: 'MOCK_SIMULATION' as const, disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED' as const } : {}),
        checks: checkItems,
    };
}

const groups = { identity: ['IDENTITY', 'DOCUMENT_AUTHENTICITY'], business: ['BUSINESS', 'PAN', 'GST'], bank: ['BANK'] } as const;
export interface MetricInput { app: Application; statuses: { check: Check; status: VerificationStatus }[] }
const rate = (n: number, d: number) => d ? Math.round((n / d) * 10000) / 100 : null;

/**
 * Completion metrics over submitted applications. Rates are percentages, or null when nothing was measured.
 * False approval and false rejection rates need independently labelled outcomes and are never estimated here.
 */
export function verificationMetrics(inputs: readonly MetricInput[]) {
    const submitted = inputs.filter(i => i.app.state !== 'DRAFT');
    const all = submitted.flatMap(i => i.statuses.map(s => ({ ...s, app: i.app })));
    const completion = (kinds: readonly string[]) => {
        const rows = all.filter(r => kinds.includes(r.check.kind));
        return { measured: rows.length, verified: rows.filter(r => r.status === 'VERIFIED' && r.check.source === 'PROVIDER_SANDBOX').length, rate: rate(rows.filter(r => r.status === 'VERIFIED' && r.check.source === 'PROVIDER_SANDBOX').length, rows.length) };
    };
    const automated = submitted.filter(i => i.statuses.length > 0 && i.statuses.every(s => s.status === 'VERIFIED' && s.check.source === 'PROVIDER_SANDBOX')).length;
    const by = (key: (r: typeof all[number]) => string) => {
        const out: Record<string, { measured: number; verified: number; rate: number | null }> = {};
        for (const r of all) { const k = key(r); const o = out[k] ??= { measured: 0, verified: 0, rate: null }; o.measured++; if (r.status === 'VERIFIED' && r.check.source === 'PROVIDER_SANDBOX') o.verified++; }
        for (const o of Object.values(out)) o.rate = rate(o.verified, o.measured);
        return out;
    };
    const statusCounts = Object.fromEntries(VERIFICATION_STATUSES.map(s => [s, all.filter(r => r.status === s).length]));
    return {
        evidence: 'STORED_TEST_APPLICATIONS_ONLY' as const,
        target: { automatedCompletion: '80-90%', achieved: false as const, note: 'Performance target only; not reported as achieved without real sandbox and production evidence.' },
        applications: { submitted: submitted.length, fullyAutomated: automated, endToEndAutomatedRate: rate(automated, submitted.length) },
        identity: completion(groups.identity), business: completion(groups.business), bank: completion(groups.bank),
        manualReview: { checks: all.filter(r => r.status === 'MANUAL_REVIEW' || r.check.source === 'MANUAL_REVIEW').length, rate: rate(all.filter(r => r.status === 'MANUAL_REVIEW' || r.check.source === 'MANUAL_REVIEW').length, all.length) },
        falseApprovalRate: null, falseRejectionRate: null,
        falseRatesNote: 'Requires independently labelled outcomes (for example audited reviewer decisions); not estimated.',
        statusCounts,
        byCountry: by(r => r.app.profile.country),
        byProvider: by(r => providerOf(r.app, r.check) ?? 'NONE'),
    };
}

/** Queryable history, separate from completion of the current application version. No accuracy claims. */
export function attemptMetrics(records: readonly StoredAttempt[]) {
    const groups: Record<string, { attempts: number; mismatches: number; unavailable: number; fallback: number }> = {};
    for (const r of records) {
        const key = [r.country, r.provider, r.kind].join(':');
        const group = groups[key] ??= { attempts: 0, mismatches: 0, unavailable: 0, fallback: 0 };
        group.attempts++;
        if (r.matches.some(m => m.status === 'MISMATCH')) group.mismatches++;
        if (r.outcome === 'UNAVAILABLE' || r.outcome === 'UNKNOWN') group.unavailable++;
        if (r.fallback) group.fallback++;
    }
    return { measured: records.length, groups, window: 'LAST_90_DAYS_MAX_10000_SCOPED_RECORDS', accuracy: null };
}
