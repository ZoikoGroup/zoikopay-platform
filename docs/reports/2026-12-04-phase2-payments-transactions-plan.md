# Zoiko Pay — Phase 2 Payments and Transactions audit and implementation plan

December 4, 2026 · **PLAN ONLY — implementation not authorized or started**.

Phase 1 is closed by the user's approval. Its reports, original findings, correction evidence and test artifacts are preserved without rewriting history. [SHA-256 manifest of 78 evidence/report files](artifacts/2026-12-04-phase2-plan/phase1-preservation.json); all hashes still match. [Source preservation](artifacts/2026-12-04-phase2-plan/preservation.json): 279 application/contract/migration files unchanged during this audit. Only this plan and audit artifacts were added.

## 1. Scope and boundaries

Complete and validate the **existing supported sandbox payment-to-transaction lifecycle**: creation, confirmation, simulated authentication, automatic capture, failure, undispatched cancellation, timeout/UNKNOWN recovery, signed incoming callbacks, merchant notifications, refunds, transaction history and financial inspection.

Reuse the current Execution, Finance, Control authorization, outbox/inbox, worker, query and UI implementations. Do not introduce another payment store, order engine, ledger or checkout system. `external_reference` remains the merchant's order/invoice reference; there is no new Orders module.

Do not change KYC policy, documents, evidence, decisions, legacy holds, Disputes or Provider Connections behavior. Do not register an acquirer, send provider requests, change credentials, remove SIM guards, enable production mode or move real money. Do not rewrite historical journal relationships, repost journals or rewrite historical financial statuses. Previously closed Phase 1 corrections are regression requirements, not work to rebuild.

**Completion boundary:** automatic capture is implemented today. Separate authorization/manual capture/void is unsupported by the current registered SIM adapter and operation schema. Phase 2 must test and truthfully expose that limitation rather than manufacture AUTHORIZED/CAPTURED states or a manual-capture button. A real manual-capture/provider extension requires separate scope and account authorization.

## 2. Current execution path and verified foundation

```mermaid
flowchart LR
 A[Create Payment or sandbox checkout] --> B[Console proxy / public checkout boundary]
 B --> C[Engine validation, tenant permissions and existing KYC eligibility]
 C --> D[Persisted intent and idempotency receipt]
 D --> E[Confirm: lock intent, validate reference and queue CHARGE]
 E --> F[Temporal worker and persisted provider attempt]
 F --> G[Registered SIM only]
 G --> H[Response / inquiry / signed callback]
 H --> I[Evidence reducer and append-only timeline]
 I --> J[Intent and operation result]
 I --> K[Transactional outbox]
 K --> L[Existing Finance posting / journal links]
 K --> M[Merchant webhook delivery]
 J --> N[Transactions / inspection / refunds]
 L --> N
```

| Component | Existing implementation to preserve | Current limit |
| --- | --- | --- |
| Creation/commands | `modules/execution/src/application/service.ts`: `create`, `createRecord`, `once`, `confirm`, `cancel`, `completeAuthentication`; `apps/api/src/app.ts` | SIM token, card method and USD only; cancellation only before dispatch. |
| Lifecycle | `modules/execution/src/domain/reducer.ts` | Intent states: REQUIRES_PAYMENT_METHOD, REQUIRES_CONFIRMATION, PROCESSING, REQUIRES_CUSTOMER_ACTION, SUCCEEDED, FAILED, CANCELED. Operation outcomes: PENDING, UNKNOWN, SUCCEEDED, FAILED. Refund outcome is independent. |
| Dispatch/recovery | Execution `process`, `inquire`, `observe`, `escalate`; `apps/worker/src/main.ts`, `workflows.ts` | Stable reference, dispatch lease, inquiry-before-safe-replay, bounded recovery/escalation. No demonstrated real Temporal crash/replay certification. |
| Incoming callbacks | Execution `webhook`, `processInbox`; SIM callback route | Timestamp/signature checks, durable inbox, event-ID deduplication/conflict detection. No real acquiring callback path. |
| Merchant notifications | Execution `emit`/`relay`; `modules/control/src/application/service.ts`: `queueEvent`, `deliverWebhooks`, `webhookDeliveries` | Existing signed, leased, bounded retries; missing several lifecycle event types and per-attempt operational history. |
| Refunds | Execution `createRefund`, `actRefund`, `refund(s)` | Integer limits/reservations, original success retained, separate approval above the existing internal threshold. Dispute overlap policy remains out of scope. |
| Finance | `modules/finance/src/application/service.ts`, `export-policy.ts` | Immutable balanced postings, reconciliation and historical read fallback retained. No automatic settlement inference from payment success. |
| Transactions | `modules/execution/src/application/payment-queries.ts`, `domain/payment-operations.ts` | Filtered list/counts, keyset cursors, inspection; pending approval requests not returned in inspection's refund history. |
| UI | `frontend/src/pages/PaymentOperations.tsx`, `PaymentInspection.tsx`, `CardCheckout.tsx`, `PublicPaymentCheckout.tsx`, `PaymentExperience.tsx` | Existing layouts retained; operational details and lifecycle coverage need completion. |
| Authorization | `backend/src/routes/engine.ts`, existing role catalog, `packages/contracts/src/transaction-access.ts` | Phase 1 business/technical projections and alternate-path coverage must remain intact. |

