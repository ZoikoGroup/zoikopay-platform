# Zoiko Pay five module audit and implementation plan

Date: 4 December 2026, Asia/Kolkata. Stage One only. Scope: Payments, Transactions, Disputes, Provider Connections and KYC/KYB. No implementation is approved by this report.

## 1. Executive decision

Preserve the existing implementation. Zoiko Pay has a tested, persisted local SIM payment engine and a substantial KYC/reviewer workflow. It does **not** yet provide a complete external acquiring integration, genuine network dispute processing, externally demonstrated merchant verification, or a live execution environment. A green SIM health check cannot establish any of those capabilities.

The safe next step is a narrow correctness phase addressing known transaction presentation/access defects, followed by an explicit provider/environment contract, then dispute case management and authorized external sandbox certification. Live activation remains outside authorization.

The immediately preceding review on this same date executed 688 regression tests, three additional startup tests, builds/type checks/lint/boundaries, 24 desktop/mobile read-only page visits and 13 financial integrity queries. These results are reused with their original logs, not presented as a second independent execution. This assignment additionally inspected contracts, provider boundaries, actual schema inventory, official documentation and all 24 legacy-held applications through the existing eligibility service: **24 of 24 denied**.

Only report/evidence files were added for this assignment. No application code, migrations, credentials, provider connections, historical KYC records or financial records were deliberately changed. No external financial or verification request was made. Existing running workers were not stopped or reconfigured.

## 2. Evidence scope and interpretation

Classifications:

- **IMPLEMENTED / TESTED:** code exists with stated local test evidence. This is not production certification.
- **SIMULATED:** a local SIM result or a labelled synthetic verification result.
- **PREPARED:** connector code exists but is not registered as an operational payment provider.
- **BLOCKED:** credentials, entitlement, authorized policy or external contract is unavailable.
- **MISSING:** no implementation of the requested capability was found.
- **CONFIRMED DEFECT:** reproduced in prior scoped audit and still present in inspected code/data. Passing regression tests do not close it.
- **NOT VERIFIED:** the broader claim was not established by available evidence.

Documentation inventory covers 52 repository Word documents, the supplied Engineering Build Plan #2, architecture decisions, runbooks, contracts, migrations and prior audit reports. Documents describe intended controls, not deployed provider connectivity or legal approval. The charter is partner-led orchestration; the later build plan is a TypeScript modular monolith. Old README/ADR passages still describe historical Go/fixture behavior and must not supersede current runtime evidence.

Sources: [document inventory](artifacts/2026-12-04-overall-review/document-index.json), [current runbook](../pilot/README.md), [replacement ADR](../adr/0007-typescript-replacement-pilot.md), [prior transaction investigation](2026-12-03-transactions-senior-engineering-gap-review.md), [prior provider/dispute audit](2026-12-03-disputes-provider-independent-review.md).

## 3. Existing architecture and ownership

```mermaid
flowchart TD
  Merchant[Merchant or operator browser] --> UI[React and Vite console]
  UI --> BFF[Express BFF and server session]
  BFF --> ID[Local Keycloak identity]
  BFF --> API[NestJS sandbox API]
  App[Merchant application backend] --> API
  API --> D1[D1 Control and KYC eligibility]
  API --> D2[D2 Payment execution and dispute exercises]
  D2 --> DB[(PostgreSQL execution records and outbox)]
  DB --> Worker[Worker and Temporal recovery]
  Worker --> SIM[Zoiko SIM only]
  SIM --> Inbox[Signed callback inbox and evidence reducer]
  Inbox --> D2
  D2 --> D3[D3 Finance journals and synthetic reconciliation]
  D2 --> D4[D4 Governance audit and cases]
  D1 --> KYC[KYC jobs, evidence and provider adapters]
  KYC -. configured access required .-> Verification[Cashfree SecureID and Sumsub sandbox]
  D3 --> Stub[CoreX stub]
  D1 --> Notify[Signed merchant webhook deliveries]
```

The active backend has four owning modules with separate PostgreSQL schemas/runtime roles. Transactions is a query/inspection view of Execution and Finance, **not a second financial source of truth**. Disputes currently live inside Execution as nonfinancial exercises. Provider Connections is primarily a read surface; prepared external acquiring connectors are not payment runtime registrations. KYC remains owned by Control and uses Governance for investigations.

The merchant's application owns invoices/orders and fulfillment. Pay binds external references and payment IDs; no unrelated order-management rebuild is proposed. Finance is included only where required to verify these five modules' accounting and reconciliation effects.

Actual runtime entry points: `frontend/src/App.tsx`, `backend/src/server.ts`, `backend/src/routes/engine.ts`, `apps/api/src/app.ts`, `apps/api/src/main.ts`, `apps/worker/src/main.ts`. The API config is sandbox-only; its startup rejects other modes. Execution's constructor accepts only a sandbox, simulated SIM descriptor. Do not remove these gates until a reviewed replacement proves equivalent isolation.

