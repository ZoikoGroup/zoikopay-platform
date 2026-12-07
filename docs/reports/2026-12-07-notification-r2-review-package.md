# Notification attempt integrity — revised review package

**Revision NR2-20261207 · Phase 2 OPEN / NO-GO.** This is a proposed design and executable test package. Neither migration revision has been applied, including to disposable databases. No application source, database, installed service, financial record, KYC evidence, hold, permission or audit record was changed. No staging, commits, deployment or live activation.

The separate [plain-English project and merchant flow](2026-12-07-merchant-project-flow.md) answers the additional explanation request without expanding implementation scope.

## 1. Exact revision and scope change

[Revised SQL](proposals/0035_payment_notification_attempts_r2.sql) · [revision/checksum manifest](artifacts/2026-12-07-notification-r2/revision.json).

SHA-256: `874d0fb4e2eb5f3d4633a77fae2d31f6fa990deaec8845f8f0d4f1d8b6dd2f8c`.

R2 replaces the **unapplied** R1 proposal. It must not be applied after R1 or alongside it. If eventually approved, the migration catalogue name stays `0035_payment_notification_attempts.sql`, containing exactly the approved R2 bytes. Original R1 SQL and approval package remain preserved as review history outside the migration catalogue. No proposal was copied to `db/pilot-migrations`.

R2 is deliberately more than the former one-table proposal: **two append-only tables**, constrained lifecycle functions, triggers, ten indexes and one narrow NOLOGIN function-owner role. It proposes notification-only privilege tightening on the existing delivery parent, rather than relying on cooperative application INSERTs. This expanded database impact requires fresh review and explicit approval; it is not covered by any earlier approval.

## 2. Concrete resolution of independent-review findings

| Finding | Concrete R2 correction | Evidence still required |
| --- | --- | --- |
| RESULT without START | Non-deferrable `(tenant_id,attempt_id,lease_id)` FK to START; event trigger rejects absent start | Prepared negative tests; not executed |
| Wrong lease / result for another attempt | Composite FK and trigger lookup; current parent lease/status/time checked before RESULT | Negative/parallel/recovery tests |
| Timestamp overrides | No caller time parameters or defaults. BEFORE INSERT rejects explicit ID/time/lease/expiry and generates server fields; clock regression fails closed | Injection and ordered-history tests |
| History mutation | No runtime INSERT/UPDATE/DELETE/TRUNCATE; narrowly scoped role appends through functions. Existing no_change guards both tables for UPDATE/DELETE/TRUNCATE | Runtime/writer/admin tests |
| Tenant isolation | FORCE RLS both tables, parent/evidence tenant comparison, non-owner NOBYPASSRLS function role; context is transaction local | Two-tenant and missing-context tests |
| Silent conflicting duplicate | Unique claim UUID per delivery; complete compares original status under parent lock and rejects conflicting replay | Same/different/concurrent replay tests; app denied-audit wiring remains pending |
| Concurrent stale writers | Parent FOR UPDATE; one current lease, one ordinal and one closing event; LATE cannot update parent | Concurrent completion and actual restart tests |
| Parent update/history atomicity | START AFTER trigger claims parent; event AFTER trigger updates parent; both same transaction as history INSERT | Abort/restart/visibility tests |
| Five-claim cap / phase mapping | Ordinal CHECK 1–5; trigger enforces next parent ordinal and derived outcome/reason; partial unique index allows only RESULT or RECOVERY close | Budget/matrix tests |
| Old catalogue fails rollback | Preserve approved checksum/file in rollback catalogue; pause old writers, retain schema/history/grants | Missing/tampered/retained catalogue tests |
| Timestamp/IDs/privacy gaps | Server UUID identities/lease, closed enums, integer HTTP 0 or 100–599, no raw body/headers/URL fields | Runtime canaries and API DTO tests still pending |
| Missing production integration | Exact file/function/API/query/UI plan provided, including new constrained SQL calls | **Not implemented. No completion claim** |
| Retention/scaling | No automatic purge; explicit capacity/retention review gate; document all ten indexes | Retention authorization and measured query plans remain dependencies |

