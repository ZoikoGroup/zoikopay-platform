/** Integration test uses ONLY a disposable database explicitly supplied by the test runner. */
import { describe, it, expect } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PgRepository } from '../src/onboarding/repository.js';
import { createDisposableRuntimeRole } from './pgRoleHelper.js';
import { fixture } from './verificationFixture.js';
import type { VerificationRecord } from '../src/onboarding/verificationEvidence.js';

const url = process.env.ONBOARDING_EVIDENCE_TEST_DATABASE_URL;
describe.skipIf(!url)('verification attempts on disposable PostgreSQL', () => {
    it('applies the migrations and enforces atomic evidence, tenant RLS, immutability and runtime role restrictions', async () => {
        const admin = new Pool({ connectionString: url });
        const runtimeName = 'evidence_runtime_' + randomUUID().replaceAll('-', '');
        let repo: PgRepository | undefined;
        try {
            // Test database must be fresh. This never drops an existing schema or modifies a shared installation.
            expect((await admin.query("SELECT to_regnamespace('onboarding') AS n")).rows[0]?.n).toBeNull();
            for (const file of ['0001_onboarding_sandbox.sql', '0002_verification_attempts.sql']) {
                const sql = (await readFile(new URL('../sql/sandbox/' + file, import.meta.url), 'utf8')).split('-- +goose Down')[0]!;
                await admin.query(sql);
            }
            const runtimeUrl = await createDisposableRuntimeRole(admin, runtimeName, url!);
            await admin.query(`GRANT USAGE ON SCHEMA onboarding TO ${runtimeName}`);
            await admin.query(`GRANT SELECT, INSERT, UPDATE ON onboarding.applications TO ${runtimeName}`);
            await admin.query(`GRANT SELECT, INSERT ON onboarding.commands, onboarding.audit, onboarding.verification_attempts TO ${runtimeName}`);
            await admin.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA onboarding TO ${runtimeName}`);
            await admin.query(`GRANT SELECT ON onboarding.verification_attempt_summary TO ${runtimeName}`);
            repo = new PgRepository(runtimeUrl, 'a'.repeat(64));
            const a = structuredClone(fixture().get());
            const record: VerificationRecord = { checkId: 'business', kind: 'BUSINESS', slot: 'BUSINESS:business', provider: 'TRULIOO', outcome: 'FAILED', reason: 'registration_mismatch', country: 'GB', binding: 'bound', fallback: false, matches: [{ field: 'registration', status: 'MISMATCH', reason: 'registration_mismatch', position: 6, submittedLength: 6, returnedLength: 6 }] };
            const command = randomUUID();
            const change = async () => ({ app: a, event: { name: 'verification.test.completed', detail: { matches: record.matches } }, records: [record] });
            await repo.command(a.tenant, 'worker', command, 'digest', a.id, 'request', change);
            await repo.command(a.tenant, 'worker', command, 'digest', a.id, 'request', change);
            // New application commands create independent drafts; list entry remains owner-scoped.
            const scope = { legalEntity: 'isolated-draft-merchant' };
            const createDraft = () => { const draft = { ...structuredClone(a), id: randomUUID(), legalEntity: scope.legalEntity, owner: 'isolated-owner', state: 'DRAFT' as const, version: 1 }; return repo!.command(a.tenant, draft.owner, randomUUID(), 'create', draft.id, 'fixture', async () => ({ app: draft, event: { name: 'application.created', detail: {} } })); };
            const drafts = await Promise.all(Array.from({ length: 8 }, createDraft));
            expect(new Set(drafts.map(d => d.id)).size).toBe(8);
            expect(drafts.every(d => d.version === 1)).toBe(true);
            expect((await repo.list(a.tenant)).filter(d => d.legalEntity === scope.legalEntity)).toHaveLength(8);
            const stored = await repo.verificationAttempts(a.tenant, [a.id]);
            expect(stored.storage).toBe('DATABASE'); expect(stored.records).toHaveLength(1);
            expect(stored.records[0]?.matches[0]).toMatchObject({ position: 6, submittedLength: 6, returnedLength: 6 });
            expect((await repo.verificationAttempts('other-tenant', [a.id])).records).toEqual([]);
            expect((await repo.verificationAttempts(a.tenant, [])).records).toEqual([]);
            const client = new Pool({ connectionString: runtimeUrl });
            try {
                await client.query("SELECT set_config('app.tenant_id',$1,false)", [a.tenant]);
                expect((await client.query('SELECT attempts FROM onboarding.verification_attempt_summary')).rows[0]?.attempts).toBe('1');
                for (const sql of ['UPDATE onboarding.verification_attempts SET reason=\'changed_reason\'', 'DELETE FROM onboarding.verification_attempts', 'TRUNCATE onboarding.verification_attempts']) await expect(client.query(sql)).rejects.toThrow();
                await client.query("SELECT set_config('app.tenant_id','other-tenant',false)");
                expect((await client.query('SELECT * FROM onboarding.verification_attempt_summary')).rowCount).toBe(0);
                await expect(client.query("INSERT INTO onboarding.verification_attempts(tenant_id,application_id,application_version,check_id,check_kind,check_slot,provider,outcome,reason,country,binding,fallback) VALUES($1,$2,1,'c','BUSINESS','BUSINESS:business','TRULIOO','FAILED','number_mismatch','GB','bound',false)", [a.tenant, a.id])).rejects.toThrow(/row-level security/);
            } finally { await client.end(); }
            for (const value of [[{ field: 'name', status: 'MISMATCH', reason: 'name_mismatch', submittedValue: 'secret' }], [{ field: 'name', status: 'MISMATCH', reason: 'Name Value' }], [{ field: 'name', status: 'MISMATCH', reason: 'name_mismatch', position: -1 }], [null], {}, [{ field: 1, status: 'MATCH', reason: 'name_match' }]]) {
                expect((await admin.query('SELECT onboarding.valid_match_evidence($1::jsonb) AS valid', [JSON.stringify(value)])).rows[0]?.valid).toBe(false);
            }
            // A failed evidence insert must roll back the encrypted aggregate, audit and idempotency record together.
            await admin.query("ALTER TABLE onboarding.verification_attempts ADD CONSTRAINT reject_pending CHECK(outcome <> 'PENDING')");
            await expect(repo.command(a.tenant, 'worker', randomUUID(), 'second', a.id, 'request', async current => ({ app: { ...current!, version: current!.version + 1 }, event: { name: 'test.rollback', detail: {} }, records: [{ ...record, outcome: 'PENDING' }] }))).rejects.toThrow();
            expect((await repo.get(a.tenant, a.id))?.version).toBe(a.version);
            expect((await repo.verificationAttempts(a.tenant, [a.id])).records).toHaveLength(1);
            const privileged = new PgRepository(url!, 'a'.repeat(64));
            try { await expect(privileged.get(a.tenant, a.id)).rejects.toThrow('dedicated non-owner'); } finally { await privileged.close(); }
        } finally { await repo?.close(); await admin.end(); }
    });
});