## 4. Five module implementation matrix

| Module | Implemented and locally tested | Partial or missing | External evidence |
|---|---|---|---|
| Payments | Create/confirm; simulated authentication; automatic capture; cancellation before dispatch; checkout/link expiry checks; idempotency; worker/inquiry recovery; signed SIM callbacks; merchant notifications; partial/full/failed refund controls and reservations | Separate manual authorization/capture/void; full provider-specific lifecycle and expiry mapping; live runtime | None. SIM only |
| Transactions | Persisted list, backend search/merchant/status/date filtering, stable cursor sorting, attempts, provider references, refund balance, status history, ledger/settlement projection | URL initialization defect; distinct customer/provider/method filters; related dispute view; audited export; historical journal projection; separate technical permission | Local SIM records only |
| Disputes | Persisted linked eligible-payment exercise; four reasons; versioned state transitions; duplicate active constraint; command replay; independent win/loss; history | Provider event ingestion, uploaded/versioned evidence, assignment, notes/communication, operational deadlines/escalation, provider submission/ack/outcomes, financial adjustments/reconciliation | One installed simulated WON exercise, not a real chargeback |
| Provider Connections | SIM descriptor/real local health; truthful live blockers; prepared Stripe/Cashfree PG classes; separate KYC provider availability | Persisted multi-provider registry/connection history; acquiring runtime registration; external credentials/readiness evidence; verified capture/refund/recovery/reconciliation | No external payment certification demonstrated |
| KYC/KYB | Six entity types; drafts; dynamic evidence; protected upload/scan/OCR workflow; evidence reuse/replacement; consent; persisted jobs/recovery; review/assignment/escalation; maker-checker; holds; merchant redaction; capabilities and payment eligibility | Authorized provider certification; CKYCR transport; approved Aadhaar routes; formal operating-model/policy approval; production retention/security operations | Zero external attempts, hosted sessions or external callbacks recorded |

The unavailable catalog, billing, app and payout pages are outside this assignment and must remain unavailable. They are not backlog work for these five modules.

## 5. Execution traces and financial facts

### Payment to transaction

1. UI `PaymentCreation` or `CardCheckout` calls the existing BFF proxy; merchant integrations use the API with a secret test key. Browser prices/redirects are not authoritative confirmation.
2. `apps/api/src/app.ts` authenticates, resolves tenant membership, validates the OpenAPI body, applies budgets and rejects raw card data.
3. `ExecutionService.create` calls eligibility and writes a unique payment intent; immutable amount/currency/merchant and external reference are persisted. Normal creation is REQUIRES_CONFIRMATION.
4. `confirm` rechecks eligibility, locks the intent, protects the merchant reference, selects the permitted route and writes a CHARGE operation plus stable provider-attempt reference. Status becomes PROCESSING.
5. The existing worker/Temporal path claims work with dispatch fencing. It rechecks eligibility before first CHARGE dispatch. Already sent uncertain work is queried/recovered against the original provider reference, not sent to another processor.
6. SIM response, signed webhook or inquiry produces bound provider evidence. `reduceEvidence` preserves terminal outcomes; conflicting final evidence creates review rather than silently overwriting success. Authentication has its own state. UNKNOWN is an operation outcome and leaves the charge processing.
7. Durable events drive Finance, Governance and merchant notifications. Posted capture/refund facts require matching evidence. Inspection reads the original intent, attempts, evidence, callback history, refunds and financial projections.
8. Refunds are separate operations with remaining balance computed using completed refunds and pending/unknown/approval reservations. The original successful payment remains SUCCEEDED after a refund.
9. Synthetic provider/bank statement matching establishes the displayed sandbox settlement level. Confirmed capture is not bank receipt. Finance exports only to the CoreX stub.

Actual intent states: REQUIRES_PAYMENT_METHOD, REQUIRES_CONFIRMATION, PROCESSING, REQUIRES_CUSTOMER_ACTION, SUCCEEDED, FAILED, CANCELED. There is no implemented independent AUTHORIZED/CAPTURED/EXPIRED intent state to claim. Operation outcomes: PENDING, UNKNOWN, SUCCEEDED, FAILED. Checkout or link expiry must not turn an already dispatched uncertain charge into a failure.

### KYC to payment eligibility

Merchant draft → dynamic field/evidence policy → supporting document upload or compatible traceable reuse → submitted version and frozen requirements → scan/extraction/check jobs → remediation or independent review → bound decision → separate capability approval → backend eligibility at payment entry/dispatch.

