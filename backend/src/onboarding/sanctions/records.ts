/**
 * Screening runs and alerts (Q44 44.11, 44.12). Tenant data under row-level security.
 * A run never holds the applicant's name or date of birth: only the subject reference
 * (a person id or "business"), the list versions, the score and the list identifiers.
 */
import { randomUUID } from 'node:crypto';
import type { PgScreeningStore } from './store.js';
import type { Candidate, ScreenOutcome } from './match.js';
import type { ListSource } from './types.js';

export type Purpose = 'ONBOARDING' | 'RESCREEN';
export type StoredCandidate = Omit<Candidate, 'listName'>;

export interface RunInput {
    tenant: string;
    applicationId: string;
    /** A person id from the profile, or "business". */
    subject: string;
    subjectKind: 'PERSON' | 'BUSINESS';
    purpose: Purpose;
    checkId?: string;
    binding?: string;
    snapshots: { source: ListSource; id: string; sha256: string }[];
    algorithm: string;
    threshold: number;
    topScore: number;
    outcome: ScreenOutcome;
    candidates: StoredCandidate[];
}

export interface RecordedRun {
    runId: string;
    /** Set for a possible match: the subject's open alert (new, or the one already waiting). */
    alertId?: string;
    alertIsNew: boolean;
}

export type AlertStatus = 'OPEN' | 'CLEARED' | 'CONFIRMED';
export interface Alert {
    id: string;
    tenant: string;
    applicationId: string;
    runId: string;
    subject: string;
    purpose: Purpose;
    checkId?: string;
    status: AlertStatus;
    decidedBy?: string;
    decidedAt?: string;
    reason?: string;
    createdAt: string;
}

export interface StoredRun extends Omit<RunInput, 'tenant'> { id: string; at: string }

export interface ScreeningRecords {
    /** Appends a run; a possible match opens an alert unless one is already open for that subject. */
    recordRun(run: RunInput): Promise<RecordedRun>;
    openAlert(tenant: string, applicationId: string, subject: string): Promise<Alert | undefined>;
}

/** What the reviewers' alert API reads and the one change it makes. */
export interface AlertRecords {
    alerts(tenant: string, status?: AlertStatus): Promise<Alert[]>;
    alert(tenant: string, id: string): Promise<Alert | undefined>;
    run(tenant: string, id: string): Promise<StoredRun | undefined>;
    /** OPEN to CLEARED or CONFIRMED, once. Returns the alert as it stands afterwards. */
    decide(tenant: string, id: string, status: 'CLEARED' | 'CONFIRMED', actor: string, reason: string): Promise<Alert | undefined>;
}

type AlertRow = { id: string; tenant_id: string; application_id: string; run_id: string; subject: string; purpose: Purpose; check_id: string | null; status: AlertStatus; decided_by: string | null; decided_at: Date | null; reason: string | null; created_at: Date };
export const ALERT_COLUMNS = 'id,tenant_id,application_id,run_id,subject,purpose,check_id,status,decided_by,decided_at,reason,created_at';
export const alertOf = (r: AlertRow): Alert => ({
    id: r.id, tenant: r.tenant_id, applicationId: r.application_id, runId: r.run_id, subject: r.subject, purpose: r.purpose,
    ...(r.check_id ? { checkId: r.check_id } : {}), status: r.status,
    ...(r.decided_by ? { decidedBy: r.decided_by } : {}), ...(r.decided_at ? { decidedAt: r.decided_at.toISOString() } : {}), ...(r.reason ? { reason: r.reason } : {}),
    createdAt: r.created_at.toISOString(),
});

export class PgScreeningRecords implements ScreeningRecords, AlertRecords {
    constructor(private store: PgScreeningStore) {}

