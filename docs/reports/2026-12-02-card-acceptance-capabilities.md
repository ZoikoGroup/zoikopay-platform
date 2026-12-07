# Card acceptance and capability controls — 2 December 2026

## Outcome and boundaries

Separate payment-capability decisions and authenticated checkout testing are implemented on the existing Zoiko simulator. This is **not a complete externally connected Indian card-acquiring implementation**. No genuine provider sandbox payment was made. Live payments remain disabled.

The existing ledger, recovery, refunds, webhook delivery, reconciliation and KYC workflows were reused. Historical applications and evidence were retained. A single additive migration stores immutable payment origin (`API` or `WEB_CHECKOUT`); no historical approvals were rewritten.

## Implementation

### Merchant requests and independent decisions

- The existing encrypted application profile persists `CARD_PAYMENTS`, `WEB_CHECKOUT` and `CROSS_BORDER`. Multiple selections are allowed. The onboarding explanation describes credit/debit cards, website checkout and international acceptance in plain English.
- The API returns separate requested/decision/activation information for each capability. Requested, Under Review, Approved, Restricted and Rejected are separate from provider authorization and live activation. An unselected capability is Not Requested.
- `POST /v1/merchant_applications/{application_id}/capabilities` accepts the current application version, capability, status and mandatory reason. The authenticated console proxy explicitly permits this route; tenant scope and roles are checked again by the payment backend.
- Independent approvers can record versioned decisions. Makers cannot decide their own application. Draft approval, unrequested capabilities, stale versions and invalid roles/tenant access are refused. Idempotent replay returns the original decision.
- Decisions are persisted in the existing append-only KYC history with actor, reason, submission version, simulator-only scope and explicit `live_enabled:false`. They also appear in decision history. A separate eligibility reevaluation event is recorded.
- KYC approval alone does not enable card execution. Approval requires current bound KYC evidence, valid checks and provider proof where applicable. Legacy reverification holds remain effective. New KYC submissions invalidate old capability decisions by submission binding.
- Cross-border approval is explicitly refused because acquiring authorization is not configured. Card/website approvals in this environment authorize only the local simulator; neither grants provider authorization.

### Execution enforcement and persistence

`ControlService.canExecute` now requires an explicit current Card payments decision for KYC-backed merchants. `WEB_CHECKOUT` requests additionally require a requested and approved website capability. Provider, market, currency, KYC, expiry, consent and legacy-hold controls remain in force.

Migration `0030_payment_channels.sql` adds a default-API channel and an immutable-channel trigger. Existing payment records remain API-originated. The channel is saved on creation and returned in payment records, so confirmation, customer-authentication completion and worker dispatch use the original channel when rechecking eligibility. Existing narrowly seeded simulator fixtures retain their pre-existing exemptions; no new exemptions were introduced.

### Checkout UI

Open **Payments → Test card checkout**, or `/payments?view=checkout`.

This is an **authenticated integration test screen**, not a public customer checkout or a connected provider-hosted card form. It supports fictional credit/debit success presets, decline, authentication, timeout/recovery and unknown-result scenarios. USD is the existing simulator currency.

The screen creates and confirms actual persisted simulator payments through existing APIs, polls boundedly, shows backend statuses, supports explicit test authentication and links to transaction history. Creation, confirmation and authentication use separate stable command keys. After an uncertain response, the same frozen request and key are retried; a confirmation retry does not create another intent. These keys are held for the mounted workflow; durable merchant integration keys must be retained on the merchant server across browser reloads.

No PAN/card-number, CVV, OTP or card authentication fields are collected by this screen. Credit and debit labels exercise the same simulator and do not establish a real card's funding type. Processing, pending or unknown responses are not displayed as successful payments. No checkout return page is treated as payment evidence.

### Provider preparation

Existing `StripeCheckoutConnector` was audited and retained. It has test-only session creation/inquiry, exact amount/tenant/payment binding and signed-event verification, but is not registered as the payment engine's processor.

A separate `CashfreeCheckoutConnector` is prepared for Indian domestic hosted checkout:

- Fixed `https://sandbox.cashfree.com/pg` host; sandbox-only configuration.
- API version `2026-01-01`, separate Payment Gateway credentials, stable UUID idempotency key and stable order reference.
- INR amount conversion and provider amount/currency/customer/order binding.
- Provider-issued payment-session handling and card-only `cc,dc` order options.
- Exact HTTPS return-origin allowlist; redirects refused on outbound API calls.
- Order inquiry; active orders remain pending; expired/terminated order statuses and uncertain transport/throttled responses remain unknown until payment-attempt evidence establishes an outcome.
- Constant-time raw-body HMAC webhook authentication with bounded payload and timestamp tolerance.

This connector is **not runtime-registered**. Its webhook function authenticates bytes only; it does not provide a durable inbox or make financial updates. Offline test transports are explicitly test fixtures, not evidence of provider access. Provider Connections displays this limitation.

## Existing functions reused and regression-tested

The existing SIM backend supplies payment creation/confirmation, automatic capture, test authentication, inquiry, duplicate-command protection, signed/deduplicated simulator webhooks, refunds, timeline, double-entry journals, synthetic settlement records and reconciliation. The broad integration suite covers declines, timeouts, delayed/duplicate/stale callbacks, refunds, financial immutability and reconciliation. API keys are created once and revoked through existing tooling; replacement uses create-plus-revoke, not a newly introduced atomic rotation API.

## External blockers and unfinished runtime work

| Item | Status / exact blocker |
| --- | --- |
| Cashfree Payment Gateway account | No authorized merchant/platform sandbox account or Payment Gateway App ID/secret supplied. SecureID KYC credentials are different credentials and cannot be reused. |
| Hosted card entry | Requires provider sandbox access, approved checkout domain, provider-issued payment sessions and approved fictional fixtures. No provider SDK is loaded or connected here. |
| Genuine provider test transactions / 3DS | Not executed. Provider-approved cards and entitled test account are required. Local test authentication is not a real 3DS challenge. |
| Cashfree runtime checkout | Connector preparation is complete; durable session/order/attempt registration, provider-specific webhook inbox/deduplication and recovery-worker wiring are still required before exposing it. Credentials alone do not activate these. |
| INR financial pipeline | Existing engine/ledger/legal cells are constrained to SIM/USD. Enabling INR end-to-end requires reviewed additive currency/provider changes and regression validation; these restrictions were deliberately preserved. |
| External capture/refunds/reconciliation | Not integrated. Provider evidence must be mapped into the existing economic ledger model, capture/refund controls and settlement reconciliation before authorization. |
| Merchant acquiring authorization | Each merchant/platform relationship needs the provider's authorization; Zoiko capability approval cannot substitute for it. |
| Cross-border | Restricted; separate provider/compliance authorization unavailable. |
| Live / production | Disabled and not production ready. No real card or real merchant data used for tests. |

## Official references researched

