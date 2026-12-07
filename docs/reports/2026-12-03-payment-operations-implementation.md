# Zoiko Pay payment operations implementation and validation

3 December 2026 · Local sandbox · Zoiko SIM · USD

The seven Payment Operations workflows now use the existing payment engine, tenant database, KYC eligibility service and Finance ledger. Payment links, refund approvals and routing policies are persisted workflows. Processing, unknown outcomes, approvals and actual simulator success remain separate states.

This is a simulator implementation. It does not establish connectivity to Stripe, Cashfree acquiring or any card network. Live payments remain disabled, and production readiness is **NO GO**.

## Baseline and preserved functionality

The [baseline implementation matrix](2026-12-03-payment-operations-baseline.md) records the original gaps. The audit inspected ExecutionService, the evidence reducer, SimAdapter, Control eligibility and capabilities, Finance posting/corrections/settlement/reconciliation, API and console routes, OpenAPI contracts, migrations and payment screens.

The existing engine continues to own intent creation, charge/refund attempts, provider references, signed callbacks, unknown-outcome recovery and financial events. The existing Finance module continues to own capture/refund journals, approved reversals, settlement and bank reconciliation. No second payment engine or ledger was introduced.

Existing KYC applications, documents, decisions, maker-checker controls and all 24 legacy payment-ineligibility holds were preserved. Browser testing used the pre-existing fictional `mer_demo` simulator fixture; its sandbox exemption is not KYC approval and does not grant live authority. No new local KYC exemption was created.

## Module results

| Module | Status | Implemented behavior |
| --- | --- | --- |
| Payments Overview | IMPLEMENTED AND TESTED | Full filtered database totals, ten KPI cards, status/search/merchant/date filters, filtered transaction links, timestamps and paginated recent activity. Unknown outcomes are counted separately from success and expected customer-authentication challenges. |
| Create Payment | IMPLEMENTED AND TESTED | Tenant-authorized merchant choices; precise major-to-minor USD input; invoice/customer/purpose/metadata persistence; controlled simulator scenarios; stable retry keys; backend KYC eligibility and duplicate-reference protection. |
| Transactions | IMPLEMENTED AND TESTED | Server search/filter/sort, cursor pagination, full matching count, authoritative details, confirmation/cancellation/authentication controls and inspection of attempts, evidence, callbacks, merchant deliveries, routing, refunds, timeline, ledger and settlement. |
| Test Card Checkout | IMPLEMENTED — SANDBOX ONLY | Existing credit/debit simulator presets retained; expiring intent/merchant-bound sessions; simulated authentication, decline, timeout and recovery. Raw card numbers and CVV are not collected. |
| Payment Links | IMPLEMENTED — SANDBOX ONLY | Fixed-amount drafts, activation, cancellation/disablement, expiry, payment limit, partial/paid lifecycle, secure hosted simulator checkout, linked intents and append-only history. Redemption reuses the existing creation/confirmation engine. |
| Refunds and Adjustments | IMPLEMENTED AND TESTED | Refund queue, full available and partial refund requests, reservation-aware balances, reasons/internal references, independent approval, provider references, recovery and ledger posting. Finance adjustments reuse approved journal reversals and have separate controls. |
| Routing Policies | IMPLEMENTED — SANDBOX ONLY | Draft edits, deterministic matching, priority/effective dates/amount/merchant conditions, independent approval, activation/retirement, tests, exact policy snapshots and decision explanations. Only configured SIM/card/USD/Demo Market routing is allowed. |
| Movement of funds | SIMULATED | Every successful financial journey used the explicitly labelled Zoiko SIM adapter. No real money moved. |

### Dashboard and transaction queries

`GET /v1/payment_summary` aggregates the entire matching history in PostgreSQL. It does not sum a returned page. Tests create 105 matching intents and verify totals beyond the former 100-row boundary. Stage 1 reference fixtures are excluded consistently from the new operational queries.

