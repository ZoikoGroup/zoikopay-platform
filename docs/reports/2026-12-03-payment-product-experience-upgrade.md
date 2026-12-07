# Payments product experience upgrade

3 December 2026 · sandbox only

The existing Payments implementation was enhanced in place. No replacement backend, payment workflow, database schema, API or state machine was introduced. The readable Payment Inspection financial summary was retained.

## Delivered

- Consistent page hierarchy, restrained green accents, card surfaces, typography, spacing, focus outlines and responsive layouts across Payments Overview, Transactions, Create Payment, Test Card Checkout, Payment Links, Refunds & Adjustments and Routing Policies.
- Existing workspace navigation now indicates the active page and respects existing routing/refund navigation permissions. Mobile navigation scrolls horizontally within its own region.
- Quick status filters with selected-state accessibility and a reset action. Existing search, merchant, UTC dates, status, sort, direction and server cursor pagination remain wired to the same query API.
- Outcome-mix analytics derived from the existing full filtered count endpoint. The succeeded/all-intents percentage explicitly includes drafts and in-flight records; it is not advertised as an acquiring-provider authorization rate.
- Captured and refunded amounts for the displayed page, labelled explicitly as current-page figures rather than full-history totals, settlement balances or available funds. BigInt accumulation and the established exact money formatter avoid floating-point financial display calculations.
- Transaction tables with readable wrapping, aligned monetary values, semantic status badges, separate refunded amounts and clear record counts. Full references remain available; IDs were not discarded or replaced by decorative placeholders.
- Guidance panels explaining creation, link activation, refund evidence and independently approved routing without changing command behavior.
- Existing inspection summary, refund history and evidence sections preserved. Status badges and the activity/recovery timeline received visual treatment. The original charge remains Succeeded after partial refund, with USD 200 captured / USD 150 refunded / USD 50 remaining in the checked fixture.
- Empty/error/loading/refresh behavior, permission checks, stale-command protections, confirmation flows, command keys and backend eligibility controls were retained.

## Architecture and functionality preserved

All financial requests still use the existing engine client and existing useCommand handler. No endpoint or request contract was added. Creation/confirmation, authentication, refund approval/completion, accounting reversals, links, routing lifecycle, ledger, reconciliation and recovery remain owned by the existing backend modules. No migration, service restart, provider setup or live-payment activation was performed.

Before/after hashes match for execution service, payment queries, finance service, API composition and BFF proxy. Whole-table content fingerprints match for all 12 sampled financial tables: payment intents, operations, refunds, refund requests, provider attempts/evidence, callback inbox, journals, journal entries, settlement lines, bank lines and reconciliation matches. Counts include 52 intents, 62 operations, 14 refunds, 3 refund requests, 74 journals and 148 journal entries.

Browser checks used installed fictional sandbox records and read-only financial requests. Regression integration tests exercised financial writes only in their disposable databases. No installed payment/refund record was created or modified for screenshots.

## Files changed in this task

| File | Presentation change |
| --- | --- |
| frontend/src/pages/PaymentExperience.tsx | Small shared presentation components: navigation, guidance, status, count analytics and page amounts |
| frontend/src/pages/PaymentExperience.test.tsx | Four regression cases for metric scope, exact amounts, navigation permissions and query-only filtering/reset |
| frontend/src/pages/PaymentOperations.tsx | Existing components enhanced with presentation panels, quick filters and exact display formatting; command logic retained |
| frontend/src/pages/EngineWorkspace.tsx | Scoped product style and existing workspace navigation presentation |
| frontend/src/pages/CardCheckout.tsx | Guidance panel only; checkout request lifecycle retained |
| frontend/src/pages/PaymentInspection.tsx | Existing original-status badge uses shared presentation; financial summary logic retained |
| frontend/src/styles/payment-operations.css | Scoped responsive product and inspection styling |

Existing unrelated worktree changes were preserved. This list describes this task, not the entire existing dirty worktree.

## Validation

| Check | Result |
| --- | --- |
| Core/backend unit suite | 196 passed |
| API integration suite | 146 passed |
| Console/BFF suite | 165 passed |
| Frontend suite | 180 passed, including four new tests |
| Total | **687 passed** |
| Frontend production build | Passed; existing bundle-size advisory remains |
| Frontend lint | Passed |
| Console typecheck and API/worker/simulator TypeScript build | Passed |
| Browser assertions | 17 passed; seven pages at 1512×982 and 390×844, quick filter/reset, inspection/timeline at both sizes |
| Browser runtime errors / financial writes | None / none |
| Installed financial records | All 12 table fingerprints unchanged |
| Inspected backend source hashes | Unchanged |

Backend regressions cover the existing lifecycle, idempotency, duplicate handling, partial/multiple/full remaining refunds, reservations, callback validation, recovery, links, routing approvals and financial controls. Passing suites establish regression evidence within their tested paths, not a claim that every possible production condition is covered. An initial restricted BFF test run could not use its HTTP listeners; the complete suite was rerun with local loopback access and passed. New test harness typing issues were corrected before the final passing production build.

Evidence: [browser results](artifacts/2026-12-03-payment-product-upgrade/browser-results.json), [financial preservation](artifacts/2026-12-03-payment-product-upgrade/financial-preservation.json), [backend preservation](artifacts/2026-12-03-payment-product-upgrade/backend-preservation.log). Test/build logs are in the same directory.

## Screenshot delivery

| Improved page / view | Desktop | Mobile |
| --- | --- | --- |
| Payments Overview | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/desktop-overview.png) | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/mobile-overview.png) |
| Transactions | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/desktop-transactions.png) | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/mobile-transactions.png) |
| Create Payment | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/desktop-create-payment.png) | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/mobile-create-payment.png) |
| Test Card Checkout | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/desktop-checkout.png) | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/mobile-checkout.png) |
| Payment Links | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/desktop-payment-links.png) | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/mobile-payment-links.png) |
| Refunds & Adjustments | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/desktop-refunds.png) | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/mobile-refunds.png) |
| Routing Policies | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/desktop-routing.png) | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/mobile-routing.png) |
| Payment Inspection | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/desktop-inspection.png) | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/mobile-inspection.png) |
| Activity / recovery timeline | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/desktop-timeline.png) | [Screenshot](artifacts/2026-12-03-payment-product-upgrade/mobile-timeline.png) |

## Boundaries and remaining issues

No synthetic volume curve, unsupported provider health metric, fee estimate or fabricated settlement balance was added. A genuine time-series/full-history monetary dashboard would require a separately scoped analytics contract; current-page amounts and full filtered counts are clearly separated.

The previous independent audit's historical journal-link omissions and lack of a separate technical-data permission remain recorded in [the audit](2026-12-03-payment-inspection-independent-audit.md). This presentation task did not alter historical accounting links or backend authorization. Optional technical JSON retains its existing access behavior. These remain follow-up issues, not fixes claimed here.

The product still uses Zoiko SIM/USD. No real acquiring integration, real card entry or live activation is implied. No genuine external-provider sandbox transaction was attempted.

## Product references

Stripe's [Dashboard search documentation](https://docs.stripe.com/dashboard/search) informed resource-oriented search/filter clarity. Razorpay's [payment dashboard documentation](https://razorpay.com/docs/payments/payments/dashboard/) informed the relationship between payment details, refunds and settlement views. These were UX references, not imported implementations or claims of equivalent acquiring capability.
