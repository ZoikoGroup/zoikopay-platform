# Phase 2 notification-attempt migration — independent review and preparation

7 December 2026 · **NO-GO. Approval withheld. Migration not applied or executed, including in a disposable transaction. No deployment, live activation or real-money operation.**

This review preserves the pinned proposal and application implementation. It creates only this report, inventory/evidence files and an opt-in prepared test runner. No application source, applied migration, database row, security permission or service was changed. Nothing was staged or committed during this review.

## Exact inputs and evidence boundary

- [Approval package](2026-12-04-priority2-migration-impact-proposal.md), SHA-256 `96e965dfc60fbcb199a23d56240bf564e9a8304141efb95346504873737cfae7`.
- [Exact SQL](proposals/0035_payment_notification_attempts.sql), SHA-256 `25b1e1641e47c3746eee2a716c73d5b09815333efee4f5469be769c904bb7d4c`.
- Current delivery implementation: `modules/control/src/application/service.ts:57–102`; tenant transactions: `packages/shared-kernel/src/index.ts:35–56`.
- Existing parent schema/grants: `db/pilot-migrations/0006_sandbox_delivery.sql`; lease-column migration located by the source inventory. Existing hold-resolution controls: `0034_payment_recovery_resolution.sql`.
- Migration compatibility: `apps/api/src/migrate.ts:6–54`, particularly applied-history validation before execution.
- [Preparation artifacts](artifacts/2026-12-07-phase2-migration-review/) and [prepared test runner](../../scripts/review/notification-attempts/prepared.mjs).

These conclusions are source-based. No migration database tests or fresh installed-database acceptance checks were run in this review. Earlier reports remain historical evidence, not new independent test results. The existing 18 journal relationships and 24 legacy holds were not changed or queried here.

## Exact schema review: every column

All columns except `http_status` are NOT NULL, directly or through the primary key. There are 13 columns; no amount, payment-state or journal columns.

| Column | Intended meaning and enforcement | Limitations / required writer contract |
| --- | --- | --- |
| `id text PRIMARY KEY` | Unique, non-null record identity; implicit unique btree | Generate an opaque ID; SQL does not limit length, forbid empty text or prevent sensitive strings |
| `tenant_id text NOT NULL` | Tenant scope, RLS and parent guard | No direct tenant-table FK; tenant identity is derived from existing delivery/endpoint records |
| `delivery_id text NOT NULL REFERENCES control.webhook_deliveries(id)` | Existing delivery parent; default NO ACTION deletion/update behavior | Parent FK alone is not tenant-bound; trigger supplies composite consistency |
| `event_id text NOT NULL` | Logical notification event; CHECK length 1–100 | Trigger requires equality with parent. No cross-module outbox FK, deliberately |
| `endpoint_id text NOT NULL REFERENCES control.webhook_endpoints(id)` | Existing destination identity | Trigger checks endpoint and tenant match delivery; default NO ACTION, no cascade |
| `destination_hash text NOT NULL` | SHA-256 URL fingerprint, CHECK exactly 64 lowercase hexadecimal characters | Trigger recomputes from parent URL. Not encryption or anonymisation; susceptible to correlation/guessing |
| `attempt integer NOT NULL` | Positive ordinal, CHECK > 0 | SQL does not bind to parent count, monotonic sequence or existing five-claim cap |
| `phase text NOT NULL` | CHECK START, RESULT, RECOVERY, STALE | Separate append-only observations, not four required rows on every attempt |
| `outcome text NOT NULL` | CHECK IN_FLIGHT, DELIVERED, RETRY_SCHEDULED, FAILED, UNKNOWN, SUPPRESSED | Delivery outcome, not payment success. SQL does not fully constrain phase/reason combinations |
| `http_status integer` | Nullable; CHECK 0–599 when non-null | 0 means transport unconfirmed by convention; SQL also accepts 1–99. Never interpret missing acknowledgement as a failed payment |
| `reason_code text NOT NULL` | CHECK one of eight bounded codes | No raw body or arbitrary error strings needed; validate mappings in runtime |
| `lease_id text NOT NULL` | Opaque delivery-claim reference | SQL does not prove this is the parent's claim or START's lease; not a credential |
| `created_at timestamptz NOT NULL DEFAULT now()` | Timestamp defaults to database transaction time; render UTC | **Default is not mandatory server generation:** caller may override/backdate. `now()` is transaction time, not precise HTTP observation time |

