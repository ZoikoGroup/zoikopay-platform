# Disputes, chargebacks and provider connections — independent audit

Date: 3 December 2026. Scope: existing local sandbox; inspection and testing only.

## Conclusion

The persisted **simulated dispute exercise** works for its implemented scope. It is not a provider/network chargeback system and its outcomes do not move money or post chargeback journals. **Zoiko SIM is the only payment adapter registered in the running API and worker.** Stripe and Cashfree acquiring are prepared connectors, not connected payment providers. Cashfree SecureID and Sumsub have separate KYC runtime integration code, but neither is configured or externally validated here. Live readiness remains `NO_GO`.

No application source, installed financial records or installed dispute records were changed. Before/after fingerprints match across 16 tables; all 339 inspected source-file hashes are unchanged. Tests that needed writes used disposable fictional test databases.

## 1. Dispute controls

| Requirement | Result | Evidence and limit |
|---|---|---|
| Persisted original payment | PASS | `openDispute` locks and loads the tenant-scoped payment; migration has payment foreign key. |
| Eligible captured payment | PASS | Requires `SUCCEEDED` and captured amount greater than completed refunds. Uncaptured and fully refunded cases rejected in isolated tests. |
| Amount after completed refunds | PASS | BigInt captured minus completed refunds; 2,000 minus 500 yields 1,500 minor units. No arbitrary requested dispute amount. |
| Pending refund overlap | CONFIRMED GAP | Pending/unknown refund reservations are ignored when computing exercise amount. See finding D1. |
| Duplicate active cases | PASS | Payment row lock plus partial unique index for NEEDS_RESPONSE/UNDER_REVIEW; concurrent creation tested. |
| Idempotency | PASS | Endpoint/principal/tenant-scoped command replay; changed request with same key rejected. Creation and action replay checked. |
| Persistence | PASS | Installed case survived browser reload; isolated service recreation returned the same case/history. |
| Server transitions | PASS | Version check and row locking; respond/accept from NEEDS_RESPONSE, win/lose from UNDER_REVIEW. Late response rejected; acceptance remains allowed. |
| Independent outcome | PASS | Win/loss requires payops approver different from creator and responder. Viewer write and creator outcome attempts denied. |
| History | PASS within scope | Versioned history and outbox event written with action. Application DB role cannot update/delete/truncate dispute history; forced RLS on case/history. |
| Network chargeback lifecycle | MISSING | No provider case ingestion, network evidence submission or chargeback financial accounting. |

Installed evidence: one case `dp_01a22c2b2eb77d8fbc58703f7c59267d`, tenant `ten_northwind`, payment `pi_01a22c2b2b89728f8066f867a28c1b63`, USD 4,900 minor units, WON version 3, three history entries. Original payment remains SUCCEEDED. This is explicitly a simulator exercise, not proof of a real dispute. No active duplicate was found.

### Field inventory

| Field/workflow | Current implementation |
|---|---|
| Dispute/payment/merchant IDs, amount, currency | Persisted; current dispute schema USD-only. |
| Customer/order references | Not stored as first-class case fields. |
| Reasons | Four server-validated exercise reason codes. |
| Evidence | One `TESTEVIDENCE_...` reference; no case evidence upload or provider submission. |
| Deadline | Persisted default seven-day exercise deadline; not a network SLA. |
| Assignment, reviewer notes, mandatory decision reason | Missing. Creator/responder identities are not an assignment workflow. |
| Timeline | Version, actor, action and UTC time; no complete provider/evidence/financial case timeline. |
| Outcomes | WON, LOST, ACCEPTED; open NEEDS_RESPONSE and UNDER_REVIEW remain unresolved. No automatic network resolution. |
| Reload/search/status filter | Implemented; list capped at latest 100, filters client-side. No server pagination or operational sorting. |

## 2. Confirmed gaps and risk ranking

**D1 — Medium: refund reservation/dispute overlap policy is undefined.** In a disposable test, capture 2,000, completed refunds zero and an UNKNOWN refund reservation of 500 produced an exercise amount of 2,000 rather than unreserved balance 1,500. `openDispute` reads completed refunds only. This is a confirmed behavior and policy gap, **not demonstrated overpayment**: exercise events have `financial_effects:false` and finance does not post them. Before genuine disputes, approve how pending refunds, disputed exposure and refunds on active disputes interact; do not blindly equate network dispute amounts with locally available refunds.

