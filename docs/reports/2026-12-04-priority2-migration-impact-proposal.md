# Notification-attempt history — exact proposal, approval withheld

Revised 7 December 2026. **NOT APPROVED. NOT APPLIED in any environment, including disposable databases.** The SQL is deliberately outside `db/pilot-migrations`; startup and test migration runners cannot discover it. Do not move or apply it without approval of this exact revision.

[Complete SQL](proposals/0035_payment_notification_attempts.sql)

SHA-256: `25b1e1641e47c3746eee2a716c73d5b09815333efee4f5469be769c904bb7d4c`.

## 1. Purpose and scope

Existing `control.webhook_deliveries` preserves delivery identity, attempts, current status, latest HTTP status and retry lease. It cannot reconstruct individual starts, results, interrupted attempts or stale responses. This proposal adds one append-only child table for future payment/refund merchant-notification attempts. It does not change financial state, accounting, KYC, holds, providers or live activation.

No generic log, hidden table or file-based attempt store is substituted for the unapproved table. Test evidence files and normal browser checkout continuity are not notification history implementations.

## 2. Exact table and columns

`control.payment_notification_attempts`:

| Column | Meaning |
| --- | --- |
| `id text` | Primary key; opaque immutable record ID. |
| `tenant_id text` | Required tenant scope, forced RLS. |
| `delivery_id text` | Required FK to existing notification delivery. |
| `event_id text` | Required 1–100 character logical event ID; must match parent delivery. No new cross-module outbox FK. |
| `endpoint_id text` | Required FK to existing endpoint; must match parent delivery and tenant. |
| `destination_hash text` | SHA-256 of the endpoint's configured URL, exactly 64 lowercase hex characters. URL/query strings are not copied. |
| `attempt integer` | Positive claimed-attempt ordinal. Displayed retry count is `attempt - 1`; a crashed claim can consume an attempt without confirmed network receipt. |
| `phase text` | START, RESULT, RECOVERY or STALE. |
| `outcome text` | IN_FLIGHT, DELIVERED, RETRY_SCHEDULED, FAILED, UNKNOWN or SUPPRESSED. |
| `http_status integer nullable` | Safe receiver HTTP response code (0 for unconfirmed transport); 0–599. This is a merchant receiver response, not fabricated acquiring-provider evidence. |
| `reason_code text` | Closed eight-value internal enum in the SQL; no arbitrary error text, headers or provider body. |
| `lease_id text` | Opaque claim/correlation reference, not an access credential. |
| `created_at timestamptz` | Server-generated phase timestamp; render UTC. START and RESULT have distinct records/times. |

START requires IN_FLIGHT, null HTTP status and ATTEMPT_STARTED reason. Other phases cannot claim IN_FLIGHT. DELIVERED requires an actual 2xx status. The exact constraints and enum are in the linked SQL.

## 3. Primary key and foreign keys

PK: `id`. `delivery_id` references `control.webhook_deliveries(id)`; `endpoint_id` references `control.webhook_endpoints(id)`. No cascade deletion. The insert guard also checks tenant, event, endpoint and destination hash against the existing parent rows. There are no changes or new constraints on existing tables.

The runtime already cannot edit endpoint URLs or delivery event/endpoint/payload identity: existing UPDATE grants permit operational delivery fields and endpoint `enabled` only. Root database-administration powers remain outside ordinary runtime-role protections.

## 4. Indexes and uniqueness

- PK btree on `id`.
- Unique btree `(tenant_id, delivery_id, attempt, phase)` for phase deduplication and per-delivery reads.
- `(delivery_id)` for FK lookup without assuming tenant is supplied by parent deletion checks.
- `(endpoint_id, created_at, id)` for FK and destination history.
- `(tenant_id, event_id, created_at, id)` for event-linked history.

No index on raw payloads, URLs, secrets or documents is proposed.

## 5. Tenant isolation

ENABLE and FORCE RLS; USING and WITH CHECK require `tenant_id = app.tenant_id`. The insert trigger executes with invoker rights, uses qualified names under `pg_catalog` search path, and validates tenant-bound parent records under their existing RLS. Only existing `zp_control` receives SELECT/INSERT. No SECURITY DEFINER, new cross-schema grants or cross-tenant service role is introduced.

## 6. Append-only enforcement