- [Cashfree hosted web checkout](https://www.cashfree.com/docs/payments/online/web/redirect): merchant account, credentials, domain whitelisting, server-created payment session and hosted client checkout.
- [Cashfree Create Order](https://www.cashfree.com/docs/api-reference/payments/latest/orders/create-order): INR order fields, card methods, API version and idempotency header.
- [Cashfree webhook signatures](https://www.cashfree.com/docs/payments/online/webhooks/signature-verification) and [idempotency](https://www.cashfree.com/docs/payments/online/webhooks/webhook-indempotency): signature input uses timestamp and unmodified raw request bytes; reliable event processing needs persisted payment-attempt identity.
- [Cashfree refund API](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/create-refund): provider refunds require explicit order/refund references; runtime refund integration remains pending.
- [Stripe hosted checkout](https://docs.stripe.com/checkout/quickstart): server-created sessions and provider-hosted collection. Existing connector retained.
- [RBI-authorized payment systems](https://www.rbi.org.in/Scripts/PublicationsView.aspx?id=12043): provider authorization is distinct from Zoiko's own permission decisions.

## Principal implementation paths

- `modules/control/src/application/payment-capabilities.ts`: projection, approval integrity and execution decision lookup.
- `modules/control/src/application/kyc.ts`: capability command and immutable audit production.
- `modules/control/src/application/service.ts`: payment-eligibility enforcement.
- `modules/execution/src/application/service.ts`: persisted channel and unchanged financial execution paths.
- `modules/execution/src/infra/cashfree-checkout.ts`: prepared external sandbox connector.
- `apps/api/src/app.ts`, `backend/src/routes/engine.ts`, `packages/contracts/openapi.yaml`: strict API and authenticated console proxy.
- `frontend/src/pages/PaymentCapabilities.tsx`, `MerchantOnboarding.tsx`, `CardCheckout.tsx`, `EngineWorkspace.tsx`, `PaymentWorkspaces.tsx`: merchant decisions, checkout testing and transparent provider readiness.

## Validation

Results below distinguish local simulation and offline fixtures from genuine provider sandbox transactions. No test result in this report establishes production readiness or genuine provider connectivity.

### Automated results

- **166 unit tests passed**, including seven Cashfree connector tests with fictional offline transports: `/private/tmp/card-unit-tests.log`.
- **127 API/database integration tests passed** across six files: `/private/tmp/card-integration-final.log`. These include independent capability approval, request persistence, stale versions, tenant/maker rejection, idempotent decisions, Card versus Website execution gates, cross-border refusal, and the existing financial/recovery regressions.
- **150 frontend tests passed**, including checkout retries, authentication, read-only access, exact amount conversion, no raw-card entry, stale-response isolation, held-payment handling, activation-summary restrictions, capability UI and multi-selection persistence: `/private/tmp/card-ui-tests-final.log`.
- **163 console-backend tests passed**: `/private/tmp/card-bff-tests.log`.
- API/worker TypeScript compilation, frontend and BFF builds, frontend/BFF/core lint, module import boundaries and whitespace checks passed. Vite's existing large-chunk advisory remains non-blocking.
- Read-only audit: **all 24 original legacy approvals remain held and payment-ineligible**. Evidence: `/private/tmp/card-legacy-audit.log`, `.sandbox/validation/kyc-legacy-eligibility-proof.json`.
- Rebuilt and started the local API/worker; both healthy. Migration 0030 applied additively. Logs: `/private/tmp/card-runtime-build.log`, `/private/tmp/card-runtime-up.log`.

**Externally sandbox-verified: none.** The local simulator and injected provider fixtures do not demonstrate connectivity, provider authorization, genuine 3DS or real settlement. Production readiness remains blocked by the items above and the separately recorded existing KYC provider-recovery limitations.


### Browser evidence

The browser onboarding journey created fictional TEST-reference evidence, completed verification and independent KYC approval, confirmed that KYC alone had not enabled capabilities, and recorded separate Card payments and Website checkout decisions. Browser testing caught and fixed stable accessible labels for capability selectors and the decision textarea.

The merchant-owner console persona correctly refused the payment-operations route under existing RBAC. No extra permissions were granted. The checkout continuation used the pre-existing authorized `ops.agent` payment-operations persona in `ten_northwind` with that same approved fictional application.

`scripts/pilot/card-checkout-browser-smoke.mjs` passed four browser outcomes: credit success, debit success, decline, and test authentication followed by success. Responsive 390px layout and absence of browser exceptions passed. Evidence: `/private/tmp/card-checkout-followup.log`, `.sandbox/card-checkout-browser/checkout-result.json`, and `checkout-*.png` in that directory. These are **SIM transactions only**, not provider-approved card journeys.

The KYC header now keeps payment activation Restricted until the backend reports an explicitly enabled capability; KYC status alone is insufficient. The checkout also suppresses unqualified success and replacement-purchase actions when the backend flags a payment as under review.

### How to validate locally

1. Merchant owner: request Card payments and, if needed, Website checkout; supply the required website and KYC evidence.
2. Independent KYC reviewers: finish checks and the existing recommendation/checker approval.
3. Authorized capability approver: open **KYC → 4. Compliance review → Payment capability approvals**, then record each separate simulator decision with a reason. Cross-border cannot be approved in this environment.
4. Authorized payment operations/developer role: open **Payments → Test card checkout**. Use the merchant ID from the saved application and a fictional order reference. Test a preset, then inspect Transactions, timeline and refunds using existing tools.
5. For genuine hosted card entry, resolve the external and runtime blockers above. Do not enter real card data or treat local test success as provider/acquirer authorization.