Existing tables reused: `execution.payment_intents`, `operations`, `provider_attempts`, `provider_evidence`, `idempotency_records`, `timeline`, `outbox`, `webhook_inbox`, `webhook_conflicts`, `refunds`, `refund_requests`, `checkout_sessions`, `payment_links`, `link_history`; `control.webhook_endpoints`, `webhook_deliveries`; existing Finance journals/entries/links/seals/matches and audit records. Proposed additions below are **not existing tables**.

## 3. Exact remaining gaps and severity

Severity measures impact within the stated scope. A missing feature is distinguished from a reproduced defect. No P0 financial-corruption defect was reproduced by this audit.

| ID | Severity / classification | Actual evidence and impact | Planned treatment |
| --- | --- | --- | --- |
| P2-01 | **High — reproduced recovery workflow gap** | Disposable test: UNKNOWN → escalated → authoritative SIM SUCCEEDED; persisted `recovery_escalated=true`, `conflicted=false`, payment SUCCEEDED and not under review, yet `financialHold()` remains true. `observe` never closes the escalation; `financialHold` tests the historical flag without a closure record. Generic case resolution deliberately leaves payment evidence unchanged. Tenant finance operations can remain blocked after recovery. Installed dataset currently has zero escalated UNKNOWN operations. | Define and implement a separately authorized, evidence-bound operational resolution. Preserve historical escalation and independent review; never auto-release conflicts, KYC or legacy holds. |
| P2-02 | **Medium — confirmed missing lifecycle notifications** | `observe` emits success and UNKNOWN; `cancel` logs only. No dedicated failed/cancelled/action-required/refund-failed merchant event contract. Installed data has 4 failed payments and no terminal failure event for any of them. | Add versioned nonfinancial lifecycle events on future transitions only; existing success events/effect keys remain unchanged. Never replay historical failures as new events by default. |
| P2-03 | **Medium — confirmed incomplete refund inspection** | `inspectPayment` returns `execution.refunds` only; it accounts for `refund_requests` in reserved balance but does not return those pending/rejected/cancelled approval records. UI can report no refund history while approval reserves funds. Current installed requests happen to be approved, so a pending installed screenshot is not claimed. | Add a distinct approval-request history alongside actual refund operations, with exact reservation/decision/outcome meanings. No threshold, reservation or approval policy change. |
| P2-04 | **Medium — reproduced API filter-validation gap** | `GET /v1/payment_intents?limit=1&unknown=not_a_boolean` returns 200 with `unknown=false`; `provider=NOT_REGISTERED` is silently ignored and returns the same 45-intent tenant scope. Current UI does not offer an external provider filter. | Publish an explicit query allowlist, reject invalid booleans and unsupported filters, and bind cursors to query scope. Do not invent provider choices or alter Phase 1 URL initialization. |
| P2-05 | **Medium — confirmed read-model limitation** | `/v1/payment_summary` returns counts/scope/periods, not full-filter captured/refunded/reserved sums. Existing table amounts are page amounts, correctly labelled; they are not defective full-history totals. | Add explicit integer-string, currency-scoped financial aggregates with documented payment-cohort versus refund-event period rules. Maintain separate payment/refund/settlement statuses. |
| P2-06 | **Medium — confirmed incomplete callback processing history; failure behavior needs reproduction** | `processInbox` selects unprocessed rows, applies observation, then marks processed in another transaction. A crash between those commits may repeat evidence/timeline; unmatched signed references are marked processed without an operation. Existing reducer/ledger protect financial deduplication. No installed corruption was observed. | First reproduce crash/parallel-worker/unmatched-reference paths. Add durable processing outcomes/leases/retries only for demonstrated gaps; preserve at-least-once delivery and exactly-once economic effects. |
| P2-07 | **Medium — confirmed notification recovery/readability gap** | Merchant delivery row retains attempts/latest status and fails at five attempts; no per-attempt table or authorized replay API found. Installed dataset has no merchant delivery rows, so successful live receiver delivery is not claimed here. | Record safe attempt history and provide bounded, authorized redelivery of the same immutable event after exhaustion. No endpoint, secret, provider connection or destination-policy changes. |
| P2-08 | **High readiness risk — unverified failure/concurrency path** | `completeAuthentication` calls the adapter before `once` saves/replays its response. SIM effects are idempotent, but durable auth-command reuse under concurrent retry/network interruption is not independently certified. Workflow tests mock Temporal APIs and `sleep`. | Reproduce first; preserve current implementation if tests prove it safe. Add a narrowly justified claim/recovery guard only for reproduced defects. Certify real Temporal replay/worker restart in isolated infrastructure. |
| P2-09 | **Medium — partial customer/inspection continuity** | Authenticated checkout command keys are in a React ref; public checkout retains a nonce but does not automatically restore the existing payment view after reload. Backend duplicate/reference protections already exist. Whole-lifecycle browser tests for all outcomes and approval/refund transitions are missing. | Resume the original payment safely after refresh; never create a replacement payment for UNKNOWN. Add identity-bound loading/refresh/error tests and business-safe recovery explanations. Do not restore raw `detail` to ordinary responses. |
| P2-10 | **High external/production dependency — blocked, deliberately excluded** | Runtime constructs SIM only and rejects non-SIM/production. Provider request type uses SIM test tokens; Stripe/Cashfree classes are staging hosted-session helpers, not full adapters. No environment/account-bound acquiring lifecycle is certified. | Document shared domain/environment boundaries and negative isolation tests; leave external providers and live dispatch disabled. No Provider Connections changes or acquiring registration in Phase 2. |

