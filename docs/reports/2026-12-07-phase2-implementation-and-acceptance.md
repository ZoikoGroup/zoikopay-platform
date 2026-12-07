# Phase 2 — Payments and Transactions implementation and acceptance

Date: 7 December 2026 (India). Scope: the latest user-supplied Phase 2 master prompt, including Priorities 2–4. The notification-attempt migration remains **NOT APPROVED**. This report distinguishes implementation, simulator verification, actual process recovery, and external dependencies.

## Executive decision

Implementation and verification of the schema-independent scope passed: **747 automated tests**, **two actual Temporal restart scenarios**, **one actual callback-process crash/recovery scenario**, and **17 browser journeys**. The process/browser cases are included in the API count, not additional automated tests. **Do not treat this as unconditional Phase 2 closure or live readiness.** Append-only, individual notification-attempt history remains blocked by the unapproved 0035 proposal. The existing delivery table provides aggregate attempt count, latest HTTP result, delivery status and lease-fenced recovery; it cannot reconstruct every historical attempt.

No additional migration was applied, including to disposable test databases. No hidden notification history table or file store was created. Live remains **NO_GO**. Installed services were not redeployed: new behavior was exercised against disposable PostgreSQL, the local SIM, actual Temporal workers and actual Chrome. The installed financial/KYC dataset was inspected read-only.

## Architecture and authoritative lifecycle

```mermaid
flowchart LR
  B[Checkout / operations UI] --> A[Authenticated API / nonce-bound public checkout]
  A --> V[Permissions, tenant, KYC/capability and command validation]
  V --> P[Persisted intent and one provider operation]
  T[Temporal workflow and activities] --> P
  P --> S[Local SIM HTTP provider]
  S --> O[Validated observations / inquiry]
  C[Signed callback] --> I[Persisted callback inbox]
  I --> O
  O --> R[Existing evidence reducer]
  R --> X[Atomic state, timeline and outbox]
  X --> F[Finance inbox and immutable journals]
  X --> N[Merchant delivery queue]
  H[Matching evidence plus independent recovery approval] --> G[Effective hold predicate]
  G --> N
  P --> Q[Read-only inspection and filtered aggregates]
  F --> Q
```

The existing reducer, financial posting rules, refund reservations and independent approval policies remain in place. Creation is not capture. `REQUIRES_CONFIRMATION` can be canceled before dispatch; it otherwise moves through `PROCESSING`, a final result, or `REQUIRES_CUSTOMER_ACTION`. Unknown observations are retained without inferring success or replacing an existing final result. A lost authentication response can retain the earlier challenge state; retry first inquires about the original provider attempt. Dispatch-time cancellation is rejected rather than pretending an uncertain payment has been canceled.

Successful capture and later refunds remain separate facts. Approval of a refund request is not proof of refund execution. Checkout expiry is a separate `payment.checkout.expired.v1` event; it does not manufacture a failed charge or rewrite the original intent. The automatic-capture simulator does not supply a separately verified authorization-only/manual-capture state.

## Priority 2 results

