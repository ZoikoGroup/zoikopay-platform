/**
 * Runs the SANCTIONS checks of submitted TEST applications through the verification worker (Q44).
 * Every screening result is written to the onboarding audit trail with the application, without
 * names or dates of birth.
 */
import { hostedConfiguration } from '../hostedProvider.js';
import { privateCredential } from '../providerSecurity.js';
import { hash, type Repository } from '../repository.js';
import type { Application } from '../service.js';
import { DEFAULT_GOVERNANCE, type GateResult, type Governance } from '../verificationGate.js';
import { VerificationWorker } from '../verificationWorker.js';
import { PROVIDER_ID, subjectFor, type Screening, type ZoikoSanctionsAdapter } from './adapter.js';
import type { SanctionsLists } from './lists.js';
import type { ScreeningRecords } from './records.js';

export const SCREENING_ACTOR = 'zoiko-sanctions-screening';
const IN_REVIEW = ['VERIFICATION_PENDING', 'UNDER_REVIEW'];

/** A UUID-shaped command key derived from content, so a retried write is the same command. */
export const stableUuid = (hex: string) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;

export interface Logger { warn(detail: object, message: string): void }

/**
 * Every application of a tenant, page by page, so no tenant is cut off at one page (Q44 44.17).
 * A repository without paging (in-memory test doubles) is read with list().
 */
export async function* tenantApplications(repo: Repository, tenant: string, pageSize = 100): AsyncGenerator<Application> {
    if (!repo.applicationsAfter) { yield* await repo.list(tenant); return; }
    let cursor: string | undefined;
    do {
        const page = await repo.applicationsAfter(tenant, cursor, pageSize);
        yield* page.records;
        cursor = page.nextCursor;
    } while (cursor);
}
export interface SweepResult { status: 'DONE' | 'REFUSED' | 'LISTS_STALE'; screened: number; failed: number; reason?: string }

/**
 * Only one provider may decide SANCTIONS. If a Sumsub configuration is present and covers SANCTIONS,
 * or cannot be read to confirm that it does not, self-hosted screening refuses to run.
 */
export async function sumsubSanctionsConflict(path: string | undefined, read: (path: string) => Promise<string> = privateCredential): Promise<string | undefined> {
    if (!path) return undefined;
    try {
        const config = hostedConfiguration.parse(JSON.parse(await read(path)));
        return Object.values(config.coverage).some(kinds => kinds.includes('SANCTIONS'))
            ? 'The Sumsub configuration also covers SANCTIONS; only one provider may decide that check.'
            : undefined;
    } catch {
        return 'The Sumsub configuration could not be read, so it cannot be confirmed that it leaves SANCTIONS alone.';
    }
}

/** Appends "screening.result.recorded" to the application's audit trail. */
export async function auditScreening(repo: Repository, tenant: string, applicationId: string, subject: string, s: Screening, now: () => number, checkId?: string) {
    const digest = hash(['screening.result', tenant, applicationId, s.run.runId]);
    await repo.command(tenant, SCREENING_ACTOR, stableUuid(digest), digest, applicationId, s.run.runId, async current => {
        if (!current) throw new Error('Application missing');
        const app = structuredClone(current);
        app.version++;
        app.updated = new Date(now()).toISOString();
        return {
            app,
            event: {
                name: 'screening.result.recorded',
                detail: {
                    runId: s.run.runId, ...(checkId ? { checkId } : {}), subject, purpose: s.purpose, outcome: s.outcome, ...(s.reason ? { reason: s.reason } : {}),
                    topScore: s.topScore, candidates: s.candidates.map(c => ({ source: c.source, uid: c.uid, score: c.score })),
                    snapshots: s.snapshots.map(x => ({ source: x.source, sha256: x.sha256 })),
                    ...(s.run.alertId ? { alertId: s.run.alertId, alertIsNew: s.run.alertIsNew } : {}),
                    environment: 'TEST',
                },
            },
        };
    });
}