Evidence: [recovery reproduction](artifacts/2026-12-04-phase2-plan/recovery-probe.json), [read-only API validation probe](artifacts/2026-12-04-phase2-plan/query-probe.json), [installed lifecycle/event inventory](artifacts/2026-12-04-phase2-plan/lifecycle-db.json).

The recovery probe used a disposable database, a clearly labelled local SIM adapter and a fixture eligibility stub. It did not contact an external provider or change installed KYC/eligibility records. Its SUCCEEDED observation is synthetic sandbox evidence only. Missing-event counts demonstrate an absent contract, not lost posted money. These distinctions must remain in the implementation report.

## 4. Proposed implementation sequence — requires separate approval

### P2.A — Freeze contracts and reproduce remaining failure paths

- Preserve the 716-test Phase 1 baseline and its immutable report hashes; add regression cases reproducing P2-01/03/04 and the conditional P2-06/08 cases **before** changes.
- Approve the recovery-resolution decision rules, new nonfinancial event names, redelivery policy and exact summary period definitions. Unsettled policy stays blocked rather than silently encoded.
- Files: `packages/contracts/openapi.yaml`, generated contract files only after contract approval; existing sandbox/provider contract definitions and focused tests. No new order/payment provider registry.
- Database: none in this step. Exit: failing evidence is specific and reproducible; proposed changes demonstrably address it.

### P2.B — Complete operational recovery and callback consistency