    async recordRun(run: RunInput): Promise<RecordedRun> {
        return this.store.tx(run.tenant, async c => {
            const runId = randomUUID();
            await c.query('INSERT INTO screening.runs(id,tenant_id,application_id,subject,subject_kind,purpose,check_id,binding,snapshots,algorithm,threshold,top_score,outcome,candidates) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
                [runId, run.tenant, run.applicationId, run.subject, run.subjectKind, run.purpose, run.checkId ?? null, run.binding ?? null, JSON.stringify(run.snapshots), run.algorithm, run.threshold, run.topScore, run.outcome, JSON.stringify(run.candidates)]);
            if (run.outcome !== 'POSSIBLE_MATCH') return { runId, alertIsNew: false };
            // One open alert per subject and application; concurrent runs serialise here.
            await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['screening-alert:' + run.tenant + ':' + run.applicationId + ':' + run.subject]);
            const open = (await c.query("SELECT id FROM screening.alerts WHERE tenant_id=$1 AND application_id=$2 AND subject=$3 AND status='OPEN' LIMIT 1", [run.tenant, run.applicationId, run.subject])).rows[0] as { id: string } | undefined;
            if (open) return { runId, alertId: open.id, alertIsNew: false };
            const alertId = randomUUID();
            await c.query('INSERT INTO screening.alerts(id,tenant_id,application_id,run_id,subject,purpose,check_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
                [alertId, run.tenant, run.applicationId, runId, run.subject, run.purpose, run.checkId ?? null]);
            return { runId, alertId, alertIsNew: true };
        });
    }

    async openAlert(tenant: string, applicationId: string, subject: string) {
        return this.store.tx(tenant, async c => {
            const row = (await c.query(`SELECT ${ALERT_COLUMNS} FROM screening.alerts WHERE tenant_id=$1 AND application_id=$2 AND subject=$3 AND status='OPEN' ORDER BY created_at LIMIT 1`, [tenant, applicationId, subject])).rows[0] as AlertRow | undefined;
            return row ? alertOf(row) : undefined;
        });
    }

    async alerts(tenant: string, status?: AlertStatus) {
        return this.store.tx(tenant, async c => ((await c.query(`SELECT ${ALERT_COLUMNS} FROM screening.alerts WHERE tenant_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY created_at DESC LIMIT 100`, [tenant, status ?? null])).rows as AlertRow[]).map(alertOf));
    }

    async alert(tenant: string, id: string) {
        return this.store.tx(tenant, async c => {
            const row = (await c.query(`SELECT ${ALERT_COLUMNS} FROM screening.alerts WHERE tenant_id=$1 AND id=$2`, [tenant, id])).rows[0] as AlertRow | undefined;
            return row ? alertOf(row) : undefined;
        });
    }

    async run(tenant: string, id: string) {
        return this.store.tx(tenant, async c => {
            const r = (await c.query('SELECT id,application_id,subject,subject_kind,purpose,check_id,binding,snapshots,algorithm,threshold,top_score,outcome,candidates,at FROM screening.runs WHERE tenant_id=$1 AND id=$2', [tenant, id])).rows[0] as {
                id: string; application_id: string; subject: string; subject_kind: 'PERSON' | 'BUSINESS'; purpose: Purpose; check_id: string | null; binding: string | null;
                snapshots: RunInput['snapshots']; algorithm: string; threshold: number; top_score: number; outcome: RunInput['outcome']; candidates: StoredCandidate[]; at: Date;
            } | undefined;
            if (!r) return undefined;
            const run: StoredRun = { id: r.id, applicationId: r.application_id, subject: r.subject, subjectKind: r.subject_kind, purpose: r.purpose, ...(r.check_id ? { checkId: r.check_id } : {}), ...(r.binding ? { binding: r.binding } : {}), snapshots: r.snapshots, algorithm: r.algorithm, threshold: r.threshold, topScore: r.top_score, outcome: r.outcome, candidates: r.candidates, at: r.at.toISOString() };
            return run;
        });
    }

    async decide(tenant: string, id: string, status: 'CLEARED' | 'CONFIRMED', actor: string, reason: string) {
        return this.store.tx(tenant, async c => {
            await c.query("UPDATE screening.alerts SET status=$3,decided_by=$4,decided_at=clock_timestamp(),reason=$5 WHERE tenant_id=$1 AND id=$2 AND status='OPEN'", [tenant, id, status, actor, reason]);
            const row = (await c.query(`SELECT ${ALERT_COLUMNS} FROM screening.alerts WHERE tenant_id=$1 AND id=$2`, [tenant, id])).rows[0] as AlertRow | undefined;
            return row ? alertOf(row) : undefined;
        });
    }
}
