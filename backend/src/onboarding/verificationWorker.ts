import { randomUUID } from 'node:crypto';
import type { Repository } from './repository.js';
import { hash } from './repository.js';
import type { Application } from './service.js';
import type { ProviderResult, VerificationAdapter } from './providers.js';

export interface Attempt {
    id: string; startedAt: string; leaseUntil: string;
    completedAt?: string; outcome?: string;
}
export interface JobRecovery { attempts: Attempt[]; nextAttemptAt?: string; exhausted?: boolean }

/** Durable aggregate-backed leases. Provider I/O is always outside the database transaction. */
export class VerificationWorker {
    constructor(private repo: Repository, private adapters: ReadonlyMap<string, VerificationAdapter>, private now = () => Date.now()) {}
    async run(tenant: string, applicationId: string, checkId: string, provider: string) {
        const adapter = this.adapters.get(provider);
        if (!adapter || adapter.id !== provider || adapter.environment !== 'sandbox') return { outcome: 'UNAVAILABLE' as const };
        const lease = randomUUID();
        const started = new Date(this.now()).toISOString();
        const claimed = await this.repo.command(tenant, 'verification-worker', randomUUID(), hash(['claim', checkId, lease]), applicationId, lease, async current => {
            if (!current || current.tenant !== tenant || !['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(current.state)) throw new Error('Application cannot be verified');
            const app = structuredClone(current), check = app.checks.find(c => c.id === checkId);
            if (!check || !adapter.checks.includes(check.kind) || !app.binding || check.binding !== app.binding || !app.consent?.external || Date.parse(app.consent.expiresAt) <= this.now()) throw new Error('Current scoped verification consent and binding required');
            const recovery = check.recovery ?? { attempts: [] };
            const latest = recovery.attempts.at(-1);
            if (check.state === 'PASSED' || check.state === 'FAILED' || recovery.exhausted || (latest && !latest.completedAt && Date.parse(latest.leaseUntil) > this.now()) || (recovery.nextAttemptAt && Date.parse(recovery.nextAttemptAt) > this.now())) throw new Error('Verification not eligible for execution');
            if (recovery.attempts.length >= 5) throw new Error('Retry budget exhausted');
            // Expired leases are preserved and reconciled, never discarded or blindly resubmitted.
            recovery.attempts.push({ id: lease, startedAt: started, leaseUntil: new Date(this.now() + 60000).toISOString() });
            check.recovery = recovery; check.attempts++; check.state = 'PENDING';
            app.version++; app.updated = started;
            return { app, event: { name: 'verification.attempt.started', detail: { checkId, provider, lease, binding: app.binding } } };
        });
        const check = claimed.checks.find(c => c.id === checkId);
        if (!check || !claimed.binding || !claimed.consent) throw new Error('Verification claim missing');
        let result: ProviderResult;
        try {
            // After a lost response/crash, inquire only. Creation uses the stable check ID as request identity.
            result = check.attempts > 1 ? await adapter.inquire(check.reference ?? check.id) : await adapter.verify({ reference: check.id, binding: claimed.binding, check: check.kind, subject: check.slot, testDataOnly: true, consent: { version: claimed.consent.version, expiresAt: claimed.consent.expiresAt } });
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
            check.state = trusted ? result.outcome : 'UNKNOWN';
            check.source = trusted ? 'PROVIDER_SANDBOX' : 'NOT_CONNECTED';
            check.reason = trusted ? 'provider_' + result.outcome.toLowerCase() : 'untrusted_provider_result';
            if (trusted) check.reference = result.reference;
            attempt.completedAt = new Date(this.now()).toISOString(); attempt.outcome = check.state;
            if (['UNKNOWN', 'UNAVAILABLE', 'PENDING'].includes(check.state)) {
                if (check.attempts >= 5) check.recovery = { attempts: check.recovery?.attempts ?? [], exhausted: true };
                else if (check.recovery) check.recovery.nextAttemptAt = new Date(this.now() + Math.min(3600000, 30000 * 2 ** (check.attempts - 1))).toISOString();
            }
            app.version++; app.updated = attempt.completedAt;
            // Verification never approves the application. Independent reviewers remain mandatory.
            return { app, event: { name: 'verification.attempt.completed', detail: { checkId, lease, provider, outcome: check.state, binding: app.binding } } };
        });
    }
}