| Finding | Severity / before | Correction and evidence | Acceptance |
| --- | --- | --- | --- |
| Failure/cancellation events absent | Medium: only successful/unknown processing had the required merchant events | Emit `payment.failed.v1`, `payment.canceled.v1` and supported refund-failure events in the existing transaction/outbox. Logical event uniqueness is unchanged. | Automated API tests; simulator only. |
| Checkout expiry notification absent | Medium: expiry prevented continuation without a corresponding lifecycle notification | Worker sweeps expired, nonfinal checkout sessions and appends one expiry event/timeline marker. Test uses a genuinely short-lived fictional link; immutable sessions are not edited. | Automated API test; payment state/capture remain unchanged. |
| Callback observation and acknowledgement separated | High: a crash could commit observation before inbox acknowledgement | Single tenant transaction includes observation, state/timeline/outbox changes and inbox acknowledgement; locked inbox rows use `SKIP LOCKED`. Unmatched references remain pending rather than being falsely acknowledged. | Actual child-process `SIGKILL` during acknowledgement, rollback, fresh-process replay exactly once. |
| Concurrent authentication could repeat provider I/O | High: provider call preceded command serialization | Persist command identity, claim the existing provider-attempt lease, inquire first, fence lease release, and return current payment state on replay. | Concurrent commands, lost reply after simulator completion, same-key recovery, one authentication call/capture event. |
| Stale/ambiguous notification delivery | High where unsafe success might escape | Success events are checked against matching persisted operation/evidence, amount, currency, reference and effective recovery resolution. A held success is deferred without consuming a retry. Existing lease-token update fencing is preserved. | Signed HTTP retry, duplicate logical event, stale completion and five-attempt budget tests. |
| Callback event identity validation incomplete | Medium: empty/whitespace event IDs were accepted | Reject blank/padded identities and non-string minor-unit amounts; existing signature, tenant, SIM reference, payload, money and event-conflict checks remain active. | Signed malformed-identity test plus existing duplicate/out-of-order/conflict tests. |
| Worker restart evidence was mocked | Verification gap | Launch real SDK workers against an isolated Temporal server; kill after activity-side commit but before acknowledgement; start two replacement workers on the same queue. | Two persisted workflow scenarios, retry attempt 2, same run ID, one effect and one journal; pre-existing hold stays active. |
| Browser refresh could lose local command context | Medium: command keys/payment reference existed only in React state | Scope authenticated checkout continuity by tenant and subject; retain the original fictional command and keys. Public checkout retains only a non-secret nonce and checks the original reservation before offering payment. | Reload, page reopen and actual Chrome process close/reopen. No bearer token, login secret, card number or CVV is persisted by this feature. |

Notification delivery remains at-least-once. A receiver must deduplicate the stable event ID after an ambiguous HTTP acknowledgement; exactly-once network receipt is not promised. A newly arriving contradiction cannot retroactively retract an already received historical event. Consumers must respect current authoritative review/hold status before fulfilment. Individual attempt history is not claimed without the approved migration.

### Process recovery evidence

- [Temporal workflow/process evidence](artifacts/2026-12-07-phase2/temporal-restart.json): two workflows; each records activity attempts 1 and 2, one killed worker and two replacement workers; delayed/duplicate callbacks and stale unknown evidence do not duplicate capture or bypass the existing hold.
- [Callback process evidence](artifacts/2026-12-07-phase2/callback-process-recovery.json): lock on an existing table pauses acknowledgement, child is killed, zero WEBHOOK observations commit, fresh child processes one callback, duplicate replay processes zero. No trigger/function/schema modification is used for fault injection.
- Successful Temporal retry timeouts are not represented as separate `ActivityTaskTimedOut` events in the captured histories (reported count is zero). Evidence is the actual lost-ACK process termination, configured 15-second activity timeout and SDK-reported retry attempt 2; no timeout event was fabricated.

## Priority 3 — inspection and financial scope

`inspectPayment` now returns all existing refund approval requests, separately from actual refund operations. Each request includes original payment, money/currency, requester, decision actor, policy/version, linked refund/operation, execution outcome and request/decision timeline reasons/timestamps. Pending and rejected requests are no longer invisible. There is no persisted individual assignment in the existing refund-request model: the UI explicitly says no individual assignment is recorded and identifies the independent-approver requirement, instead of inventing an assignee.

Inspection displays effective payment-operation recovery holds alongside historical escalation flags, separate refund outcomes, original capture, remaining balance/reservations, provider observations/callbacks, merchant delivery result, recovery timeline and existing accounting relationships. Separate technical access remains enforced by the backend, not by the disclosure widget.