- Keep `/v1/operations/{id}/recover` as inquiry-only, with stable operation/provider reference. Do not turn it into new dispatch or blind retry.
- Proposed additive `/v1/operations/{id}/recovery_resolution` command: proposal/independent approval against the current final evidence, operation, tenant and review version. Not a “mark paid” or “force Passed” command.
- Preserve escalation history. Treat its hold as closed only after the approved decision is still bound to current authoritative terminal evidence and no contradiction exists. Any unresolved operation/conflict still blocks tenant finance. Never clear `under_review`, `conflicted` or KYC/legacy restrictions through this command.
- Add callback worker claiming/recovery where the reproduced tests justify it. Keep unmatched signed callbacks traceable and nonfinancial, retry within a bounded window, then escalate instead of silently treating them as successfully applied. Duplicate callbacks may be received more than once but cannot duplicate economic effects.
- Files: `modules/execution/src/application/service.ts`, `application/payment-queries.ts`, `apps/api/src/app.ts`, `apps/worker/src/workflows.ts`, `apps/worker/src/main.ts` (payment activity/sweep only), `backend/src/routes/engine.ts`, existing permission catalogs only for the explicit payment command, contracts and payment/worker tests. No edits to the KYC loop or generic dispute/governance resolution behavior.
- Database: proposed D1, and conditional D2 below. Exit: UNKNOWN remains unresolved until evidence; independent recovery closure is auditable; real worker crash/replay tests demonstrate no duplicate charge/refund/posting.

### P2.C — Complete payment/merchant event delivery

- Add explicit documented events for failed/cancelled/action-required payments and failed refunds, bound to original intent/operation and trusted observation. Do not equate notification delivery with capture or settlement.
- Reuse transactional outbox, delivery leasing/signatures and stable event IDs. Finance must ignore non-economic notifications; success posting contracts stay unchanged.
- Add attempt history and an authorized, reasoned, idempotent redelivery command, proposed `/v1/webhook_deliveries/{id}/redeliver`. Reuse the saved event and approved enabled endpoint; no arbitrary payload or destination, no financial re-execution. Concurrent redeliveries cannot bypass the lease/retry budget.
- Read APIs: extend existing delivery list and add a safe delivery-attempt history read if needed. Existing technical permission protects diagnostics; ordinary users see safe delivery facts.
- Files: Execution event emission, `modules/control/src/application/service.ts` **merchant payment-delivery functions only**, `apps/api/src/app.ts`, proxy allowlist, payment event contracts, inspection UI/tests. No provider/KYC connection configuration or webhook-secret management redesign.
- Database: proposed D3 below. Exit: success/failure/auth/cancel/refund events are consistent; invalid signatures never count; five-attempt exhaustion and approved recovery are visible and tested.

### P2.D — Finish transaction and refund inspection

- Extend existing inspection with separate approval-request records, refund attempts, safe failure/recovery reason codes, callback application outcomes and delivery attempts.
- Preserve captured/refunded amounts, reservation arithmetic, historical journal fallback and independent refund status. An approval is not a completed refund; UNKNOWN reserves funds; failed refunds do not increase refunded totals.
- Improve filter validation and cursor scope without rebuilding the table or changing historical records. Exact customer/channel filters may use already persisted fields; provider/method selectors must only offer registered, truthful values. Unsupported filters return a clear error.
- Add complete filtered financial summary strings. Document whether an amount is captured on selected payment intents or refunded in a selected refund-event period; never combine denominators/periods silently. Preserve page totals as page totals.
- Files: `modules/execution/src/domain/payment-operations.ts`, `application/payment-queries.ts`, associated tests; `frontend/src/pages/PaymentOperations.tsx`, `PaymentInspection.tsx`, `PaymentExperience.tsx`, `paymentUrlState.ts` and tests; API contracts. No Finance posting modifications are expected.
- Database: no new financial tables; use existing rows. Performance indexes only if EXPLAIN/load evidence justifies a separately reviewed additive migration. Exit: list, summary, refunds and inspection reconcile to the same scope and exact minor units.

### P2.E — Customer continuity and complete browser journeys

- Reuse `CardCheckout.tsx` and `PublicPaymentCheckout.tsx`. Persist/restore only non-secret payment identity and existing nonce binding where appropriate. A refresh retrieves the original result; it never silently creates a new order/payment.
- Test delayed/stale reads, loss of browser response after accepted command, repeated clicks, authentication retries and session expiry. Do not show an old payment's facts/actions under a new identity. Keep existing command keys/body frozen across uncertain retries.
- Customer success requires final server evidence and clear review state; success return URLs are not evidence. Explain failure, required action, processing, UNKNOWN, cancellation and expired checkout separately. No raw PAN/CVV/card fields.
- Files: existing checkout components and tests; `backend/src/routes/publicPayments.ts` only if a demonstrated public contract gap requires a narrow extension; no new provider checkout implementation.
- Database: normally none. Exit: desktop/mobile customer and operator journeys prove the same persisted financial outcome end to end.

