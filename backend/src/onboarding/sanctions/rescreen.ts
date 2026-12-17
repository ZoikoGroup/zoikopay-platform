/**
 * Rescreening (Q44 44.8): when a list changes, every person and the business of approved, suspended
 * and in-review applications are screened against the changed entries. A new algorithm or threshold,
 * or a first start, screens them against everything. A possible match opens an alert for a person;
 * nothing about the application changes automatically.
 */
import { hash, type Repository } from '../repository.js';
import type { Application } from '../service.js';
import { businessSubject, subjectFor, type SanctionsScreener, type ScreeningSubject } from './adapter.js';
import { SCREENING_ACTOR, stableUuid, tenantApplications, type Logger } from './dispatcher.js';
import type { ListChange, SanctionsLists } from './lists.js';
import { ALGORITHM, ScreeningIndex } from './match.js';
import type { SnapshotStore } from './store.js';

export const RESCREEN_STATES: readonly Application['state'][] = ['APPROVED', 'SUSPENDED', 'VERIFICATION_PENDING', 'UNDER_REVIEW', 'INFORMATION_REQUIRED'];

/** Every person on the application and the business itself. */
export function subjectsOf(app: Application): ScreeningSubject[] {
    const people = app.profile.people.map(person => subjectFor(app, 'IDENTITY:' + person.id));
    return [...people, businessSubject(app)].filter(s => s.names.length > 0);
}

export type RescreenReason = 'list_change' | 'algorithm' | 'full';

export class Rescreener {
    private queue: Promise<unknown> = Promise.resolve();
    /** A full rescreen is owed beyond what the ALGORITHM log says (a list seen for the first time, or a change missed while lists were stale). */
    private owed = false;
    /** Applications read per database page. */
    pageSize = 100;

    constructor(
        private repo: Repository,
        private screener: SanctionsScreener,
        private lists: SanctionsLists,
        private store: SnapshotStore,
        private tenants: () => string[] | Promise<string[]>,
        private now: () => number = Date.now,
        private log?: Logger,
    ) {}

    /** Called by the lists after a new snapshot became active. */
    onListChange(changes: ListChange[]) {
        // A list seen for the first time has no previous snapshot: everything is new, so screen it all.
        if (changes.some(c => !c.previous)) { this.owed = true; return this.catchUp(); }
        const changed = changes.flatMap(c => c.changed);
        if (changed.length === 0) return this.queue;
        return this.enqueue(async () => {
            if (!this.lists.fresh()) { this.owed = true; return; }
            await this.rescreen(new ScreeningIndex(changed), 'list_change', changed.length);
        });
    }

    /** Runs a full rescreen if one is owed and the lists are fresh. Safe to call often. */
    catchUp() {
        return this.enqueue(async () => {
            if (!this.lists.fresh()) return;
            const last = await this.store.lastLog('ALGORITHM');
            const current = { algorithm: ALGORITHM, threshold: this.screener.threshold };
            // Never rescreened with this algorithm and threshold (including the very first start).
            const unseen = last?.algorithm !== current.algorithm || last.threshold !== current.threshold;
            if (!unseen && !this.owed) return;
            this.owed = false;
            await this.rescreen(this.screener.index(), unseen ? 'algorithm' : 'full');
            await this.store.log('ALL', 'ALGORITHM', { ...current, at: new Date(this.now()).toISOString() });
        });
    }

    private enqueue(task: () => Promise<void>) {
        const next = this.queue.then(task, task).catch((e: unknown) => this.log?.warn({ error: e instanceof Error ? e.message : 'unknown' }, 'sanctions rescreen failed'));
        this.queue = next;
        return next;
    }

    private async rescreen(index: ScreeningIndex, reason: RescreenReason, changedEntries?: number) {
        for (const tenant of new Set(await this.tenants())) {
            try {
                for await (const app of tenantApplications(this.repo, tenant, this.pageSize)) {
                    if (!RESCREEN_STATES.includes(app.state)) continue;
                    try { await this.rescreenApplication(tenant, app, index, reason, changedEntries); } catch (e) {
                        this.log?.warn({ applicationId: app.id, error: e instanceof Error ? e.message : 'unknown' }, 'sanctions rescreen of an application failed');
                    }
                }
            } catch (e) {
                this.log?.warn({ error: e instanceof Error ? e.message : 'unknown' }, 'sanctions rescreen could not read a tenant');
            }
        }
    }

    private async rescreenApplication(tenant: string, app: Application, index: ScreeningIndex, reason: RescreenReason, changedEntries?: number) {
        const results: Record<string, unknown>[] = [];
        let snapshots: { source: string; sha256: string }[] = [];
        for (const subject of subjectsOf(app)) {
            const s = await this.screener.screen({ tenant, applicationId: app.id, subject, purpose: 'RESCREEN' }, index);
            snapshots = s.snapshots.map(x => ({ source: x.source, sha256: x.sha256 }));
            results.push({ subject: subject.ref, runId: s.run.runId, outcome: s.outcome, topScore: s.topScore, ...(s.run.alertId ? { alertId: s.run.alertId, alertIsNew: s.run.alertIsNew } : {}) });
        }
        if (results.length === 0) return;
        // One audit event per application and rescreen, listing each subject's result (no names).
        const digest = hash(['screening.rescreen', tenant, app.id, results.map(r => r.runId)]);
        await this.repo.command(tenant, SCREENING_ACTOR, stableUuid(digest), digest, app.id, 'rescreen', async current => {
            if (!current) throw new Error('Application missing');
            const next = structuredClone(current);
            next.version++;
            next.updated = new Date(this.now()).toISOString();
            return { app: next, event: { name: 'screening.rescreen.recorded', detail: { reason, ...(changedEntries !== undefined ? { changedEntries } : {}), state: current.state, results, snapshots, environment: 'TEST' } } };
        });
    }
}