The summary endpoint adds per-currency string minor-unit captured, refunded and captured-less-refunded totals for **full filtered payment history**. Page amounts remain labeled as page amounts. Financial totals follow payment-intent creation time; refund-request counts follow their separately disclosed refund-request creation period. These are not bank balances. Date bounds are explicitly UTC regardless of the PostgreSQL session time zone, tested under Pacific/Kiritimati and Pacific/Honolulu.

No refund threshold, reservation calculation, reviewer policy, accounting entry or financial posting routine was changed. No dispute behavior was added or modified; related dispute workflows remain in their existing module. The simulator does not prove provider/network chargeback or live settlement readiness.

## Priority 4 — validation and API changes

Supported list/summary query names are `q`, `merchant`, `currency`, `status`, `from`, `to`, `sort`, `direction`, `limit`, `cursor`, `attention`, `unknown`. Unknown names, repeated scalars, unsupported values, empty typed fields, invalid dates/year zero, inverted ranges, malformed booleans, noncanonical/out-of-range page sizes and invalid cursor timestamps return HTTP 400 with `invalid_filter` or `invalid_cursor`. Sort/direction remain cursor-bound. Searches and predicates remain parameterized and tenant-scoped.

Frontend URL validation and generated OpenAPI parameters now agree on page-size syntax, valid years, currency/status, switches and the 1024-character cursor limit. The existing bare-list latest-100 compatibility path remains; the Payments UI sends explicit pagination parameters. Full-history counts/totals come from the independent summary/query aggregates, not that compatibility page.

Additive response fields: `refund_requests`, `financial_hold`, `recovery`, summary `totals`/`financial_period`, and safe delivery `failure_reason`. Public checkout gains nonce-bound `/cancel`, forwarding to the existing undispatched-payment cancellation guard. No console cookie or authorization header is forwarded as public checkout authority. Unknown/dispatch-time payment cancellation remains forbidden.

## Exact implementation files

- `modules/execution/src/application/service.ts` — atomic inbox, authentication, events, expiry sweep, event-ID validation and notification eligibility.
- `modules/execution/src/application/payment-queries.ts` — refund request/decision projection, effective holds and full-history monetary totals.
- `modules/execution/src/domain/payment-operations.ts`, `payment-operations.test.ts` — strict query/cursor/UTC validation.
- `modules/control/src/application/service.ts` — notification eligibility gate, retry-budget enforcement and safe latest-result projection; payment/KYC eligibility method unchanged.
- `apps/api/src/app.ts`, `apps/worker/src/main.ts` — existing-runtime wiring and public cancel/expiry integration.
- `apps/api/test/sandbox.test.ts` — API/security/financial, process recovery and browser acceptance cases.
- `backend/src/routes/publicPayments.ts`, `backend/test/publicPayments.test.ts` — public cancellation transport and credential boundary.
- `frontend/src/pages/CardCheckout.tsx`, `CardCheckout.test.tsx`; `PublicPaymentCheckout.tsx`, `PublicPaymentCheckout.test.tsx` — checkout continuity, status lookup, duplicate guards and cancellation.
- `frontend/src/pages/EngineWorkspace.tsx` — passes existing tenant/subject scope to checkout; KYC UI unchanged.
- `frontend/src/pages/PaymentInspection.tsx`, `PaymentInspection.test.tsx`; `PaymentOperations.tsx` — readable approval/hold/delivery and financial scope projections.
- `frontend/src/pages/paymentUrlState.ts`, `paymentUrlState.test.ts` — aligned URL validation.
- `frontend/src/styles/payment-operations.css` — contain nested decision-history tables within the mobile inspection viewport; browser assertion verifies no page-wide overflow.
- `packages/contracts/openapi.yaml`, `src/api.generated.ts`, `src/document.generated.ts` — query contract and regenerated client descriptions.
- `scripts/pilot/payment-reliability-worker.mjs`, `payment-browser-test-server.mjs` — guarded disposable test harnesses, not production workers or alternate persistence.
- This report, its artifacts, and the [unapproved migration approval package](2026-12-04-priority2-migration-impact-proposal.md). No `db/pilot-migrations` file changed.

