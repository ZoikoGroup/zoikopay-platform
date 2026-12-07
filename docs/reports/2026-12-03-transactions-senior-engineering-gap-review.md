# Transactions — senior engineering gap review

3 December 2026 · inspection and validation only · sandbox

The existing Transactions implementation is a usable foundation. Payment/refund accounting and tested lifecycle controls should be preserved. The principal new reproduced defect is loss of filter context when opening Transactions through a URL or filtered Overview drill-down. Two previously identified inspection/access defects also remain open.

**No implementation was performed.** No transaction, historical status, refund, evidence, ledger or timeline record was deleted, reset or changed. All 339 inspected source-file hashes and all 14 audited financial/history table fingerprints match before and after this review. Ordinary sign-in/request audit events may be appended by reads. Live activation was not changed.

## Current execution path and exact components

| Concern | Actual implementation |
| --- | --- |
| Transactions route | /payments?view=transactions → frontend/src/pages/EngineWorkspace.tsx → PaymentRecords in frontend/src/pages/PaymentOperations.tsx:21 |
| List/search/filter/page state | PaymentRecords; frontend/src/hooks/useApi.ts; engine.get in frontend/src/services/engine.ts |
| Display amounts/statuses/metrics | frontend/src/pages/PaymentExperience.tsx; frontend/src/services/format.ts; PaymentInspection in frontend/src/pages/PaymentInspection.tsx |
| Console API boundary | backend/src/routes/engine.ts allowlists the original engine paths and requires console permissions/session/tenant binding |
| Engine HTTP composition | apps/api/src/app.ts:184 onward combines payment inspection with finance, merchant deliveries and settlement |
| List and summary queries | modules/execution/src/application/payment-queries.ts:4–12: queryPayments and paymentSummary |
| Inspection query | Same file:14–24: inspectPayment returns attempts, evidence, callbacks, routing, timeline, refunds and reservation balance |
| Financial commands | modules/execution/src/application/service.ts: create, confirm, completeAuthentication, cancel, createRefund, actRefund, recover, observe and processInbox |
| State reducer | modules/execution/src/domain/reducer.ts: reduceEvidence |
| Finance | modules/finance/src/application/service.ts: paymentJournals, settlement, immutable capture/refund posting |
| Financial schema/evidence guards | db/pilot-migrations/0004_sandbox_payments.sql, 0005_sandbox_finance.sql, 0008_economic_evidence_guards.sql, 0010_financial_export_controls.sql and later additive controls |
| Audit | ExecutionService.log writes execution.timeline in the existing transaction; API requests/outbox events use modules/governance/src/application/service.ts |

Original APIs inspected: GET /v1/payment_intents, GET /v1/payment_summary, GET /v1/payment_intents/:id/inspection, GET /v1/payment_intents/:id, GET /v1/refunds, GET /v1/operations/:id. Existing command paths include POST /v1/payment_intents/:id/confirm, /complete_authentication, /cancel; POST /v1/refunds; POST /v1/refund_requests/:id/actions; POST /v1/operations/:id/recover. No installed command was executed for this review.

The core stored relationships are payment_intents → operations → provider_attempts/provider_evidence; refunds references the payment and operation. Refund requests requiring independent approval remain separate from completed refunds. Timeline is append-only. Finance journals/entries represent posted economic effects; journal_links supplies the inspection projection. Callback inbox and merchant delivery history are separate records.

## Actual lifecycle supported today

The intent enum supports REQUIRES_PAYMENT_METHOD, REQUIRES_CONFIRMATION, PROCESSING, REQUIRES_CUSTOMER_ACTION, SUCCEEDED, FAILED and CANCELED. Normal creation starts at REQUIRES_CONFIRMATION; confirmation queues a CHARGE operation and moves to PROCESSING. An unknown provider result leaves processing unresolved; authentication-required evidence has its own REQUIRES_CUSTOMER_ACTION state. Authoritative final evidence establishes SUCCEEDED or FAILED. Cancellation is limited to an undispatched intent.

Operations have PENDING, UNKNOWN, SUCCEEDED or FAILED outcomes and kind CHARGE or REFUND. A refund updates refunded totals and its own operation; it does not rename the original successful intent. The current SIM adapter uses automatic capture. There are no distinct AUTHORIZED/CAPTURED intent states or separately verified manual-capture flow to claim here. Attempt, inquiry, callback and intent status are related but different concepts.

