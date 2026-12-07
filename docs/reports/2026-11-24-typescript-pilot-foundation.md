# TypeScript replacement pilot foundation verification

Date: 2026-11-24. Branch: rebuild/typescript-pilot. Scope: local foundation increment under ADR 0007; no production approval or payment execution.

Verified locally:

- Workspace build passes for all nine packages, including a clean Node 22 Docker build with a frozen pnpm lockfile.
- Workspace typecheck, ESLint, module import boundary check and generated contract freshness pass. Dependency peer compatibility check is clean.
- Three unit/property tests pass: exact minor-unit arithmetic, invalid/overflow/currency rejection, UUIDv7 and injectable event clock.
- Eight PostgreSQL 16 integration tests pass: production configuration refusal; signed identity and database roles; owned versus foreign payment access and trace-linked audit; unset-tenant RLS and database permissions; hashed API key lifecycle; pilot eligibility; unapproved cell denial; rollback and inbox replay deduplication.
- Finance cannot read individual payment fixtures. JWT role claims do not override stored viewer membership.
- Separate Docker API, PostgreSQL and Temporal report healthy; local Keycloak successfully issues real signed access tokens. Migration job exits successfully and verifies existing history.
- Real local Keycloak demo returns 200 for identity and the owned fixture, 404 for an existing foreign fixture. Each response carries an OpenTelemetry trace ID.
- Attempting to truncate audit evidence as the local migration administrator is rejected by the append-only trigger.

The existing dashboard and legacy backend changes were preserved. This verification does not claim a new full legacy regression run or remotely passed GitHub checks; the new workflow is prepared locally.

Still pending: formal scope and ownership signatures, contract/role mapping decisions, broader HTTP adapter/error auditing, Stage 2 simulator/Temporal payment workflows and idempotent financial commands, Stage 3 ledger/reconciliation/CoreX, and frontend cutover. No real payment provider or live credentials are configured.

Startup and verification commands: [pilot runbook](../pilot/README.md).
