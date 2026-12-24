/**
 * Reviewers' view of sanctions screening (Q44 44.9): status, alerts and the decision on an alert.
 * No screens this round; this is the API they will use. Reviewers only, never the application's owner.
 */
import type { Principal } from '../../authorization/principal.js';
import { AppError, errors } from '../../types/errors.js';
import { reviewReason, reviewer, type OnboardingService } from '../service.js';
import { PROVIDER_ID } from './adapter.js';
import type { SanctionsLists } from './lists.js';
import { ALGORITHM } from './match.js';
import type { AlertRecords, AlertStatus } from './records.js';
import { FRESHNESS_MS } from './sources.js';

export class ScreeningAlerts {
    constructor(
        private records: AlertRecords,
        private lists: SanctionsLists,
        private onboarding: OnboardingService,
        private refused: () => string | undefined,
        private threshold: number,
    ) {}

    private guard(p: Principal, tenant?: string) {
        if (p.environment !== 'TEST' || !p.scope.environments.includes('TEST')) throw errors.liveUnavailable();
        if (!reviewer(p)) throw errors.forbidden('Independent compliance reviewer required.');
        if (tenant !== undefined && !p.scope.tenantIds.includes(tenant)) throw errors.forbidden();
    }

    status(p: Principal) {
        this.guard(p);
        return {
            environment: 'TEST', provider: PROVIDER_ID, algorithm: ALGORITHM, threshold: this.threshold, freshnessHours: FRESHNESS_MS / 3600000,
            fresh: this.lists.fresh(), refused: this.refused() ?? null, lists: this.lists.status(),
        };
    }

    /** Alerts of one tenant, limited to applications this reviewer may open. */
    async list(p: Principal, tenant: string, status?: AlertStatus) {
        this.guard(p, tenant);
        const alerts = await this.records.alerts(tenant, status);
        const visible = new Map<string, boolean>();
        for (const id of new Set(alerts.map(a => a.applicationId))) {
            visible.set(id, await this.onboarding.get(p, tenant, id).then(() => true, () => false));
        }
        return alerts.filter(a => visible.get(a.applicationId));
    }

    /** One alert, its run and the listed entries it matched (public list data; no applicant data). */
    async get(p: Principal, tenant: string, id: string) {
        this.guard(p, tenant);
        const alert = await this.records.alert(tenant, id);
        if (!alert) throw errors.notFound('Alert');
        await this.onboarding.get(p, tenant, alert.applicationId);
        const run = await this.records.run(tenant, alert.runId);
        const candidates = (run?.candidates ?? []).map(c => {
            const entry = this.lists.snapshot(c.source)?.entries.find(e => e.uid === c.uid);
            return { ...c, listed: entry ? { names: entry.names, dobs: entry.dobs, programs: entry.programs } : null };
        });
        return { alert, run: run ? { id: run.id, purpose: run.purpose, subject: run.subject, subjectKind: run.subjectKind, outcome: run.outcome, topScore: run.topScore, algorithm: run.algorithm, threshold: run.threshold, snapshots: run.snapshots, at: run.at } : null, candidates };
    }

    /**
     * Clear (not the listed party) or confirm (the listed party). Access is checked first, then the
     * alert is decided once (two reviewers cannot both decide it), then the application records it.
     * If that last step fails, the same reviewer repeating the same decision completes it.
     */
    async decide(p: Principal, tenant: string, id: string, body: Record<string, unknown>) {
        this.guard(p, tenant);
        const decision = body.decision;
        if (decision !== 'clear' && decision !== 'confirm') throw new AppError(400, 'VALIDATION_FAILED', 'Choose clear or confirm');
        if (!reviewReason(body.reason)) throw new AppError(400, 'VALIDATION_FAILED', 'Give a decision reason without sensitive identifiers (10–1000 characters).');
        const alert = await this.records.alert(tenant, id);
        if (!alert) throw errors.notFound('Alert');
        const application = await this.onboarding.get(p, tenant, alert.applicationId);
        if (application.owner === p.sub) throw errors.forbidden('Independent compliance reviewer required.');
        const status = decision === 'clear' ? 'CLEARED' : 'CONFIRMED';
        const repeat = alert.status === status && alert.decidedBy === p.sub;
        if (alert.status !== 'OPEN' && !repeat) throw new AppError(409, 'INVALID_STATE', 'This alert was already decided');
        if (!repeat) {
            const after = await this.records.decide(tenant, id, status, p.sub, body.reason);
            if (after?.status !== status || after.decidedBy !== p.sub) throw new AppError(409, 'INVALID_STATE', 'This alert was already decided');
        }
        // A repeat completes the decision already recorded, with its original reason.
        const updated = await this.onboarding.screeningDecision(p, tenant, alert, decision, repeat ? alert.reason ?? body.reason : body.reason);
        return { alert: await this.records.alert(tenant, id), application: { id: updated.id, version: updated.version, state: updated.state } };
    }
}