### P2.F — Independent acceptance and stop

- Run the full suites, security matrix, financial audit, all 18 historical relationship checks, all 24 legacy denials, preserved-table fingerprints and real sandbox-worker failure drills.
- Report every item as implemented/tested, unverified or externally blocked. Require a reproduced failure, focused regression and retest before closing a defect. Passing aggregate tests alone is insufficient.
- Preserve evidence/screenshots and stop for review. No live activation or next-module work.

## 5. API change inventory

| Surface | Current API reused | Proposed additive impact |
| --- | --- | --- |
| Create/confirm/authenticate/cancel | `/v1/payment_intents`, `/{id}/confirm`, `/complete_authentication`, `/cancel` | Keep commands/identities. Fix only reproduced auth/retry defects; add precise documented safe result fields, not new terminal money states. |
| Read/list/summary | `/v1/payment_intents`, `/v1/payment_summary`, `/{id}`, `/inspection`, `/technical`, `/timeline`, `/settlement` | Strict filters/cursor scope; explicit integer financial aggregates; approval/recovery/event history. Existing technical boundary retained. |
| Recovery | `/v1/operations/{id}`, `/{id}/recover` | Inquiry remains inquiry. Separate proposed evidence-bound recovery-resolution command and read history. |
| Refunds | `/v1/refunds`, `/v1/refunds/{id}`, `/v1/refund_requests/{id}/actions` | Existing financial operations/permissions preserved; inspection/history includes approval requests. No dispute-related reservation policy change. |
| Provider callbacks | Existing SIM callback route `/webhooks/providers/sim` | Harden existing inbox lifecycle only. No new Stripe/Cashfree route or provider registry. |
| Merchant notifications | `/v1/webhook_deliveries` | Safe attempt history and tightly authorized redelivery route; original event ID/payload binding retained. |
| Checkout/links | Existing public `/public/v1/payment_links/{id}` inspect/redeem/confirm/authenticate/status; console `/api/v1/public/payment_links/{id}` proxy | Resume original checkout and test existing behavior. Do not change link sharing, destinations or permission policies without a reproduced defect. |
| KYC / Disputes / Connections | Existing APIs untouched | No change; regression guards only. |

API names not yet present are proposals, not implemented endpoints. Generate contracts and verify exact proxy/engine paths together after plan approval. Permission changes require an explicit narrow role matrix; technical permission never implies financial write or approval authority.

### Planned file allowlist and test ownership

These are proposed paths, not files changed by this audit. A file is touched only for its listed payment-specific purpose; a broader change requires an updated scope.

