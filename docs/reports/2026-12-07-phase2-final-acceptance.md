# Zoiko Pay — all Phase 2 priorities: final acceptance and approval gate

7 December 2026 · Payments and Transactions only · sandbox · no deployment.

## 1. Decision and priority status

**Overall full-Phase-2 readiness: NO-GO.** Individual notification-attempt history is a required capability and is still blocked by the user's explicit migration prohibition. It has not been applied, implemented through substitute storage, tested as an upgrade, or falsely marked complete. Live is also NO-GO, independently of this approval gate.

| Priority | Status | Evidence / remaining qualification |
| --- | --- | --- |
| 1 — authoritative recovery and independent hold resolution | PASS, preserved and reverified | Matching evidence, independent actors, contradiction/hold preservation and immutable decisions remain in the full integration suite; no changes to these controls. |
| 2 — payment reliability and notifications | **BLOCKED for full closure** | Existing durable logical events, delivery counters/latest outcomes, retry fencing, signatures, callback crash recovery, actual Temporal restart, concurrent authentication and checkout continuity are implemented. **Individual START/RESULT/recovery history and its schema-dependent runtime tests remain unimplemented pending approval.** |
| 3 — refunds and inspection | PASS for supported read-only sandbox scope | Separate request approval/execution history, money/reservations, financial states, hold/settlement facts and accounting relationships. Authorization-only evidence is not supplied by the automatic-capture simulator; dispute status is explicitly not loaded here rather than inferred or falsely declared clear. No dispute workflow is changed. |
| 4 — strict filters/contracts | PASS | Unsupported names/values, dates/ranges, status, sort, cursor and pagination validation; explicit UTC bounds; existing direct/proxy authorization regression retained. |

Independent sandbox work is verified under the documented test-worker budget. This is not permission to deploy, apply a migration, accept simulator results as live evidence, or declare production readiness.

## 2. What this final review changed

Two remaining presentation defects/gaps were addressed without changing backend financial truth:

1. **Financial-state clarity (medium):** inspection previously displayed the separate monetary facts, but did not name every requested state. It now explicitly distinguishes payment, unavailable authorization-only information, capture, completed refunds, reserved/refund-approval amounts, unloaded dispute status, recovery hold and settlement. It never manufactures an authorization or dispute outcome.
2. **Accounting-row identity (medium):** actual browser review emitted duplicate React-key errors when debit and credit lines shared a journal ID. Row identity now includes the entry attributes and row position. A regression test renders and updates multiple entries under the same journal ID and checks that every line remains visible, with no duplicate-key error. No journal, entry, amount or posting behavior is modified.

The browser harness now reproduces the preserved earlier component against the **same fictional persisted payment** before showing the current component. These are explicitly reproduced before-version screenshots, not claimed historical originals. This is test-only comparison code, not a second product workflow.

The migration draft was revised to make event identity and destination fingerprint explicit, add parent/destination validation and lookup indexes, constrain safe response/reason metadata, and document exactly what remains untested. **The revision is still unapproved.**

## 3. Changes and source inventory

New changes in this final pass:

| File | Change |
| --- | --- |
| `frontend/src/pages/PaymentInspection.tsx` | Explicit financial-state breakdown and distinct accounting-row React keys. |
| `frontend/src/pages/PaymentInspection.test.tsx` | Three regressions for state separation, unknown/unfunded state, and accounting lines on update; existing summary assertions scoped to their intended region. |
| `scripts/pilot/payment-browser-test-server.mjs` | Test-only transpilation/rendering of the preserved before-component for an honest visual comparison. |
| `apps/api/test/sandbox.test.ts` | Selectable acceptance artifact directory; current/before inspection assertions and paired screenshots against identical fictional records. Product financial logic unchanged. |
| `docs/reports/proposals/0035_payment_notification_attempts.sql` | Exact revised SQL **proposal only**, outside the runner; no applied DDL. |
| `docs/reports/2026-12-04-priority2-migration-impact-proposal.md` | Complete 14-part approval package, checksum, privacy/retention/recovery plan and explicit NOT RUN migration-test status. |
| This report and `artifacts/2026-12-07-phase2-final/` | Final evidence, before/after captures, source/financial checks, logs, manifests and reviewable delta. |

