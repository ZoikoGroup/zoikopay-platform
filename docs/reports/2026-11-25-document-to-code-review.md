# Document-to-code review — 2026-11-25

The project has a working local sandbox payment journey. It is not a completed implementation of every requirement in Engineering Build Plan #2 or the controlled document estate. The existing dashboard is not connected to that sandbox.

## Sources and scope

Reviewed the supplied `Downloads/Zoiko Pay Engineering Build Plan #2.docx`, the product charter (01-01), business requirements (01-05), the spec index, ADR 0007, pilot scope/runbook and the relevant API, module, worker, frontend and BFF source. Source documents were not modified. The older `Downloads/ZOIKO_PAY_ Engineering_Build_Guide.docx` was not present at its supplied path; Build Plan #2 was available.

This is a focused document-to-code review. The previously verified 29 local tests are evidence for their named scenarios, not evidence that every document acceptance criterion or remote CI check has passed. This review did not rerun the entire suite or change application behavior.

## What the documents expect

An API-first payment control and orchestration platform. Connected product backends request payment; an authorized provider performs real processing when permitted; Zoiko Pay retains evidence, accounts for economic facts, independently reconciles settlement/bank records and hands approved accounting batches to CoreX. The build plan's first implementation is deliberately one fictional USD/SIM sandbox cell.

Stages are foundation; trustworthy simulated payment execution; financial proof; then connected merchant/PayOps screens and a browser demo. Stage 4 explicitly requires scoped API-backed values instead of hard-coded dashboard numbers. Passing a command-line demo does not complete Stage 4.

## Implemented local components

| Component | Evidence | Current scope |
| --- | --- | --- |
| D1 Control | modules/control/src/application/service.ts | OIDC membership, role checks, hashed/revocable server keys, publishable test keys, eligibility and merchant webhook delivery |
| D2 Execution | modules/execution/src/application/service.ts and domain/reducer.ts | Create, confirm, pre-dispatch cancellation, simulated authentication, refunds, idempotency, evidence, inbox/outbox, timeline |
| Temporal worker | apps/worker/src/main.ts and workflows.ts | Durable operation execution, inquiry recovery, sandbox escalation policy |
| Simulator | apps/psp-simulator/ | Persisted stable instructions, deterministic outcomes, inquiry and signed callbacks |
| D3 Finance | modules/finance/src/application/service.ts | Draft balanced journals, synthetic import/matching, exception notes, reversals and independently approved stub exports |
| D4 Governance | modules/governance/src/application/service.ts | Audit records and review cases, not the complete production risk/sanctions/hold system |
| CoreX stub | apps/corex-stub/ | Persistent idempotent acknowledgement; no real CoreX integration |
| Dashboard | frontend/ and backend/ | Existing React/Vite + Express console with development fixture data |

## Confirmed gaps, in priority order

### R1: CoreX eligibility is missing document-required checks

Build Plan #2 Stage 3 says a batch is for a business date and contains only journals whose reconciliation has no open blocking exceptions. `FinanceService.createBatch()` currently selects all unexported journals and does not check exception state, reconciliation eligibility or a requested business date. `approveBatch()` checks the second-person rule; `sendBatch()` checks approval, but neither adds the missing reconciliation gate. See modules/finance/src/application/service.ts:257, :271 and :284.

Consequence: the prototype can export a draft sandbox journal that the documented blocking-exception rule should exclude. Existing happy-path and approval tests do not cover this negative condition. Fix the export eligibility gate and add blocking-exception, unresolved-settlement and business-date regression tests before presenting Stage 3 as complete.

### R2: Missing bank evidence does not reliably open the required exception

Stage 3 requires a MISSING_BANK_RECEIPT exception when the bank line is absent, and describes late settlement handling. `matchBank()` adds SHORT_SETTLEMENT when candidate bank rows exist but fail matching. When there are no candidates, it leaves settlement pending without opening the required missing-bank case. See modules/finance/src/application/service.ts:179.

Consequence: the status avoids falsely claiming receipt, but the operational exception queue does not cover the required absent-evidence scenario. Implement missing/late evidence cases with explicit timing policy and tests; avoid inventing a production timeout.

### R3: Exception ownership is incomplete

New reconciliation exceptions are inserted without an owner. The owner is only populated when resolving an exception. The guide requires an owned exception queue and specifically tests a wrong amount opening an exception with an owner. See importFile(), reconcile() and resolveException() in the Finance service. An assignment workflow and ownership acceptance tests remain needed.

### R4: Stage 4 dashboard/checkout integration is not implemented

frontend/src/services/api.ts:8 uses `/api/v1`; frontend/vite.config.ts:13 proxies to port 4000. The new sandbox exposes `/v1` on port 4100. Backend workspace screens still import fixtures (backend/src/screens/workspaceFixtures.ts:4).

The login setups also differ: the old BFF uses the zoikopay realm on port 8180 and session cookies, while the sandbox verifies tokens from zoikopay-pilot on port 8181 and uses its own membership/role model. Changing only a proxy port would leave paths, sessions, permissions and response types incompatible. Secret API keys must not be embedded into the browser as a shortcut.

There are no apps/web-merchant or apps/web-ops implementations, hosted buyer checkout, connected developer-key screens or complete browser demo of sandbox transactions. Preserve the approved visual designs when connecting screens, and decide the frontend framework/contract migration deliberately.

### R5: Some documented operator and finance APIs are absent

The guide's manual provider-inquiry route and per-payment ledger route are not mounted. Inquiry exists as an Execution service method and Temporal activity, but there is no equivalent authenticated PayOps HTTP action. Journal listing exists at tenant scope; the specified per-payment ledger view does not. Several endpoint paths/role mappings differ and need contract reconciliation before generating the connected frontend client.

### R6: Verification is narrower than full acceptance

Current tests cover key permissions, tenant isolation, duplicate requests, UNKNOWN recovery, refunds, signed hooks, selected reconciliation failures, journal integrity, corrections and CoreX acknowledgement. They do not establish full Stage 3 random-sequence ledger property coverage, all missing-bank/late-settlement cases, blocked export eligibility, or Stage 4 Playwright journeys. The workflow exists locally; a remote successful CI run is not established by this review.

Formal pilot/owner signatures, the signed Finance oracle, production identity configuration, real provider credentials/adapters and production release gates remain pending. Registered versus provisional sandbox event names and internal/public ID parity also remain recorded in ADR 0007.

## Current data evidence

The latest saved audit snapshot (2026-11-25T04:18:42Z) reports 13 successful simulated payments, five successful refunds, 30 journals, six acknowledged stub exports and zero failures in its 13 implemented consistency checks. It also reports no pending queues or open exceptions in that clean dataset. These facts do not exercise the missing blocking-exception and missing-bank acceptance conditions above.

## Recommended execution order

1. Correct R1–R3 and add the missing Stage 3 negative tests.
2. Finish the operator/per-payment read APIs and freeze the gateway/session/role mapping.
3. Connect the existing Transactions, Refunds, Reconciliation and Developer screens to scoped sandbox API responses, preserving existing authorization and layout.
4. Add hosted sandbox checkout and the complete browser demo; then verify Stage 4 through CI and owner review.
5. Keep live processing disabled until the required approvals and real integrations exist.

No dashboard integration or production-completion claim should be inferred from a passing simulator demo.