| Files | Purpose / condition |
| --- | --- |
| `modules/execution/src/application/service.ts`, `application/payment-queries.ts`, `domain/payment-operations.ts` | Recovery resolution, demonstrated auth/inbox defects, nonfinancial lifecycle events, strict filters and inspection/summary reads. Preserve existing posting inputs and state reducer semantics. |
| `modules/control/src/application/service.ts` | Merchant payment notification attempts/replay only; no KYC, identity, provider configuration or consent changes. |
| `apps/api/src/app.ts`, `backend/src/routes/engine.ts` | Existing/additive payment endpoints and backend authorization; no non-payment routes. |
| `backend/src/authorization/permissions.ts`, `frontend/src/types/api.ts` | Only if the approved recovery/redelivery role matrix needs new narrow permissions. No expansion of existing financial/KYC grants. |
| `packages/contracts/openapi.yaml`, `src/api.generated.ts`, `src/document.generated.ts`, `src/sandbox.ts`, `src/index.ts` | Approved additive read/event/command contracts and generation. Do not register a new provider or widen the SIM capability descriptor. |
| `apps/worker/src/main.ts`, `apps/worker/src/workflows.ts` | Payment recovery/callback scheduling only; existing KYC sweep unchanged. |
| `frontend/src/pages/PaymentOperations.tsx`, `PaymentInspection.tsx`, `PaymentExperience.tsx`, `CardCheckout.tsx`, `PublicPaymentCheckout.tsx`, `paymentUrlState.ts` | Existing page increments, safe history, scopes and checkout continuity. No layout rewrite or new KYC/Disputes/Connections UI. |
| `backend/src/routes/publicPayments.ts` | Conditional: only a reproduced original-checkout resume contract defect. |
| `apps/api/test/sandbox.test.ts`, `apps/api/test/upgrade.test.ts`, `modules/execution/src/domain/payment-operations.test.ts`, `modules/execution/src/domain/reducer.test.ts`, `packages/contracts/src/sandbox.test.ts`, `packages/contracts/src/transaction-access.test.ts` | Lifecycle/concurrency/database-upgrade/money/security regression evidence. Reducer production changes are not planned; extend its tests. |
| `backend/test/engine.test.ts`, `backend/test/publicPayments.test.ts` | Proxy/permission/tenant/public-token regressions. |
| `frontend/src/pages/PaymentOperations.test.tsx`, `PaymentInspection.test.tsx`, `PaymentExperience.test.tsx`, `CardCheckout.test.tsx`, `paymentUrlState.test.ts`; proposed `PublicPaymentCheckout.test.tsx` | Form/read/amount/status/retry/refresh/browser-resume tests. New test path explicitly proposed. |
| `apps/worker/test/workflows.test.ts`; proposed `apps/worker/test/temporal-recovery.integration.test.ts`, `vitest.pilot.worker-integration.config.mts` | Existing mocked logic regressions plus separately executed real Temporal integration harness. The new real-service suite must not silently replace mocks or be skipped by the normal API-only config. |
| Proposed `scripts/pilot/payment-lifecycle-browser.mjs` | Reproducible desktop/mobile journeys against isolated fictional records, with persisted IDs and screenshots. Fail closed if its disposable test target cannot be verified. |
| Proposed `db/pilot-migrations/0034_payment_lifecycle_recovery.sql` | D1/D3 additive history, if approved; 0034 is currently unused and must be rechecked before creation. Conditional D2 would require an explicitly reviewed follow-on migration, not an unannounced edit of an applied file. |
| `apps/worker/package.json`, `pnpm-lock.yaml` | Conditional only if a real Temporal test harness needs an approved testing dependency; no provider packages purchased or live clients added. |

No Finance posting service, generic governance/KYC/dispute implementation or provider connector file is on the planned edit list. If a reproduced defect requires any such change, stop and obtain a scope amendment first. Scope includes ordinary unit/API regression verification of those preserved components, not their redesign.

## 6. Database impact and migration gates

No migration was created or run during this planning audit. No existing financial or KYC row needs a backfill or rewrite.

| Proposed delta | Reason / minimum design | Gate and rollback compatibility |
| --- | --- | --- |
| **D1: append-only operation recovery-resolution records** | Existing `recovery_escalated` is historical and cannot represent an independent, evidence-bound closure. Proposed `execution.recovery_resolutions` links tenant/operation, current terminal evidence reference/digest, review revision, proposer/approver actions, reason, UTC timestamps and correlation reference. Tenant FKs, immutable history and one effective current approval required. | Only after P2-01 decision rules are approved. Reuse existing records if detailed schema review proves they can bind the same facts without altering KYC/dispute cases. Old code can ignore additive history and fail closed; never delete history on rollback. |
| **D2: callback processing metadata, conditional** | Existing inbox has payload/signature/processed timestamp but no claim/retry/failure classification. If crash/unmatched-reference tests confirm need: additive state/lease/attempt/next-at/error-code fields, or an append-only processing history linked to existing inbox. No raw credentials in errors. | Approve exact DDL after reproduction and validate upgrade from populated schema. Existing processed rows keep their evidence and timestamps; no synthetic callback backfill. |
| **D3: append-only merchant delivery-attempt/replay records** | Existing delivery holds latest status only. Proposed `control.webhook_delivery_attempts` binds tenant/delivery/event, attempt/lease identity, start/end, safe HTTP outcome and approved replay reason/actor. Unique attempt identity prevents duplicate history; no copied signing secrets. | Additive, least-privilege grants and tenant RLS. No endpoint/credential rewrite. Compatibility read fallback for older deliveries with no attempt history. |
| Query indexes, conditional | Existing payment/refund/approval/history queries may need indexes at larger scale. | Measure first; additive indexes only, no blanket schema refactor. |

