# Sandbox payment workspaces

These routes use the existing console session, sandbox identity, strict proxy allowlist and tenant-scoped APIs. No fixture fallback or live payment provider is added.

| Page | Local route | Data / behavior |
| --- | --- | --- |
| Payments | `/payments?view=overview` | Latest returned sandbox payments, status counts and recent records. Up to 100; reference fixtures excluded; not a full-history aggregate. |
| Create Payment | `/payments?screen=ZP-BRW-004` | Existing idempotent intent creation. Confirmation remains a separate action. |
| Transactions | `/payments?view=transactions` | Search, status filter, confirmation/cancellation/authentication and current record/timeline inspection. |
| Disputes | `/refunds?screen=ZP-BRW-008` | Persisted simulated case creation, response, acceptance, independent operator win/loss and history. |
| Provider Connections | `/partners` | Registered SIM descriptor, measured health and actual readiness blockers. No external credentials/provisioning form. |
| KYC / KYB | `/merchants?screen=ZP-BRW-002` | Existing persisted onboarding, evidence, verification/recovery, independent review and versioned eligibility. |

## Dispute exercise boundaries

`GET/POST /v1/disputes`, `GET /v1/disputes/{id}` and `POST /v1/disputes/{id}/actions` are sandbox human-only APIs. Commands require explicit `simulated:true` and idempotency keys. Responses require the current version and a fictional `TESTEVIDENCE_...` reference. This is not a file-evidence service or card-network integration.

Opening an exercise locks its payment, verifies a succeeded/captured and not fully refunded amount, and refuses another active case. Tenant-scoped foreign keys and RLS protect records. A partial unique index prevents concurrent duplicate active cases. Commands and append-only history commit together. Response deadlines use the database clock. Only an independent payops approver can record a win/loss; the case creator or responder cannot finalize it. Closed cases cannot accept another transition. Accepting a case is a simulation decision, not a refund or debit.

Migration 0018 adds `execution.sandbox_disputes` and `execution.sandbox_dispute_history`. It preserves existing KYC/payment records and financial journals. This workflow creates no ledger postings, reserves, balance adjustments, bank instructions or card-network chargebacks. The SIM adapter's advertised capabilities remain unchanged; this exercise UI does not claim provider dispute support. A real dispute integration needs authenticated provider events, protected evidence storage/delivery, actual provider deadlines, accounting and reconciliation before any money effects are enabled.

## Validation

Integration tests cover idempotency, conflicting retries, active-case concurrency, uncaptured payment rejection, cross-tenant access, human permissions, fictional evidence, stale versions, expired response deadlines, independent outcomes and unchanged payment capture/refund amounts. HTTP tests verify strict body contracts and the whole response/outcome path. Console tests verify the dispute allowlist, tenant binding and CSRF enforcement. UI tests cover distinct Payments/Transactions views, current timelines, unavailable provider health, real dispute records, responses and viewer permissions. See `MERCHANT_KYC.md` for KYC lifecycle evidence.

Verified on 30 November 2026: 78 integration tests across five files, 97 frontend tests, 132 console-backend tests and 28 unit/workflow tests passed. API/worker TypeScript builds, frontend and console builds/type checks, all lints, module boundaries and whitespace checks passed. The existing frontend chunk-size warning remains. Running local API/worker health checks passed after migration 0018; the served OpenAPI document includes the new dispute routes and existing KYC routes. Console health returned ok. No live provider or real-money operation was enabled, and no existing data volumes were removed.

## Connected workspace verification — 30 November 2026

Payments and Transactions refresh from the backend every five seconds; Disputes refreshes its list and selected record every five seconds. Provider Connections measures health every thirty seconds. Submitted KYC applications refresh every four seconds; editable drafts and information-required forms are not polled over unsaved edits.

Migration 0020 separates `merchant_finance` read access from internal `finance`. Merchant Finance can inspect tenant payment, dispute and finance records, but cannot create payments or issue dispute decisions. Internal Finance remains barred from individual payment reads. Controls and navigation follow the authenticated role.

Run `node scripts/pilot/workspaces-smoke.mjs` against the local console. It uses single console sign-in, creates explicitly fictional sandbox KYC evidence, waits for persisted verification jobs, obtains separate reviewer/checker approval, processes an eligible merchant payment, checks idempotent creation and timeline, records an independent simulated dispute outcome, and verifies Merchant Finance write denial and cross-tenant isolation. Evidence IDs are saved privately in `.sandbox/workspace-check.json`. This running-system check passed; it does not contact Stripe or move real money.

Regression results: 80 integration tests, 102 frontend tests, 161 console tests and 38 unit/workflow tests passed. API/worker TypeScript checks, frontend build, backend-module lint and module boundaries passed. The frontend build retains its chunk-size advisory. Stripe remains NOT_INTEGRATED; no credentials have been configured. Dispute outcomes remain simulated with no financial effects, and KYC mock verification is explicitly labelled.
