# NR2-20261207 — exact application integration design

**DESIGN ONLY. Production application NOT wired. No code patch is applied. Phase 2 OPEN / NO-GO.** Depends on explicit approval and validation of `0035_payment_notification_attempts_r2.sql`. R1 must not be applied first. This design is confined to payment/refund merchant-notification delivery and history; no acquiring, KYC, dispute, journal or hold-state behavior changes.

## Existing execution path and proposed replacement points

| File / symbol | Existing | Concrete proposed correction |
| --- | --- | --- |
| `modules/control/src/application/service.ts::queueEvent` | Enabled endpoints; INSERT parent ON CONFLICT DO NOTHING | Keep same event types and parent unique key. After a conflict, read `(tenant,endpoint,event)` parent and compare canonical `jsonb` payload equality. Identical returns existing delivery; different throws `notification_event_conflict` and records a denied governance event through the existing audit producer. Never alter original payload |
| `ControlService.deliverWebhooks` | Claims/updates parent directly; latest result only | Select candidate IDs; check authoritative notification gate; invoke `notification_claim`; commit; send only if `dispatch=true`; invoke `notification_complete`. Remove direct parent UPDATEs because R2 revokes that grant |
| New `ControlService.recoverNotificationAttempts` | Expired parent gets another claim; no per-attempt history | Select expired starts with no RESULT/RECOVERY; bounded 10 rows per tenant; call `notification_recover` one transaction per start. Duplicate recovery returns same event. Unknown never becomes delivered |
| `apps/worker/src/main.ts` | Calls Control's delivery loop | Await `recoverNotificationAttempts(tenant)` before delivery. Existing role/tenant enumeration unchanged. Catch transient DB errors, record safe operational codes, retry later. Do not bypass missing schema/function failures |
| New `ControlService.notificationHistory` | No individual-history read | Tenant-bound cursor query described below; validates parent visibility and role. Existing aggregate list stays available |
| `apps/api/src/app.ts` | GET `/v1/webhook_deliveries` | Add business and technical attempt-history GET routes; no public POST/PUT history routes or caller-selected lease/result APIs |
| `backend/src/routes/engine.ts` | Exact BFF path/permission allowlist | Add exact GET-only history paths; require existing area.developers for merchant route and payments.technical.read additionally for technical route. Operator routes require their existing operator access plus engine role checks; no browser-supplied tenant/credential forwarding |
| `packages/contracts/openapi.yaml` and generated TS | Aggregate delivery schema | Add typed cursor responses, explicit history availability and safe enums; regenerate via existing generator only after approval |
| Existing Developers/Webhooks view through `frontend/src/pages/EngineWorkspace.tsx` | Latest delivery counters | Expand selected delivery with attempt ordinal, started/finished UTC, acknowledgement/retry/unknown status, safe reason and next retry time. Current UI must not be claimed wired until actually implemented |
| `packages/contracts/src/transaction-access.ts` | Generic business/technical projections | New history uses explicit DTO allowlists, not arbitrary object spreading. Do not expose `lease_id`, `command_id`, hash or internal event metadata through alternate business APIs |

No changes to `apps/api/src/migrate.ts` required for checksum validation. A future rollback release must carry the exact approved 0035 migration in its catalogue. Existing suites that assert absence of the proposed table need explicit approved-schema fixtures, not weakened assertions against the installed database.

## Proposed typed internal calls

```ts
// Internal worker calls only; all execute inside TenantDatabase.tenant(serverTenant,...).
type ClaimReply = {state:'CLAIMED'|'REPLAY'|'NOT_CLAIMABLE'|'DISABLED';dispatch:boolean;
  attempt?:{id:string;ordinal:number;lease_id:string;lease_expires_at:string;delivery_id:string}};
// Existing worker creates UUID command once per logical claim command, retaining it
// across DB response uncertainty. DB creates attempt ID, lease and both timestamps.
const claim = await tenantTx(async tx => queryOne<ClaimReply>(tx,
  'SELECT control.notification_claim($1,$2) AS value', [deliveryId, commandId]));
if (!claim.dispatch) return; // A replay never permits another HTTP send.
// Fetch endpoint/payload through existing protected server-side selection only.
// Check current authoritative success-notification eligibility immediately before HTTP.
// If gate cannot be confirmed, do not send; leave START to expire/recover UNKNOWN.
const status = await existingSignedAllowlistedHttpSendOrZero();
await tenantTx(tx => queryOne(tx,
  'SELECT control.notification_complete($1,$2,$3) AS value',
  [claim.attempt!.id, claim.attempt!.lease_id, status]));
```