OCR extracts information; it is not authenticity proof. Normal-format identifiers with unavailable provider checks stay unverified. Local TEST evidence and genuine provider **sandbox** receipts have distinct provenance, and neither proves a real-world identity. Material changes/replaced evidence invalidate dependent results and require current reapproval. Accepted unrelated evidence is retained. The immutable legacy hold is an additional denial condition, not a historical record rewrite.

Evidence: [24 held application eligibility decisions](artifacts/2026-12-04-five-module-audit/legacy-eligibility.json). The audit called `ControlService.canExecute` for each held application; all 24 returned DENY. Required production assurance cannot be obtained from simulator results.

## 6. API and database gap analysis

| Surface | Existing API and owner | Existing database | Needed increment |
|---|---|---|---|
| Payment commands | `/v1/payment_intents`, `/:id/confirm`, `/:id/cancel`, `/:id/complete_authentication`; Execution | payment_intents, operations, provider_attempts, provider_evidence, idempotency_records, timeline, outbox | Provider-bound environment/connection identity; provider-supported commands only |
| Checkout/links | payment_links lifecycle and public redeem/confirm/authenticate/status APIs | payment_links, checkout_sessions, link_history | Real provider session binding/expiry and authoritative completion, retaining link protections |
| Transactions | GET payment_intents/payment_summary and `/:id/inspection` | Existing payment records; Finance journal_links/journals/matches | Complete filters, related disputes, permission-controlled technical projection/export; historical links |
| Refunds | `/v1/refunds`, refund requests/actions | refunds, refund_requests, operations and provider evidence | Real provider refund contract/recovery; explicit overlap policy |
| Disputes | GET/POST `/v1/disputes`, `/:id`, `/:id/actions` | sandbox_disputes, sandbox_dispute_history | Additive case assignment/evidence/submission records; separate provider cases and authentic event binding |
| Connections | GET `/v1/providers/health`, `/v1/readiness`, `/v1/sandbox` | No dedicated multi-acquirer connection/certification history found | Environment-bound connections, versioned capabilities, evidence-backed state changes and secret references |
| KYC | merchant_applications plus update/documents/reuse/submit/remediate/retry/review, consent, provider_sessions, history and investigations | Existing control.kyc_* tables; governance.cases/case_history | Authorized retrieval/certification only where access exists; retain current versions/consents/decision logic |
| Webhooks | Registered SIM, mock verification and Sumsub endpoints; merchant endpoint/delivery APIs | execution.webhook_inbox/webhook_conflicts; control.kyc_provider_inbox/webhook_deliveries | Registered Stripe/Cashfree acquiring inbox and provider-specific normalization; no use of signature helper as proof of integrated delivery |

[Actual schema inventory](artifacts/2026-12-04-five-module-audit/tables.txt) is authoritative. Proposed connection/evidence tables do **not** exist yet. Phase design must specify additive migrations only when existing tables cannot express required facts. Do not create duplicate payment/ledger/KYC stores.

## 7. Findings requiring correction or external evidence

Severity describes impact if the gap is used beyond its supported scope. High readiness gaps are not claims of an actively exploited vulnerability.

### F1 Medium — Historical ledger projection incomplete — CONFIRMED DEFECT

**Evidence:** 18 successful operations have posted journals but lack `finance.journal_links`; read-only aggregate repeated on 4 December. Finance's paymentJournals query depends on those links. **Cause:** historical postings precede the projection linkage. **Impact:** Inspection can appear to have no accounting when valid journals exist. **Correction:** deterministic read fallback or reviewed additive linkage repair; never repost the journal or edit economic entries. **Dependencies:** Finance approval and unambiguous operation/effect mapping. **Acceptance:** all existing posted effects appear exactly once; balanced journals/effect keys/history unchanged; partial/full/refund/correction cases pass.

### F2 Medium — URL filter context discarded — CONFIRMED DEFECT

**Evidence:** `PaymentRecords` initializes q/merchant/from/to/sort/direction to defaults despite URL parameters; prior browser reproduction returned 45 broader records for a no-match URL. **Cause:** incomplete presentation-state initialization. **Impact:** operators may inspect a broader population than intended. **Correction:** one validated URL-state parser, navigation/back/reload synchronization and drill-down tests, without changing server arithmetic. **Dependencies:** UI filter contract. **Acceptance:** every supported URL parameter matches form state/API request; no-match link stays empty; invalid input fails safely.

### F3 Medium — Technical inspection data lacks separate permission — CONFIRMED DEFECT

**Evidence:** `PaymentInspection.tsx` renders full technical JSON unconditionally; BFF inspection policy uses payments.read; engine inspection uses common payment-reader roles. **Cause:** readable and technical projections share one authorization surface. **Impact:** technical detail exceeds the requested distinct developer-access policy. This is not a demonstrated secret leak or anonymous access. **Correction:** approve a technical-data permission, enforce server-side projection, then gate UI. **Dependencies:** role/permission mapping. **Acceptance:** merchant readers receive only approved business fields; technical callers receive redacted technical fields; direct API tests prove denial/redaction; audit contains no secrets.

