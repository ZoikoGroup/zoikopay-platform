# Own-sandbox backend controls — 2026-11-25

## Scope and inspection

This is a verified increment against the owner's Enterprise Payment Backend Engineering Master Prompt, not completion of all ten phases. The owner chose Zoiko's own provider simulator rather than an external provider sandbox. No real provider credential was requested, created or configured.

Inspected the TypeScript API, Control/Execution/Finance/Governance services, reducer, adapter, contracts, shared kernel, worker/workflows, simulator, CoreX stub, migrations, test suites, CI and current console integration. The prior document-to-code report and `docs/pilot/enterprise-implementation-plan.md` record baseline architecture, risk findings and staged acceptance criteria. Existing Go/Express/React sources, working UI changes, private keys and financial history were preserved.

## Changes and files

- Finance service and new `modules/finance/src/application/export-policy.ts`: deduplicated owned missing-bank/late cases, append-only case history, claim endpoint and immutable journal links. Manual resolution cannot fabricate bank receipt. UTC business-date export scope and reconciliation/blocker checks at create, approval and send. Finance-owned evidence is used without cross-module SQL.
- `modules/control/src/application/service.ts`: explicit tenant selection for multi-membership identities, shared request counters, charge-control permissions and audit events.
- `packages/contracts/src/sandbox.ts`, `modules/execution/src/infra/sim-adapter.ts`, Execution service and `apps/psp-simulator/src/server.ts`: versioned SIM descriptor, real health probe, thirteen deterministic scenarios, refund failure injection, uncertainty and callback faults. Unsupported live/manual capture/void/disputes/payout capabilities are not advertised.
- `apps/api/src/app.ts`: contracts and routes for health/readiness, case claiming, dated exports, charge controls and tenant metrics; authenticated and socket-IP request limits; global raw-card/PIN rejection; security headers.
- D1–D4 service metrics: role-protected tenant counts read from their own database schemas.
- `apps/worker/src/main.ts`: expiry of old operational counters; sandbox-only runtime guards also cover the worker, simulator and stub.
- `apps/corex-stub/src/server.ts`: tenant-authenticated lookup recovers a prior ACK using the stored payload hash without a second export.
- `packages/contracts/openapi.yaml` and generated contracts/docs: regenerated routes, input schemas and scenario catalog. `scripts/pilot/sandbox-demo.mjs` supplies explicit export business date.
- `infra/pilot/realm.json` and `compose.yaml`: operations approver fixture and actual realm HTTP readiness before API startup. The first running demo encountered a closed identity connection during cold startup; the health check addresses that observed startup race.
- Integration/unit tests and runbook updated for the controls and failure cases. New Control contracts dependency is recorded in the lockfile.

## Forward-only migrations

- `0010_financial_export_controls.sql`: exception keys/blocking flag, immutable history/journal links, batch business date and database export guards.
- `0011_explicit_tenant_selection.sql`: membership resolver returns all matching bindings; ambiguous implicit selection refused.
- `0012_simulator_fault_scenarios.sql`: persisted pending outcomes/inquiry count, duplicate and invalid-signature callback controls.
- `0013_sandbox_operational_controls.sql`: tenant request budgets and new-charge controls, explicit demo enablement, operations approver fixture. Financial tables are not deleted. Expiry only deletes operational rate counters.

The persistent local sandbox was rebuilt and these migrations applied without deleting database or Temporal volumes. Reapplying the migrator succeeds without rewriting existing checksums.

## Automated evidence

- TypeScript project builds: pass, including all twelve packages in the container build.
- ESLint: pass. Module public-import boundaries: pass. Tracked diff whitespace check: pass.
- Unit tests: **10 passed, 0 failed** across four files.
- PostgreSQL 16 / real HTTP integration tests: **37 passed, 0 failed** across two files.
- Original assertions retained; intentionally bad reconciliation evidence is isolated by test tenant instead of being cleared or marked safe to bypass controls.
- Real Temporal worker SIGKILL after persisted UNKNOWN: pass; restart recovered by inquiry with exactly one simulator charge.
- Running Docker/Temporal demo: pass after realm-readiness correction; duplicate confirm, ambiguous timeout, partial refund, synthetic PSP/bank matching, independent export approval and CoreX ACK all verified.
- Persistent read-only audit: **13 invariant checks passed, 0 failures**; 20 stored intents (including 2 readonly fixtures), 18 succeeded test payments, 7 succeeded refunds, 39 balanced journals and 7 acknowledged stub exports. No pending payment/event queues, failed merchant deliveries or open review/reconciliation cases at the snapshot.
- Private per-transaction evidence: `.sandbox/transaction-audit.json`; private billing/external merchant keys remain in `.sandbox/test-keys.json` (not included in this report).

Tests exercise missing/late receipt ownership and deduplication, immutable history, no fabricated bank receipt after manual resolution, explicit dates, blockers introduced before approval/send, database export guards, ACK recovery, multi-tenant identity ambiguity, provider pending/unavailable/disconnect recovery, failed/full/partial refund limits, callback duplication/delay/stale/signature failures, rate-limit HTTP 429, metrics authorization and pause/resume recovery behavior.

## Findings and readiness

**GO: local engineering tests for the implemented own-sandbox capabilities. NO-GO: full enterprise acceptance and live money.** All bank/provider money is fictional, ledger entries remain DRAFT_SANDBOX, and CoreX is a stub. Passing tests are not finance/legal/security approvals.

Financial controls deliberately fail closed: any unresolved blocking tenant reconciliation case holds new exports. This is conservative and can delay unrelated journals. Historical acknowledged exports retain their original format; legacy unacknowledged batches without a date are refused. Local CoreX dispatch serializes control changes with a bounded HTTP exchange inside a Finance transaction; a production dispatch outbox is still required.

Security limits: all service credentials and demo identities are local-only; production secrets management, TLS, independent environment deployment, abuse protection, alerts/SLOs, backup/restore drills and an independent security review remain incomplete. The new-charge switch checks eligibility before dispatch, cannot recall an already sent instruction, and intentionally does not disable refunds or evidence recovery. Metrics are tenant database counts, not a deployed monitoring/alerting platform.

Remaining product work: manual authorization/capture/void/expiry/reversal, complete dispute/chargeback and payout workflows, payment links/hosted checkout, operator inquiry/replay/dead-letter/search/pagination APIs, broader concurrency/property/fault coverage and the React dashboard connection. The existing dashboard at 5173 still uses the fixture BFF at 4000; sandbox transactions are at API 4100. No frontend cutover or real merchant integration is claimed.

Provider status: own **SIM v2**, sandbox only. No external provider or live account connected. A future authorized provider adapter and independent verification would be necessary for real-money processing. Live startup remains refused and readiness reports NO_GO.

Recommended next stage: complete scoped operator inquiry/ledger and webhook replay/dead-letter workflows, then connect the dashboard through an approved auth/API boundary, with tests and source labels. Deliver further payment capabilities as separate auditable increments before revisiting external provider/live readiness.
