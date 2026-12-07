# Payments post-UI upgrade — independent acceptance audit

3 December 2026 · installed local sandbox and disposable regression databases

**Acceptance is not unconditional.** The upgraded payment read experience and tested workflows pass their scoped checks, but the two previously reported issues remain independently reproduced and open. One additional low-severity KYC messaging inconsistency was observed. No fix, issue closure, financial mutation or live activation was performed.

Classification meanings: **PASS** means the stated check has supporting evidence within its stated scope; **CONFIRMED DEFECT** means an observed failure with reproduction; **BLOCKED** means the required fixture/access or authorization to execute is unavailable; **NOT VERIFIED** means the broader claim was not demonstrated. A passing suite does not close a reproduced defect.

## Acceptance matrix

| Requirement | Classification | Evidence / precise scope |
| --- | --- | --- |
| Preserve upgraded UI and backend implementation | PASS | SHA-256 comparison of 339 inspected frontend, backend, module, API and migration source files found no changes. Only audit reports/artifacts added. |
| Preserve installed financial records | PASS | Counts and content digests identical across all 12 audited financial tables. No installed financial command was issued. |
| Seven improved pages render on desktop/mobile | PASS | Fresh 1512×982 and 390×844 captures; 18 browser assertions, no runtime errors or page-level horizontal overflow. Wide tables scroll within their own region. |
| Existing page-to-API bindings | PASS for reads | Network captures show original endpoints for overview, transactions, creation merchant selector, links, refunds and routing. Checkout makes no financial API request until submission; see blocked write journey below. |
| Search, merchant, status, UTC dates, attention/unknown filters, sorting and cursor pagination | PASS | 60 combinations independently matched a read-only SQL snapshot, including empty results and ascending/descending created/updated/amount order. UI quick filtering and reset passed. |
| Analytics denominator and full filtered counts | PASS | Rendered succeeded/all-intents figure matches the original summary response; count denominator includes drafts and in-flight records and is labelled accordingly. It is not a provider authorization rate. |
| Current-page money summaries | PASS | Rendered captured/refunded totals independently recomputed from the displayed 25 original API records. They are explicitly current-page figures, not settlement funds or full-history sums. |
| Payment/refund/status consistency | PASS within exercised data | All 45 ten_demo inspection/list records checked against SQL; all returned refunds agree with the refund queue. Partial refunds retain original SUCCEEDED status. |
| Settlement display | PASS within exercised data | Successful payment settlement classifications agree with existing PSP/bank matches. Unmatched says Not settled; matched bank evidence is explicitly sandbox. |
| Ledger arithmetic and evidence | PASS database / CONFIRMED DEFECT projection | Nine SQL integrity checks return zero failing rows. Historical posted journals are missing from Inspection for 13 payments: F1. |
| Optional developer JSON | PASS optional display / CONFIRMED DEFECT authorization scope | Closed initially, but accessible without a distinct technical-data permission: F2. |
| Tenant boundaries and unauthenticated access | PASS sampled HTTP boundaries | Foreign records return 404; foreign tenant-header spoof returns 403; six unauthenticated read routes return 401. Eight inspected tables have enabled and forced RLS. |
| Merchant-facing internal compliance risk | PASS sampled HTTP/UI and adversarial regression | Merchant administrator/viewer KYC list/detail/history projections hide private fields; reviewer retains internal risk. Merchant payment read payloads are also scanned. Scope and limits below. |
| Existing financial permissions and audit protections | PASS inspected/tested paths | Existing API/BFF/service guards, independent refund/routing/finance controls and immutable audit/economic guards remain. Allowed and denied GET traces matched stored audit records. Write enforcement is exercised in disposable regressions. |
| Every conceivable role/action/tenant combination | NOT VERIFIED | No exhaustive authorization proof or production penetration test was performed. This report does not upgrade sampled evidence into such a claim. |
| Full/multiple refunds in the installed browser sandbox | BLOCKED | No saved completed full refund or multiple-successful-refund payment exists; creating one would violate the no-financial-modification instruction. Database-backed regressions pass these paths separately. |
| Installed browser submission/approval/checkout/link-redemption commands | BLOCKED by read-only audit boundary | Forms and read states inspected; actual installed financial submissions intentionally not performed. Existing API and frontend command regressions were rerun in isolation. |
| Genuine external-provider verification and production readiness | NOT VERIFIED | Runtime is Zoiko SIM/USD. No genuine external acquiring transaction or production readiness assessment was attempted. |
| Live payments remain disabled | PASS | Actual readiness API reports live.enabled=false and NO_GO. |

## Seven pages against original APIs

