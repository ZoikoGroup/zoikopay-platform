# Prepared notification-attempt migration tests — NOT EXECUTED

Approval is withheld. Do not create an approval file or run database tests until the user explicitly approves this exact SQL revision and disposable testing. This directory is outside existing automatic test globs. It changes no application or migration runner configuration.

Safe preparation checks:

```
node --check scripts/review/notification-attempts/prepared.mjs
node scripts/review/notification-attempts/prepared.mjs --plan
```

The guarded database mode is `--run-approved-disposable --approval-file=<written-approval-record>`. It requires `approved: true`, `scope: disposable-only`, the exact `sql_sha256`, `approved_by` and `approved_at`. This operational record documents actual user approval; it does not grant permission by itself. No populated approval record is supplied. Missing approval exits 2 before database/container modules load.

After explicit approval only, an operator can use the guarded mode. Prerequisites: installed repository dependencies, compiled existing API migrator, Docker and the PostgreSQL 16.6 image. The runner creates its own disposable database with random administrator credentials; accepts no database URI, reads no .env and does not use installed sandbox services. It refuses port 55433 and requires the unchanged 34-file base catalogue. Run from the repository checkout. Review its source first. Resource cleanup destroys only the container created by this runner.

## What is prepared

- Transactional upgrade failure, checksums and before/after hashes of every existing module table.
- START/RESULT success and HTTP 503 followed by retry success using a local fictional receiver.
- Five-attempt exhaustion, logical-event duplicate rejection and concurrent phase insertion.
- Forced row-level security with two fictional tenants and no tenant context; parent consistency checks.
- Runtime privileges and administrator-trigger UPDATE/DELETE/TRUNCATE rejection.
- Concurrent claims, stale-result fencing and committed/uncommitted records across actual container restart.
- Recovery UNKNOWN phase and a new attempt; additive rollback with preserved history.
- Old catalogue rejection, followed by validation with a temporary catalogue retaining approved SQL.
- Explicit gap probes for missing START, different lease IDs and caller-supplied timestamps.

The claim/finish helpers are **test-only protocol models**, not completed production integration. The local receiver is not an acquiring provider and does not simulate external verification. Signature verification, runtime worker writes, production API authorization, full success-hold gating, conflicting duplicate-body handling and crash recovery in the actual notification worker need separate integration tests once the writer exists. The runner explicitly reports that dependency BLOCKED and exits nonzero while gaps remain. A passing SQL scenario is not acceptance of Phase 2.

## Execution matrix and required follow-on acceptance

| Scenario | Prepared script | Additional runtime acceptance required |
| --- | --- | --- |
| Successful attempt | Atomic START/RESULT and parent | Actual worker generates both rows; correct signature and hold gate |
| Failure/retry | Real local 503/200, ordinal and budget | Existing backoff timing and delivery final outcome through worker |
| Duplicate | Parent event unique key; phase race | Compare conflicting replay metadata; no silent ignore |
| Cross tenant | Runtime SELECT/INSERT and parent guard | List/detail/history APIs, authenticated roles, tenant manipulation |
| Append only | Runtime and administrator DML/TRUNCATE | Check role memberships, owner/BYPASSRLS and operational controls |
| Concurrent attempts | Two claimers; stale result | Actual worker processes, simultaneous response/recovery and crash injection |
| Database restart | Committed START, open RESULT rollback | Worker restart and post-restart automatic reclaim, not only helper |
| Rollback | DDL abort; retained table and catalogue | Old runtime read-path compatibility with notification writers paused |
| Privacy | Schema minimization reviewed | Secret/body canaries in actual writer and API responses |
| Existing data | Fresh database table fingerprints | Approved installed rollout: independently verify 18 journal links and all 24 holds |

No existing installed records are read or changed by these prepared scripts. Fresh database fingerprints cannot prove preservation of the installed historical applications. That needs a separately authorized read-only acceptance check. Database restart here means Docker container restart, not a storage-loss or power-loss durability test. No test results for the migration are claimed before execution.
