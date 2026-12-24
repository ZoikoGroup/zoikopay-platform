import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { PgScreeningStore } from '../src/onboarding/sanctions/store.js';
import { PgScreeningRecords, type RunInput } from '../src/onboarding/sanctions/records.js';
import { parseList } from '../src/onboarding/sanctions/parse.js';
import { fixture } from './sanctionsHelpers.js';

/**
 * Screening schema (0003_screening.sql) against a THROWAWAY sandbox database made by
 * deploy/compose/sandbox/init.sh. It activates fixture lists, so never point it at a database
 * whose real list snapshots you want to keep. Set SCREENING_TEST_DATABASE_URL to the runtime role.
 */
const url = process.env.SCREENING_TEST_DATABASE_URL;
describe.skipIf(!url)('screening schema on PostgreSQL', () => {
    const store = new PgScreeningStore(url ?? '');
    afterAll(() => store.close());
    const runtime = async <T>(fn: (c: Client) => Promise<T>, tenant?: string) => {
        const c = new Client({ connectionString: url }); await c.connect();
        try { if (tenant) await c.query("SELECT set_config('app.tenant_id',$1,false)", [tenant]); return await fn(c); } finally { await c.end(); }
    };

    it('keeps one active snapshot per source and round-trips its entries', async () => {
        const list = parseList('UK', fixture('UK'));
        const first = await store.activate(list, { sha256: 'a'.repeat(64) }, { test: true });
        const second = await store.activate(list, { sha256: 'b'.repeat(64) }, { test: true });
        const active = (await store.active()).filter(s => s.source === 'UK');
        expect(active.map(s => s.id)).toEqual([second.id]);
        expect(await store.entries(second.id)).toEqual(list.entries);
        expect(first.id).not.toBe(second.id);
        const before = second.verifiedAt;
        await store.markVerified(second.id);
        expect(Date.parse((await store.active()).find(s => s.id === second.id)!.verifiedAt)).toBeGreaterThanOrEqual(Date.parse(before));
    });

    it('lets the runtime role change only verification time and supersession, and never delete', async () => {
        const id = (await store.active()).find(s => s.source === 'UK')!.id;
        await runtime(async c => {
            await expect(c.query("UPDATE screening.snapshots SET entry_count=1 WHERE id=$1", [id])).rejects.toThrow(/permission denied/);
            await expect(c.query("DELETE FROM screening.snapshots WHERE id=$1", [id])).rejects.toThrow(/permission denied/);
            await expect(c.query("UPDATE screening.snapshots SET status='ACTIVE',superseded_at=NULL WHERE source='UK' AND status='SUPERSEDED'")).rejects.toThrow(/Only verification time/);
            await expect(c.query("UPDATE screening.snapshots SET verified_at=verified_at - interval '1 day' WHERE id=$1", [id])).rejects.toThrow(/Only verification time/);
            await expect(c.query("UPDATE screening.snapshot_log SET event='REJECTED'")).rejects.toThrow(/permission denied/);
        });
    });

    it('keeps runs append-only and alerts decided once, both per tenant', async () => {
        const tenant = 'ten_screening_' + randomUUID().slice(0, 8), other = 'ten_screening_' + randomUUID().slice(0, 8);
        const app = randomUUID(), run = randomUUID(), alert = randomUUID();
        await runtime(async c => {
            await c.query('BEGIN');
            await c.query("INSERT INTO onboarding.applications(tenant_id,id,legal_entity_id,owner_sub,version,state,cipher) VALUES($1,$2,'le_fictional','fictional-owner',1,'DRAFT','fictional-cipher')", [tenant, app]);
            await c.query("INSERT INTO onboarding.audit(tenant_id,application_id,version,actor_sub,event,request_id,detail) VALUES($1,$2,1,'fictional-owner','application.created','fictional','{}')", [tenant, app]);
            await c.query('COMMIT');
            await c.query("INSERT INTO screening.runs(id,tenant_id,application_id,subject,subject_kind,purpose,snapshots,algorithm,threshold,top_score,outcome) VALUES($1,$2,$3,'business','BUSINESS','RESCREEN','{}','TEST',85,90,'POSSIBLE_MATCH')", [run, tenant, app]);
            await c.query("INSERT INTO screening.alerts(id,tenant_id,application_id,run_id,subject,purpose) VALUES($1,$2,$3,$4,'business','RESCREEN')", [alert, tenant, app, run]);
            await expect(c.query("UPDATE screening.runs SET top_score=1 WHERE id=$1", [run])).rejects.toThrow(/permission denied/);
            await expect(c.query("UPDATE screening.alerts SET status='CLEARED' WHERE id=$1", [alert])).rejects.toThrow();
            await c.query("UPDATE screening.alerts SET status='CLEARED',decided_by='fictional-reviewer',decided_at=clock_timestamp(),reason='Fictional false positive' WHERE id=$1", [alert]);
            await expect(c.query("UPDATE screening.alerts SET status='CONFIRMED' WHERE id=$1", [alert])).rejects.toThrow(/decided once/);
            await expect(c.query("DELETE FROM screening.alerts WHERE id=$1", [alert])).rejects.toThrow(/permission denied/);
        }, tenant);
        await runtime(async c => {
            expect((await c.query('SELECT 1 FROM screening.runs WHERE id=$1', [run])).rowCount).toBe(0);
            await expect(c.query("INSERT INTO screening.runs(id,tenant_id,application_id,subject,subject_kind,purpose,snapshots,algorithm,threshold,top_score,outcome) VALUES($1,$2,$3,'business','BUSINESS','RESCREEN','{}','TEST',85,0,'CLEAR')", [randomUUID(), tenant, app])).rejects.toThrow(/row-level security/);
        }, other);
    });

    const fictionalApplication = async (tenant: string) => {
        const app = randomUUID();
        await runtime(async c => {
            await c.query('BEGIN');
            await c.query("INSERT INTO onboarding.applications(tenant_id,id,legal_entity_id,owner_sub,version,state,cipher) VALUES($1,$2,'le_fictional','fictional-owner',1,'DRAFT','fictional-cipher')", [tenant, app]);
            await c.query("INSERT INTO onboarding.audit(tenant_id,application_id,version,actor_sub,event,request_id,detail) VALUES($1,$2,1,'fictional-owner','application.created','fictional','{}')", [tenant, app]);
            await c.query('COMMIT');
        }, tenant);
        return app;
    };

    it('records runs and keeps one open alert per subject, inside the tenant', async () => {
        const records = new PgScreeningRecords(store);
        const tenant = 'ten_screening_' + randomUUID().slice(0, 8), other = 'ten_screening_' + randomUUID().slice(0, 8);
        const app = await fictionalApplication(tenant);
        const run = (outcome: RunInput['outcome'], subject = 'person-1'): RunInput => ({
            tenant, applicationId: app, subject, subjectKind: 'PERSON', purpose: 'ONBOARDING', checkId: randomUUID(), binding: 'bound',
            snapshots: [{ source: 'UK', id: randomUUID(), sha256: 'a'.repeat(64) }], algorithm: 'ZP_NAME_DOB_1', threshold: 85,
            topScore: outcome === 'POSSIBLE_MATCH' ? 92 : 40, outcome,
            candidates: outcome === 'POSSIBLE_MATCH' ? [{ source: 'UK', uid: 'FIC0001', kind: 'INDIVIDUAL', score: 92, nameScore: 92, dobEffect: 0, weakAlias: false }] : [],
        });
        expect(await records.recordRun(run('CLEAR'))).toMatchObject({ alertIsNew: false });
        const first = await records.recordRun(run('POSSIBLE_MATCH'));
        const second = await records.recordRun(run('POSSIBLE_MATCH'));
        const otherSubject = await records.recordRun(run('POSSIBLE_MATCH', 'person-2'));
        expect(first.alertIsNew).toBe(true);
        expect(second).toMatchObject({ alertId: first.alertId, alertIsNew: false });
        expect(otherSubject.alertId).not.toBe(first.alertId);
        expect(await records.openAlert(tenant, app, 'person-1')).toMatchObject({ id: first.alertId, runId: first.runId, status: 'OPEN', purpose: 'ONBOARDING' });
        expect(await records.openAlert(other, app, 'person-1')).toBeUndefined();
        await runtime(async c => {
            const rows = (await c.query('SELECT outcome,candidates FROM screening.runs WHERE application_id=$1 ORDER BY at', [app])).rows as { outcome: string; candidates: unknown[] }[];
            expect(rows.map(r => r.outcome)).toEqual(['CLEAR', 'POSSIBLE_MATCH', 'POSSIBLE_MATCH', 'POSSIBLE_MATCH']);
            expect(rows[1]!.candidates).toEqual([{ source: 'UK', uid: 'FIC0001', kind: 'INDIVIDUAL', score: 92, nameScore: 92, dobEffect: 0, weakAlias: false }]);
        }, tenant);
        await expect(records.recordRun({ ...run('CLEAR'), tenant: other })).rejects.toThrow();

        // Reviewer reads and the single decision.
        expect((await records.alerts(tenant, 'OPEN')).map(a => a.id).sort()).toEqual([first.alertId, otherSubject.alertId].sort());
        expect(await records.alerts(other)).toEqual([]);
        expect(await records.run(tenant, first.runId)).toMatchObject({ id: first.runId, applicationId: app, outcome: 'POSSIBLE_MATCH', topScore: 92, algorithm: 'ZP_NAME_DOB_1', candidates: [{ uid: 'FIC0001' }] });
        expect(await records.run(other, first.runId)).toBeUndefined();
        const decided = await records.decide(tenant, first.alertId!, 'CLEARED', 'fictional-reviewer', 'Fictional false positive');
        expect(decided).toMatchObject({ status: 'CLEARED', decidedBy: 'fictional-reviewer', reason: 'Fictional false positive' });
        expect(await records.decide(tenant, first.alertId!, 'CONFIRMED', 'another-reviewer', 'Fictional second opinion')).toMatchObject({ status: 'CLEARED', decidedBy: 'fictional-reviewer' });
        expect(await records.decide(other, first.alertId!, 'CONFIRMED', 'another-reviewer', 'Fictional second opinion')).toBeUndefined();
        expect(await records.alert(tenant, first.alertId!)).toMatchObject({ status: 'CLEARED' });
        expect(await records.openAlert(tenant, app, 'person-1')).toBeUndefined();
    });

    it('records only TEST data', async () => {
        await runtime(async c => {
            await expect(c.query("INSERT INTO screening.snapshot_log(source,event,detail) VALUES('UK','UNCHANGED','{}')")).resolves.toBeDefined();
            await expect(c.query("INSERT INTO screening.snapshots(id,source,sha256,entry_count,entries,status,environment) VALUES($1,'UN',$2,1,'\\x00','SUPERSEDED','LIVE')", [randomUUID(), 'c'.repeat(64)])).rejects.toThrow(/check constraint/);
        });
    });
});
