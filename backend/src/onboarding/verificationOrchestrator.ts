/**
 * Central verification orchestration (registry v3, TEST only).
 *
 * Decides which provider may act next for a check from the registry v3 plan, the providers actually configured
 * and every earlier attempt. It never runs a check itself and never turns an outcome into a pass: runtimes and the
 * worker apply the result, and approval stays with two independent reviewers.
 */
import type { Application } from './service.js';
import { DEFAULT_GOVERNANCE, requirementOf, type Governance } from './verificationGate.js';
import { nextProvider, routePlan, type FallbackDecision, type PriorAttempt, type ProviderId3 } from './verificationCoverage3.js';

type Session = NonNullable<Application['hostedSessions']>[number];
/** Earlier identity attempts for one person, from hosted sessions of the current binding. */
export function identityAttempts(app: Application, subject: string, now: number): PriorAttempt[] {
    return (app.hostedSessions ?? []).filter(s => s.subject === subject && s.binding === app.binding && (s.provider === 'SUMSUB' || s.provider === 'VERIFF')).map((s: Session): PriorAttempt => {
        const provider = s.provider;
        switch (s.state) {
            case 'COMPLETED': return { provider, outcome: 'PASSED', reason: s.reason };
            case 'FAILED': return { provider, outcome: s.reason === 'session_expired' || s.reason === 'session_abandoned' ? 'UNAVAILABLE' : 'FAILED', reason: s.reason };
            case 'EXHAUSTED': return { provider, outcome: 'UNAVAILABLE', reason: s.reason === 'provider_disabled_non_sandbox_event' ? 'provider_not_configured' : 'provider_timeout' };
            case 'UNKNOWN': return { provider, outcome: 'UNKNOWN', reason: s.reason };
            // An unfinished capture that has expired is the merchant's to restart with the same provider.
            case 'CAPTURE_REQUIRED': return Date.parse(s.expiresAt) <= now ? { provider, outcome: 'UNAVAILABLE', reason: 'capture_expired' } : { provider, outcome: 'PENDING', reason: s.reason };
            default: return { provider, outcome: 'PENDING', reason: s.reason };
        }
    });
}

/** Captures the person did not finish: that provider may be started again; this never moves to another provider. */
const RESTARTABLE: readonly string[] = ['capture_expired', 'session_expired', 'session_abandoned'];
/**
 * Which identity provider may start a capture for this person. A decided IDENTITY check (pass or fail, from any
 * provider or session) stops every switch.
 */
export function identityProviderFor(app: Application, subject: string, configured: (p: ProviderId3) => boolean, governance: Governance = DEFAULT_GOVERNANCE, now = Date.now()): FallbackDecision {
    const plan = routePlan(app.profile.country, 'IDENTITY', requirementOf('IDENTITY:' + subject, app.profile.entity), governance.restrictions);
    if (!plan) return { allowed: false, reason: 'not_supported' };
    const decided = app.checks.some(c => c.kind === 'IDENTITY' && c.slot === 'IDENTITY:' + subject && c.binding === app.binding && ['PASSED', 'FAILED'].includes(c.state));
    if (decided) return { allowed: false, reason: 'decision_recorded' };
    // Attempts that ended for a merchant-side reason (expired capture) let that provider be started again, never another.
    const attempts = identityAttempts(app, subject, now);
    const merchantSide = (a: PriorAttempt) => a.outcome === 'UNAVAILABLE' && RESTARTABLE.includes(a.reason ?? '');
    const restartable = attempts.filter(merchantSide).map(a => a.provider);
    const decision = nextProvider(plan, attempts.filter(a => !merchantSide(a)), configured);
    if (!decision.allowed && decision.reason === 'all_providers_exhausted' && restartable.length) return { allowed: true, provider: restartable.at(-1) as ProviderId3 };
    return decision;
}

/** Availability of every runtime, read at call time. Nothing here establishes connectivity. */
export interface AvailabilitySource { availability(): Promise<{ configured: boolean }> }
export class VerificationOrchestrator {
    constructor(private sources: Partial<Record<ProviderId3, AvailabilitySource>>) {}
    async configured(): Promise<(p: ProviderId3) => boolean> {
        const entries = await Promise.all(Object.entries(this.sources).map(async ([id, source]) => {
            try { return [id, source ? (await source.availability()).configured === true : false] as const; } catch { return [id, false] as const; }
        }));
        const set = new Set(entries.filter(([, ok]) => ok).map(([id]) => id));
        return (p: ProviderId3) => set.has(p);
    }
    /** Provider status by id, for the status endpoint. Credentials, tokens and URLs are never included. */
    async status() {
        const configured = await this.configured();
        return (Object.keys(this.sources) as ProviderId3[]).map(id => ({ provider: id, configured: configured(id) }));
    }
}