### F4 Medium — Dispute/refund reservation overlap undefined — CONFIRMED POLICY GAP

**Evidence:** existing openDispute subtracts completed refunds only; prior isolated probe capture 2,000 with unresolved refund reservation 500 created a 2,000 exercise. **Cause:** exercise exposure is not coordinated with refund reservations. **Impact:** ambiguous disputed exposure; currently no money effect, so no demonstrated overpayment. **Correction:** obtain an explicit overlap policy; show gross/net/refunded/reserved exposure separately. Do not mechanically reject a genuine provider claim or shrink its authoritative amount. **Dependencies:** Payments/Finance/Risk policy. **Acceptance:** pending, unknown, failed, partial/full refunds and concurrent dispute/refund events preserve authoritative amounts and never release/duplicate funds; exercises remain nonfinancial.

### F5 High — External acquiring runtime absent — MISSING/BLOCKED

**Evidence:** API/worker instantiate SimAdapter; Execution constructor rejects other providers. Stripe and Cashfree PG classes only create/retrieve hosted checkout and authenticate callbacks. **Cause:** staging connectors do not implement the complete execution/inbox/finance runtime. **Impact:** no genuine acquiring, refunds or recovery can be claimed. **Correction:** integrate one authorized provider through an environment-bound shared contract, stable references, durable inbox, normalization, recovery and reconciliation. **Dependencies:** account, entitled methods/currencies, approved domains, credentials and test fixtures. **Acceptance:** genuine hosted sandbox success/decline/authentication/refund/callback/timeout/reconciliation receipts match persisted operations without raw card data or duplicate effects.

### F6 High — Multi-provider operational management incomplete — PARTIAL

**Evidence:** descriptor/health/readiness are SIM-centric; no persistent acquiring connection/certification history in the schema inventory. **Cause:** a single registered simulator was the pilot scope. **Impact:** connector configuration cannot establish readiness, authorization or health independently. **Correction:** reuse descriptors/adapters; add environment/account-bound connection metadata, capability evidence, health observations and immutable activation history, with secret references only. **Dependencies:** access model and evidence requirements. **Acceptance:** the ten connection states in the assignment are individually supported or explicitly unverified; SIM cannot change Stripe/Cashfree/KYC state; disconnected providers cannot receive new dispatch.

### F7 High — Genuine dispute lifecycle absent — MISSING

**Evidence:** exercise schema has one TESTEVIDENCE reference, fixed exercise deadline and five statuses; finance accepts capture/refund effects, not real chargeback effects. **Cause:** deliberate exercise implementation. **Impact:** no defensible network submission, provider acknowledgement, deadline operations or chargeback accounting. **Correction:** extend case foundation with assignment, notes, scanned/versioned evidence, reason requirements, deadlines/escalation, provider references and submission snapshots. Add external cases only through authentic provider events. **Dependencies:** provider dispute contract and accounting policy. **Acceptance:** exercises have no financial postings; genuine sandbox dispute ingestion/submission/outcome is signed, deduplicated, tenant-bound and traceable; late/out-of-order events preserve history.

### F8 High — External KYC not validated; CKYCR retrieval unavailable — BLOCKED

**Evidence:** zero installed external attempts, hosted sessions or external callbacks; existing registry/config evidence marks providers unconfigured. CKYCR explicitly disables retrieval. **Cause:** missing authorized account/entitlements/credentials/issued retrieval contract. **Impact:** required normal-identifier checks cannot produce approval evidence. **Correction:** certify existing SecureID/Sumsub integrations with approved fictional fixtures; implement CKYCR only from an authorized current contract. **Dependencies:** private credentials, account 2FA, levels/products, callbacks, scopes and consent. **Acceptance:** real provider sandbox receipts bind check/subject/version/consent and recover safely; unavailable/unknown/failed mandatory checks block approval; no simulator receipt substitutes for provider assurance.

### F9 High — LIVE environment not implemented or approved — MISSING/BLOCKED

**Evidence:** sandbox-only AppConfig, startup guards, SIM-only constructor/routing, local secrets/session configuration, DRAFT_SANDBOX finance oracle and NO_GO readiness. **Cause:** intentional pilot boundary. **Impact:** a toggle would bypass essential environment/account/provider/authority binding. **Correction:** design shared domain logic with isolated databases/deployments, secret namespaces, provider accounts, inboxes, evidence and activation authority. Keep disabled throughout approved sandbox phases. **Dependencies:** formal funds-flow model, provider contracts, legal/PCI/security/operations/Finance approvals. **Acceptance:** test/live credential/event/data crossover is rejected; no sandbox or provider-test success can satisfy production evidence; live execution remains impossible until separately authorized gates pass.

