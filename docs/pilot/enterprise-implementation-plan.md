# Enterprise backend implementation plan — 2026-11-25

Authority: owner's Enterprise Payment Backend Engineering Master Prompt, received 2026-11-25. It broadens the earlier fictional pilot, but does not authorize live activation. Work proceeds as small verified increments; a completed increment is not completion of the entire master prompt.

## Phase 1 audit and preservation

Inspected the relevant D1–D4 service implementations, payment reducer/adapter, worker/workflows, API authentication/validation, shared kernel, SQL migrations, simulator/stub contracts, tests, CI and the existing console integration. The prior document-to-code review is at `docs/reports/2026-11-25-document-to-code-review.md`.

Current working baseline: NestJS modular API, Drizzle/PostgreSQL 16, forced tenant RLS, OIDC/database membership, scoped test keys, persistent payment idempotency, automatic capture simulator, UNKNOWN recovery through Temporal, partial refunds, signed hooks, balanced append-only draft journals, synthetic reconciliation and independently approved stub exports. The previous 29 tests cover named pilot scenarios, not all enterprise requirements.

Confirmed gaps:

- Exports currently lack reconciliation-blocker eligibility and business-date filtering; review and send also need revalidation.
- Missing bank receipts do not consistently open owned cases; repeated scans can create duplicate cases. Manual resolution must not manufacture bank proof.
- Provider abstraction is currently SIM-only with six tokens and three operations. Capability/version/readiness/health contracts and broader fault scenarios are incomplete.
- Explicit separate live configuration/credentials/operational readiness is unbuilt; live runtime correctly refuses startup. No real adapter or approved credential exists.
- Capture/void/expiry/reversal, disputes, payouts, links and complete operator APIs are not implemented in the TypeScript engine.
- Replay/dead-letter operator workflows, complete rate/abuse controls, metrics and alerts need work.
- Existing dashboard still calls the fixture BFF at 4000, not the sandbox API at 4100. Its session realm/roles differ.
- End-to-end browser flows, full property/fault coverage, security/restore drills, production financial oracle and release approvals remain pending.

Preserve: every existing financial/evidence row and migration checksum; current fixture labels and approved dashboard layout; existing tenant/role checks and refusal of live operation; saved test keys; legacy Go/Express/React sources; all unrelated uncommitted user changes. Use forward-only migrations and additive records instead of rewriting old journals or acknowledged exports. No provider credentials or raw keys go into documentation, Git or logs.

## Stages, acceptance and tests

| Master phase | Increment | Acceptance / required tests |
| --- | --- | --- |
| 1 Audit | This inventory and staged plan | Sources identified, gaps evidenced, preservation recorded before application edits |
| 2 Foundation | Preserve canonical state separation; add provider/environment capability contracts | No sandbox/live crossover; unsupported capabilities denied; invalid transitions and privileged access rejected |
| 3 Sandbox | Expand deterministic scenarios using stable provider instruction IDs | Pending, unavailable, delayed, duplicate and refund-failure cases reproducible; no fake financial success |
| 4 Ledger/refunds | Retain immutable journal/evidence guarantees; widen property coverage | Balance at commit; no duplicate economic effect; concurrent/refund-limit tests; original charge history unchanged |
| 5 Webhooks/recovery | Durable replay/failure operator controls | Signature/freshness tests, replay dedupe, failed delivery tracking, restart recovery, no new charge while UNKNOWN |
| 6 Reconciliation/export | First safety increment: owned/deduplicated missing-receipt cases; business-date exports; blocker and reconciliation gates at create/approve/send | Missing/incorrect bank data creates one owned case; unsafe exports refused; valid independent-approved export succeeds; new blocker before send stops delivery; historical records unchanged |
| 7 Security/operations | Scoped query/operator APIs, rate limits, readiness and controls | Tenant/role abuse tests, deterministic limits, redacted logs, actionable metrics; live remains disabled |
| 8 Provider readiness | Versioned capabilities and documented adapter conformance | SIM cannot claim real/live capability; owner-selected own simulator verified first; authorized provider sandbox required before any external integration claim |
| 9 Live | Explicitly gated future activation | NO-GO until explicit owner approval, authorized provider, credentials, financial/security/operational readiness and all required gates |
| 10 Verification | Per-increment evidence and final readiness report | Exact test results, migrations, remaining defects and separate sandbox/live verdicts; no fabricated approvals or CI claims |

Execution order uses existing dependencies: establish a fresh baseline, close the known financial safety gaps first, verify them, then advance to provider/security/reliability increments. Do not introduce a new deployable or rewrite functioning code merely to match the wording of the prompt.

## State and money decisions

The prompt lists possible lifecycle states, not an instruction to collapse independent facts. Retain canonical payment states and distinct operation outcome, refund and settlement records; map additional capabilities deliberately as implemented. Never rename SUCCEEDED to FAILED due to stale evidence, or represent a partial refund as destruction of the original capture. Monetary API values remain integer minor-unit strings and bigint internally.

## First increment design boundary

Add an immutable Finance-owned link between journals and operation/payment references for new economic events. Historical links may be derived through existing Finance settlement evidence or a verified Execution public contract, without updating journals. Do not read Execution tables from Finance SQL. Record a business date as an additive export scope. Until finer per-record blocking policies are approved, use a documented fail-closed tenant-level unresolved reconciliation blocker gate; unrelated exceptions can delay a batch rather than permit an unsafe export. Keep historic acknowledged batches unchanged and allow read-only acknowledgement replay.


## Verified increments in this implementation

Phases 2/3/6/7 received targeted increments: owned reconciliation cases and export gates; explicit multi-membership tenant selection; versioned own-SIM capabilities/health and thirteen scenarios; shared request budgets, new-charge control and scoped metrics. These are partial phase deliveries. The owner confirmed “no create own” for provider choice: external provider registration is not needed for the own-sandbox stage. Full later-phase requirements remain open, including disputes/payouts/manual capture, operator replay, hosted checkout, UI cutover, production dispatch/security/operations and live verification.