The cumulative Phase 2 source inventory remains the 26 application/test/contract/harness files listed with descriptions in the [implementation report](2026-12-07-phase2-implementation-and-acceptance.md). The final manifest records their current hashes; that earlier report is historical evidence and its earlier 747-test count is not presented as the final count here.

No changes to the reducer, refund processing/approval policy, Disputes, Provider Connections, KYC evidence or merchant eligibility policy were made in this pass. No schema file under `db/pilot-migrations` changed.

### Cumulative Phase 2 source inventory

| File | Change |
| --- | --- |
| `modules/execution/src/application/service.ts` | Existing recovery-safe command processing, authentication leasing, atomic inbox, lifecycle events and notification eligibility. |
| `modules/execution/src/application/payment-queries.ts` | Read-only request/decision/hold projections and full filtered monetary totals. |
| `modules/execution/src/domain/payment-operations.ts` | Strict query/cursor validation and explicit UTC day bounds. |
| `modules/execution/src/domain/payment-operations.test.ts` | Invalid input, calendar, cursor, money and policy regression coverage. |
| `modules/control/src/application/service.ts` | Success-notification eligibility, bounded retry handling and safe latest-result projection; KYC eligibility body preserved. |
| `apps/api/src/app.ts` | Existing runtime gate wiring and nonce-bound public cancellation routing. |
| `apps/api/test/sandbox.test.ts` | API/permission/financial/concurrency regression, process recovery and browser acceptance; final comparison evidence. |
| `apps/worker/src/main.ts` | Existing recovery/notification runtime wiring and checkout-expiry sweep; no KYC loop changes. |
| `backend/src/routes/publicPayments.ts` | Public cancellation forwarding without console credentials. |
| `backend/test/publicPayments.test.ts` | Public transport and credential boundary regression. |
| `frontend/src/pages/CardCheckout.tsx` | Original-command continuity scoped by tenant/subject; authoritative refresh and no replacement charge inference. |
| `frontend/src/pages/CardCheckout.test.tsx` | Command replay, storage scope, refresh, authentication and original-payment continuity tests. |
| `frontend/src/pages/PublicPaymentCheckout.tsx` | Nonce continuity, authoritative status lookup, duplicate guard and undispatched cancellation. |
| `frontend/src/pages/PublicPaymentCheckout.test.tsx` | Public refresh/reopen, unavailable status, duplicate-click and cancellation tests. |
| `frontend/src/pages/EngineWorkspace.tsx` | Passes existing tenant/subject context to checkout only. |
| `frontend/src/pages/PaymentInspection.tsx` | Readable financial/request histories; final state breakdown and accounting row identity correction. |
| `frontend/src/pages/PaymentInspection.test.tsx` | Inspection privacy, independent statuses, unknown states and accounting-row retention tests. |
| `frontend/src/pages/PaymentOperations.tsx` | Clearly scoped full-filter totals alongside labeled page amounts. |
| `frontend/src/pages/paymentUrlState.ts` | Backend-aligned calendar/page/cursor URL validation. |
| `frontend/src/pages/paymentUrlState.test.ts` | URL initialization, invalid input and switch regressions. |
| `frontend/src/styles/payment-operations.css` | Contain nested inspection tables on mobile; existing page design retained. |
| `packages/contracts/openapi.yaml` | Document supported query parameters and validation errors. |
| `packages/contracts/src/api.generated.ts` | Regenerated API types. |
| `packages/contracts/src/document.generated.ts` | Regenerated validation document. |
| `scripts/pilot/payment-reliability-worker.mjs` | Guarded, disposable real-process Temporal/callback test harness. |
| `scripts/pilot/payment-browser-test-server.mjs` | Guarded actual-component/actual-API browser harness and preserved-before UI reproduction. |

## 4. Migration: exact approval needed

Review [the full approval package](2026-12-04-priority2-migration-impact-proposal.md) and [exact SQL](proposals/0035_payment_notification_attempts.sql).