### F10 Medium — Transaction contract incomplete against new scope — MISSING/PARTIAL

**Evidence:** paymentFilters has general q, merchant, currency/status/date/sort but no dedicated customer/provider/method fields; inspectPayment has no related disputes; no scoped transaction export route in inspected API/BFF. **Cause:** current single SIM/card/USD pilot and limited read UX. **Impact:** requested operational filters/export and cross-case traceability absent. **Correction:** extend existing query contract and projections; provider/method filters must reflect actual stored binding, not invented choices. Add bounded redacted export with explicit permission and audit. **Dependencies:** provider identity contract and export/privacy policy. **Acceptance:** server filtering/cursors/export agree on scope and exact amounts; related dispute records remain tenant-bound; unauthorised export fails; CSV formula injection is neutralized.

### F11 Medium — Regulatory applicability and production policy unresolved — BLOCKED

**Evidence:** kycGovernance returns operating_model UNCONFIRMED, alternative routes disabled and retention approval pending. Controlled documents have unsigned release dependencies. **Cause:** actual contracting/funds flow and approved policy not established. **Impact:** cannot assert universal RBI evidence requirements, regulated PA authority or an automatic exception. **Correction:** Compliance approves PG/PA model, jurisdiction/capability matrix, policy references/effective dates and authorized routes; version prospectively without rewriting old decisions. **Dependencies:** Legal/Compliance/Product/partner contracts. **Acceptance:** each required field/check records applicable legal or internal basis; alternate route activation requires its own reviewed controls; all 24 legacy holds preserved.

### F12 Low — Diagnostics and historical documentation disagree with active runtime — CONFIRMED OPERATIONAL GAP

**Evidence:** default doctor uses 127.0.0.1:5173 while Vite listens on ::1; default reports frontend UNAVAILABLE, localhost override and browser pass. Older Go PostgreSQL container is restarting; active pilot database is healthy. pnpm was absent from PATH, so tests used pinned npx pnpm. README/ADR contain historical fixture statements. **Cause:** two stacks, differing listener defaults and stale passages. **Impact:** confusing startup instructions and false outage diagnosis. **Correction:** scoped diagnostic/config/runbook cleanup; do not delete old volumes or replace the active architecture. **Dependencies:** agreed local entry point. **Acceptance:** doctor targets the configured frontend; default startup reports the right stack/dependency; historical stack is labelled; install instructions reproduce tests.

### F13 Low — Some queues are capped and not complete operational history — PARTIAL

**Evidence:** dispute list latest 100; refunds latest 100 per category; links latest 100; KYC main list has bounded reads while history uses pagination. **Cause:** pilot listing limits. **Impact:** older actionable records can fall outside a queue. Current scoped labels prevent pretending these are full-history totals. **Correction:** add cursor/filter contracts only for the five-module operational queues and define queue metrics separately from page sums. **Dependencies:** access/index design. **Acceptance:** >100-record fixtures return each authorized item exactly once under stable pagination; current-page totals stay labelled; full-history metrics come from the backend.

No new critical production exploit, double-spend or anonymous cross-tenant access is claimed by this audit. Absence of a reproduced exploit is not a penetration-test or production-readiness certificate.

## 8. Security, privacy and financial controls to preserve

Existing inspected controls include tenant RLS/restricted roles, server-side membership, BFF route allowlists, same-origin writes, rate limits, cookie-only browser session, private key/config loading, encrypted sensitive evidence, scoped consent, version-bound verification, evidence replacement invalidation, maker-checker review, append-only histories and ledger/effect guards.

`merchantKycView` and `merchantProblem` are applied at the API boundary for merchant roles; internal risk assessments, reviewer-only findings, registry/configuration and technical attempt details are filtered. The regression suite covers merchant confidentiality. Reviewer screens may show risk information; those screenshots do not establish merchant disclosure. Preserve allowlisted projections and test every new history/export/dispute communication surface for leakage.

Existing refund limits account for completed refunds plus unresolved operations and pending approvals under locks. Unknown outcomes never authorize replacement charges or assumed refund completion. A confirmed original payment remains Succeeded after refunds. Conflicting final provider evidence creates review/hold rather than silently discarding the event. Financial journals remain append-only, balanced and unique per economic effect. F1 is a projection issue, not an absent/broken journal.

Live security still needs approved identity/MFA/PKCE posture, durable production sessions, managed secrets/key rotation, private object storage/scanning operations, retention/legal holds, backup/restore, reconciliation runbooks, observability, incident response and independent PCI scope assessment. These are required readiness dependencies supporting the five modules, not permission to build unrelated products or deploy production.

## 9. Provider and regulatory research