**D2 — High blocker for genuine chargebacks: no external case or financial lifecycle.** Provider case authenticity, network references, fees, reserved funds, debit/reversal journals, dispute reconciliation and authoritative outcome ingestion are absent. Existing exercise outcomes must not be relabelled as genuine chargebacks.

**D3 — High blocker for external acquiring: connectors are not runtime integrations.** Neither Stripe nor Cashfree PG implements the registered execution adapter path, durable provider webhook intake and finance/reconciliation integration. Adding credentials alone cannot complete this.

**D4 — Medium operational gap: incomplete case management.** No independent case assignment, notes/decision reasons, multi-document evidence, deadline escalation, network submission history or server-paginated queue. History is protected by DB role grants, but direct permitted case updates are not coupled to history by a database trigger; service-level transactions currently provide that coupling. This is a defense-in-depth observation, not a reproduced public API history bypass.

**D5 — External validation blocked.** Runtime credential presence checks and recorded provenance show no genuine external sandbox evidence. Mock transport tests establish local behavior only.

No newly reproduced financial double-spend or public cross-tenant access defect was established by this audit. Existing broader audit findings are not closed by these test results.

## 3. Provider-by-provider status

| Provider | Adapter implemented | Registered/runtime | Credentials and authorization | Genuine external sandbox evidence |
|---|---|---|---|---|
| Zoiko SIM | Yes | API and worker payment engine | Local simulator configuration; not acquiring authorization | N/A — simulator only; local health checked |
| Stripe test Checkout | Prepared create/retrieve/signature helper | Exported, not registered or connected | No runtime Stripe credentials demonstrated | None demonstrated |
| Cashfree PG acquiring | Prepared INR hosted create/retrieve/signature helper | Exported, not registered or connected | No runtime PG credentials demonstrated | None demonstrated |
| Cashfree SecureID | Yes, KYC requests/result mapping/recovery | KYC runtime only; not payment engine | Configured=false; authorized tenant/fixture lists empty | Zero persisted external attempts/receipts |
| Sumsub | Yes, hosted KYC/session/status/callback pipeline | KYC runtime only; not payment engine | Configured=false; no signing/webhook credentials | Zero persisted hosted sessions/callbacks/receipts |
| CKYCR | Consent/policy preparation | Retrieval disabled, not an implemented retrieval transport | Reporting-entity authorization/access required | None; BLOCKED_NOT_AUTHORIZED |

API and worker configuration were checked for presence only; no secret values were disclosed. KYC private encryption key file exists. This does not establish provider credentials or entitlement validity.

### Operations and recovery

| Provider | Signatures/authenticity | Capture/refund/inquiry | Recovery | Reconciliation |
|---|---|---|---|---|
| SIM | Registered signed webhook endpoint, timestamp, durable inbox and deduplication; shared local adapter authentication | Automatic capture, refund, inquiry and simulated authentication | Stable attempt references, unknown handling, lookup, bounded recovery and conflicting evidence holds | Synthetic PSP/bank workflow only |
| Stripe | Raw-body HMAC/timestamp/test-event helper; no registered Stripe inbox | Hosted Checkout create/retrieve; no integrated capture/refund methods | Unknown transport surfaced; durable runtime recovery not connected | Not integrated |
| Cashfree PG | Raw-body HMAC/timestamp helper; no registered acquiring inbox | Hosted card order create/retrieve; no integrated capture/refund methods | Unknown order outcomes surfaced; runtime recovery not connected | Not integrated |
| SecureID | Client authentication, optional configured 2FA, tenant/fixture/consent gates | Financial operations N/A; supported KYC product requests/status lookup | Persisted attempts, bounded retries; supported PAN/bank lookup recovery, unavailable/unknown not Passed | Financial reconciliation N/A |
| Sumsub | Signed requests and registered raw signed callback validation, sandbox binding and replay controls | Financial operations N/A; hosted applicant/session and status query | Persisted sessions, generation/lease controls, bounded polls, safe create recovery, callbacks prompt authoritative refresh | Financial reconciliation N/A |
| CKYCR | Not externally validated | Not available | Not available | N/A |