Reason codes: `ATTEMPT_STARTED` records claim start; `DELIVERED` receiver acknowledgement; `HTTP_NON_SUCCESS` non-2xx; `TRANSPORT_UNCONFIRMED` absent acknowledgement; `LEASE_EXPIRED` interrupted claim; `RETRY_BUDGET_EXHAUSTED` terminal retry budget; `SUCCESS_HELD` eligibility deferral; `STALE_LEASE` late/fenced observation. These are intended meanings, not a complete SQL-enforced mapping. The placement of SUPPRESSED/SUCCESS_HELD relative to attempt numbering needs explicit design: current code defers success before claiming an attempt.

## Every table-level check, key and index

- `UNIQUE(tenant_id, delivery_id, attempt, phase)` creates the phase idempotency btree. Same phase key cannot create another row; conflicting content is **not compared** by uniqueness.
- START requires null HTTP status and ATTEMPT_STARTED reason.
- DELIVERED requires a non-null 200–299 HTTP status. This is merchant-receiver acknowledgement; it does not prove card capture or KYC verification.
- START must have IN_FLIGHT; every other phase must not have IN_FLIGHT.
- Together with the column checks above, these reject malformed enums/statuses but do **not** require START before RESULT, matching leases, legitimate recovery, or parent state updates.
- Primary-key btree `(id)`: global record lookup and uniqueness.
- Unique btree `(tenant_id, delivery_id, attempt, phase)`: replay key and tenant/delivery reads.
- `notification_attempt_delivery_fk(delivery_id)`: parent FK checks and delivery lookup without a tenant prefix.
- `notification_attempt_endpoint(endpoint_id, created_at, id)`: endpoint history and FK lookup; RLS still filters tenant.
- `notification_attempt_event(tenant_id, event_id, created_at, id)`: tenant/event history with timestamp/ID ordering.

Five indexes total, including implicit indexes. No raw-payload indexes. Write amplification and query plans are unmeasured; approve capacity, pagination ordering and retention before rollout. Ordering by timestamp/ID is deterministic but not a guaranteed causal sequence across transactions. Each phase needs an independent ID.

## Database relationships, permissions and append-only protection

The table is a child of existing `control.webhook_deliveries` and `control.webhook_endpoints`. No existing table receives a new column or constraint. There is no cascade or backfill. References prevent ordinary deletion of parents with history. There is no new finance/execution/KYC relationship.

`ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` plus `tenant_isolation` apply USING for reads and WITH CHECK for inserts. Missing/empty `app.tenant_id` does not match a tenant. Existing server `TenantDatabase.tenant` sets context transaction-locally and resets it on commit/rollback. Context must come from authenticated membership, never arbitrary browser input.

The BEFORE INSERT trigger invokes `control.notification_attempt_tenant_guard()` with invoker privileges and `search_path=pg_catalog`. Qualified parent queries require matching delivery, tenant, event, endpoint and SHA-256 configured URL. Existing parent RLS also applies. It raises a generic exception on mismatch. No SECURITY DEFINER or extra cross-schema rights are introduced. Existing runtime endpoint updates are limited to enabled status, and delivery updates to operational retry/lease fields.

`GRANT SELECT, INSERT ... TO zp_control` supplies read/append only. UPDATE/DELETE are rejected by `governance.no_change()` BEFORE ROW trigger; TRUNCATE by a BEFORE STATEMENT trigger. Runtime also lacks these grants. Results/recovery are new rows, never overwriting START.

