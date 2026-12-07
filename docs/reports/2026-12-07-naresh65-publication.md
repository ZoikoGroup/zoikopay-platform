# Naresh_65 local sandbox source publication

This PR publishes the previously untracked TypeScript sandbox baseline together with the existing console integration and review documentation. It is intentionally a full application-baseline handoff, not a claim that every added line is a new Phase 2 change.

The branch was fast-forwarded from its old commit to main (`aead8b6`) without conflict in an isolated worktree. The original dirty working tree was preserved. Files are selected through an explicit path allowlist, not directory-wide staging. Private .env/key files and raw logs, screenshots, database snapshots and bulk local evidence are excluded. Safe source fingerprints/review manifests and the before-component required by browser tests are included. Historical report links to excluded raw evidence refer to locally retained archives, not newly published public evidence.

## Acceptance boundary

Phase 2 remains OPEN / NO-GO. Proposed 0035 R1 and NR2 SQL remain under docs/reports/proposals, outside the 34-file applied migration catalogue. Neither proposal was applied. Individual notification-attempt production integration and database acceptance remain incomplete. Live payments, real-money processing, production acquiring and external verification are not enabled by this PR. Existing 18 historical journal mappings and 24 legacy KYC hold controls are preserved in source; installed financial records were not changed or freshly reverified by this publication task.

## Publication checks

- Isolated frozen pnpm install; pilot generation, lint/boundaries, type checks, build and 202 core tests.
- Console backend/frontend fresh npm installs; lint, type checks, builds, 168 backend tests and 211 frontend tests.
- Go build and unit/race tests.
- Additional Go lint/vulnerability/generated checks and GitHub CI results are reported in the PR, not assumed here.
- The confirmed cross-spawn development-tool advisory was addressed by a compatible transitive lockfile update to 7.1.2 in the two npm locks and pnpm lock; application processing logic and dependency major versions are unchanged. Other audit findings are reported separately rather than hidden or force-upgraded.
- Notification proposal preparation checks are not represented as migration tests. No new database migration or installed-service deployment was performed locally.

Public source publication is not production-readiness acceptance or authorization to merge/deploy. Review existing incomplete services and provider-account dependencies before planning further work.

Final publication validation: all 581 non-database tests passed (202 core, 211 frontend, 168 backend); frontend/backend lint, typecheck and builds passed. Pilot contract generation, lint, boundaries, typecheck and build passed. Go build/unit-race, lint (0 issues), vulnerability call-graph scan (0 affected vulnerabilities), tidy and generation passed. Nine moderate npm audit findings remain in each console toolchain; high/critical findings are zero after the compatible lock update. Console CI now uses the same bounded two-worker test configuration without skipping assertions. Whitespace/CSV line-ending cleanup is publication-only. Database/browser acceptance and proposed migration execution were not rerun locally. GitHub CI must still be observed independently.