Transaction pages use keyset cursors bound to sort/direction, with bounded page sizes. Refund KPI periods use refund-request creation time; payment periods use intent creation time. Refund, link and routing operator queues explicitly disclose their latest-100 limits. Per-payment inspection retains the linked history rather than inventing aggregate totals from those queues.

### Duplicate prevention and payment states

Durable command idempotency remains scoped to tenant, actor and endpoint. A reused key with a different request is refused. Merchant/invoice references are serialized during creation and confirmation. A new request cannot create another active/succeeded intent for the same reference. Historical duplicate drafts are retained, but concurrent confirmations allow only one to enter processing.

The existing supported intent states remain `REQUIRES_PAYMENT_METHOD`, `REQUIRES_CONFIRMATION`, `PROCESSING`, `REQUIRES_CUSTOMER_ACTION`, `SUCCEEDED`, `FAILED` and `CANCELED`. A delayed non-final authentication event is ignored after a proven terminal outcome; contradictory final success/failure or mismatched money still creates a review hold. Unknown is an operation outcome; an uncertain intent remains processing rather than being relabelled as success or failure. Automatic capture is supported by SIM; separate manual authorization/capture and void are not claimed.

A new human-operator recovery command requires a reason and records an immutable request event. It only queries the original provider reference. It cannot submit a replacement charge, choose another provider or directly edit the payment status.

### Checkout and payment links

Checkout sessions expire after 15 minutes or at link expiry, whichever comes first. Sessions bind intent, merchant, link and redemption nonce. A lock on the link serializes reservations; replaying the same nonce returns the same intent. Processing, authentication and unknown outcomes retain capacity. Expired undispatched reservations can be replaced without freeing uncertain charges.

Public checkout accepts only its reservation nonce. Amount, currency, merchant, scenario and references come from the server-side link. Tampered fields, unavailable links, expired sessions and excess redemptions are refused. Creation, confirmation and dispatch retain backend eligibility checks.

Link tokens contain 256 random bits. The database stores a hash plus authenticated ciphertext protected by the existing private sandbox encryption key. Tokens travel in the URL fragment and `X-Link-Token` header, not query strings. The console proxy redacts that header, does not forward browser cookies/Authorization upstream, fixes the engine destination, enforces origin checks and rate limits, and returns uncached responses. Return configuration is limited to validated local paths.

Credit/debit presets exercise the same simulator and do not verify a card's funding type. A controlled insufficient-funds scenario is now available alongside success, decline, authentication, pending, timeout and unavailable-provider scenarios.

### Refund policy and financial integrity

Internal sandbox policy `SIM_REFUNDS_1` requires independent approval for refunds of **10,000 USD minor units or more**. This is an internal sandbox threshold, not a legal or RBI requirement. Smaller requests retain the existing immediate sandbox dispatch flow.

Approval requests reserve refundable funds. Approval rechecks capture, review holds, other unresolved refunds and remaining balance under the payment lock. Self-approval, stale versions and excessive refunds are rejected. Cancellation/rejection applies before dispatch; an uncertain provider refund cannot be manually converted to success or cancelled as though no effect occurred.

Provider evidence still determines final refund outcomes. Existing outbox processing posts balanced, unique-source capture/refund journals. Transaction inspection includes related correction reversals. Settlement and bank receipt remain independently evidenced through the existing Finance reconciliation flow; payment success does not imply settlement.

### Routing controls

Rules validate merchant scope, card method, USD, Demo Market, amount range, provider registration, required Control eligibility, priority and effective dates. Equal priorities use a stable policy-ID ordering. Changes require reasons; the creator and last editor cannot approve their draft. Confirmation stores the exact policy version and conditions against the operation.

The existing authorized SIM route remains the default when no custom rule matches. Explicit restriction policies deny matching requests. Unconfigured providers and fallback lists are rejected. Provider health is checked during routing tests; transport uncertainty in actual processing enters existing lookup/recovery rather than automatic failover.

## APIs and database changes