All migrations must preserve posted journal immutability and seals, idempotency keys, original operation IDs, evidence, KYC histories and all legacy holds. Proposed D1–D3 are design deltas, not permission to apply unreviewed DDL or migrate production. Unknown migration scope requires an updated plan rather than silent expansion.

## 7. Sandbox/live architecture alignment without activation

Maintain one set of lifecycle rules, money arithmetic and authorization semantics; keep runtime environments isolated. The current runtime remains SIM/sandbox-only and keeps its production startup rejection.

The architecture contract must eventually bind every command, attempt, incoming callback, credential reference and economic effect to tenant + environment + provider/account + stable operation reference. Environment/account must come from trusted runtime/registered connection context, never an arbitrary browser flag. This is a design/negative-test requirement here, not a change to Provider Connections or permission to activate another provider.

Use separate deployments/databases, secret namespaces, provider accounts, callback signing keys, queues/inboxes and financial destinations for test versus live. Tests must reject live-shaped credentials, environment/account mismatches, unsupported currency/method/provider and test evidence presented as production assurance. SIM financial effects stay in the simulator/database; provider-sandbox receipts, if separately authorized later, remain test evidence with separate provenance.

**No production schema toggle, `livemode=true` switch, routing activation or automatic copy of sandbox approvals/data is proposed.** Real provider sandbox certification, manual capture, real 3DS, provider refund/reconciliation receipts and production readiness remain externally blocked/out of scope. No general provider abstraction rewrite is needed to complete the current SIM lifecycle.

## 8. Acceptance matrix and test strategy

| Journey | Required proof after approved work |
| --- | --- |
| Create | Positive integer amount, currency/merchant/reference validation; stable ID and replayed command; changed body/key conflict; current KYC/capability and tenant restrictions enforced. Intent creation alone has no capture journal. |
| Confirm / automatic capture | Duplicate/concurrent requests produce one CHARGE, provider instruction and capture effect; response loss reuses the same operation; amount/currency match authoritative SIM evidence. |
| Authentication | Action-required is not success; same-attempt concurrent retries and network interruption recover safely; stale callbacks cannot reverse final outcome; KYC suspension continues to block required paths. |
| Failure / cancellation | Decline is final only on authoritative evidence; failure notification is nonfinancial; pre-dispatch cancellation works, post-dispatch cancellation cannot pretend a void occurred. |
| Timeout / UNKNOWN | No replacement charge, no invented failure/success; stable inquiry reference; pending reservation retained; bounded retries/escalation; late final evidence plus independent resolution closes only the appropriate operational hold. |
| Recovery integrity | Self-approval, missing evidence, stale decision basis, cross-tenant review and conflicting results rejected. Other operation/conflict/KYC/legacy holds remain effective. Rollback fails closed. |
| Incoming callbacks | Valid/invalid/expired signatures; duplicate IDs, same ID/different body, reordered events, callback-before/after response, unmatched references, crash after observation and before acknowledgement, parallel consumers. Exactly-once economic effects; complete traceable processing history. |
| Merchant notifications | Versioned created/action-required/success/failure/cancel/refund events, signed receipt and consumer deduplication; timeout/non-2xx retry, lease expiry, fifth-attempt exhaustion, authorized bounded redelivery, disabled endpoint rejection. No payload edit/destination injection. |
| Refunds | Partial + multiple partial + remaining full; failed/UNKNOWN refund; pending approval/reservation; concurrent limits; independent approval/rejection/cancellation; original payment stays Succeeded; completed total requires final evidence. |
| Inspection / queries | Pending approval visible; exact captured/refunded/reserved/remaining values; list/summary/refund/history agree; UTC boundaries, sort ties, forward/back/refresh, invalid filters and stale-scope cursor rejection; no float arithmetic. |
| Settlement / ledger | No capture means no capture posting; no successful refund evidence means no refund posting; no duplicate effects; matched PSP versus bank status distinct; unmatched never shown as settled. Preserve all 18 historical relationships and original journal/entry hashes. No settlement-rule rewrite. |
| Security | Direct engine/proxy/UI role matrix, forged query/header/body permission, cross-tenant IDs/cursors, raw-card rejection, public token/nonce constraints, Phase 1 link/finance alternate-path redaction, safe logs and ordinary versus technical data. |
| Worker restart | Real isolated Temporal service, replay and worker restart during pre-send, post-send/pre-response, observation, inbox acknowledgement, outbox delivery and webhook acknowledgement. Unit mocks alone do not certify this. |
| Browser | Desktop/mobile creation→inspection, decline, authentication, cancel, timeout→recovery, refunds→inspection; refresh/back, delayed fetch, stale error and expired console session; screenshots and persisted IDs for every outcome. Public link success return never marks an order paid by itself. |