## Database and protected history

- Applied migrations this phase: **zero**. Approved runner stops at 0034. Proposed 0035 remains outside the runner, including during tests.
- [18 historical relationships](artifacts/2026-12-07-phase2/historical-relationships.json): all link to the original existing journals through the Finance inspection code.
- [24 legacy applications](artifacts/2026-12-07-phase2/legacy-holds.json): all denied by actual installed eligibility checks across their respective tenants.
- [Read-only financial audit](artifacts/2026-12-07-phase2/financial-audit.json): 13 integrity checks, zero violations; 74 journals and 148 original entries; captured 260900/refunded 60000 USD minor units. The 22 unsettled payments remain unsettled; they are not relabeled as bank deposits.
- [Protected-source checks](artifacts/2026-12-07-phase2/protected-source.json): approved migration and Priority 1 artifacts preserved. [Scope checks](artifacts/2026-12-07-phase2/scope-preservation.json) confirm unchanged eligibility, dispute methods, refund creation and refund decisions against the starting snapshot.
- All **25 protected tables are unchanged**, including posted journals, original KYC history and hold records: [comparison](artifacts/2026-12-07-phase2/database-preservation.json). [Installed migration status](artifacts/2026-12-07-phase2/migration-status.json) confirms 34 applied migrations through 0034 and no proposed notification-attempt table.

## Test results and evidence

| Category | Final result | Evidence |
| --- | ---: | --- |
| Core unit/contract suite (includes mocked workflow/connector tests) | 202 passed, 0 failed | [Core log](artifacts/2026-12-07-phase2/core-tests.log) |
| API/database/SIM integration, including actual process/browser cases | 169 passed, 0 failed | [API log](artifacts/2026-12-07-phase2/api-final.log) |
| Frontend jsdom component/URL tests | 208 passed, 0 failed | [Frontend log](artifacts/2026-12-07-phase2/frontend-tests.log) |
| Console backend/transport/authorization regression | 168 passed, 0 failed | [Console log](artifacts/2026-12-07-phase2/backend-tests.log) |
| **Automated total** | **747 passed, 0 failed** | [Machine-readable summary](artifacts/2026-12-07-phase2/summary.json) |
| Actual Temporal recovery | 1 test, 2 restart scenarios; 2 process kills and 4 replacement workers | [Process evidence](artifacts/2026-12-07-phase2/temporal-restart.json) |
| Actual callback-process recovery | 1 SIGKILL/restart scenario | [Callback evidence](artifacts/2026-12-07-phase2/callback-process-recovery.json) |
| Browser acceptance | 1 integration case containing 17 journeys; desktop/mobile plus browser process reopening | [Browser log](artifacts/2026-12-07-phase2/browser-tests.log) |
| Genuine external-provider sandbox / production tests | **0 / 0** | Not connected or claimed |

Pilot build (12 packages), pilot type checks (19 tasks), pilot lint/boundaries, frontend build/lint and console backend typecheck/lint passed. The frontend build retains its existing large-chunk advisory; no unrelated bundle refactor was performed.

Screenshots: [desktop refund inspection](artifacts/2026-12-07-phase2/refund-history-desktop.png), [mobile refund inspection](artifacts/2026-12-07-phase2/refund-history-mobile.png), [mobile transaction inspection](artifacts/2026-12-07-phase2/inspection-mobile.png), [browser process reopening](artifacts/2026-12-07-phase2/browser-process-reopen.png). All 17 PNGs are listed with the artifact files. The mobile nested-table overflow found during visual review was corrected and the browser now asserts the document width stays within the viewport.

### Security and permission acceptance

The full API suite retains the Phase 1 direct/alternate-path technical-data authorization cases, cross-tenant denial, request-claim forgery checks, payment-link history masking, finance journal trace masking and independent recovery/refund approver tests. Newly exposed refund-request history copies only business decision facts, not raw technical timeline details. Callback validation retains signature freshness/authenticity, exact SIM reference/payload checks, event deduplication and conflict persistence. Invalid identities and numeric JSON amounts are explicitly rejected. Public cancellation authority is the existing link token plus original reservation nonce; console credentials are not forwarded. No new role or provider entitlement was granted.