## Confirmed defects — distinct from proposed improvements

### T1 · Medium · URL filters and Overview drill-down context are discarded

**New independent reproduction.** PaymentRecords initializes status, unknown and attention from the URL, but initializes q, merchant, from, to, sort and direction to fixed defaults. Overview metric links include these filters, so their destination can silently display a wider scope.

Reproduction using only fictional read queries:

1. Request the backend list with q=NO_MATCH_FICTIONAL_AUDIT, merchant=mer_nonexistent_audit, from=2026-11-01, to=2026-11-02, sort=amount_minor, direction=asc. The API correctly returns zero matches.
2. Open Transactions with the same URL parameters.
3. The fields display blank search/merchant/dates and Created/Descending; the table reports **45 matches**, 25 on the current page.
4. Separately search the Overview for the nonexistent reference. It correctly shows no matches. Click its All intents metric link, which contains the q parameter: Transactions again shows the broader 45-payment scope.

This is a frontend filter-state defect, not an incorrect SQL filter or financial-processing defect. The captured screenshot includes the requested URL context in the reproduction JSON and the resulting table/fields.

Source: frontend/src/pages/PaymentOperations.tsx:21, initial filter state and Overview KPI links. Evidence: [reproduction JSON](artifacts/2026-12-03-transactions-senior-review/browser-results.json), [screenshot](artifacts/2026-12-03-transactions-senior-review/defect-url-filters-ignored.png), [independent backend comparisons](artifacts/2026-12-03-transactions-senior-review/filter-results.json).

Proposed correction, **not implemented**: initialize every supported URL field through one validated presentation-state parser; define how in-page changes synchronize to the URL; preserve drill-down scope across navigation/reload/back. Add regressions for the actual Overview-link-to-Transactions flow, direct links, dates, merchant, sort/direction, defaults and unsupported values. Keep the server filter contract and command processing unchanged.

### T2 · Medium · Historical posted journals are missing from Inspection

Reproduced again: **18 posted successful operations across 13 ten_demo payments** have no inspection journal links. Their actual finance journals exist and balance, while Inspection returns an empty ledger. The empty explanation mentions pending/failed payments even for these successful historical charges.

Example: pi_01a20d6f808470c2bdc3eea550d4d868 has USD 49 captured, USD 15 refunded and USD 34 remaining, with existing synthetic bank-match evidence, but no displayed accounting entries.

Sources: modules/finance/src/application/service.ts:90 selects through finance.journal_links; db/pilot-migrations/0010_financial_export_controls.sql:5 creates the link table without a historical reconstruction. Evidence: [current per-payment observations](artifacts/2026-12-03-transactions-senior-review/browser-api-results.json), [confirmed issue counts](artifacts/2026-12-03-transactions-senior-review/confirmed-defects.json), [independent financial checks](artifacts/2026-12-03-transactions-senior-review/financial.json). The underlying prior SQL/projection reproduction is retained in the [acceptance audit](2026-12-03-payments-post-ui-independent-acceptance-audit.md).

Do not repost money or rewrite journals. A future approved repair must derive trustworthy historical links from existing operation/event/journal provenance, retain unresolved provenance explicitly and pass an upgrade-path regression plus a repeated inspection check. No fix or issue closure is claimed.

### T3 · Medium · Technical inspection JSON has no separate technical-data permission

Reproduced again: an operator without area.developers can expand full technical JSON, and a merchant_viewer can GET the full inspection response. Existing payment-read authorization and tenant boundaries work; this is not anonymous access or a demonstrated credential leak. It remains a gap relative to the separately permission-controlled technical view requirement.

Sources: frontend/src/pages/PaymentInspection.tsx (unconditional details); backend/src/routes/engine.ts:24 (payments.read); modules/execution/src/application/service.ts:62,77 (common payment-reader roles). Evidence: [fresh access assertions](artifacts/2026-12-03-transactions-senior-review/browser-api-results.json), [confirmed defects](artifacts/2026-12-03-transactions-senior-review/confirmed-defects.json).