Boundary: superusers/BYPASSRLS and schema administrators can bypass/drop protections; this is not cryptographic tamper-proof storage. A runtime credential holder able to choose the tenant GUC is not an authenticated end user. Operational role governance and API authorization remain mandatory. Function EXECUTE follows PostgreSQL defaults; trigger invocation is not a new authenticated API.

### Illustrative tenant demonstration — NOT EXECUTED

A tenant A transaction executes `set_config('app.tenant_id','review_a',true)`, then SELECT sees A rows only. Inserting a B row fails WITH CHECK or the parent guard. An A row pointing to B's delivery fails the trigger. The prepared suite uses the actual non-owner runtime role for these cases, and separately checks missing context. RLS should be verified in PostgreSQL after approval; reading the SQL does not prove its execution.

## Idempotency and failure protocol: existing versus required

**Existing:** `queueEvent` preserves delivery uniqueness `(tenant_id,endpoint_id,event_id)`. `deliverWebhooks` locks eligible parents with SKIP LOCKED, checks success notification eligibility, caps claims at five, increments count and gives each claim a lease token. It sends signed HTTP with a three-second timeout and disallows redirects/unapproved origins. The final parent update is fenced by lease token and PENDING status. Retry delay is `2 ** attempts`. `webhookDeliveries` reports parent aggregate/latest status only.

**Missing:** no current runtime code inserts `payment_notification_attempts`; applying SQL alone will leave history empty. There is no production attempt-history read API or per-attempt UI bound to this table. Do not represent existing aggregate counters as individual histories.

Required future protocol, pending approval and implementation:

1. Claim parent and insert START in the same transaction. Commit before HTTP.
2. After response, lock/recheck parent lease and append RESULT plus fenced parent update atomically. Acknowledgement means delivery only; retain authoritative payment/hold gate.
3. Before reclaiming an expired attempt, append RECOVERY with UNKNOWN unless final evidence supports a different bounded outcome. Do not invent an unobserved HTTP response.
4. Append a STALE observation for a late response without overwriting the newer parent's outcome. Specify whether STALE records factual acknowledgement or only suppression; preserve that distinction.
5. Replay the same logical event ID for delivery retries; receiver deduplicates. Unique phase key handles identical database replay; compare stored immutable metadata on conflict. Conflicting duplicate content triggers investigation, not silent success.
6. Commit failure must leave both phase and parent unchanged. Crash after HTTP before commit is UNKNOWN: receiver may have accepted it. Exactly-once network receipt is not promised.
7. Terminal exhaustion must have a persisted outcome; recovery must not create a sixth claim. Suppression, unconfigured endpoints and zero legacy history need honest presentation.

## SQL and operational risk assessment

| Severity | Finding | Required resolution before acceptance |
| --- | --- | --- |
| High | Attempt history has no production writer; schema-only application cannot satisfy individual auditability | Implement atomic writer/recovery/read paths after approval, then actual worker/API tests |
| High | SQL permits RESULT without START and cross-phase lease mismatch | Decide on database-enforced linkage/controlled write interface versus explicit application contract; demonstrate failure/crash/concurrency tests |
| High | Caller can override timestamps and supply unbounded IDs/leases | Establish trusted timestamp and bounded opaque-ID write controls; revise SQL if selected, obtain approval of new checksum |
| High | Old migrator rejects applied migration missing from rollback catalogue | Rollback release must retain exact approved migration; no deletion of ledger entries |
| Medium | Conflicting replay can be silently ignored by ON CONFLICT DO NOTHING | Compare immutable phase contents and audit contradictions |
| Medium | Retry cap, parent binding and phase/reason matrix not fully enforced by SQL | Specify and test authoritative runtime state machine, suppression semantics and stale result behavior |
| Medium | RLS depends on trusted tenant context; administrators can bypass append-only | Verify actual role memberships, API context and operational change controls |
| Medium | Retention, archival, capacity and potentially linkable destination hashes | Approve retention/access policy and capacity plan; do not disable triggers to purge |
| Medium | Response code range includes non-HTTP 1–99 | Decide whether to constrain 0 or 100–599; preserve unknown/transport meaning |

