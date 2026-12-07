# Local sandbox backend verification — 2026-11-24

Scope: the fictional backend pilot from Engineering Build Plan #2, extended at the owner's request with a usable test environment and merchant test keys. Branch: rebuild/typescript-pilot. Production approval is not claimed.

## Implemented

D1 provides verified OIDC membership, role checks, separate server/publishable test keys, hashed secret storage, immediate revocation, merchant webhook registration and encrypted signing secrets. D2 provides tenant-isolated intent creation, confirmation, cancellation before dispatch, simulated buyer authentication, reserved partial refunds, persistent idempotency, immutable provider evidence, authenticated webhook inboxes, ordered timelines and an outbox. The independent HTTP simulator provides stable provider instructions, deterministic scenarios, inquiry and durable signed callbacks.

A real Temporal worker executes payment operations and UNKNOWN recovery. It never issues a new charge instruction to resolve uncertainty. D4 records append-only audit and independent reviews. D3 consumes confirmed economic facts into balanced, append-only DRAFT_SANDBOX journals, supports separately approved reversals, imports immutable synthetic files, matches corrected evidence and bank credits, opens reconciliation exceptions and exports independently approved batches to a persistent CoreX stub.

All services run beside the legacy stack. The original frontend and backend changes were preserved.

## Evidence

- 22 integration tests passed under Node 22 against isolated PostgreSQL 16 and real HTTP simulator/stub/receiver servers.
- Seven unit/property tests passed for exact money, identifiers, injectable time and reducer safety.
- All 12 workspace builds passed, including clean Docker builds with frozen dependencies.
- Workspace typecheck, ESLint, import boundary checks, generated contract freshness and Git whitespace checks passed. Dependency peer compatibility is clean.
- The Docker migration job completed and API, simulator, Temporal worker, PostgreSQL, Keycloak and CoreX stub started successfully.
- The full Docker demo passed: concurrent confirmation replay, successful capture, inquiry recovery, partial refund, journal delivery, synthetic settlement and bank matching, independent export approval and CoreX acknowledgement.
- Crash injection passed: the sandbox worker was killed with SIGKILL after a persisted UNKNOWN result, restarted, and Temporal resolved the operation by inquiry. The simulator retained exactly one charge effect.
- Two generated credential sets exist locally for Billing and an isolated external merchant. The credentials file is owner-readable only, its directory is owner-accessible only, and Git ignores it. No raw key values were printed.
- The external merchant's generated key receives 404 for Billing's existing payment fixture. The public OpenAPI document is served successfully.
- Database checks reject fabricated final outcomes without matching provider evidence, over-refunds, unbalanced journals and edits to immutable evidence. Bad/stale signatures and malformed JSON do not persist raw card bytes.

## Limits and decisions

Financial journals use the draft oracle and synthetic bank evidence. Formal pilot signatures, production role/event mappings, financial rules, commercial pricing, production operations and real PSP adapters/credentials remain pending. Unregistered terminal failure/cancellation events are not invented; callers can inspect final state and timeline. The existing dashboard still connects to its original BFF and fixtures. Hosted customer checkout and frontend cutover are separate work.

The workflow is prepared to run these checks in GitHub Actions, but this report records local verification; no remote CI result or push is claimed.

Runbook: [docs/pilot/README.md](../pilot/README.md).