Run all existing core, API/database, frontend and console suites, typechecks/builds/lint/boundary checks, then new focused regressions. **716 passing tests is the current baseline, not a promised final count.** Record exact new counts and first failures; use separate disposable databases/Temporal namespace/fictional merchants for command journeys. Installed historical records and held applications are read-only fixtures, never cleanup targets. Never reuse actual merchant data to make a test pass.

Phase 2 exits only when confirmed high/medium in-scope gaps pass their focused regressions and independent end-to-end checks, all financial invariants remain intact, and external blockers are explicitly labelled. A capability not supported by SIM remains disabled rather than counted as completed genuine verification.

## 9. Dependencies and decisions before implementation

1. Separate approval of this plan, including the bounded payment-only Control/worker changes and any proposed additive migration design.
2. Finance/operations approval of recovery-resolution authority, evidence binding and hold-release rules; no automatic release policy inferred from a successful response.
3. Versioned merchant event contract and permitted replay policy; safe business reason-code vocabulary after Phase 1 redaction.
4. Explicit summary cohort/period definitions and query validation compatibility policy. Consumers relying on silently ignored filters need clear 400 errors/migration guidance.
5. Isolated Temporal/browser test infrastructure; approved fictional sandbox fixtures and deterministic clock/failure injection.
6. Genuine acquiring/verification accounts, production authority and credentials are **not prerequisites for completing SIM Phase 2**, and are not supplied or activated by this plan. They remain separate future dependencies, with no fabricated success.

## 10. Rollback and preservation

Before approved changes, save code/artifact hashes, migration history and protected financial/KYC fingerprints. Implement in small reviewable increments; do not reset the existing dirty workspace or rewrite unrelated completed code.

- UI/read-model rollback: revert only Phase 2 files while retaining the Phase 1 URL and technical-permission fixes. Disable new actions before older UI/API versions are deployed.
- Command/worker rollback: stop new payment work through the existing sandbox execution control where needed; preserve original attempts and continue inquiry safely. Never resolve UNKNOWN by deleting/recreating the operation. Do not remove a consumer for already-emitted versioned events without a compatible drain strategy.
- Additive schema rollback: retain new history tables/columns and records. Roll back compatible application reads/writes; no destructive down migration or reversal of journal postings. Recovery-resolution rollback may conservatively restore a hold; it must not release one.
- Notification rollback: stop new redelivery requests, drain/inspect leases, preserve event/attempt IDs; never use an old code version to resend financial instructions.
- Never roll back KYC evidence/decisions/legacy holds or change Disputes/Provider Connections. No production rollback is authorized because production deployment/activation is not part of Phase 2.

## 11. Audit evidence and limits

Fresh during this planning audit: **202 core tests passed** ([log](artifacts/2026-12-04-phase2-plan/unit.log)); **54 payment integration tests passed** in a disposable database ([log](artifacts/2026-12-04-phase2-plan/payment-integration.log)); isolated escalation/final-result probe reproduced P2-01; four read-only filter/summary requests reproduced P2-04; read-only installed inventory confirmed event/status coverage. No new automated test file or application change was made.

The complete **716-test**, 8-browser-group and 42-direct/91-proxy authorization results are the preserved Phase 1 security baseline, **not a fresh full rerun for this plan**. Its 25-table/18-journal/24-hold checks remain the latest independent preservation evidence. Actual payment command browser journeys, real Temporal crash tests and genuine external provider journeys have not been newly demonstrated here; they are explicitly scheduled or blocked above.

**Requested next action: review this plan. No Phase 2 implementation, migration, provider connection or live activation until separate approval.**