These gaps are documented without altering the exact pinned SQL. A revised schema must receive a new review/hash and explicit approval before execution. Some controls may intentionally reside in a tightly tested writer, but the present proposal must not be described as enforcing them already.

## Privacy and sensitive-data controls

Schema minimization avoids payloads, URLs/query strings, response bodies, signing keys, headers, card/identity/bank data and internal compliance risk. Reason codes are enumerated. Hashes and opaque references still require tenant access, not public exposure. Arbitrary text columns need validation; schema shape alone is not a DLP guarantee. No approved retention duration or archival policy exists in this proposal. Record no real merchant data in tests. Runtime logs must omit credentials/parameters; safe error codes suffice. API details must preserve existing technical-data permission boundaries. Future tests must exercise permission-controlled list/detail/related/history endpoints rather than hiding fields in the browser.

## Application change inventory and provenance

[Every Git entry, JSON](artifacts/2026-12-07-phase2-migration-review/application-change-inventory.json) · [CSV](artifacts/2026-12-07-phase2-migration-review/application-change-inventory.csv) · [raw Git status](artifacts/2026-12-07-phase2-migration-review/git-status-current.txt) · [counts](artifacts/2026-12-07-phase2-migration-review/inventory-summary.json).

Inventory enumerates modified tracked and all Git-untracked paths individually, with index/worktree status and classification. Ignored dependencies/build artifacts/secrets are not Git-untracked changes and were not read as credentials. Renames are handled. Nothing is staged. Counts are a point-in-time snapshot including current preparation artifacts; see counts file for final numbers.

The prior report identifies **26 Phase 2-related source paths**. They are listed exactly in the inventory summary and prior `phase2-final/changed-files.json`. Their whole contents are not Phase 2-only: several untracked services contain pre-existing KYC/Disputes/payment functionality. All other baseline changes remain outside a safe Phase 2 commit until separately attributed.

Existing HEAD `f8a3c6a` contains the final documentation evidence; parent `bc2794a` contains the pinned migration package/SQL. Neither proves application changes were committed. Partial snapshots/patches in `artifacts/2026-12-07-phase2/rollback-source`, `dec7-checkpoint.patch` and `phase2-final/before` are useful checkpoints, but not a complete pre-Phase2 source baseline. Hashes establish file identity, not authorship. Exact Phase 2-only commit selection therefore remains BLOCKED by baseline attribution. Do not `git add .` or stage entire mixed directories/files. Review reconstructable hunks against a trusted baseline before a later separately authorized commit.

### Dependency map

| Component | Relationship to proposed table | Current status |
| --- | --- | --- |
| `modules/control/src/application/service.ts` queue/deliver/list | Required future writer, lease-bound atomic phases and history reads | Existing aggregate delivery works; no new-table reference |
| `apps/worker/src/main.ts` | Invokes delivery/recovery; needs crash-safe attempt history through Control | No migration-dependent runtime change made here |
| `apps/api/src/app.ts` | Existing delivery API; future per-attempt permission-controlled endpoint | Do not pretend current list exposes new history |
| `apps/api/src/migrate.ts` | Checksum/catalogue startup compatibility | Rejects unknown applied migration; approved rollout/rollback must retain catalogue |
| `db/pilot-migrations/0006...`, existing lease migration | Required parent tables/RLS/grants/lease token | Reuse unchanged |
| `governance.no_change()` | Required trigger function | Reuse unchanged; confirm ownership/grants in disposable tests |
| `packages/shared-kernel/src/index.ts` | Transaction-local authenticated tenant scope | Reuse unchanged |
| Existing Phase 2 payment/inspection/checkout/contracts/tests | No direct reference to proposed table currently | Preserve; don't make their deployment imply attempt-history completion |
| `scripts/review/notification-attempts/prepared.mjs` | Opt-in SQL/model acceptance scaffolding | Prepared only; no runtime wiring |