| Page | Original reads observed | Command paths preserved, tested in isolation rather than executed on installed records |
| --- | --- | --- |
| Payments Overview | GET /v1/payment_summary; GET /v1/payment_intents with existing filters | Existing inspection and confirmation controls |
| Transactions | GET /v1/payment_intents; selected GET /v1/payment_intents/:id/inspection | Confirmation, cancellation, test authentication, inquiry-only recovery |
| Create Payment | GET /v1/payment_merchants | Existing POST /v1/payment_intents, original command keys and payload validation |
| Test Card Checkout | Authenticated session/read screen; existing payment read polling only starts after a payment exists | Existing intent creation, confirmation, authentication and status refresh; no real card fields |
| Payment Links | GET /v1/payment_merchants; GET /v1/payment_links | Existing link creation/lifecycle and public bearer-link checkout |
| Refunds & Adjustments | GET /v1/refunds; finance-only adjustment queries are role-gated | Existing refund request/independent approval; finance reversal controls |
| Routing Policies | GET /v1/routing_policies | Existing versioned create/update/approve/activate/retire/test controls |

Observed per-viewport endpoint/status lists are in [browser-results.json](artifacts/2026-12-03-payment-acceptance-audit/browser-results.json). The operations account is not a finance approver, so that browser journey does not claim to execute accounting reversals. Existing finance tests cover the isolated backend path.

## Confirmed defects — all remain open

### F1 · Medium · Historical accounting projection is incomplete

**Reproduced independently:** 18 successful posted financial operations across 13 ten_demo payments have journals, but no finance.journal_links records. GET inspection therefore returns an empty ledger for those historical operations. Independent SQL confirms that the journals exist and balance. This is a missing projection/link problem, not evidence that the money was never posted.

Reproduction:

1. As an authorized payment reader, open Transactions and inspect pi_01a20d6f808470c2bdc3eea550d4d868.
2. The original charge is USD 49, refunded USD 15, remaining USD 34; its existing sandbox bank match is shown.
3. Expand Accounting entries: zero entries and the pending/failed-payment empty-state explanation are displayed.
4. Compare against the existing operation/effect journals in SQL: posted capture/refund journals exist, but their inspection links do not.

Sources: modules/finance/src/application/service.ts:90, db/pilot-migrations/0010_financial_export_controls.sql:5, frontend/src/pages/PaymentInspection.tsx. The projection selects through journal_links; the additive migration did not reconstruct old links.

Evidence: [SQL controls and counts](artifacts/2026-12-03-payment-acceptance-audit/controls.json), [per-payment API results](artifacts/2026-12-03-payment-acceptance-audit/browser-api-results.json), [fresh screenshot](artifacts/2026-12-03-payment-acceptance-audit/finding-F1-empty-historical-ledger.png).

No fix applied; no fix regression test exists from this audit. Closure requires independently provable historical provenance/link restoration without reposting journals, an upgrade-path regression, and a repeated browser/API reproduction showing the correct entries.

### F2 · Medium · No distinct technical-data authorization

**Reproduced independently:** an operator with payments.read and without area.developers can expand Technical data · API response. A merchant_viewer can request the complete inspection JSON directly. Payment read authorization and tenant boundaries exist; this is not anonymous access and no actual credential/card leak was demonstrated.

Reproduction: sign in with the existing operations account, inspect a payment, verify its session lacks the developer area permission, expand the JSON; separately GET the same inspection as the existing merchant viewer and observe the complete technical projection.

Sources: frontend/src/pages/PaymentInspection.tsx renders the technical details without a separate permission; backend/src/routes/engine.ts:24 requires payments.read; modules/execution/src/application/service.ts:62,77 applies common payment-reader authorization. apps/api/src/app.ts:184 composes the complete inspection response.

Evidence: [session/role and direct API assertions](artifacts/2026-12-03-payment-acceptance-audit/browser-api-results.json), [fresh expanded JSON screenshot](artifacts/2026-12-03-payment-acceptance-audit/finding-F2-technical-data-access.png).

No fix applied. Closure requires an explicitly approved technical-data permission/projection at the server and UI, negative API/role regressions and a repeated denial reproduction. Hiding the accordion alone or passing unrelated tests is insufficient.

### F3 · Low · Held merchant receives approval-oriented next-step wording

This pre-existing KYC copy issue was observed while auditing the merchant risk boundary; it is not attributed to the Payments styling upgrade.

Application ka_01a22fb2e8a77e99bcfbdf5a5045d508 retains historical APPROVED version 13. It has an immutable AUTHORIZED_PROVIDER_SANDBOX reverification hold and lacks the required provider re-verification. The merchant list correctly says REVERIFICATION REQUIRED and the center correctly shows Payment activation Restricted. However, Next step still says: “Approved for eligible sandbox payments. Live payment processing remains disabled.”