RLS and SECURITY DEFINER behavior were checked against PostgreSQL 16 primary documentation. The role is not a table owner, cannot log in or bypass RLS, receives no schema CREATE after function ownership transfer, and is never granted to runtime. Public EXECUTE is revoked for all new functions. References: [function security](https://www.postgresql.org/docs/16/sql-createfunction.html), [RLS](https://www.postgresql.org/docs/16/ddl-rowsecurity.html), [privileges](https://www.postgresql.org/docs/16/ddl-priv.html), [REVOKE](https://www.postgresql.org/docs/16/sql-revoke.html). These establish design semantics; they do not prove this SQL was executed or validated by PostgreSQL.

## 3. Tables and every column

### `control.payment_notification_attempts` — immutable START

All eleven columns are NOT NULL (id through PK). No generated field has a user-overridable default. BEFORE INSERT supplies server-generated fields and validates the parent before ordinary constraints run.

| Column | Purpose / constraint |
| --- | --- |
| `id text` | PK; generated `na_` + 32 hex characters, CHECK format. Explicit supplied ID rejected |
| `tenant_id text` | Required tenant; FORCE RLS; compared to transaction context and parent |
| `delivery_id text` | FK existing delivery ID, default NO ACTION; trigger validates tenant and locks parent |
| `event_id text` | 1–100 characters, exact parent event; no fabricated cross-module event FK |
| `endpoint_id text` | FK existing endpoint ID, default NO ACTION; exact delivery endpoint and tenant |
| `destination_hash text` | 64 lowercase hex SHA-256, recomputed/checked against configured URL; raw URL not duplicated |
| `ordinal integer` | CHECK 1–5 and trigger equality to locked parent `attempts+1`; legacy counter prefix not backfilled |
| `command_id uuid` | Caller-generated claim command identity, UNIQUE within tenant/delivery; reused for uncertain DB command response |
| `lease_id uuid` | Server-generated lease, explicit input rejected; target of composite event FK |
| `created_at timestamptz` | Server `clock_timestamp()` only; no caller-supplied timestamps accepted |
| `lease_expires_at timestamptz` | Server-generated start+30 seconds; CHECK exact duration, input rejected |

Additional unique constraints:

- `notification_start_ordinal(tenant_id,delivery_id,ordinal)`: no second START at an ordinal.
- `notification_claim_idempotency(tenant_id,delivery_id,command_id)`: same claim command always identifies the original attempt. Replay response explicitly has `dispatch:false`.
- `notification_event_parent(tenant_id,id,lease_id)`: composite FK target preventing results from attaching to the wrong tenant/attempt/lease.

`notification_start_guard` locks parent; validates enabled endpoint, PENDING state, no active lease, due retry, cap, parent identity/hash and next ordinal; rejects an unresolved previous recorded attempt. It generates ID/time/lease. `notification_start_apply` updates parent ordinal/lease only if preconditions still match. Failure aborts both inserts and updates.

### `control.payment_notification_attempt_events` — append-only observations

Nine columns, all NOT NULL except `http_status` (NULL for RECOVERY only).

| Column | Purpose / constraint |
| --- | --- |
| `id text` | PK, generated `ne_` + 32 hex, CHECK format; supplied input rejected |
| `tenant_id text` | FORCE RLS and FK tenant |
| `attempt_id text` | Existing immutable START identity |
| `lease_id uuid` | Exact START lease through non-deferrable composite FK |
| `phase text` | CHECK RESULT, RECOVERY or LATE |
| `outcome text` | CHECK DELIVERED, RETRY_SCHEDULED, FAILED or UNKNOWN |
| `http_status integer` | NULL for no-response recovery; otherwise 0 or 100–599. 0 = unconfirmed transport, not an actual HTTP response |
| `reason_code text` | Six bounded codes: DELIVERED, HTTP_NON_SUCCESS, TRANSPORT_UNCONFIRMED, LEASE_EXPIRED, RETRY_BUDGET_EXHAUSTED, STALE_LEASE |
| `created_at timestamptz` | Generated server observation time. Reject explicit values and clock regression versus start/existing events |

Constraints:

- `notification_result_start`: `(tenant_id,attempt_id,lease_id)` FK to exact START, NOT DEFERRABLE; result cannot precede its start.
- `notification_phase_idempotency(tenant_id,attempt_id,phase)`: at most one observation of each phase. Function replay compares immutable values, never blindly ignores conflicts.
- `notification_single_close`: partial UNIQUE `(tenant_id,attempt_id)` WHERE phase is RESULT or RECOVERY. Exactly at most one closing event; no successful RESULT after a recovery close.
- `notification_phase_outcome`: explicit phase/outcome/status/reason matrix. RESULT needs an observation; 2xx is DELIVERED. RECOVERY has no fabricated HTTP status and is UNKNOWN or retry-budget FAILED. LATE is UNKNOWN regardless of receiver acknowledgement.
- Event guard derives the **exact** allowed outcome/reason using attempt ordinal, parent lease/status and server clock. Broad enum validity alone cannot authorize an inconsistent result.

`notification_event_apply` changes only parent aggregate status/lease/retry fields for RESULT/RECOVERY, fenced by exact lease. LATE never updates parent. It does not access financial execution/ledger/KYC tables.

## 4. Every index and relationship

Ten indexes total:

| Table | Index | Purpose |
| --- | --- | --- |
| START | PK `(id)` | Opaque attempt lookup |
| START | UNIQUE `(tenant_id,delivery_id,ordinal)` | Ordinal integrity and per-delivery cursor pagination |
| START | UNIQUE `(tenant_id,delivery_id,command_id)` | Claim replay lookup |
| START | UNIQUE `(tenant_id,id,lease_id)` | Exact event FK target |
| START | `(delivery_id)` | Existing delivery FK maintenance without tenant prefix |
| START | `(endpoint_id,created_at,id)` | Endpoint history and endpoint FK maintenance |
| START | `(tenant_id,event_id,created_at,id)` | Event-related tenant history |
| Events | PK `(id)` | Observation lookup |
| Events | UNIQUE `(tenant_id,attempt_id,phase)` | Phase replay/FK lookup prefix |
| Events | partial UNIQUE `(tenant_id,attempt_id)` for RESULT/RECOVERY | One close per attempt |

There are two ordinary parent FKs from START and one composite START FK from events, all non-cascading. No new existing-row backfill, journal relationship, KYC relationship, cross-module outbox FK or source-table schema change. Existing event uniqueness `(tenant_id,endpoint_id,event_id)` is reused. Query plans/write amplification are not measured until approved tests; indexed UTC/ID event ordering is not a promise of global causality.

## 5. Narrow write interface and authorization impact

Four SECURITY DEFINER functions, owned by `zp_notification_writer`:

- `notification_claim(text,uuid)` returns CLAIMED/REPLAY/NOT_CLAIMABLE/DISABLED and dispatch permission.
- `notification_complete(text,uuid,integer)` derives RESULT/LATE and outcome, checks duplicates, appends atomically.
- `notification_recover(text,uuid)` handles expiry/duplicate recovery, never invents success.
- `notification_defer(text)` only defers PENDING lease-free delivery before dispatch; no fictitious START/attempt charge.

They set `search_path=pg_catalog`, `row_security=on`, use qualified object names, accept no tenant override/timestamp/outcome parameter and derive context from existing server-set transaction scope. New invoker triggers validate direct restricted-role inserts too. Trigger functions are not end-user APIs; PUBLIC EXECUTE is revoked and the writer explicitly receives trigger EXECUTE.

Runtime `zp_control` gets history SELECT and EXECUTE on those four functions. It loses direct delivery UPDATE and broad INSERT; INSERT is regranted only for existing queue columns `(id,tenant_id,endpoint_id,event_id,payload)`. No runtime membership in the writer role. This is notification-only privilege tightening proposed for future approval, not an applied change to current permissions. Function role can SELECT parent data and UPDATE the six existing operational columns; it cannot alter payment/KYC/finance data or log in.

This prevents an old writer from silently updating aggregates without history. It also means migration cannot be rolled out ahead of compatible runtime wiring without pausing notification workers. Current old runtime is intentionally not claimed compatible for writes.

Boundaries: a database administrator can change schema/drop guards, and a compromised service DB credential can change its tenant GUC. Existing authenticated server membership checks remain necessary. SQL can validate the lifecycle of a reported HTTP observation; it cannot prove a trusted application actually made that network request. Real acquiring/KYC evidence remains separate.

## 6. Production integration design and current status

[Exact application integration design](proposals/notification-r2-application-integration.md) specifies every affected method, internal SQL call, transaction boundary, recovery loop, API path, permission, cursor query, business/technical DTO, UI label and acceptance gate.

**Current status: not wired, not deployed, not accepted.** The existing `ControlService.deliverWebhooks` still updates parent aggregate fields directly; the proposal makes no edits to it. Individual attempts cannot be claimed implemented by this report. Tests call proposed SQL functions only after future approval; they are not production application acceptance.

No false success is generated: HTTP delivery acknowledgement is not payment success. Existing authoritative payment/hold gating must run before claim and immediately before send. An unavailable gate prevents sending; claimed-but-unsent attempts expire to unknown. Contradictory evidence, existing independent approval, original hold records and audit history remain untouched.

## 7. Source-control provenance, inventory and allowlist

[Baseline evidence](artifacts/2026-12-07-notification-r2/baseline-provenance.json) · [full inventory CSV](artifacts/2026-12-07-notification-r2/changed-file-inventory.csv) · [JSON](artifacts/2026-12-07-notification-r2/changed-file-inventory.json) · [explicit commit candidate allowlist](artifacts/2026-12-07-notification-r2/phase2-commit-allowlist.json).

Original **committed** code baseline is `aead8b6` (Nov 30 merge). HEAD is `f8a3c6a`; intervening local commits `bc2794a` and `f8a3c6a` contain documentation/evidence only. `git ls-tree` contains **zero** paths under apps/modules/packages/db/pilot-migrations in that baseline. Therefore Git cannot recover the original untracked TypeScript code. No reset, stash, fetch, checkout or cleanup was performed.

The allowlist enumerates all 26 previously reported Phase 2-related paths with committed-baseline availability and partial checkpoint paths. Each remains **hunk-attribution required**, not whole-file safe: current services include pre-existing KYC/Disputes/Phase1/Priority1 behavior. It separately enumerates exact future notification-integration candidate paths and their intended deltas. All remaining inventory entries are excluded as pre-existing/unattributed application or report/tool baseline.

**Safe whole-file application commit allowlist: empty.** This is a controlled result, not permission to include the old baseline. Exact original untracked baseline remains unavailable; trustable backups/earlier worktree snapshots must be obtained or reconstruction independently reviewed before application hunks can be committed. A separate exact list identifies only the newly prepared R2 review package, not permission to stage it. No staging/commit is authorized now.

Ignored secrets/dependencies/build outputs are not part of Git's untracked inventory and no .env credentials were read. Inventory fingerprints omit self-referential artifact hashes; proposal/test hashes are pinned separately.

## 8. Executable disposable tests and preparation results

[Instructions](../../scripts/review/notification-attempts/r2/README.md) · [runner](../../scripts/review/notification-attempts/r2/prepared.mjs) · [plan](artifacts/2026-12-07-notification-r2/test-plan.json) · [preparation evidence](artifacts/2026-12-07-notification-r2/preparation-checks.json).

R2 test runner calls actual proposed SQL functions/triggers, replacing R1's simulated application protocol helpers. It tests valid lifecycle, missing START, wrong lease, timestamp injection, idempotency/conflicts, concurrency, tenant scope, append-only, direct-parent-write denial, retries/exhaustion, actual container restart with open transaction, recovery and rollback catalogue integrity. It waits for server-issued deadlines; it does not alter lease/time fields to manufacture recovery. It validates transactional failure rollback including the new role and privilege changes.

Plan-only and syntax checks run without DB modules/connections. Database mode requires explicit user approval for this revision/hash and disposable scope before dynamic imports or container creation. No approval record is supplied. Tests are not in automatic discovery and accept no existing DB URI/.env. A newly generated fictional container is the only future target; installed port forbidden. Original migration directory remains untouched.

Preparation checks completed: Node syntax PASS, plan-only PASS, missing-approval gate PASS with expected exit 2. All **271** protected starting files remain unchanged. Six static text assertions passed; these are not PostgreSQL validation.

**Migration tests: 0 executed.** SQL/PLpgSQL has not been compiled or validated by PostgreSQL. No new full runtime regression/browser/provider tests were executed because no production code was changed and migration approval is withheld. Static preparation results are separately recorded; none is described as database acceptance. Prior test counts are not reused as fresh evidence.

## 9. Rollback, recovery and catalogue integrity

Now, nothing is applied: no database rollback or source revert is necessary.

After future explicit approval, the existing migrator wraps R2 SQL and ledger insert in one transaction. The proposed 5-second lock timeout aborts rather than waits indefinitely for active notification writers. Role/table/function/grant/trigger creation and permission tightening must roll back together on failure. Prepared tests deliberately abort then compare original privileges and every existing row; no trial execution occurred now.

Post-commit application rollback keeps both history tables, role/grants, checksum and exact approved 0035 catalogue entry. Pause/drain notification writers; an old writer without function support must remain paused. Keep existing read paths; verify old catalogue startup rejection and exact retained catalogue success. A tampered catalogue must fail checksum checks. Never delete migration ledger, drop history, regrant broad UPDATE as an escape hatch, or restore/delete payment/KYC data.

Recovery after process/DB restart: retained START + no closing event -> wait for DB expiry -> append RECOVERY/UNKNOWN -> next bounded attempt after backoff. Already closed attempt returns its same event. Late response appends LATE only. Lost claim response gives replay dispatch=false; no blind re-send. At-least-once receiver delivery remains possible and stable event-ID deduplication is required.

Legacy active leases without an actual START must be drained before cutover. Do not fabricate historical rows or silently repair them. Old exhausted PENDING deliveries and unresolved legacy leases require read-only inventory and separate reviewed recovery before rollout. Existing delivered/failed records are not replayed. Future attempts on eligible lease-free legacy parents start at the next existing ordinal, showing earlier history as unavailable.

## 10. Remaining dependencies and next gate

- Explicit approval of **R2**, not R1, and separate permission to execute disposable migration tests.
- PostgreSQL validation of DDL/PLpgSQL, role ownership/grants, RLS, trigger invariants, lock/clock/restart behavior and index plans. A source review cannot certify these before execution.
- Actual production Control/worker/API/UI integration and independent failure/security/browser acceptance. None is claimed complete.
- Original untracked baseline attribution before a safe Phase 2 application commit.
- Approved retention/archival and operational administrator controls, backup/restore rehearsal and legacy notification-lease cutover review.
- Independent read-only preservation checks of 18 journal relationships, 24 KYC holds and financial/audit records before any installed rollout. Current task did not connect to that database.

**Stop here. Phase 2 OPEN / NO-GO. No migration application, staging, commit, deployment, live activation or real-money processing is authorized by this package.**