A future correction requires an approved technical-data scope and server-side projection plus UI gating. Merely collapsing or hiding the accordion cannot protect API access. No permission or implementation was changed during this review.

## Required engineering checks

| Check | Result | Evidence / limits |
| --- | --- | --- |
| Original payment and refund status independent | PASS | reduceEvidence retains the charge status for REFUND; all existing partial refunds retain SUCCEEDED. Drawer has independent refund summary/history. |
| Partial refunds displayed correctly | PASS | Existing USD 200 captured / 150 refunded / 50 unreserved fixture checked on desktop/mobile; refunded totals agree with successful operations and refund queue. |
| Full refund | PASS isolated regression / BLOCKED installed browser fixture | Existing API test completes successive refunds to the full captured amount, preserves original success and rejects excess. Frontend test shows Fully refunded. No installed full-refund record exists and none was created. |
| Timeout recovery history | PASS existing recovered case | Inspected existing checkout timeout record: UNKNOWN observation followed by authoritative INQUIRY/SUCCEEDED; Inquiry appears in the readable activity history and attempts/provider reference are visible. |
| Currently unresolved unknown | PASS existing isolated API paths / BLOCKED installed browser fixture | No installed intent currently has PROCESSING/unknown status. Unknown is not relabelled Failed or Succeeded; automatic/inquiry recovery is implemented and exercised by regression. |
| Attempts visible | PASS | Drawer exposes each existing CHARGE/REFUND operation, outcome, amount, provider reference and time. One provider_attempt per operation; inquiries/transport observations are evidence/history, not additional money movements. |
| Provider/webhook traceability | PASS with UX gaps | Inspection includes provider_attempt_ref, provider event ID, signature and processed timestamp, evidence and merchant deliveries. Technical payload includes more correlation fields; readable chronology can improve. |
| Scope of monetary totals | PASS current implementation | List page sums only visible records, labels current page, and uses exact BigInt amounts. Summary endpoint provides filtered counts, not a full-history capture/refund money aggregate. |
| Backend filtering/sorting/cursors | PASS | 60 independent SQL/API combinations, including status/search/merchant/UTC-date/attention/unknown filters, all three sort fields, both directions and seven-row cursor pages. T1 affects frontend initialization, not these API results. |
| Integer minor units | PASS inspected paths | PostgreSQL bigint/text contracts; execution money/BigInt checks; shared exact decimal-string formatter; current-page sums use BigInt. Count-ratio percentage conversion does not handle money. |
| Duplicate refunds | PASS tested contract | Same command key/body replays safely; changed body with reused key is rejected. Payment lock/reservations prevent excess concurrent refunds. Separate keys are separate commands; repeated legitimate partial refunds must not be indiscriminately merged. |
| Duplicate webhooks | PASS regression | Signed event deduplication, invalid/stale signatures, duplicate/delayed/out-of-order callbacks, and contradictory evidence hold paths are tested. No callbacks were injected into installed records. |
| Backend permissions | PASS inspected/tested paths | BFF permissions, engine read/write roles, tenant context, independent refund approval and operator-only inquiry recovery retained. Anonymous inspection 401 and foreign-tenant inspection 404 reproduced. Not an exhaustive production authorization proof. |
| Original payment and subsequent history preserved | PASS | Append-only execution.timeline/provider evidence/refunds/idempotency records, audit logging and economic guards inspected. All 14 financial/history fingerprints unchanged. Historical ledger projection gap T2 remains. |
| Simulated environment explicit | PASS | Transactions/Inspection identify Zoiko SIM, sandbox/test payments and no real money; no genuine provider result is claimed. |

## Scenario inventory and actual browser results

The installed ten_demo dataset contains **45 business-history payment intents: 40 SUCCEEDED, 3 FAILED and 2 REQUIRES_CONFIRMATION**. Of the successful payments, 14 have a partial refund and 26 have none. Fifteen payments have a timeout-success simulator attempt somewhere in their history. There is no installed completed full-refund payment and no current unresolved PROCESSING intent.