The next-step helper branches on historical status alone and does not account for the current hold/eligibility state. This is conflicting operational guidance, not a demonstrated authorization bypass. The backend hold remains in force.

Sources: frontend/src/pages/MerchantOnboarding.tsx:34–39 and its Next step rendering; modules/control/src/application/service.ts checks legacyReverificationFailure; modules/control/src/application/kyc-binding.ts:20–25 requires fresh provider-sandbox evidence.

Evidence: [merchant screenshot](artifacts/2026-12-03-payment-acceptance-audit/merchant-kyc-risk-boundary.png), [read-only legacy hold facts](artifacts/2026-12-03-payment-acceptance-audit/legacy-holds.json). All 24 preserved holds still lack the required provider re-verification according to the inspected guard predicate. No live eligibility or historical approval record was changed.

No fix applied. Closure needs hold-aware next-step text, a held-APPROVED regression and a browser reproduction with consistent restricted guidance.

## Financial evidence

Independent read-only SQL checked 50 non-reference-fixture payments across installed tenants. Business-history API comparisons cover 45 ten_demo payments; stage1 reference fixtures are excluded from business totals but included in preservation fingerprints.

The nine checks each have zero failing rows: capture totals versus proved charge operations, refund totals versus proved refund operations, excess refunds/reservations, preservation of original success, authoritative refund evidence, persisted simulator refund effects, per-currency journal balance, unique posting source effects and successful-operation journal existence.

Installed coverage: 14 partial refunds; 30 captured/not-refunded payments; no completed full refund; no payment with multiple successful refunds; no unresolved refund reservation. Independent settlement expectations: 20 bank-matched, 24 unmatched, 6 not captured. No PSP-only fixture exists.

The checked USD 200 / USD 150 / USD 50 partial-refund summary remains consistent between Overview, Transactions, Inspection and the refund queue. Unmatched settlement is not called settled. Capture success is not treated as proof of bank receipt.

Full/multiple refunds and pending reservations are covered by the existing isolated API tests, including failed refund exclusion, successive refunds consuming the remaining balance, original SUCCEEDED status and excess refund rejection. They are **not** claimed as exercised installed browser fixtures.

Evidence: [independent financial SQL](artifacts/2026-12-03-payment-acceptance-audit/financial.sql), [results](artifacts/2026-12-03-payment-acceptance-audit/financial.json), [60 filter/sort/pagination comparisons](artifacts/2026-12-03-payment-acceptance-audit/filter-results.json).

## Authorization, privacy and audit evidence

- Existing merchant administrator and merchant viewer identities each read the two installed ten_demo applications, details, public history, private-attempt history and private-note search routes. No scanned internal risk key was returned; private attempt pages were empty. Reviewer detail still contains its authorized assessment. Declared merchant business-risk inputs are the merchant's own data and were not misclassified as internal assessments.
- A merchant viewer's payment inspections, summary, refund, link and routing read payloads were checked for private risk fields. All 45 inspection payloads were separately scanned for credential/raw-card field names; none found. Historical tok_sim_* names are public simulator scenarios, not credentials. This sampled-key check is not a guarantee about every possible free-text value or future response shape.
- Actual 401 unauthenticated reads, 403 tenant-header spoof/forbidden operator metrics and 404 foreign-record reads were observed. Forced RLS is enabled on eight inspected financial/KYC/audit tables.
- Three fresh allowed/denied GET trace IDs exactly matched stored governance audit events, with actor, resource, ALLOWED/DENIED outcome and denial code. Update/delete and truncate-blocking audit triggers, plus economic evidence guards, are installed/enabled. No destructive attempt was made against installed tables.
- Existing request guards and command regressions cover write-role enforcement, idempotency, raw-card rejection, independent refund/routing/finance approval, stale versions, provider signature/replay checks, unknown-outcome recovery, and KYC capability restrictions. No installed financial write was attempted solely to demonstrate denial.
- Merchant KYC HTTP projection is in packages/contracts/src/merchant-kyc-view.ts and apps/api/src/app.ts:326–330. Adversarial private-note/search/duplicate-risk HTTP regression is in apps/api/test/sandbox.test.ts:96 onward; frontend risk-permission regressions remain in the existing KYC suites.

Evidence: [security results](artifacts/2026-12-03-payment-acceptance-audit/security-results.json), [RLS/trigger facts](artifacts/2026-12-03-payment-acceptance-audit/controls.json), [correlated stored audit events](artifacts/2026-12-03-payment-acceptance-audit/audit-records.json), [merchant/reviewer visual checks](artifacts/2026-12-03-payment-acceptance-audit/findings-browser-results.json), [reviewer screenshot](artifacts/2026-12-03-payment-acceptance-audit/reviewer-kyc-risk-boundary.png).