The read-only installed audit confirms all 25 protected-table fingerprints are identical and all 18 historical operations still project their original journal IDs. The 24 legacy holds remain present and every actual eligibility check is DENY. `canExecute`, dispute methods and refund creation/approval bodies match the starting source; neither KYC approval nor dispute behavior was modified.

Final exact counts and outcomes are recorded in [summary.json](artifacts/2026-12-07-phase2/summary.json) and the raw logs beside it. Unit/core, jsdom, Express, API/SIM, actual Temporal and actual browser evidence are separate categories; nested journeys are not added a second time to the automated-test total.

Browser evidence uses actual React components and actual disposable engine records through an explicitly labeled fixture-login bridge. Engine JWT/tenant/permission checks remain active. It does **not** certify the installed console's OIDC login or production proxy deployment; console transport/auth behavior is covered separately by backend regressions. [Browser results](artifacts/2026-12-07-phase2/browser-results.json) identify 17 journeys and screenshots for desktop/mobile checkout, cancellation, refund history, filters and inspection.

Earlier failures are not silently called fixed: the previous December 4 long-running API failure was not reproduced in the clean 162-test starting run. During this delivery, a wrongly placed new test assertion affected three unrelated cases and was removed; no production behavior was changed to satisfy those assertions. One unchanged navigation test failed under concurrent load and passed on a clean rerun; no navigation refactor was made. Final runs below, not these earlier attempts, determine the reported acceptance status.

## Migration dependency and limitations

The exact proposed table, PK/FK/indexes, forced tenant RLS, parent-tenant check, append-only grants/triggers, phase deduplication, retry lease strategy, sensitive-data minimization, retention dependency, compatibility, execution order, backup/restore and rollback plan are in the [approval package](2026-12-04-priority2-migration-impact-proposal.md) and [SQL draft](proposals/0035_payment_notification_attempts.sql).

**Proposed-migration disposable tests: BLOCKED / NOT RUN.** The user's prohibition applies to disposable databases too. Preparing a test plan is not a migration test result. Per-attempt START/RESULT/recovery records, their runtime integration and their immutability/concurrency upgrade tests cannot be accepted until that exact migration is separately approved and tested. Existing counters/latest results remain available; historical attempts are not manufactured or backfilled.

Other limits: no genuine external acquiring/provider sandbox requests, no external 3-D Secure journey, no real card entry, no provider-connected authorization-only/manual capture, and no production test. Individual refund assignment is not invented where the existing model contains no assignee. Unsupported live functionality remains unavailable. Simulator success, synthetic callbacks and sandbox review are not evidence of live readiness.

## Rollback and handoff

No installed-service rollout occurred, so no installed runtime rollback is required. Preserve migration 0034, its checksums, original financial holds/resolutions, all journals and all KYC history. Never restore/delete financial rows to roll back presentation or reliability code.

For source rollback, use the [December 7 checkpoint patch](artifacts/2026-12-07-phase2/dec7-checkpoint.patch), supplied starting-source snapshots and final file hashes. It covers the files captured before editing; review the other explicitly listed additive validator/contract/harness changes separately. Do not apply a wholesale `git reset` in this pre-existing dirty/untracked workspace, and do not erase earlier Phase 1/Priority 1 work. No automatic down migration or deletion of an approved migration file is proposed. Keep useful notification retry/hold protections when assessing a partial revert.

The repository began with substantial uncommitted/untracked implementation. No commit was made that would bundle unrelated prior work. Independently reviewable source checkpoints and evidence manifests are supplied instead.

Stop at this report for the user's final acceptance. The outstanding notification-history migration is still unapproved; no permission to apply it or to activate live payments is inferred.