| API | Purpose |
| --- | --- |
| `GET /v1/payment_summary` | Full filtered totals. |
| `GET /v1/payment_merchants` | Tenant-scoped merchant choices; execution still rechecks eligibility. |
| `GET /v1/payment_intents` with filters | Paginated search, sort, status and attention/unknown queries. Existing no-query compatibility remains. |
| `POST /v1/payment_intents` | Extended persisted customer reference, purpose and metadata. |
| `GET /v1/payment_intents/{id}/inspection` | Attempts, evidence, callbacks, delivery results, routing, refunds, reservations, timeline, ledger and settlement. |
| `POST /v1/operations/{id}/recover` | Authorized, audited inquiry against the original provider instruction. |
| `GET /v1/refunds` | Refunds and approval queue with explicit sandbox policy. |
| `POST /v1/refund_requests/{id}/actions` | Independent approve/reject/cancel using a current version and reason. |
| `GET /v1/finance/corrections` | Existing journal correction records for Finance users. |
| `GET/POST /v1/routing_policies` | Policy inspection and draft creation. |
| `POST /v1/routing_policies/{id}/actions` | Draft update, independent approval, activation and retirement. |
| `POST /v1/routing_policies/test` | Eligibility/health-aware routing test with a persisted decision. |
| `GET/POST /v1/payment_links` | Link listing and draft creation. |
| `GET /v1/payment_links/{id}` | Secure checkout URL, linked payments and history. |
| `POST /v1/payment_links/{id}/actions` | Activation, cancellation or disablement. |
| `GET /public/v1/payment_links/{id}` | Safe public checkout configuration using a header token. |
| `POST /public/v1/payment_links/{id}/{redeem,confirm,authenticate,status}` | Bound checkout commands without arbitrary payment/merchant/amount input. |

Additive migration `0033_payment_operations.sql` adds seven tables: `refund_requests`, `routing_policies`, `routing_history`, `routing_decisions`, `payment_links`, `checkout_sessions` and `link_history`. It also adds intent metadata/timestamps, refund internal references, timeline actors and operation routing references.

New tables use forced tenant row security and narrow role grants. Histories, decisions and sessions reject modification/deletion through append-only triggers. Existing historical actors are explicitly labelled where they were not recorded; no actors were invented. No payment/KYC history was deleted and no production configuration was changed.

## Changed components

- Execution: `application/service.ts`, new query/routing helpers and domain validation/policy modules.
- Control: narrow payment-merchant and per-payment delivery queries; existing KYC execution guards retained.
- Finance: payment-linked journal/reversal inspection and existing correction listing; existing posting/reconciliation engines retained.
- API/contracts: authenticated and public routes, canonical OpenAPI and generated client/validator artifacts.
- Console backend: strict proxy additions, Finance refund-review access and public checkout boundary with token redaction.
- Frontend: `PaymentOperations.tsx`, `PublicPaymentCheckout.tsx`, targeted EngineWorkspace/App wiring and payment CSS. Existing CardCheckout remains in use.
- Regression tests: payment validation/routing, API integration, payment screens, existing workspace assertions and public console boundary.
- Browser runner: `scripts/pilot/payment-operations-browser.mjs`.

## Test evidence

| Check | Result |
| --- | --- |
| Core unit and property tests | 196 passed. |
| API integration with disposable PostgreSQL and the local simulator | 146 passed. |
| Frontend regression | 172 passed. |
| Console backend regression | 165 passed. |
| Total automated tests | **679 passed**. |
| Browser journey groups | 9 passed; 11 screenshots. |
| Backend/worker/simulator TypeScript builds | Passed. |
| Frontend production build and console type checking | Passed. |
| Core/frontend/console lint and module boundary checks | Passed. |
| Ledger audit | All 13 integrity checks passed. |
| Legacy KYC audit | All 24 original applications remain payment-ineligible. |
| Legacy approval metadata | Original approval actors, versions and timestamps preserved. |

Browser journeys cover creation/confirmation/ledger posting, declined checkout, simulated authentication, timeout recovery, public payment-link checkout, partial refund, independent refund approval, independent routing approval/activation/retirement, and overview/mobile navigation. The routing draft used an authorized CLI merchant-admin fixture; a different console operations user approved it. Refunds were requested by operations and independently approved through Finance.