Provider operations must follow each provider's contract. Stripe documents signature-verified event delivery and separate dispute evidence/submission APIs; a prepared checkout helper is not those integrations. [Stripe webhooks](https://docs.stripe.com/webhooks), [Stripe dispute API](https://docs.stripe.com/disputes/api).

Cashfree's current Create Order contract uses sandbox PG endpoints, client authentication, explicit API version and UUID idempotency. The inspected connector's 2026-01-01 version agrees with the current documented default; actual entitlement/connectivity remains unverified. SecureID is a separate verification product with distinct bank/PAN/GST/CIN/identity/media services. [Cashfree Create Order](https://www.cashfree.com/docs/api-reference/payments/latest/orders/create-order), [SecureID product playground](https://www.cashfree.com/devstudio/secureid).

Sumsub explicitly distinguishes its sandbox from production approval logic. A genuine sandbox response proves integration behavior with test evidence, not the authenticity of a real person. Keep provider sandbox provenance distinct from both local mocks and production assurance. [Sumsub sandbox](https://docs.sumsub.com/docs/test-in-sandbox), [request authentication](https://docs.sumsub.com/reference/authentication), [webhook signing and test events](https://docs.sumsub.com/docs/webhook-manager).

Regulatory baseline checked on 4 December: RBI PA Directions dated 15 September 2025, updated 11 November 2026; linked Commercial Banks KYC Directions dated 28 November 2025, updated 27 November 2026. PG classification excludes handling funds; PA classification and merchant CDD depend on actual activity. Foreign-card local-currency network settlement alone is not PA-CB. The PA due-diligence provision includes consented CKYCR retrieval and conditional alternatives, not a universal waiver. [RBI PA Directions, definitions and paragraphs 10–13](https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=12896).

The KYC text retains the proprietor two-business-proof route and a discretionary one-proof route requiring additional verification. Applicable policy must be approved under Zoiko's actual operating model; internal liveness/website policies must not be presented as universal statutory requirements. No regulatory route is enabled by this report. [RBI KYC Directions, paragraphs 30–35](https://rbi.org.in/ScriptS/BS_ViewMasDirections.aspx?id=13141).

## 10. Sandbox acceptance evidence

| Required journey | Existing evidence | Acceptance limit |
|---|---|---|
| Success/decline | SIM API regression and persisted successful/failed records | No external acquiring proof |
| Authentication | SIM action-required/completion regression | Not certified 3DS/provider authentication |
| Cancellation/expiry | Undispatched cancellation and checkout/link expiry regressions | No invented terminal EXPIRED state or provider void |
| Timeout/UNKNOWN/recovery | Inquiry, stable reference, conflicting evidence and recovery tests | External provider outage certification blocked |
| Duplicate requests/webhooks | Command/body replay, callback dedup, out-of-order/conflict regressions | Genuine Stripe/Cashfree webhook path missing |
| Partial/full/failed refund | Isolated persisted API regression; stored partial-refund records | Full installed browser write not repeated |
| Dispute exercise | Existing DB-backed tests; installed exercise previously inspected | Genuine provider cases absent |
| KYC approval/rejection | Local jobs/review/version/permissions regressions | Required normal-identifier external success blocked |
| Provider disconnection | Local transport/connection/recovery tests and health failure UI | Genuine external disconnection not demonstrated |
| Merchant suspension/permissions | Eligibility and role/tenant regressions | Independent external/provider revocation journey not demonstrated |
| Legacy approvals | Fresh direct eligibility check: 24 held applications, 24 DENY | Original decisions retained; no hold release |
| Desktop/mobile | 12 routes at each size, zero page exceptions, connected console session | Read-only operator role; not every role/form/outcome |

Fresh same-day suite: core 196; API integration 146; frontend 181; BFF 165 = **688**. Three separate startup-readiness tests also pass. API integration uses disposable PostgreSQL/fictional test fixtures; provider transport mocks are not genuine provider transactions. Type checks, backend/worker builds, frontend build, lint and boundary checks pass; frontend retains a large-bundle advisory. Financial audit: 13 queries, zero reported violations. Five nonclosed governance review cases remain; passing checks do not resolve them.

Installed aggregate evidence: 76 KYC applications; 24 immutable legacy holds; 52 payment intents across tenants (45 business-history intents in the operator's ten_demo summary); one dispute exercise; zero external attempts/hosted sessions/callbacks; 18 missing historical operation journal links. Different count scopes are intentional and must stay labelled.

Evidence: [test summary](artifacts/2026-12-04-overall-review/summary.json), [API log](artifacts/2026-12-04-overall-review/api.log), [unit log](artifacts/2026-12-04-overall-review/core.log), [frontend log](artifacts/2026-12-04-overall-review/frontend.log), [BFF log](artifacts/2026-12-04-overall-review/console.log), [build/type/lint log](artifacts/2026-12-04-overall-review/checks.log), [financial audit](artifacts/2026-12-04-overall-review/financial.log), [database counts](artifacts/2026-12-04-overall-review/database.json), [browser reads](artifacts/2026-12-04-overall-review/browser-results.json).

Browser screenshots: [KYC desktop](artifacts/2026-12-04-overall-review/kyc-1440.png), [KYC mobile](artifacts/2026-12-04-overall-review/kyc-390.png), [Transactions desktop](artifacts/2026-12-04-overall-review/transactions-1440.png), [Transactions mobile](artifacts/2026-12-04-overall-review/transactions-390.png), [Provider Connections](artifacts/2026-12-04-overall-review/providers-1440.png).

## 11. Cross module completion requirements

Keep one payment truth in Execution; Transactions is a projection. Bind every provider attempt/event to tenant, environment, connection/account, immutable payment, amount and currency. Capability registration must determine actual dispatch availability, while KYC/cell/merchant controls remain independent necessary gates. A configured provider is not authority to bypass KYC.

Refund/dispute/provider events must share reconciled exposure references without sharing mutable truth. Finance receives proven economic effects exactly once; dispute exercises never emit a real financial adjustment. Inspection must show related decisions/evidence without leaking confidential KYC or provider credentials. Audit producers must preserve correlation, actor and version across HTTP, workers and callbacks.

The common domain may serve sandbox/live later, but both need isolated storage, credentials, endpoints, webhook source binding, evidence and release authority. Never interpret `simulated:false` on a prepared connector response as production verification; `livemode:false` remains decisive test context.

## 12. Prioritized implementation phases awaiting approval

Each phase begins with a reviewed change list, migration decision, hazards, rollback and acceptance baseline. No phase is approved by this audit.

| Phase | Affected scope and exact principal files | Migration and rollback | Acceptance gate |
|---|---|---|---|
| 1 Correctness and access | F1–F3: `frontend/src/pages/PaymentOperations.tsx`, `PaymentInspection.tsx`; `modules/execution/src/application/payment-queries.ts`; `modules/finance/src/application/service.ts`; `backend/src/routes/engine.ts`; `backend/src/authorization/permissions.ts` and role-policy files; `apps/api/src/app.ts`; corresponding tests | Prefer read fallback/no migration for historical links. If additive backfill selected, separately approve mapping-only migration and snapshot; never reverse posted money. Roll back UI/projection while retaining evidence | Reproduce all three defects first; URL scope retained, all posted journals visible once, technical API permission enforced; financial fingerprints unchanged |
| 2 Environment and provider contract | `packages/contracts/openapi.yaml`, `packages/contracts/src/index.ts`; existing provider interfaces/descriptors; `apps/api/src/app.ts`, `main.ts`; `apps/worker/src/main.ts`; `modules/execution/src/application/service.ts`, `domain/routing.ts`; `infra/pilot/compose.yaml` | Additive connection/capability/evidence metadata only after design. Retain SIM IDs and historical records. Roll back runtime registration/deny dispatch; continue safe inquiry for already-dispatched work | Cross-environment keys/events rejected; accounts and methods/currencies explicit; no generic enable-live boolean; unchanged SIM safety cases |
| 3 Provider Connections operations | Existing `ProviderConnections` in `frontend/src/pages/PaymentWorkspaces.tsx`; control/application services; API/BFF allowlists; private configuration loaders | Additive persisted status observations/audit and secret references, not secret values. Roll back display/new dispatch activation without deleting history | Ten states independently evidenced; no SIM-to-external health inference; role-protected config, redacted logs, disconnection/rotation tests |
| 4 Dispute case foundation | Existing dispute methods in `modules/execution/src/application/service.ts`; `frontend/src/pages/PaymentWorkspaces.tsx`; `packages/contracts/openapi.yaml`; API/BFF; reuse KYC file-security primitives through published interfaces without reading Control tables | Additive case assignment, note, evidence/version, deadline/submission records where needed; existing exercise IDs/history stay. Do not alter migration 0018. Rollback feature exposure; retain immutable records | Approved overlap policy; active duplicate/concurrency safety; scanned evidence/reasons/assignment/deadlines; exercises remain no-financial-effect |
| 5 Authorized acquiring sandbox | `stripe-checkout.ts` or `cashfree-checkout.ts`, `sim-adapter.ts` contract; execution inbox/evidence reducer/recovery; API/worker; finance normalization/reconciliation; checkout UI | Additive provider/account/reference binding and inbox metadata; no historical provider relabel. Disable new dispatch on rollback; preserve/query uncertain original attempts | One provider first. Genuine request/response/callback/refund/timeout receipts; source-bound reconciliation and correct amounts; no raw card data. Credentials/account approval required |
| 6 Authorized KYC sandbox | Preserve `kyc.ts`, `kyc-external.ts`, `kyc-managed.ts`, `verification-config.ts`, `verification-sandbox.ts`, `sumsub-sandbox.ts`, `provider-proof.ts`, `kyc-binding.ts`; `MerchantOnboarding.tsx`, `KycVerificationCenter.tsx`, `KycHistoryExplorer.tsx`; contracts redaction | Prefer configuration/certification and focused fixes. CKYCR migration/adapter only after issued contract. Rollback denies new external disclosure, retains receipts/consents/holds | Genuine fictional provider journeys bind versions/scopes; duplicate/stale callbacks and crash recovery; mandatory unavailable checks block approval; 24 holds remain denied |
| 7 Transaction and cross-module acceptance | Existing payment-queries/payment-operations domain; PaymentOperations/Inspection/Experience UI; dispute read projection; API/BFF export contract | Reuse records and add indexes only after query proof. Rollback new filters/export endpoint; no financial rewriting | All requested filters/related cases, bounded audited exports, scope-safe totals; complete five-module journey matrix and role/tenant tests |
| 8 Production readiness dossier only | Existing readiness contract, deployment/runbooks, policy references, evidence registry | No production migration/deployment/credential provisioning authorized. Rollback is continued NO_GO | Independently signed legal/provider/security/PCI/Finance/operations evidence; separate explicit authorization before live work |

Provider choice is not silently changed: the user previously selected Stripe, while an India-focused Cashfree PG connector also exists. Select the first authorized sandbox based on actual account/territory/currency entitlement. Neither is connected simply by this recommendation.

## 13. Test strategy for each phase

1. Preserve a same-day baseline and reproduce the target defect before editing.
2. Unit/property tests: integer money, currencies, monotonic evidence, state/expiry, policy predicates and redaction. No floating-point accounting.
3. Database/API: exact replay/body mismatch, concurrent confirmation/refunds/disputes, current version and stale workers, unique economic effects, append-only records, outbox/inbox, tenant/role denial.
4. Provider contract tests: signed raw bytes, wrong secret/account/environment, duplicate/out-of-order events, amount mismatch, malformed/429/5xx/timeout response, interrupted dispatch and inquiry-only recovery. Fixtures stay labelled mocks.
5. KYC: all six entities, consent expiry/revocation, linked evidence replacement, partial acceptance, failed/unavailable checks, request-information/resubmission, independent approval/rejection/suspension and all legacy holds.
6. Browser: merchant and operator desktop/mobile journeys for actual forms, submission, inspection, correction messages, permission restrictions and stale data. Financial writes only in disposable fictional scenarios.
7. Genuine provider sandbox certification is a separate evidence category containing safe request/reference IDs, signed callback verification, timestamps, account/environment, amount/currency and persisted result binding. It must not contain raw credentials or biometric media.
8. Re-run applicable full suites and financial invariants. Close findings only with the reproduced corrected behavior and regression, not a test-count claim.

Production testing: **not performed or authorized**. No current test proves production resilience, real settlement or real identity authenticity.

## 14. Risks, dependencies and rollback rules

Primary hazards are duplicate external effects after uncertain dispatch; environment/account confusion; stale KYC/provider receipts unlocking eligibility; historical accounting repair accidentally reposting money; confidential data appearing through new projections/exports; and treating exercise outcomes as network chargebacks.

Mitigations: immutable original instructions and references; bounded provider-specific inquiry/replay rules; environment/account-bound evidence; additive schema changes with explicit default-deny compatibility; no rewrites of historic approvals/journals; reviewable migration SQL and database integrity snapshots; separate roles for disclosure, configuration, execution and approval.

Rollback must never cancel an unknown external effect by editing local status or erase a provider event. Disable new work, retain observations and reconcile original operations. Preserve old application/evidence versions, all 24 holds, original decisions, payment IDs and ledger effect keys. Do not run destructive down migrations on historical evidence.

External blockers: authorized account/contract and method entitlement; private credentials; approved fictional fixtures; callback domain/source configuration; provider test permissions and recovery contracts; compliance-approved funds flow and evidence routes; production readiness approvals. No paid subscription, live provider or production infrastructure operation is authorized here.

## 15. Approval boundary and recommended next decision

Approve **Phase 1 only** first: transaction URL state, historical accounting visibility and explicit technical-data authorization, with a reviewed permission design and no posted-financial-record changes. In parallel, obtain non-secret provider account/entitlement confirmation and Compliance's operating-model decision; do not disclose merchant data or call providers until authorized.

Defer the dispute/refund overlap implementation until its policy is explicitly approved. Defer external acquiring dispatch until Phase 2's environment/connection contract and required credentials are accepted. Keep CKYCR and alternative India routes blocked until authorized access/policy exist.

**Stage One is complete. No implementation started. Live status remains NO_GO. Awaiting approval of the phased plan.**