## Fresh regression results

| Suite / check | Classification | Result |
| --- | --- | --- |
| Core/unit | PASS | 196 tests |
| API/database integration | PASS | 146 tests |
| Console/BFF | PASS | 165 tests |
| Frontend | PASS | 180 tests |
| Total | PASS | **687 tests** |
| Frontend production build/lint | PASS | Existing large-bundle advisory remains |
| Backend typecheck; API/worker/simulator TypeScript build | PASS | No type failures |
| Seven-page desktop/mobile browser and rendered analytics | PASS | 18 assertions |
| Inspection, tenant and record-switch read journeys | PASS scoped checks; F1/F2 remain defects | Seven additional read assertions plus explicit defect reproductions |
| Independent filters/sorts/cursors | PASS | 60 SQL/API comparisons |

Logs: [unit](artifacts/2026-12-03-payment-acceptance-audit/unit.log), [API](artifacts/2026-12-03-payment-acceptance-audit/api.log), [console](artifacts/2026-12-03-payment-acceptance-audit/console.log), [frontend](artifacts/2026-12-03-payment-acceptance-audit/frontend.log), [build](artifacts/2026-12-03-payment-acceptance-audit/build.log), [lint](artifacts/2026-12-03-payment-acceptance-audit/lint.log). Tests used disposable persisted fictional data. No application code or test fix was added in this acceptance audit.

One legacy direct-admin CLI sign-in returned 400 during setup; no password/account settings were changed. Merchant administrator coverage used the working console-to-engine identity and direct merchant-viewer coverage used the existing CLI identity. That failed sign-in is not presented as a verified standalone-admin authentication journey or a newly diagnosed product defect.

## Fresh screenshots

| Page / view | Desktop | Mobile |
| --- | --- | --- |
| Payments Overview | [Image](artifacts/2026-12-03-payment-acceptance-audit/desktop-overview.png) | [Image](artifacts/2026-12-03-payment-acceptance-audit/mobile-overview.png) |
| Transactions | [Image](artifacts/2026-12-03-payment-acceptance-audit/desktop-transactions.png) | [Image](artifacts/2026-12-03-payment-acceptance-audit/mobile-transactions.png) |
| Create Payment | [Image](artifacts/2026-12-03-payment-acceptance-audit/desktop-create-payment.png) | [Image](artifacts/2026-12-03-payment-acceptance-audit/mobile-create-payment.png) |
| Test Card Checkout | [Image](artifacts/2026-12-03-payment-acceptance-audit/desktop-checkout.png) | [Image](artifacts/2026-12-03-payment-acceptance-audit/mobile-checkout.png) |
| Payment Links | [Image](artifacts/2026-12-03-payment-acceptance-audit/desktop-payment-links.png) | [Image](artifacts/2026-12-03-payment-acceptance-audit/mobile-payment-links.png) |
| Refunds & Adjustments | [Image](artifacts/2026-12-03-payment-acceptance-audit/desktop-refunds.png) | [Image](artifacts/2026-12-03-payment-acceptance-audit/mobile-refunds.png) |
| Routing Policies | [Image](artifacts/2026-12-03-payment-acceptance-audit/desktop-routing.png) | [Image](artifacts/2026-12-03-payment-acceptance-audit/mobile-routing.png) |
| Inspection | [Image](artifacts/2026-12-03-payment-acceptance-audit/desktop-inspection.png) | [Image](artifacts/2026-12-03-payment-acceptance-audit/mobile-inspection.png) |
| Timeline | [Image](artifacts/2026-12-03-payment-acceptance-audit/desktop-timeline.png) | [Image](artifacts/2026-12-03-payment-acceptance-audit/mobile-timeline.png) |

## Preservation and acceptance boundary

[Financial fingerprints](artifacts/2026-12-03-payment-acceptance-audit/financial-preservation.json) match on all 12 audited tables, including 52 payment intents, 62 operations, 14 refunds, 3 approval requests, 74 journals and 148 entries. [Source fingerprints](artifacts/2026-12-03-payment-acceptance-audit/source-preservation.json) show zero changes to the 339 inspected source files. Authentication sessions, ordinary read-access history and governance request logs may be appended by legitimate audit reads; these are not financial-record changes.

The UI upgrade is supported by scoped sandbox acceptance evidence. F1, F2 and F3 remain **CONFIRMED DEFECT**, with no reproduced fix and no closure. Full installed write journeys remain **BLOCKED** by this audit's preservation boundary. Genuine provider operation, exhaustive security coverage and production readiness remain **NOT VERIFIED**. Live activation remains disabled. No changes should be inferred from this report.