The mobile test waits for the sidebar transition, verifies a 390-pixel page without horizontal overflow and checks opening/closing navigation. Screenshot capture disables animations.

Regression coverage also includes full-history counts beyond 100 rows, historical duplicate-reference concurrency, stable cursors, unsupported routing/fallback rejection, refund reservation limits, failed and unknown outcomes, expired checkout/link rejection, nonce replay/concurrent redemption, amount tampering, inquiry-only recovery permissions and exact decision snapshots. Existing callback, tenant isolation, ledger, KYC and maker-checker regression tests remain in the full suite.

Initial contract-schema, checkout-idempotency, read-permission, proxy-filter and stale-authentication-event regressions were corrected before the final passing runs. The initial restricted test attempt could not access Docker; the integration suite then ran successfully with local Docker access. No final automated test is failed or skipped. The frontend build retains a non-blocking large-bundle warning. The audit retains five governance records counted as non-RESOLVED: one assigned record, two resolved-with-hold records, and two open authentication-conflict records from browser runs before the stale-event correction. Existing records and holds were preserved rather than silently cleared. The corrected authentication journey explicitly waits for the delayed callback and verifies that it creates no new conflict.

[Validation summary](artifacts/2026-12-03-payment-operations/validation.json) · [Ledger audit](artifacts/2026-12-03-payment-operations/ledger-audit.json) · [Rebuilt runtime smoke](artifacts/2026-12-03-payment-operations/runtime-smoke.json) · [Browser results](artifacts/2026-12-03-payment-operations/results.json) · [Desktop overview](artifacts/2026-12-03-payment-operations/08-overview.png) · [Mobile overview](artifacts/2026-12-03-payment-operations/09-mobile-overview.png) · [Public checkout](artifacts/2026-12-03-payment-operations/05-public-checkout.png)

## Remaining scope and production blockers

| Capability | Status and dependency |
| --- | --- |
| Genuine acquiring-provider sandbox transactions | BLOCKED BY EXTERNAL DEPENDENCY. Authorized accounts, credentials, entitlements, approved domains and fixtures are unavailable. Prepared connector code is not proof of runtime connectivity. |
| INR and additional acquiring adapters | NOT IMPLEMENTED in the active engine/ledger. Requires provider normalization, accounting/settlement mapping and validation beyond supplying credentials. |
| Multiple-provider fallback | NOT IMPLEMENTED. Only SIM is registered; unsupported fallback is rejected safely. Unknown-outcome failover must remain prohibited. |
| Real credit/debit funding classification, manual capture and void | NOT IMPLEMENTED in SIM; requires applicable provider capabilities. |
| Variable-amount links and recurring billing | NOT IMPLEMENTED. Current links are fixed amount; no recurring mandates or scheduling are claimed. |
| External redirects | NOT IMPLEMENTED. Current return configuration allows local paths only. |
| Real settlement/payout and live funds | BLOCKED. Existing synthetic settlement/reconciliation and a draft financial oracle are not production banking evidence. |
| Live KYC/acquiring and release approval | BLOCKED. Existing provider authorization, independent readiness gates and legacy holds remain enforced. |

Only the local sandbox runtime was rebuilt. No services were purchased, live providers enabled or real card/merchant data introduced.

## Reproducing validation

Run the existing project commands from the repository root:

```sh
pnpm pilot:build
pnpm pilot:test
pnpm pilot:test:integration
npm --prefix frontend test -- --maxWorkers=1
npm --prefix frontend run build
npm --prefix backend test
npm --prefix backend run typecheck
pnpm pilot:lint
npm --prefix frontend run lint
npm --prefix backend run lint
node scripts/pilot/audit-transactions.mjs
node scripts/pilot/audit-legacy-kyc.mjs
```

Integration tests require Docker. Run the browser script with an installed Playwright module and Chrome, using `PLAYWRIGHT_MODULE` and `CHROME_EXECUTABLE` where needed. It deliberately creates fictional sandbox payment records and appends their history. It does not delete test history or alter KYC holds.