The names `queryOne`, `tenantTx` and HTTP helper above describe adapters to existing transaction/query utilities, not installed functions. Actual production changes and tests are outstanding. SQL functions return JSON; production adapters must validate it, not cast untrusted JSON without runtime validation.

### Claim, send, commit ordering

1. Existing outbox emits a logical payment/refund event only after the existing authoritative payment/approval rules. Delivery history does not create payment evidence.
2. `queueEvent` creates one delivery per tenant/endpoint/event. Conflict payloads are investigated, never overwritten.
3. Candidate selection may use existing SKIP LOCKED but correctness comes from `notification_claim` locking the parent. Gate failure calls `notification_defer`; this consumes no attempt. No false attempt is manufactured for a deferred event.
4. A CLAIMED response means START and parent lease committed atomically. Never send HTTP inside the DB transaction. A REPLAY response identifies the same attempt but explicitly forbids redispatch. Lost claim responses recover after expiry instead of guessing whether the request was sent.
5. Before sending, recheck the existing authoritative success/hold gate and endpoint enabled/allowlisted origin. Do not add a boolean parameter that purports to prove successful payment. A gateway cannot retract an event already received; consumers must check current authoritative state before fulfilment.
6. Retain current signing scheme, three-second timeout, redirect rejection, origin allowlist, encrypted signing secret and stable logical event ID. Never store raw receiver body/headers/secret in history. This is merchant HTTP delivery, **not an acquiring-provider response**.
7. Call complete with original attempt/lease and observed receiver status, or 0 for unconfirmed transport. SQL validates status, current lease and time, derives outcome, appends event and updates aggregate atomically. Identical replay returns existing event; different result raises a conflict. Log safe failure codes to existing governance/operational audit, not payloads.
8. An expired/wrong-current-parent response becomes a LATE observation; cannot deliver/fail parent or overwrite its newer outcome. A contradictory replay cannot replace a prior result. Stop blind retries on a conflicting duplicate and alert an authorized operator.
9. On crash or DB failure, do not invent the result. A committed START with no closing event stays in flight until its server-created expiry. Recovery appends UNKNOWN (or terminal delivery retry-budget failure at attempt 5) and schedules bounded retry. This never changes payment/refund state.
10. Retry uses the same event/payload and a new claim command after backoff; receivers deduplicate event IDs. Five claims maximum. Exactly-once HTTP receipt is not promised.

The claim SQL triggers check enabled endpoint and parent identity. No SQL can prove an HTTP status actually came from the network; trusted server observation, signatures and tests establish that boundary. Compromised DB/runtime administrators remain outside the stated end-user threat model.

## Exact lifecycle operations

| Operation | SQL function | Appended rows | Parent change |
| --- | --- | --- | --- |
| Start | `notification_claim(delivery_id, command_uuid)` | One START in attempts | Increment attempts; new DB UUID lease, 30s expiry |
| Acknowledged | `notification_complete(attempt_id, lease_uuid, 2xx)` before expiry | RESULT / DELIVERED | DELIVERED, lease cleared |
| Non-2xx or unconfirmed transport | complete with valid status or 0 | RESULT / RETRY_SCHEDULED, or FAILED at 5 | PENDING + `2^ordinal` backoff, or FAILED |
| Recover expired | `notification_recover(attempt_id, lease_uuid)` | RECOVERY / UNKNOWN, or FAILED at 5 | PENDING + backoff, or FAILED; lease cleared |
| Late observation | complete after expiry/recovery/newer outcome | LATE / UNKNOWN, original observed status | No parent change |
| Identical replay | Same claim command or result observation | None | None |
| Contradictory replay | Same attempt with different HTTP result | Rejected | None; application audits conflict |
| Held before start | `notification_defer(delivery_id)` after gate denial | None: no attempt occurred | Next eligibility check in 30 seconds |