SecureID supports product/input-dependent PAN, GST, business, bank, identity, liveness and face-match checks in code. Sumsub maps entitled check-specific identity/business/address/ownership/director/authority/sanctions/document-authenticity and related results. An overall provider GREEN is not sufficient for every required check. External result receipts, current consent, application/evidence binding and provenance are enforced separately. None is proven operational externally in this installation.

Provider requirements were cross-checked against official [Stripe webhook documentation](https://docs.stripe.com/webhooks), [Stripe API versioning](https://docs.stripe.com/api/versioning), [Cashfree Create Order](https://www.cashfree.com/docs/api-reference/payments/latest/orders/create-order), [Cashfree webhook idempotency](https://www.cashfree.com/docs/payments/online/webhooks/webhook-idempotency), [Sumsub authentication](https://docs.sumsub.com/reference/authentication) and [Sumsub sandbox documentation](https://docs.sumsub.com/docs/test-in-sandbox). Documentation review is not proof of account authorization or successful requests.

## 4. Security and financial integrity

- Dispute writes require human OIDC merchant-admin or payops-approver access. Read roles are explicitly checked. Anonymous read returned 401; selecting another authorized tenant returned 404 for the original case. Forced RLS supplies a database boundary.
- Case commands use version checks, row locks and request replay protection. Duplicate active prevention has a database constraint, not only a UI check.
- History mutation permissions are denied to the application role; original payment remained unchanged through exercise actions.
- KYC configuration uses private regular-file/ownership/permission checks, separate secrets and sandbox allowlists. Biometric/media disclosure additionally requires scoped consent and approved fixtures. Actual external credential validity remains unverified.
- Stripe connector restricts test credentials and test objects; Cashfree acquiring is pinned to its sandbox endpoint. SecureID and PG credentials are separate products. Sumsub sandbox depends on its sandbox token and response/callback binding.
- Nine read-only financial invariant queries returned zero violations: currency journal balance; unique capture/refund source posting; successful-operation journals; capture totals; refund totals; refund/reservation limits; authoritative final refund evidence; simulator effect agreement; original charge remains Succeeded after refund.
- These checks do not establish genuine provider settlement or production security. No external provider webhook was received during this audit.

## 5. UI review and recommendations

The existing UI accurately labels exercises and prepared connections. Preserve that separation.

Dispute queue: add server pagination/filtering and sort; merchant/payment reference columns; due-soon/overdue indicators with timezone; assignee and actionable queue counts. Clearly title this workflow “Simulated dispute exercises” until network integration exists.

Case details: keep readable payment/amount summary; show refunded, reserved and disputed exposure with defined scopes. Add evidence versions, reviewer notes/decision reason, independent assignment and a chronological audit/provider timeline. Show network outcomes only when supported by authoritative provider evidence. Retain permission-controlled actions and conflict refresh behavior.

Provider cards: keep SIM health separate from external provider readiness. Show distinct adapter prepared, runtime registered, credentials configured, authorized sandbox verified and live disabled states. Add last genuine request/callback, failure reason, supported operation status and connection history when that data exists. Never substitute simulator latency for Stripe/Cashfree health. Keep secrets out of cards and responses.

### Browser screenshots

| View | Desktop | Mobile |
|---|---|---|
| Dispute queue | [Screenshot](artifacts/2026-12-03-disputes-provider-review/desktop-disputes.png) | [Screenshot](artifacts/2026-12-03-disputes-provider-review/mobile-disputes.png) |
| Case details/history | [Screenshot](artifacts/2026-12-03-disputes-provider-review/desktop-dispute-details.png) | [Screenshot](artifacts/2026-12-03-disputes-provider-review/mobile-dispute-details.png) |
| Provider Connections | [Screenshot](artifacts/2026-12-03-disputes-provider-review/desktop-provider-connections.png) | [Screenshot](artifacts/2026-12-03-disputes-provider-review/mobile-provider-connections.png) |

## 6. Tests and evidence

| Validation | Result |
|---|---|
| Core unit suite | 196 passed |
| API integration suite | 146 passed |
| Frontend suite | 180 passed |
| Console/BFF suite | 165 passed |
| Total | **687 passed** |
| Frontend build and lint | Passed; existing large-bundle advisory |
| Additional disposable database probes | Four passing groups: partial/full refunds, replay/persistence, independent loss/history, viewer denial; D1 overlap observation reproduced separately |
| Desktop/mobile | Six recorded passing checks; queue/detail filters and reload, provider truthfulness, KYC registry and anonymous denial |
| Read-only financial checks | Nine checks, zero violations |
| Preservation | 16 table fingerprints unchanged; 339 source hashes unchanged |
| Genuine external sandbox journeys | BLOCKED — no authorized runtime provider configuration/receipts |

The installed database contains one resolved WON exercise. Browser coverage therefore does not demonstrate every lifecycle status on installed records; isolated tests cover open, review, accept, lost, deadline, concurrency, eligibility and duplicate paths. External connector unit tests use mock transports and do not count as genuine provider sandbox verification. No permanent regression tests were added because implementation was not authorized.

Evidence: [browser/API results](artifacts/2026-12-03-disputes-provider-review/browser-api-results.json), [extra isolated probes](artifacts/2026-12-03-disputes-provider-review/isolated-probes.json), [database/provider inventory](artifacts/2026-12-03-disputes-provider-review/inventory.json), [financial checks](artifacts/2026-12-03-disputes-provider-review/financial.json), [preservation](artifacts/2026-12-03-disputes-provider-review/preservation.json). Test logs: [unit](artifacts/2026-12-03-disputes-provider-review/unit.log), [API](artifacts/2026-12-03-disputes-provider-review/api.log), [frontend](artifacts/2026-12-03-disputes-provider-review/frontend.log), [console](artifacts/2026-12-03-disputes-provider-review/console.log). Config evidence records presence flags only: [API](artifacts/2026-12-03-disputes-provider-review/api-config-presence.json), [worker](artifacts/2026-12-03-disputes-provider-review/worker-config-presence.json).

## 7. Actual code paths inspected

- `modules/execution/src/application/service.ts`: disputePermission, disputes, dispute, openDispute, actOnDispute; idempotency and provider restriction.
- `db/pilot-migrations/0018_sandbox_disputes.sql`: case/history schema, constraints, RLS and grants.
- `apps/api/src/app.ts`: dispute routes, provider health/readiness and adapter construction.
- `apps/worker/src/main.ts`: worker adapter construction.
- `backend/src/routes/engine.ts`: console proxy routes and authorization.
- `frontend/src/pages/PaymentWorkspaces.tsx`: DisputesWorkspace and provider connection presentation.
- `modules/finance/src/application/service.ts`: accepted financial events and journal effects.
- `modules/execution/src/infra/sim-adapter.ts`, `stripe-checkout.ts`, `cashfree-checkout.ts`; `public/index.ts` exports.
- `modules/control/src/application/verification-config.ts`, `verification-sandbox.ts`, `cashfree-auth.ts`, `cashfree-products.ts`, `kyc-external.ts`, `kyc-managed.ts`, `sumsub-sandbox.ts`, `provider-proof.ts`, `kyc-governance.ts`; `domain/kyc-policy.ts`.
- `apps/api/test/disputes.test.ts`, `managed-kyc.test.ts`, frontend workspace tests and connector unit suites.

Endpoints: GET/POST `/v1/disputes`; GET `/v1/disputes/:id`; POST `/v1/disputes/:id/actions`; GET `/v1/sandbox`, `/v1/providers/health`, `/v1/readiness`; SIM provider webhook and Sumsub verification webhook. Stripe and Cashfree acquiring signature helpers are not registered acquiring webhook routes.

## 8. Recommended order and dependencies

1. Approve the refund-reservation/dispute-overlap policy and regression criteria before changing amount behavior.
2. Improve exercise assignment, reasons, evidence references, deadlines and server pagination without introducing money effects.
3. Define the authorized acquiring runtime contract: provider registration, durable webhook inbox, authoritative amount/status mapping, unknown recovery and currency/ledger/reconciliation boundaries.
4. Obtain approved provider accounts, product entitlements, private credential mounts, fictional test fixtures and callback domains. SecureID and acquiring require separate access; Sumsub requires entitled levels and a separate callback secret; CKYCR requires authorized retrieval access.
5. With separate approval, wire and validate genuine provider sandbox journeys, including duplicate/out-of-order callbacks, crash recovery, refund limits and reconciliation. Preserve evidence of actual request/response references.
6. Implement genuine chargeback case/financial integration only against the approved provider contract and policy; independently validate financial effects before any later production review.

**Production readiness: NO_GO. Audit complete; implementation awaits approval.**
