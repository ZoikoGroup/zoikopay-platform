# Payment Inspection — independent sandbox audit

Date: 3 December 2026 (Asia/Kolkata). Audit only; no implementation fixes.

The readable financial summary correctly separates the original charge, refund totals, refundable balance and settlement evidence in the exercised records. The audit is **not a clean pass**: historical ledger visibility and technical-data authorization require correction. No financial corruption was found in the checks performed.

## Scope and preservation

Inspected frontend, console proxy, execution queries/service, finance projection, evidence guards and regression tests. Compared 45 persisted fictional ten_demo payments through the actual inspection/list/refund/summary APIs against independent SQL. Independent financial checks cover 50 non-stage1 fixture payments across the installed tenants, including 14 partial refunds. Two stage1 fixture IDs were excluded from business-history comparisons, but included in whole-table preservation fingerprints.

Only login/session connection and financial GETs were used against the installed sandbox. No payment creation, confirmation, refund, reconciliation import, recovery command, migration or service restart was performed. All 12 audited table fingerprints are identical before/after, including 52 payment rows, 62 operations, 14 refunds, 3 refund requests, 74 journals and 148 journal entries. Authentication/GET telemetry can create session or request audit records; the preservation claim concerns the financial tables recorded in the fingerprint artifact. Existing source changes were preserved; this audit added only report/evidence files.

Regression tests create their own persisted fictional records in disposable databases. They did not create full-refund browser fixtures in the installed sandbox.

## Findings by requested area

| Area | Result | Evidence and limits |
| --- | --- | --- |
| Original captured amount | PASS | All 45 tenant API projections match stored capture totals; independent SQL finds no mismatch against proven charge operations. |
| Partial refunds | PASS | 14 installed examples; original charge stays SUCCEEDED, successful refund totals match evidence and simulator effects. |
| Full refund | PASS regression / BLOCKED installed browser fixture | API integration exercises refunding the final remaining amount; original remains SUCCEEDED and excess refund is rejected. No saved fully refunded local payment exists; none was created. Frontend full-refund rendering test also passes, using supplied test props. |
| Multiple partial refunds | PASS regression / BLOCKED installed browser fixture | Database-backed API test exercises successive successful refunds (1500 then 3400 minor against 4900 captured), with failed refunds excluded. No installed payment has multiple successful refunds. |
| Remaining refundable balance | PASS with coverage limit | All API balances equal capture minus completed refunds minus pending/unknown operation reservations minus pending approval reservations. Installed records have no unresolved reservations; reservation/concurrency behavior is covered by API regression. |
| Original vs refund status | PASS | Partial refunds preserve original SUCCEEDED. Full-refund regression does too. Refund outcomes are separate records. |
| Settlement/reconciliation | PASS | Successful records agree with independent existing PSP/bank match checks. Across 50 records: 24 unmatched, 20 bank-matched, 6 not captured. Unmatched UI says Not settled; bank match says sandbox evidence, not real settlement. No PSP-only local fixture exists. |
| Ledger integrity | PASS database / FAIL inspection completeness | All posted journals balance by currency and successful operations have journals. However 18 historical operations across 13 tenant payments lack inspection journal links (finding F1). |
| Cross-page consistency | PASS amounts/statuses; FAIL historical ledger completeness | Overview, Transactions, Refunds and Inspection use the same stored charge/refund totals. Pending approval requests are separately listed in Refunds; see improvement I1. |
| Optional developer JSON | PASS collapsed / FAIL separate technical permission | JSON is closed initially, but has no distinct developer permission (F2). Existing payment-read and tenant boundaries work. |
| Sensitive data | PASS sampled credential/card checks | All 45 inspection payloads and viewer sample were checked for credential/raw-card fields; none found. Public tok_sim_* scenario names occur in historical timeline JSON and are not secrets. This is not a guarantee that arbitrary future free text can never contain sensitive data. |
| Read-only audit | PASS | Identical counts and content digests on all 12 recorded financial tables. |

## Confirmed defects — no fixes applied

### F1 — Medium: historical posted accounting entries are absent from Inspection

Independent SQL confirms **18 posted operation journals across 13 ten_demo payments** have no finance.journal_links row. The API's ledger.items is therefore empty for those operations, although finance.journals and journal_entries exist and balance.

Example: pi_01a20d6f808470c2bdc3eea550d4d868 has USD 49 captured, USD 15 refunded and USD 34 remaining. Inspection returns no accounting entries for its posted capture/refund journals. The empty-state text mentions pending/failed payments, which is misleading for this successful historical charge.

Code: modules/finance/src/application/service.ts:90 selects exclusively through journal_links; db/pilot-migrations/0010_financial_export_controls.sql:5 creates the link table without a historical link backfill. Frontend/src/pages/PaymentInspection.tsx:45 renders the empty state.

