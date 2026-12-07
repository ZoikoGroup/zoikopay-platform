# Zoiko Pay — Phase 2 Priority 1 completion

December 4, 2026. **Priority 1 only is implemented and verified. Stop for review before Priorities 2–4.** Sandbox only; live payments remain disabled.

## Result and before/after reproduction

The defect was reproduced against the unchanged implementation in a disposable database before source changes: an UNKNOWN operation was escalated, then received matching successful SIM inquiry evidence. The payment and operation became SUCCEEDED, but the escalation flag continued to block finance.

The correction does not clear that historical flag or delete its Finance hold row. A separate proposal and independent approval, bound to valid successful evidence, now resolve the operational hold. Every hold read revalidates the evidence and current state. A later contradiction invalidates effective release while retaining the original approval history.

| Point in the same isolated reproduction | Execution hold | Finance hold | Historical escalation/hold records |
| --- | --- | --- | --- |
| Before correction: late successful result | Active | Existing guard has no resolution concept | Retained |
| After correction: successful result alone | Active | Active | Retained |
| Independent proposal | Active | Active | Retained |
| Different approver, valid current proof | Resolved for this operation | Resolved for this operation | Retained; original hold count remains 1 |
| Another unresolved operation or subsequent conflict | Active where applicable | Active | Original decision remains immutable; effective status changes |

[Before reproduction](artifacts/2026-12-04-phase2-priority1/before-reproduction.json), [after reproduction](artifacts/2026-12-04-phase2-priority1/after-reproduction.json). These standalone reproductions use an explicitly synthetic local SIM fixture and an isolated eligibility stub; they are not external-provider verification. The API regression suite separately exercises the registered local SIM HTTP service, actual authenticated fixture memberships, signed callbacks and Finance export controls.

## Source of truth and permitted transitions

- **Payment truth:** persisted `execution.payment_intents`, `operations`, `provider_attempts` and immutable `provider_evidence`; the existing reducer still controls financial outcomes. It was not rewritten.
- **Historical hold truth:** `operations.recovery_escalated`, `operations.conflicted`, payment `under_review`, and immutable `finance.execution_holds` remain preserved.
- **Resolution truth:** new append-only `execution.recovery_resolutions`. An approval references its proposal and proof and is effective only while its required successful evidence and current payment facts remain valid.
- **Financial enforcement:** the Execution guard, Finance application export precheck and Finance database export trigger use the same current, tenant-bound resolution criteria. Successful payment status alone is insufficient.

| Transition / observation | Permitted behavior |
| --- | --- |
| Escalated PENDING/UNKNOWN → verified successful inquiry/callback | Existing reducer establishes success; financial hold remains until independent review. |
| Successful response only, with no inquiry/verified callback proof | Remains held; proposal is rejected. Authorized inquiry-only recovery can obtain the additional proof without re-executing the charge. |
| Valid proof → independent proposal | Remains held. Proposal captures an immutable basis digest and proof reference. |
| Proposal → approval by a different authorized human | Resolves only this operation's escalation when all conditions still match. Neither proposal nor approval may be performed by the original payment maker. |
| Declined, UNKNOWN, unsigned/unverified, mismatched reference/amount/currency, or under review/conflicted | Remains held; approval rejected. |
| Payment totals change between proposal and approval | Reject stale proposal and require renewed independent review. |
| Duplicate approvals/replayed command | Existing idempotency receipt and unique approval constraint return one decision. Effective hold status is recomputed, not cached as permanently released. |
| Stale UNKNOWN/authentication observation after final success | Existing final-state reducer prevents downgrade; no replacement charge or duplicate posting. |
| Later contradictory terminal evidence or amount mismatch | Existing conflict/review flags block finance immediately. A historical approval does not override them. |
| Stale/concurrent escalation worker | Intent lock and current operation reread prevent escalating a newer final result; repeated escalation does not duplicate the escalation audit marker. |

Validation binds tenant, operation, original payment, configured SIM reference (`sim_<operation>`), amount, currency, successful proof source/signature flag, capture/refund totals and conflict/review state. The database rule is explicitly sandbox/SIM-only. Caller-supplied actor, tenant, provider or release flags cannot authorize a decision.