## Disposable tests prepared, not executed

[Runner and instructions](../../scripts/review/notification-attempts/README.md) · [scenario plan](artifacts/2026-12-07-phase2-migration-review/prepared-test-plan.json).

The runner fails closed before loading database/container libraries without an explicit approval record for the exact hash. No approval record is supplied. After approval only, it provisions a new PostgreSQL 16 container with fictional fixtures and random administrator credentials, takes table fingerprints, tests transactional DDL abort, then applies the exact proposal solely in that container. It accepts no installed DB URI or .env and refuses the installed port. It is outside automatic suite discovery. Cleanup only targets its own temporary container/catalogue.

Prepared tests cover success, retry/exhaustion, duplicates, cross-tenant inserts/reads, append-only grants/triggers, concurrent claims, stale completion, committed START/uncommitted RESULT across actual container restart, and additive rollback/catalogue compatibility. SQL gap probes are reported as GAP_OBSERVED, not PASS. Test-only claim/finish helpers are explicitly not production code. Full notification worker, signatures, API paths, privacy canaries and end-to-end financial invariants remain additional acceptance gates. Fresh fixture preservation cannot prove installed legacy-record preservation.

Preparation results only ([machine-readable evidence](artifacts/2026-12-07-phase2-migration-review/preparation-verification.json)):

- All **262** captured source/applied-migration files remain byte-identical; both pinned review inputs are unchanged. This is filesystem evidence, not a database-state audit.

- JavaScript syntax check: PASS.
- Plan-only mode: PASS; emits scenario list, no database connection.
- Missing-approval database-mode invocation: PASS as a gate test, expected exit **2**, message confirms blocked before DB/container action.
- SQL migration tests: **0 executed / BLOCKED**.
- New browser, external-provider or financial regression runs: **0 executed in this review**. No application change justifies claiming fresh runtime results from prior logs.

## Rollback and recovery procedure

**Now:** nothing applied, so no database rollback is needed. Remove only newly prepared review files if desired; do not reset the dirty working tree or existing reports/application changes.

**Future failed migration, after approval:** DDL and ledger insert must share the existing per-file transaction. Failure rolls back table/index/function/policy/trigger/grant creation and ledger insert together. Disposable tests must verify no residual objects or existing-row digest changes. Do not apply a down migration.

**Future post-commit application rollback:** pause/drain notification writers; record current leases and preserve accepted hold controls. Revert only approved application delta to a known compatible checkpoint. Retain table, all history and applied migration ledger/checksum. Retain exact 0035 in the rollback migration catalogue: old 0034-only migrator refuses startup. Read-only legacy delivery paths may be compatible but must be tested. Do not resume an old writer that silently stops recording future attempts; keep delivery processing paused until an approved compatible writer is restored. Do not drop the table/function or rewrite history to make rollback appear successful.

Before any later installed rollout: separately approved recoverable backup, restore rehearsal into a separate environment, protected-table fingerprints, migration checksum verification, read-only 18 historical journal/24 hold checks and independent acceptance. Backup restoration is not permission to overwrite current financial/KYC records.

## Decision and next steps

**Phase 2 stays NO-GO.** Individual notification-attempt history is proposed, not implemented/tested/independently verified. No approval is inferred from this package.

1. Review the listed schema/rollback gaps and choose approved safeguards; if SQL changes, publish a new exact revision/hash.
2. Obtain explicit approval for the reviewed SQL and disposable execution before any DDL, including rollback tests.
3. Execute prepared schema tests, implement/review actual writer integration within authorized scope, add runtime/security/failure tests and preserve contradictory/held payment controls.
4. Resolve baseline attribution before committing intended application hunks. No unrelated files may be included.
5. Independently verify full regressions, notification attempt outcomes, financial integrity, 18 relationships and 24 holds. Installed migration/rollout requires a separate explicit gate; no deployment is authorized here.

Live payments remain disabled. External-provider connectivity is neither required nor claimed by this notification-history review.