Recommended correction after review: reconstruct only independently provable historical links from existing journal/operation/event evidence, preserving append-only journals; report unresolved provenance honestly. Add an upgraded-database regression, not just clean-database tests. Do not repost journals or fabricate financial events.

### F2 — Medium: optional technical data has no separate developer authorization

An operator with payments.read but without area.developers can expand the complete technical JSON. A merchant_viewer can obtain the complete inspection response through the API. This is authorized payment-read access, **not anonymous access**, and no actual secret leak was demonstrated. It does not meet a distinct developer/technical-data permission requirement.

Code: frontend/src/pages/PaymentInspection.tsx:46 unconditionally renders JSON; backend/src/routes/engine.ts:24 requires only payments.read; modules/execution/src/application/service.ts:62,77 applies shared payment-read roles to the entire response. Hiding the accordion alone would not restrict API data.

Recommended correction after review: define the explicit technical-data permission and apply server-side safe projection as well as UI gating. Preserve the readable summary for existing authorized payment readers. Add negative authorization tests.

## Improvements and test gaps — separate from confirmed defects

- I1: Include pending approval request/reservation context in Inspection. The balance query deducts pending approvals, but its refund history currently reads only execution.refunds. Refunds page shows approval requests separately. No unresolved local request exists, so the confusing UI state was not reproduced against installed records.
- I2: After authorization to create new fixtures, add read-only browser fixtures for full refund, multiple partial refunds, reserved balance and PSP-only settlement. Existing backend regressions cover full/multiple refunds; that does not equal browser validation with local fixtures.
- I3: Monitor stale record handling. Source inspection raised a possible concern about useApi retaining data on key change. The delayed GET browser experiment **did not reproduce stale previous-record display** through the supported close/open flow, which resets disabled detail state. No stale-switch defect is claimed.
- The frontend build passes with the existing bundle-size advisory; no unrelated optimization is proposed.

## Executed tests

| Check | Result |
| --- | --- |
| Core/unit Vitest | 196 passed |
| API/integration Vitest, disposable persisted databases | 146 passed |
| Frontend Vitest | 176 passed |
| Console/BFF Vitest | 165 passed |
| Total | **683 passed** |
| API/worker/simulator TypeScript build | PASS |
| Console TypeScript check | PASS |
| Frontend production build and lint | PASS |
| Independent SQL financial checks | 9 checks, zero failing rows |
| Desktop 1440×1000 | PASS exercised journeys |
| Mobile 390×844 | PASS inspection/refund queue, no page horizontal overflow |
| Browser runtime errors | None |
| Anonymous/foreign-tenant inspection | 401 / 404 respectively |

Key regression paths: apps/api/test/sandbox.test.ts:241 (partial refund, concurrent reservation and original success), :426 (failed refunds, multiple refunds and full remaining refund); frontend/src/pages/PaymentInspection.test.tsx:6–9 (partial/full summary, review controls and optional JSON). Real provider sandbox verification was neither performed nor claimed.

Desktop checked partial refund in Overview and Transactions (identical summary), refund queue amount/outcome and bank-matched historical payment. Mobile checked partial refund summary, hidden technical JSON and refund queue. A controlled delayed read checked record switching. All financial actions remained untouched.

## Evidence

- [Browser/API assertions, per-record results and findings](artifacts/2026-12-03-payment-inspection-audit/browser-api-results.json)
- [Independent financial checks](artifacts/2026-12-03-payment-inspection-audit/financial-checks.json)
- [Historical journal-link SQL counts](artifacts/2026-12-03-payment-inspection-audit/journal-link-check.json)
- [Before/after financial fingerprints](artifacts/2026-12-03-payment-inspection-audit/read-only-fingerprints.json)
- [Desktop partial refund](artifacts/2026-12-03-payment-inspection-audit/desktop-partial-refund.png)
- [Desktop refund queue](artifacts/2026-12-03-payment-inspection-audit/desktop-refund-queue.png)
- [Desktop sandbox bank-match evidence](artifacts/2026-12-03-payment-inspection-audit/desktop-reconciled-payment.png)
- [Mobile partial refund](artifacts/2026-12-03-payment-inspection-audit/mobile-partial-refund.png)

Test/build/lint logs are in the same artifact directory. The financial assertions exclude authentication attempts from journal expectations: they are not money movements. Conflicted operations are excluded from settlement/posted-effect expectations; review holds remain visible.

No live provider connected, no real funds processed and no live-payment setting changed. The audit confirms sandbox behavior only; it is not production-readiness approval. Stop here for review before remediation.