| Scenario | Installed desktop/mobile result | Evidence |
| --- | --- | --- |
| Successful, no refund | PASS | [Desktop](artifacts/2026-12-03-transactions-senior-review/desktop-successful.png), [mobile](artifacts/2026-12-03-transactions-senior-review/mobile-successful.png) |
| Failed | PASS; no captured success inferred | [Desktop](artifacts/2026-12-03-transactions-senior-review/desktop-failed.png), [mobile](artifacts/2026-12-03-transactions-senior-review/mobile-failed.png) |
| Awaiting confirmation | PASS; no processing attempt fabricated | [Desktop](artifacts/2026-12-03-transactions-senior-review/desktop-awaiting-confirmation.png), [mobile](artifacts/2026-12-03-transactions-senior-review/mobile-awaiting-confirmation.png) |
| Recovered checkout timeout | PASS; attempts/reference and inquiry history visible | [Desktop history](artifacts/2026-12-03-transactions-senior-review/desktop-timeout-history.png), [mobile history](artifacts/2026-12-03-transactions-senior-review/mobile-timeout-history.png) |
| Partial refund | PASS; successful original retained | [Desktop](artifacts/2026-12-03-transactions-senior-review/desktop-partial-refund.png), [mobile](artifacts/2026-12-03-transactions-senior-review/mobile-partial-refund.png) |
| Full refund | BLOCKED installed browser; PASS existing isolated backend/rendering tests | No fixture created or historical status altered |

[Browser assertions](artifacts/2026-12-03-transactions-senior-review/browser-results.json) record the exact selected IDs, status, attempt/event counts, ten scenario/viewport checks, the full-refund limitation and T1 reproductions. No browser financial writes or runtime errors were observed. Extra 45-payment API checks compare amounts/refunds/settlement against independent SQL; [scenario inventory](artifacts/2026-12-03-transactions-senior-review/scenarios.json) contains only saved sandbox facts and public tok_sim_* scenario names.

## Recommended interface — proposals only

Preserve the existing readable summary and side drawer. Improve a small number of high-value operational elements rather than adding decorative dashboards.

1. **Filter integrity first.** Correct T1; keep search, merchant, UTC date, status and sort controls coherent with the URL and drill-down. Indicate loading when filter results are refreshing; distinguish a failed refresh from an empty query. Keep opaque backend cursors and reset them when filters change.
2. **Compact summary metrics.** Show full filtered intent count, succeeded, failed, processing/unknown, awaiting confirmation and needs review. Keep capture/refund monetary totals explicitly current-page until an approved full-history aggregate exists. If a succeeded ratio is shown, retain its denominator explanation; it is not bank settlement, net revenue or provider authorization rate.
3. **Independent row statuses.** Show payment status plus a separate refund label: none, partial or full. Pending/unknown refunds and pending approvals need separate reservation context; do not infer completion from a refund request. Add completed refunded amount as a compact monetary column/secondary line.
4. **Useful table columns.** Payment reference (copyable, optionally visually shortened while preserving the complete value), merchant/customer reference, invoice/order reference, original amount/currency, captured amount, refunded amount, original payment status, review/unknown signal, created time with timezone, and details action. Keep secondary fields optional to avoid an excessively wide table. Settlement status should be included only from authoritative existing reconciliation data; success alone is insufficient.
5. **Operational filters.** Retain existing backend-supported filters. Consider explicit chips for Needs review and Unknown using the existing query contract. Refund state, reservation state, settlement state, provider reference, amount range and channel/method filters require an approved read-query extension first; do not filter only the displayed page and pretend it is full history. The current single SIM/USD provider/method should not be presented as a multi-provider selector.
6. **Inspection drawer.** Keep original/captured/refunded/unreserved amounts and independent settlement status at the top. Place related attempts, provider observations, refunds, webhook receipts, merchant deliveries and financial entries into labelled sections. Show request/operation/event references, safe failure reason, UTC timestamp and whether a result is response/inquiry/callback. Respect T3 before offering sensitive technical material.
7. **Readable event chronology.** Correlate operation → provider reference → response/unknown → inquiry/recovery → final evidence → journal/notification. Clearly distinguish provider callbacks from outgoing merchant notifications. Do not represent an inquiry as another charge or an approval as refund completion. Preserve immutable raw audit records; improve their projection only.
8. **Permission-controlled exports.** No transaction export endpoint/control currently exists in this path. An approved implementation should enforce explicit backend export permission, tenant scope and identical validated filters; disclose row scope/period, limit and audit exports; exclude credentials, raw payloads and private compliance material; handle CSV formula injection. Do not add a client-only “full export” of the visible 25 records. The permission and read-only export API design require approval.