No UPDATE/DELETE on history exists. The only permitted changing records are existing delivery aggregates, through constrained lifecycle functions. Actual application integration remains to be implemented after package approval.

## Query, pagination and UI contract

Proposed routes (not implemented):

- GET `/v1/webhook_deliveries/:deliveryId/attempts?limit=20&cursor=<opaque>`: existing authorized merchant/admin/finance readers; tenant-constrained business DTO.
- GET `/v1/webhook_deliveries/:deliveryId/attempts/technical?limit=20&cursor=<opaque>`: engine `canReadTransactionTechnical` plus BFF `payments.technical.read`. Existing finance or approver role alone does not grant technical access.
- Authorized payment-operations inspection can use the business history method with existing payops analyst/approver engine roles and matching console access. No implicit all-tenant privilege is added. Every cross-tenant ID returns not found.

First SELECT parent under `TenantDatabase.tenant`; absent/invisible -> 404. Validate limit 1–100 and cursor version/delivery binding; reject unknown parameters. Page attempts by ordinal (unique within a delivery), not join-event row count, so a page never splits an attempt. Use `ordinal > cursor.ordinal ORDER BY ordinal LIMIT limit+1`; fetch events for those attempt IDs ordered by DB timestamp/ID, then assemble explicit DTO. Attempts index `(tenant_id,delivery_id,ordinal)` serves page lookup; event unique `(tenant_id,attempt_id,phase)` serves event lookup. Echo no raw database error.

Business DTO fields: delivery ID, logical event ID, endpoint opaque ID, attempt ID/ordinal, start/expiry UTC, phase/outcome, safe reason, receiver HTTP status, phase time, parent current delivery status, retry time. Technical DTO may additionally include command/lease IDs and destination fingerprint under the separate permission, **never URL, payload, headers or signing secret**. Consider omitting active lease IDs even technically if not operationally necessary.

UI labels: Delivered means receiver acknowledged the notification. Payment status comes from existing payment APIs and is displayed separately. Show “No individual history recorded before upgrade” for old counters without rows. Show “In flight”, “Receiver returned 503; retry scheduled”, “Outcome unknown after interruption”, “Late response; current result unchanged”, and “Retry budget exhausted; investigate”. Never label 0, absent acknowledgement, or UNKNOWN as successful. Paginate history; keep JSON optional and permission-controlled.

## Migration cutover and legacy deliveries

R2 deliberately removes direct lifecycle UPDATE privileges from `zp_control`; INSERT privileges narrow to columns already used by queueEvent. New restricted NOLOGIN writer role is not granted to the runtime. This is a **proposed notification-only permission tightening**, not an applied permission change. Old writers will fail closed after migration. Compatible writer deployment, worker pause/drain and schema readiness preflight must be one reviewed rollout plan.

Before rollout, read-only identify active legacy leases and old exhausted PENDING deliveries. Drain existing worker claims before applying the approved schema. Never synthesize old START/RESULT records. A legacy lease without a historical start cannot be repaired by pretending a start existed. Keep those deliveries paused for separately reviewed recovery; no silent bulk update. A legacy PENDING record with clear lease and attempts below five may receive a future START at the next ordinal. A gap in history is shown explicitly. Delivered/failed historical deliveries are not replayed.

The migrator compares every installed checksum to the supplied catalogue. Rollback retains the additive schema, constrained grants, history and exact approved 0035 file; pause notification workers rather than running an old non-auditing writer. Do not drop audit tables, regrant broad UPDATE, or delete migration ledger entries.

## Required production integration acceptance before closure

- Actual Control/worker writes START and RESULT using proposed functions, no shadow test-only writer.
- Actual process crash after claim, after HTTP, and before/after DB commit; worker restart recovers persisted history.
- HTTP signature fixture verification, retry timing, duplicate receiver-event handling and success-hold gate preservation.
- API direct/BFF/business/technical routes, cursor validation, tenant isolation, role checks, secret/body canaries; desktop/mobile UI.
- Existing payment/refund regressions, ledger invariant checks, 18 historical links and 24 held applications independently verified read-only.
- Full baseline attribution before any commit; explicit migration and deployment approvals remain separate.

None of these runtime acceptance items is claimed complete by preparing SQL or test scripts.
