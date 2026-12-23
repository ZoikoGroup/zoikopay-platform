import { checkEvidence, sanitizeMatches } from './verificationEvidence.js';
import { evaluateOwnership } from './ownership.js';
import { randomUUID } from 'node:crypto';
import type { Repository } from './repository.js';
import { hash } from './repository.js';
import type { Application } from './service.js';
import type { ProviderResult, VerificationAdapter } from './providers.js';
import { PROVIDERS_3, nextProvider, routePlan, type ProviderId3 } from './verificationCoverage3.js';
import { DEFAULT_GOVERNANCE, providerGate, requirementOf, type GateResult, type Governance } from './verificationGate.js';
import { applicationLifecycle } from './verificationStatus.js';

type Check = Application['checks'][number];
export interface WorkerPolicy {
    /** May this provider run this check for this application? Defaults to the coverage registry and restrictions. */
    gate?: (app: Application, check: Check, provider: string) => GateResult;
    /** Provider input values for a check, or undefined when the application lacks them. */
    inputs?: (app: Application, check: Check) => Readonly<Record<string, string>> | undefined;
    governance?: Governance;
    /**
     * Providers currently configured across all runtimes. When given, the worker also enforces the registry v3 order:
     * a fallback provider runs only after a documented technical, coverage or inconclusive outcome.
     */
    configured?: (provider: ProviderId3) => boolean;
}
/** Fail-closed default: only registry providers, only where the registry routes this check to them. */
export function registryGate(governance: Governance = DEFAULT_GOVERNANCE) {
    return (app: Application, check: Check, provider: string): GateResult => {
        if (!(provider in PROVIDERS_3)) return { allowed: false, reason: 'provider_not_registered' };
        const person = app.profile.people.find(p => p.id === check.slot.split(':')[1]);
        return providerGate(provider as ProviderId3, check.kind, { country: app.profile.country, residence: person?.residenceCountry, requirement: requirementOf(check.slot, app.profile.entity) }, governance);
    };
}

export interface Attempt {
    id: string; startedAt: string; leaseUntil: string;
    completedAt?: string; outcome?: string;
    /** Provider that made this attempt and its machine reason (absent on attempts recorded before registry v3). */
    provider?: string; reason?: string;
}
export interface JobRecovery { attempts: Attempt[]; nextAttemptAt?: string; exhausted?: boolean }