## Backend risks and non-reproduced gaps

- **Missing accounting projection links are confirmed (T2)** even though financial journals balance. Do not hide the discrepancy with an invented empty accounting success state.
- **Technical access scope is confirmed (T3).** Current sampled payloads did not contain raw credentials/card fields, but this is not proof that every future metadata/free-text field is safe.
- **Pending approval history mismatch is code-observed, not installed-state reproduced.** inspectPayment subtracts pending approval reservations but reads refund history from execution.refunds only; Refunds separately exposes requests. A future pending approval could reduce available balance without a corresponding Inspection request card. No unresolved local reservation exists, so classify its installed UX reproduction as NOT VERIFIED and add an isolated fixture after approval.
- **No full-history monetary aggregate is supplied by the existing summary contract.** Adding one is a read-model feature, not permission to rewrite capture/refund logic. Respect differing date scopes: payment counts use payment creation time; refund counts use refund/request creation time.
- **No real provider transaction or production operating envelope was tested.** Runtime uses SIM/USD. External acquiring, real settlement, production-scale query plans and an exhaustive penetration/load test are NOT VERIFIED.
- **Sensitive exports are absent.** They must not be bolted onto raw inspection JSON without permission/projection review.
- This review did not reproduce financial corruption, unsafe refund arithmetic or a payment-processing authorization bypass in the exercised paths. That scoped statement is not a blanket production-safety guarantee.

## Tests executed now

| Suite/check | Result |
| --- | --- |
| Core/unit Vitest | 196 passed |
| API/database integration Vitest | 146 passed |
| Console/BFF Vitest | 165 passed |
| Frontend Vitest | 180 passed |
| Total | **687 passed** |
| Frontend production build/lint | Passed; existing bundle-size advisory remains |
| Backend filter/sort/cursor comparisons | 60 passed against independent SQL |
| Installed scenario browser checks | Five scenarios × desktop/mobile passed; full-refund fixture blocked |
| Independent SQL financial checks | Nine checks, zero failing rows |
| Source/data preservation | 339 source files and 14 financial/history tables unchanged |

Existing regression anchors: apps/api/test/sandbox.test.ts:241 (refund reservations/concurrency and original success), :263 (signed callbacks/deduplication), :426 (failed refunds and successive/full remaining refund), :442 (duplicate/delayed/out-of-order/signature scenarios), :539 (card/tenant/idempotency rejection), :645 (independent refund approval), :693 (unknown checkout recovery), :705 (historical duplicate confirmation), :713 (insufficient-funds inspection). Frontend tests: PaymentOperations.test.tsx, PaymentExperience.test.tsx and PaymentInspection.test.tsx. Existing reducer tests cover terminal evidence conflict behavior.

All API write tests ran only in their disposable persisted databases. No new regression test or code fix was committed during this audit. In particular, passing suites do not close T1/T2/T3; each future fix needs a regression reproducing its exact failure and a repeated successful verification.

Logs/evidence: [unit](artifacts/2026-12-03-transactions-senior-review/unit.log), [API](artifacts/2026-12-03-transactions-senior-review/api.log), [frontend](artifacts/2026-12-03-transactions-senior-review/frontend.log), [console](artifacts/2026-12-03-transactions-senior-review/console.log), [build](artifacts/2026-12-03-transactions-senior-review/build.log), [lint](artifacts/2026-12-03-transactions-senior-review/lint.log), [preservation](artifacts/2026-12-03-transactions-senior-review/preservation.json), [financial checks](artifacts/2026-12-03-transactions-senior-review/financial.json), [confirmed defects](artifacts/2026-12-03-transactions-senior-review/confirmed-defects.json).

## Proposed order, subject to approval

First repair URL/drill-down scope and add its navigation regression. Then address the independently documented technical-data permission and historical journal projection through separately reviewed, evidence-preserving fixes. After those, improve the row refund/reservation labels and correlated history. Treat new full-history monetary aggregates and exports as explicit read-model/permission additions. Do not rebuild the transaction engine, rewrite historical statuses or enable live payments.

**Stopped after the gap report. Implementation awaits approval.**