## Authorization and API use

New existing-engine route:

- `GET /v1/operations/{operation_id}/recovery_resolution`: review history and current `resolved` status.
- `POST` same path, `Idempotency-Key` required:
  - proposal: `{"action":"propose","reason":"Review the matching evidence"}`
  - approval: `{"action":"approve","proposal_id":"rrv_…","reason":"Independent review reason"}`

The new console permission `payments.recovery.review` is granted only to POR/PFIN personas. The engine additionally requires stored `payops_approver` or `finance_approver` membership and an OIDC human identity. Financial analyst/read permissions or technical read permissions do not authorize recovery approval. No existing financial write, KYC, dispute or provider entitlement was expanded.

Use two distinct authorized reviewers who did not originate the payment. Proposer cannot approve. The service derives evidence and identity from persisted state rather than request claims. Empty, null, array, malformed and extra-field bodies are rejected. The response distinguishes immutable approval action from current effective `resolved` and `tenant_financial_hold`. `resolved=true` for one operation may coexist with `tenant_financial_hold=true` because another hold remains.

Existing `/v1/operations/{id}/recover` remains inquiry-only. For an escalated successful operation it can now collect a current terminal inquiry proof; it does not redispatch money. No recovery UI was rebuilt in this stage. Transaction inspection/attention labels remain for Priority 3; a historical escalation flag is not itself the new effective-resolution status.

## Exact source/test/schema files changed

| File | Change |
| --- | --- |
| [modules/execution/src/application/service.ts](../../modules/execution/src/application/service.ts) | Current hold query, recovery review entry, serialized escalation, operation flag visibility and inquiry-only final proof refresh. |
| [modules/execution/src/application/recovery-resolution.ts](../../modules/execution/src/application/recovery-resolution.ts) | New persisted review implementation: reviewer gate, locked current basis/proof selection, independent actors, immutable receipts and current status. |
| [modules/finance/src/application/export-policy.ts](../../modules/finance/src/application/export-policy.ts) | Replace the unconditional historical-hold-row check with the current validated hold predicate. Reconciliation, journal eligibility and approval policies unchanged. |
| [db/pilot-migrations/0034_payment_recovery_resolution.sql](../../db/pilot-migrations/0034_payment_recovery_resolution.sql) | Add immutable review records, tenant-bound evidence/hold functions and current database export guard. |
| [apps/api/src/app.ts](../../apps/api/src/app.ts) | New bounded GET/POST route; empty POST is not interpreted as GET. |
| [backend/src/routes/engine.ts](../../backend/src/routes/engine.ts) | Exact proxy allowlist and new review permission. |
| [backend/src/authorization/permissions.ts](../../backend/src/authorization/permissions.ts) | Separate recovery-review permission for POR/PFIN only. |
| [frontend/src/types/api.ts](../../frontend/src/types/api.ts) | Matching permission type; no UI workflow change. |
| [packages/contracts/openapi.yaml](../../packages/contracts/openapi.yaml) | New review/history API contract only. |
| [packages/contracts/src/api.generated.ts](../../packages/contracts/src/api.generated.ts), [document.generated.ts](../../packages/contracts/src/document.generated.ts) | Regenerated API contract artifacts. |
| [apps/api/test/sandbox.test.ts](../../apps/api/test/sandbox.test.ts) | Eight Priority 1 API/database transition/security regression groups. |
| [backend/test/engine.test.ts](../../backend/test/engine.test.ts) | Recovery permission regression independent of business/technical reads. |

13 source/test/schema files in total. Additional deliverables are this report, the [pre-application migration review](2026-12-04-phase2-priority1-migration-review.md), and this report's evidence directory. [Exact file list](artifacts/2026-12-04-phase2-priority1/changed-files.json) · [Priority-1-only patch](artifacts/2026-12-04-phase2-priority1/priority1.patch).

## Migration review and application

Migration 0034 was reviewed before applying it to disposable databases, passed full migration/upgrade and Priority 1 tests, then was applied using the existing local-only guarded migration service. It was not applied to production.