function due(app: Application, check: Application['checks'][number], now: number) {
    const latest = check.recovery?.attempts.at(-1);
    return check.kind === 'SANCTIONS' && check.state !== 'PASSED' && check.state !== 'FAILED' && check.binding === app.binding
        && !check.recovery?.exhausted && (check.recovery?.attempts.length ?? 0) < 5
        && !(latest && !latest.completedAt && Date.parse(latest.leaseUntil) > now)
        && !(check.recovery?.nextAttemptAt && Date.parse(check.recovery.nextAttemptAt) > now);
}

/**
 * The verification worker admits only coverage-registry vendors by default (registryGate). ZOIKO_SANCTIONS
 * is not a vendor: admit it for SANCTIONS checks only, and never in a jurisdiction the governance
 * settings block for verification.
 */
export function screeningGate(governance: Governance = DEFAULT_GOVERNANCE) {
    return (app: Application, check: Application['checks'][number], provider: string): GateResult => {
        if (provider !== PROVIDER_ID || check.kind !== 'SANCTIONS') return { allowed: false, reason: 'provider_not_eligible_for_check' };
        const person = app.profile.people.find(p => p.id === check.slot.split(':')[1]);
        for (const code of [app.profile.country, person?.residenceCountry])
            if (code && governance.restrictions[code]?.level === 'BLOCK_VERIFICATION') return { allowed: false, reason: 'jurisdiction_blocked' };
        return { allowed: true };
    };
}

export class ScreeningDispatcher {
    private worker: VerificationWorker;
    private running?: Promise<SweepResult>;
    private refusal?: string;
    /** Applications read per database page. */
    pageSize = 100;

    constructor(
        private repo: Repository,
        readonly adapter: ZoikoSanctionsAdapter,
        private lists: SanctionsLists,
        private records: ScreeningRecords,
        private tenants: () => string[] | Promise<string[]>,
        private now: () => number = Date.now,
        private log?: Logger,
        governance: Governance = DEFAULT_GOVERNANCE,
    ) {
        this.worker = new VerificationWorker(repo, new Map([[adapter.id, adapter]]), now, { gate: screeningGate(governance), governance });
    }

    refuse(reason: string) { this.refusal = reason; }
    get refused() { return this.refusal; }

    /** One sweep at a time; a second call joins the running one. */
    sweep(): Promise<SweepResult> {
        this.running ??= this.sweepOnce().finally(() => { this.running = undefined; });
        return this.running;
    }

    private async sweepOnce(): Promise<SweepResult> {
        if (this.refusal) return { status: 'REFUSED', screened: 0, failed: 0, reason: this.refusal };
        // Stale lists would only spend a check's five attempts on UNAVAILABLE.
        if (!this.lists.fresh()) return { status: 'LISTS_STALE', screened: 0, failed: 0 };
        let screened = 0;
        let failed = 0;
        for (const tenant of new Set(await this.tenants())) {
            try {
                for await (const app of tenantApplications(this.repo, tenant, this.pageSize)) {
                    const result = await this.screenApplication(tenant, app);
                    screened += result.screened;
                    failed += result.failed;
                }
            } catch { failed++; }
        }
        return { status: 'DONE', screened, failed };
    }

    private async screenApplication(tenant: string, app: Application) {
        let screened = 0;
        let failed = 0;
        if (!IN_REVIEW.includes(app.state) || !app.binding || !app.consent?.external || Date.parse(app.consent.expiresAt) <= this.now()) return { screened, failed };
        for (const check of app.checks) {
            if (!due(app, check, this.now())) continue;
            const subject = subjectFor(app, check.slot);
            try {
                // A possible match waits for a person; it is not screened again meanwhile.
                if (await this.records.openAlert(tenant, app.id, subject.ref)) continue;
                this.adapter.prepare(check.id, { tenant, applicationId: app.id, binding: app.binding, subject });
                try { await this.worker.run(tenant, app.id, check.id, this.adapter.id); } finally {
                    const screening = this.adapter.release(check.id);
                    if (screening) { await auditScreening(this.repo, tenant, app.id, subject.ref, screening, this.now, check.id); screened++; }
                }
            } catch (e) {
                failed++;
                this.log?.warn({ applicationId: app.id, checkId: check.id, error: e instanceof Error ? e.message : 'unknown' }, 'sanctions screening attempt failed');
            }
        }
        return { screened, failed };
    }
}
