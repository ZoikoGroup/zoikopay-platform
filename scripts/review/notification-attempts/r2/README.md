# NR2-20261207 — executable tests prepared, approval withheld

Do not apply either R1 or R2. R2 is an alternative proposal, not a follow-up migration. No approval record is supplied and the runner never reads .env or accepts an existing database URI.

Safe preparation commands, which perform no database/container action:

```
node --check scripts/review/notification-attempts/r2/prepared.mjs
node scripts/review/notification-attempts/r2/prepared.mjs --plan
python3 scripts/review/notification-attempts/r2/inventory.py
```

The database mode is `node scripts/review/notification-attempts/r2/prepared.mjs --run-approved-disposable --approval-file=<actual-written-approval-record>`. **Do not invoke it with an approved record until the user explicitly authorizes the exact R2 checksum and disposable testing.** A record must contain `approved: true`, `scope: disposable-only`, `revision: NR2-20261207`, `sql_sha256`, `approved_by` and ISO `approved_at`. The record is an execution guard, not authority to self-approve. R1 approval cannot unlock R2. No filled-out record or bypass flag exists.

After authorization only, prerequisites are repository dependencies, existing compiled API migrator, Docker and a PostgreSQL 16.6 image. The runner provisions one new container with random admin credentials and fictional tenants; the installed port 55433 is forbidden. It starts from the unchanged 34-file catalogue, then applies the reviewed R2 inside that temporary database only. It never copies proposal SQL into the repository's migration directory. A temporary approved catalogue uses final name `0035_payment_notification_attempts.sql` for checksum/rollback testing. Output excludes connection strings and raw SQL parameters. Cleanup targets only its own container and temporary directory.

Unlike R1's test-only lifecycle helper, this suite calls the **actual proposed SQL functions and triggers**. It checks positive lifecycle, missing START, wrong lease, conflicting result replay, duplicate events, concurrent claim/completion, RLS, runtime direct-write denial, append-only guards, generated timestamp/ID/lease protection, retry budget and actual PostgreSQL container restart with an open transaction. It waits for real server-created lease expiry/backoff; it does not alter timestamps or parent leases to fake recovery. Expect several minutes after approval. Container restart is not a power-loss/storage-corruption test.

The runner remains outside automatic test discovery. All outcomes are NOT EXECUTED until authorized. SQL/PLpgSQL runtime compilation is not demonstrated by Node syntax checking. Default plan mode and a missing-approval invocation must succeed/fail closed respectively before any future execution.

A green disposable SQL suite would demonstrate the proposed DB contract only. The report explicitly retains **NO-GO** for unwired Control/worker/API/UI, receiver-signature/hold-gate regression, and installed 18-journal/24-hold checks. No genuine acquiring/provider request is made. Local HTTP 200/503 fixtures acknowledge fictional notifications; they do not assert a successful customer payment.

Before an installed rollout, obtain separate approval, resolve source baseline attribution, implement actual runtime integration, independently verify full financial/security/browser acceptance, rehearse backup/restore and preserve exact approved catalogue on rollback. Do not drop audit tables or restore broad runtime delivery UPDATE privileges.