SHA-256: `79562ba4ee194e7e34cf58fe85bae8b834b420487251b7dc88b9057406ebca7c`.

It adds one append-only table with tenant RLS, operation/proof/proposal references, approval uniqueness, immutable UPDATE/DELETE/TRUNCATE protection and least-privilege grants. A database insert guard separately validates proof and independent proposal/approval actors. Narrow SECURITY DEFINER read functions have fixed `pg_catalog` search paths, explicit tenant binding and revoked PUBLIC execution; Finance receives no broad Execution table grants.

It updates the **operational hold predicate**, not journal accounting or reconciliation policy. Existing Finance hold records and escalation flags are not rewritten. Existing ACK behavior is preserved. There is no historical approval backfill, journal DML, KYC change, provider activation or record deletion.

The local API and shared worker were updated to the verified Priority 1 execution logic. Only the final API-only empty-body validation required a subsequent API image update. [Runtime execution hashes](artifacts/2026-12-04-phase2-priority1/api-execution-hashes.txt) match [worker execution hashes](artifacts/2026-12-04-phase2-priority1/worker-execution-hashes.txt). The KYC loop, Control/KYC code, provider settings and Temporal services were unchanged. A normal worker deployment restart is **not** counted as a Temporal crash/restart acceptance test.

## Tests and exact results

| Category | Fresh result | Meaning |
| --- | --- | --- |
| Core unit/property tests | **202 passed**, 28 files | Includes existing mocked workflow tests; no real provider certification. |
| API/database suite | **158 passed**, 6 files | Disposable PostgreSQL, local fictional SIM service and existing fixture providers; includes all eight new recovery groups and migration upgrade preservation. |
| Frontend suite | **198 passed**, 25 files | Existing UI regressions; engine transport fixtures are mocked. |
| Console suite | **167 passed**, 19 files | Includes new recovery permission gate; proxy test transport is mocked. |
| Total automated regressions | **725 passed** | 202 + 158 + 198 + 167; eight recovery groups are already included, not counted twice. |
| Focused Priority 1 run | **8 passed**, 54 unrelated tests skipped | Focused transition/security evidence; later full suite includes final empty-body assertions. |
| Installed seven-role recovery GET matrix | **7 checks passed** | Ops and finance approver allowed; finance-only, merchant owner/finance/developer/viewer denied. Forged permission header does not grant access. |
| Installed read-only browser/API journeys | **8 groups passed**, zero JavaScript errors | Existing desktop/mobile URL/inspection/technical authorization and historical accounting protections retained. Zero installed financial commands. |
| Typechecks/builds/lint/boundaries | PASS | Backend, frontend and core/API checks; frontend retains its non-blocking bundle-size advisory. |
| Real Temporal fault/restart tests | **0** | Not claimed. Priority 2 remains unimplemented. |
| Genuine external-provider sandbox tests | **0** | No acquiring account/provider connected; no live readiness claimed. |

The new database cases cover late success and Finance export before/after approval, UNKNOWN/decline/response-only restrictions, explicit inquiry proof, invalid signatures, amount/currency/reference mismatches, stale proposal basis, original maker and self-approval denial, valid-membership cross-tenant denial, concurrent/idempotent approval, delayed/duplicate callbacks, later contradiction, other-operation holds, database bypass prevention and immutable decision history. Finance export test creates a **sandbox draft** after synthetic reconciliation; it does not send real accounting or money.

An early negative assertion was adjusted to inspect the PostgreSQL trigger error inside the driver's wrapped cause. Final suites pass. No unsafe database behavior was accepted to make the test green.

Logs: [Core](artifacts/2026-12-04-phase2-priority1/unit.log), [API/database](artifacts/2026-12-04-phase2-priority1/api-tests.log), [Frontend](artifacts/2026-12-04-phase2-priority1/frontend-tests.log), [Console](artifacts/2026-12-04-phase2-priority1/backend-tests.log), [Focused](artifacts/2026-12-04-phase2-priority1/focused-final.log), [Build](artifacts/2026-12-04-phase2-priority1/build.log), [Typecheck](artifacts/2026-12-04-phase2-priority1/typecheck.log), [Lint/boundaries](artifacts/2026-12-04-phase2-priority1/lint.log), [Installed role matrix](artifacts/2026-12-04-phase2-priority1/review-access.json), [Browser evidence](artifacts/2026-12-04-phase2-priority1/browser-after.json).