Existing `governance.no_change()` rejects UPDATE/DELETE and TRUNCATE on the new table. Runtime receives none of those grants. Results and recovery are appended phases; START is never overwritten. Default FK restrictions prevent silently removing referenced parents. Any future archival/purge requires a separately approved policy, not disabling the triggers.

## 7. Idempotency, retries and crash recovery

Existing outbox logical-event uniqueness and delivery `(tenant_id, endpoint_id, event_id)` uniqueness remain unchanged. A retry uses the same event ID and payload; receivers deduplicate ambiguous delivery receipts.

After approval only: claim the existing delivery lease and append START atomically. Append RESULT and update the parent with the exact lease token atomically. On an expired lease, append RECOVERY/UNKNOWN (or FAILED at exhausted budget) before another claim. A late response may append STALE metadata but cannot overwrite a newer parent result. The unique phase key makes replays idempotent; differing duplicate phase bodies must be investigated rather than silently rewritten. Five claimed attempts remain the maximum. Do not automatically replay delivered events or backfill imagined past attempts. Exactly-once HTTP receipt is not promised.

State/evidence/hold eligibility must still gate success notifications; the audit table cannot authorize payment success or release a financial hold.

## 8. Privacy and response handling

Store event/delivery/endpoint references, a destination fingerprint, attempt/lease reference, phase, safe HTTP result/reason and UTC timestamp only. The DB guard computes `encode(sha256(convert_to(e.url,'UTF8')),'hex')`; no pgcrypto extension or new function dependency is added for this expression on the existing PostgreSQL 16 runtime.

Never copy signing keys, bearer tokens, authorization headers, raw URLs/query strings, request/response bodies, PAN/CVV, bank details, identity documents or internal compliance risk data. Payment-provider observations remain in the existing controlled evidence system; this notification table does not claim to replace them. A raw receiver body is not needed to record delivery outcome and must not be stored here.

## 9. Retention

No retrospective backfill or automatic deletion. Retain append-only history pending an approved operational/privacy retention duration and archival procedure. No arbitrary retention period is asserted as a regulatory requirement. Endpoint fingerprints remain potentially linkable metadata and must retain tenant authorization.

## 10. Compatibility

Additive only. Existing code ignores the new table. Future code must represent zero historical attempt rows honestly and must not infer or manufacture historical starts/results. Existing delivered rows are not replayed. Old pending deliveries can continue normal retries after an approved upgrade, with future phases recorded; that normal retry processing is distinct from migration-time modification/backfill.

## 11. Execution order and approval

First approve this exact SQL/checksum. Only then move it into the migration directory after existing 0034, test the approved upgrade in disposable PostgreSQL, and independently inspect preservation/security results. Applying it to the installed sandbox requires the authorized rollout gate and a verified backup. Coordinate a worker pause/drain for any future deployment. No installed service is deployed under the current instruction.

## 12. Backup and recovery

Before an authorized installed application: take a recoverable logical backup or equivalent snapshot; record migration checksums, delivery counts and protected financial/KYC/hold fingerprints; prove restore into a separate environment. Database recovery is not permission to delete financial records or disable holds. No backup restoration or migration application was performed while preparing this proposal.

## 13. Tests and current results

**Proposed migration integration tests: BLOCKED / NOT RUN.** Approval prohibits applying this DDL even inside a disposable transaction/database. Static review is not claimed as an applied migration test.

After approval, test: existing 0034 → 0035 upgrade without any existing-row fingerprint changes; FK/event/endpoint/destination mismatch; forced RLS and cross-tenant denial; runtime grants; UPDATE/DELETE/TRUNCATE rejection; unique/concurrent phase replay; START/result transaction crashes; expired and stale leases; retry exhaustion; no sixth claim; delivered-event non-replay; response-body/secret canaries; zero-history legacy compatibility; retention and rollback. Independently verify append-only protection before a future installed rollout.

Current approved-schema suites explicitly assert the proposed table is absent. These tests validate existing reliability, not the new table or its future runtime writes.

## 14. Rollback and existing records

No change is currently applied, so there is no database rollback now. After a separately approved future deployment, roll back application writers while preserving the additive table/history. Keep applied migration checksums; do not drop audit records, delete an applied migration or run a destructive down migration. Keep the independently accepted 0034 hold-resolution controls.

DDL creates only the new table, its indexes/policy/function/triggers and grants. It does not UPDATE, DELETE, recreate or repost any existing delivery, payment, transaction, refund, journal, KYC, approval, dispute, provider or hold record. No financial policy or live side effect is introduced.