- Proposal commit: **`bc2794a`**, `docs: specify gated payment notification attempt history`.
- SQL SHA-256: **`25b1e1641e47c3746eee2a716c73d5b09815333efee4f5469be769c904bb7d4c`**.
- Current approved database: 34 migrations through `0034_payment_recovery_resolution.sql`.
- Proposed attempt table and trigger function: **absent**.
- Migration integration/upgrade/append-only/RLS/rollback tests: **BLOCKED / NOT RUN**, because applying it to a disposable database is prohibited too.

The proposal records attempt timestamp, event, endpoint/destination hash, attempt ordinal, phase/outcome, receiver HTTP status, bounded failure reason and lease reference. Event and destination must match the tenant-bound existing delivery. Raw URLs/query strings, credentials, headers, response bodies, identity/card information and compliance signals are excluded. The HTTP result is a merchant notification receiver result; it is not invented payment-provider evidence.

It defines PK/FKs, uniqueness, FK/history indexes, forced RLS, invoker parent guard, append-only UPDATE/DELETE/TRUNCATE rejection, atomic claim/result phases, stale response fencing, retry exhaustion, retention dependency, compatibility, backup/restore, execution order and non-destructive rollback. It does not backfill, replay delivered events, change existing rows, alter journals/KYC or enable providers/live payments.

No table-dependent runtime writer or fake history UI is claimed as completed. Existing aggregate count/latest-result delivery information remains usable, but cannot reconstruct individual past attempts.

## 5. Final test and coverage evidence

| Final test invocation | Passed | Failed |
| --- | ---: | ---: |
| Core unit/contract suite | 202 | 0 |
| Full API/database/SIM integration | 169 | 0 |
| Frontend jsdom, all tests, `--maxWorkers=2` | 211 | 0 |
| Console backend/security/transport | 168 | 0 |
| **Automated total** | **750** | **0** |

Actual reliability/browser cases are included in the API total: **two Temporal restart scenarios**, **one callback-process kill/recovery scenario**, and **19 browser journeys**. Builds, pilot type checks, lint/module boundaries and frontend build/lint passed. The existing bundle-size advisory remains; no unrelated bundle refactor was made.

Exact final results are in [summary.json](artifacts/2026-12-07-phase2-final/summary.json), with raw logs in the same directory. Test categories are distinct; nested process and browser scenarios are not counted a second time in the automated total.

- Core unit/contract tests include reducer, money, connector and mocked workflow checks.
- API tests use disposable PostgreSQL migrated only through 0034, local SIM HTTP and authenticated fixture memberships. They retain Phase 1 technical-field authorization, alternative read paths, tenant/maker-checker controls, refund reservations and Priority 1 recovery tests.
- Actual Temporal tests use real SDK processes and a separate Temporal server/queue. Two scenarios kill a worker after activity-side commit and before acknowledgement, then start two replacement workers. Both recover the same workflow run with retry attempt 2, one simulator effect and one capture journal. The held scenario retains its financial hold.
- Actual callback crash recovery blocks acknowledgement with an existing-table lock, kills the process, verifies rollback, and recovers once in a new process. No fault-injection schema is created.
- Browser acceptance uses actual UI components and persisted engine data through an explicitly declared fixture-login bridge. Engine JWT/tenant checks remain active. It is not a production OIDC/deployment certification.
- Genuine external acquiring-provider sandbox tests: **0**. Production tests: **0**.

The full UI suite also has a previously observed resource-sensitive **Super Admin navigation test outside this module**: the unrestricted concurrent attempt failed and is preserved in `frontend-concurrent-attempt.log`. The final bounded-worker invocation runs all assertions with `--maxWorkers=2`, without skipping tests or changing timeouts/navigation behavior. A passing bounded run is not described as a product fix for that unrelated timing sensitivity. CI/test resource configuration remains a handoff qualification.

## 6. API/security and financial integrity

No new endpoint or backend permission is introduced by the final UI clarification. Existing server-side technical-data authorization remains in force; forcing a browser disclosure does not grant access. Business-state labels use only existing authorized response fields. Callback signature and freshness, SIM event/reference/money validation, deduplication, out-of-order/conflict handling and failure recovery remain covered. Invalid non-string minor-unit amounts cannot become successful callback evidence.

Read-only installed checks verify:

- All 25 protected-table fingerprints, including financial and KYC history.
- All 18 historical operations link to their original posted journals.
- All 24 legacy-held applications remain payment-ineligible through actual tenant-specific eligibility checks.
- Ledger/journal integrity, operation totals, duplicate posting/capture protection, tenant relationships and export controls: 13 audit checks.
- Existing 74 journals are preserved; captured/refunded totals remain 260900/60000 USD minor units. Unmatched settlement remains unmatched.

**Audit-history preservation qualification:** 24 protected tables have identical fingerprints. `control.kyc_history` grew from 5,564 to 5,601 rows at the fingerprint snapshot; a later provenance snapshot observed 41 additions. Every addition inspected was `application.viewed`, recorded for the installed console identity. The original 5,564-row digest is **identical**. No KYC document, decision or hold changed. This task did not open the installed KYC UI or write those events; the exact browser caller is not inferred from actor metadata alone. These normal audit records were not removed to make a byte-identical claim. See [history preservation](artifacts/2026-12-07-phase2-final/kyc-history-preservation.json) and [table comparison](artifacts/2026-12-07-phase2-final/database-preservation.json).

Exact current results, not inferred success, are recorded in the final JSON artifacts. No installed payment, refund, approval, evidence, hold, journal or financial status was rewritten to make the report pass.

## 7. Before-and-after screen evidence

Paired screenshots use the same fictional approved partial-refund record:

- [Desktop before, reproduced](artifacts/2026-12-07-phase2-final/inspection-before-desktop.png) / [desktop after](artifacts/2026-12-07-phase2-final/refund-history-desktop.png).
- [Mobile before, reproduced](artifacts/2026-12-07-phase2-final/inspection-before-mobile.png) / [mobile after](artifacts/2026-12-07-phase2-final/refund-history-mobile.png).

The old component is loaded only by the disposable test harness from the starting snapshot. Current and before versions receive real persisted fictional API data; no payment result is mocked to make a screenshot look complete. Browser evidence also covers success, decline, authentication, timeout recovery, unknown outcome, cancellation, refresh, actual browser process close/reopen, filters/pagination and inspection. Mobile document-width assertions remain active.

## 8. Commits, deployment and rollback

**No service deployment, remote push or live activation occurred.** Installed behavior is not claimed to have been upgraded by these source changes. All new execution was isolated; installed financial checks were read-only.

The exact migration proposal was committed independently as `bc2794a`. Existing application sources were already largely untracked before this task. A clean source-only commit cannot represent just these deltas against HEAD without also taking ownership of the pre-existing TypeScript baseline. Those unrelated existing sources were not silently staged or bundled. The final report provides scoped source snapshots/deltas and hashes; completing the application commit history requires establishing that repository baseline deliberately. Documentation commit is not represented as an application deployment or as committing all existing code.

There is no database rollback now: nothing new was applied. Preserve 0034, original holds, immutable reviews and posted journals. Revert only the final read-only UI/test-harness delta using the supplied starting snapshots/review patch if necessary. Do not use a wholesale reset on the existing dirty/untracked tree. Retain the accounting-row identity fix when assessing any UI revert. The earlier Phase 2 report contains the broader source rollback guidance.

If a future 0035 rollout is separately approved, first verify backup/isolated restore and disposable upgrade/security tests; roll back writers while preserving audit history, not by dropping records or removing applied migrations.

## 9. Remaining blockers and acceptance boundary

1. **Required capability:** exact 0035 migration approval, then its disposable upgrade/security/concurrency/recovery tests, table-dependent writer/history UI implementation and final acceptance. No bypass is authorized.
2. **Repository handoff:** pre-existing untracked application baseline prevents claiming all application changes were committed in clean, isolated units. Only the two proposal documents were committed here.
3. **Qualification:** default-parallel navigation timing sensitivity remains disclosed; bounded-worker results do not prove production readiness.
4. **External/live dependencies:** genuine provider sandbox access, authorized external end-to-end validation and independent production readiness/activation remain absent. No paid service or production credentials were introduced.

**Final assessment: NO-GO for full Phase 2 closure and live activation.** The independent supported sandbox work is implemented/verified with the documented test conditions. Stop here for approval of the exact migration; do not infer authorization from a request to complete the phase while that gate remains explicitly withheld.