## Financial integrity and preserved boundaries

- Read-only financial audit: **13 checks passed, zero violations**. Existing 74 journals, captured 260900 USD minor units and refunded 60000 minor units are unchanged. No duplicate effects or unbalanced postings.
- **18/18 historical operations** still link to their original balanced journals; no recreation or reposting.
- **24/24 legacy-held applications remain DENY**, with `legacy_authorized_reverification_required`. No legacy hold was released.
- **All 25 protected table fingerprints match the pre-migration gate after installation.** Comparing with the beginning of the task, 24 tables match; `control.kyc_history` gained one `application.viewed` audit event **before** migration. That event was retained. Application, document, verification, approval and hold records were unchanged; the recovery work did not issue a KYC view/review command.
- Installed new recovery-decision count is **0**; original Finance hold count is **2**. No installed historical operation was bulk-resolved or used as a write fixture.
- Execution observation/reducer, confirmation, authentication, refund, provider callback/inbox, dispatch and dispute method bodies remain unchanged. KYC/Control, Finance posting service and worker/workflow files are unchanged. Only the narrowly listed hold/review/escalation/inquiry paths changed.
- All Phase 1 closure reports and evidence hashes still match. No commit or push was performed.

[Financial audit](artifacts/2026-12-04-phase2-priority1/financial-audit.log), [18 journal checks](artifacts/2026-12-04-phase2-priority1/historical-after.json), [24 legacy decisions](artifacts/2026-12-04-phase2-priority1/legacy-after.json), [Task-start fingerprints](artifacts/2026-12-04-phase2-priority1/database-before.json), [Pre-migration fingerprints](artifacts/2026-12-04-phase2-priority1/database-pre-migration.json), [Final fingerprints](artifacts/2026-12-04-phase2-priority1/database-after.json), [Installed records](artifacts/2026-12-04-phase2-priority1/runtime-records.json), [Source preservation](artifacts/2026-12-04-phase2-priority1/source-preservation.json), [Summary](artifacts/2026-12-04-phase2-priority1/summary.json).

## Rollback

1. Preserve migration 0034, all immutable decisions, audit history and evidence. Do not delete the applied migration file or change its checksum. No destructive down migration, journal reversal, hold deletion or flag reset is authorized.
2. Stop new recovery-review requests. For an approved sandbox application rollback, reverse only the Priority 1 code patch **excluding** `db/pilot-migrations/0034_payment_recovery_resolution.sql`. Check first with `git apply --check -R --exclude=db/pilot-migrations/0034_payment_recovery_resolution.sql docs/reports/artifacts/2026-12-04-phase2-priority1/priority1.patch`. Preserve unrelated existing workspace changes; do not reset the repository.
3. Rebuild affected API/worker/console packages and deploy the compatible older application version. Retain new additive tables/functions. Older application hold checks fail closed on the preserved escalation/hold facts rather than inventing a release.
4. If reverting the database guard policy itself is necessary, use a separately reviewed **forward** migration that restores conservative hold checks while retaining all review/history data. Do not edit or remove an applied migration or alter posted accounting.
5. Verify ledger integrity, both hold sources, all legacy denials and API permissions before resuming sandbox commands. Existing Phase 1 security projections must remain enabled.

## Remaining work / stop gate

Priorities 2–4 (terminal merchant events, callback/authentication/Temporal restart reliability, checkout continuity, richer transaction/refund history/summaries and query validation) remain unimplemented. Existing generic governance cases were not closed or rewritten by a financial-hold resolution. Failed/contradictory/unverified escalations remain held by design; this stage creates no exception route for them.

**Priority 1 complete. Simulator-tested only; not live-ready. Wait for separate approval before proceeding.**