/** Durable aggregate-backed leases. Provider I/O is always outside the database transaction. */
export class VerificationWorker {
    private gate: NonNullable<WorkerPolicy['gate']>;
    constructor(private repo: Repository, private adapters: ReadonlyMap<string, VerificationAdapter>, private now = () => Date.now(), private policy: WorkerPolicy = {}) {
        this.gate = policy.gate ?? registryGate(policy.governance);
    }
    /** Registry v3 order. Without a configured-provider view the single-provider behaviour of earlier phases applies. */
    private order(app: Application, check: Check, provider: string): GateResult {
        if (!this.policy.configured) return { allowed: true };
        const plan = routePlan(app.profile.country, check.kind, requirementOf(check.slot, app.profile.entity), (this.policy.governance ?? DEFAULT_GOVERNANCE).restrictions);
        if (!plan) return { allowed: false, reason: 'provider_not_eligible_for_check' };
        // Earlier attempts without a provider were made by the only provider routed at the time.
        const prior = (check.recovery?.attempts ?? []).filter(a => a.completedAt).map(a => ({ provider: a.provider ?? plan.providers[0]?.provider ?? '', outcome: a.outcome, reason: a.reason }));
        const next = nextProvider(plan, prior, this.policy.configured);
        if (!next.allowed) return next;
        return next.provider === provider ? { allowed: true } : { allowed: false, reason: 'provider_out_of_order' };
    }
    async run(tenant: string, applicationId: string, checkId: string, provider: string) {
        const adapter = this.adapters.get(provider);
        if (!adapter || adapter.id !== provider || adapter.environment !== 'sandbox') return { outcome: 'UNAVAILABLE' as const };
        // Eligibility is decided before any claim: a refused provider never receives data and the check is untouched.
        const before = await this.repo.get(tenant, applicationId), target = before?.checks.find(c => c.id === checkId);
        if (before && target) {
            const gate = this.gate(before, target, provider); if (!gate.allowed) return { outcome: 'UNAVAILABLE' as const, reason: gate.reason };
            const order = this.order(before, target, provider); if (!order.allowed) return { outcome: 'UNAVAILABLE' as const, reason: order.reason };
        }
        const lease = randomUUID();
        const started = new Date(this.now()).toISOString();
        const claimed = await this.repo.command(tenant, 'verification-worker', randomUUID(), hash(['claim', checkId, lease]), applicationId, lease, async current => {
            if (!current || current.tenant !== tenant || !['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(current.state)) throw new Error('Application cannot be verified');
            const app = structuredClone(current), check = app.checks.find(c => c.id === checkId);
            if (!check || !adapter.checks.includes(check.kind) || !this.gate(current, check, provider).allowed || !this.order(current, check, provider).allowed || !app.binding || check.binding !== app.binding || !app.consent?.external || Date.parse(app.consent.expiresAt) <= this.now()) throw new Error('Current scoped verification consent and binding required');
            const recovery = check.recovery ?? { attempts: [] };
            const latest = recovery.attempts.at(-1);
            if (check.state === 'PASSED' || check.state === 'FAILED' || recovery.exhausted || (latest && !latest.completedAt && Date.parse(latest.leaseUntil) > this.now()) || (recovery.nextAttemptAt && Date.parse(recovery.nextAttemptAt) > this.now())) throw new Error('Verification not eligible for execution');
            if (recovery.attempts.length >= 5) throw new Error('Retry budget exhausted');
            // Expired leases are preserved and reconciled, never discarded or blindly resubmitted.
            recovery.attempts.push({ id: lease, startedAt: started, leaseUntil: new Date(this.now() + 60000).toISOString(), provider });
            check.recovery = recovery; check.attempts++; check.state = 'PENDING';
            app.version++; app.updated = started;
            app.verificationLifecycle = applicationLifecycle(app, p => this.adapters.has(p), this.now());
            return { app, event: { name: 'verification.attempt.started', detail: { checkId, provider, lease, binding: app.binding } } };
        });
        const check = claimed.checks.find(c => c.id === checkId);
        if (!check || !claimed.binding || !claimed.consent) throw new Error('Verification claim missing');
        let result: ProviderResult;
        try {
            // After a lost response/crash, inquire only. Creation uses the stable check ID as request identity.
            result = check.attempts > 1 && !adapter.repeatable ? await adapter.inquire(check.reference ?? check.id) : await adapter.verify({ input: this.policy.inputs?.(claimed, check), reference: check.id, binding: claimed.binding, check: check.kind, subject: check.slot, testDataOnly: true, consent: { version: claimed.consent.version, expiresAt: claimed.consent.expiresAt } });
        } catch {
            result = { outcome: 'UNKNOWN', provider, reason: 'provider_transport_unknown', source: 'PROVIDER_SANDBOX', binding: claimed.binding, checkedAt: new Date(this.now()).toISOString() };
        }
        return this.finish(tenant, applicationId, checkId, lease, provider, result);
    }
    private async finish(tenant: string, id: string, checkId: string, lease: string, provider: string, result: ProviderResult): Promise<Application> {
        return this.repo.command(tenant, 'verification-worker', lease, hash(['result', checkId, lease, result]), id, lease, async current => {
            if (!current) throw new Error('Application missing');
            const app = structuredClone(current), check = app.checks.find(c => c.id === checkId);
            const attempt = check?.recovery?.attempts.at(-1);
            if (!check || !attempt || attempt.id !== lease || Date.parse(attempt.leaseUntil) <= this.now() || attempt.completedAt || check.binding !== app.binding || result.binding !== app.binding || result.provider !== provider || !app.consent?.external || Date.parse(app.consent.expiresAt) <= this.now() || !['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(app.state)) throw new Error('Stale or unbound verification result');
            const trusted = result.source === 'PROVIDER_SANDBOX' && Boolean(result.reference) && Number.isFinite(Date.parse(result.checkedAt)) && Math.abs(Date.parse(result.checkedAt) - this.now()) <= 300000;
            // An explicit "not available" carries no provider evidence: kept UNAVAILABLE and NOT_CONNECTED, never a pass.
            const unavailable = result.outcome === 'UNAVAILABLE' && !result.reference && /^[a-z][a-z0-9_]{2,79}$/.test(result.reason);
            check.state = unavailable ? 'UNAVAILABLE' : trusted ? result.outcome : 'UNKNOWN';
            check.source = trusted && !unavailable ? 'PROVIDER_SANDBOX' : 'NOT_CONNECTED';
            // Adapters may give a specific machine reason (snake_case only); free text from providers is never stored.
            check.reason = trusted || unavailable ? (/^[a-z][a-z0-9_]{2,79}$/.test(result.reason) ? result.reason : 'provider_' + result.outcome.toLowerCase()) : 'untrusted_provider_result';
            if (trusted) {
                check.reference = result.reference;
                check.evidence = checkEvidence(provider, result.reference, result.checkedAt, result.matches);
                if (result.simulated || result.mode === 'MOCK_SIMULATION') { check.simulated = true; check.mode = 'MOCK_SIMULATION'; }
                else { delete check.simulated; check.mode = 'SANDBOX'; }
                // Ownership may be asserted only by the entitled business-registry adapter, with a bound match.
                if (provider === 'TRULIOO' && ['BUSINESS', 'OWNERSHIP'].includes(check.kind) && ['PASSED', 'PENDING'].includes(check.state) && result.structure) {
                    for (const c of app.checks) if (c.kind === 'OWNERSHIP' && c.binding === app.binding && c.state !== 'FAILED') {
                        if (result.structure.outcome === 'CONFIRMED') c.structure = { provider, reference: result.reference ?? '', binding: app.binding ?? '', at: result.checkedAt, confirmed: result.structure.confirmed.filter(id => app.profile.people.some(p => p.id === id)) };
                        else { c.structure = undefined; c.state = result.structure.outcome === 'FAILED' ? 'FAILED' : 'PENDING'; c.reason = result.structure.reason; c.source = 'PROVIDER_SANDBOX'; c.reference = result.reference; }
                        if (result.simulated || result.mode === 'MOCK_SIMULATION') { c.simulated = true; c.mode = 'MOCK_SIMULATION'; }
                    }
                }
            }
            evaluateOwnership(app);
            attempt.completedAt = new Date(this.now()).toISOString(); attempt.outcome = check.state; attempt.reason = check.reason;
            if (['UNKNOWN', 'UNAVAILABLE', 'PENDING'].includes(check.state)) {
                if (check.attempts >= 5) check.recovery = { attempts: check.recovery?.attempts ?? [], exhausted: true };
                else if (check.recovery) check.recovery.nextAttemptAt = new Date(this.now() + Math.min(3600000, 30000 * 2 ** (check.attempts - 1))).toISOString();
            }
            app.version++; app.updated = attempt.completedAt;
            const matches = sanitizeMatches(result.matches);
            const record = { checkId, kind: check.kind, slot: check.slot, provider, outcome: check.state, reason: check.reason, reference: trusted ? result.reference : undefined, country: app.profile.country, binding: app.binding ?? '', fallback: (check.recovery?.attempts ?? []).some(x => x.provider && x.provider !== provider), matches };
            if (app.checks.some(c => c.state !== 'PASSED')) app.recommendation = undefined;
            app.verificationLifecycle = applicationLifecycle(app, p => this.adapters.has(p), this.now());
            // Verification never approves the application. Independent reviewers remain mandatory.
            return { app, event: { name: 'verification.attempt.completed', detail: { checkId, lease, provider, outcome: check.state, reason: check.reason, binding: app.binding, matches } }, records: [record] };
        });
    }
}
