# Zoiko Pay — two approved Phase 1 authorization corrections

December 4, 2026 · sandbox only. Both independently reproduced response-authorization gaps are corrected. Phase 2 has not started. No provider connections or live payments were enabled.

## Exact changes

Only three source/test files changed:

1. [packages/contracts/src/transaction-access.ts](../../packages/contracts/src/transaction-access.ts) — adds `payment_links` and `finance/journals` path families to the existing server-side transaction response projection. One selector line changed; no new permission model or role grants.
2. [packages/contracts/src/transaction-access.test.ts](../../packages/contracts/src/transaction-access.test.ts) — expands path coverage and adds two regression cases for retained business facts and authorized technical fields.
3. [apps/api/test/sandbox.test.ts](../../apps/api/test/sandbox.test.ts) — adds two integration cases for persisted link history and finance journals, including unauthorized/authorized reads, command replies, idempotent replies, unsupported history/related paths and tenant boundaries.

**No migrations.** No changes to payment processing, state transitions, finance posting/query services, KYC evidence/decisions/holds, dispute behavior, role grants, proxy routes or public checkout. Existing working projection logic is reused at the engine API response boundary, so direct API access is protected as well as console traffic. Generated build outputs were rebuilt; API contracts and database schema were not changed.

[Exact phase-only patch](artifacts/2026-12-04-phase1-security/security.patch) · [Source-preservation hashes](artifacts/2026-12-04-phase1-security/source-preservation.json).

## Before-and-after API evidence

Fresh fictional local identity requests, same installed sandbox records:

| Identity / path | Before | After |
| --- | --- | --- |
| Merchant admin, `GET /v1/payment_links/pl_01a23acf3f1277c3be6a6a5b9d19ae63` | 200; `history[].detail` and `history[].trace_id` present without technical permission. | 200; those internal fields absent. History actions, actors, versions, timestamps, linked payment facts and checkout sharing path retained. |
| Merchant viewer, same link detail | 200; internal detail/trace fields present. | 200; fields absent, ordinary link access retained. |
| Finance, `GET /v1/finance/journals` | 200; journal `trace_id` present without technical permission. | 200; `trace_id` absent. Journal identity, effect/source references, approval status, posting time and accounting entries retained. |
| Authorized merchant developer, link detail in isolated integration fixture | Existing technical entitlement. | 200; history detail and trace preserved; token hash/cipher excluded. |
| Authorized merchant developer, existing own-tenant payment `/technical` | 200. | 200; authorized technical fields retained and credentials excluded. Foreign payment remains 404. |

[Before direct requests](artifacts/2026-12-04-phase1-security/before-direct.json), [after direct requests](artifacts/2026-12-04-phase1-security/direct.json), [comparison](artifacts/2026-12-04-phase1-security/api-comparison.json). Evidence records field names and statuses, not secrets or raw sensitive payloads.

## Server-side scope and permissions

The existing authenticated engine role still decides `payments.technical.read`. Browser headers or query parameters cannot grant it. Existing console and engine role checks still execute before the response projection. Ordinary users receive the business projection; permitted technical readers receive the existing credential-safe technical projection.

Coverage includes link list/detail and successful create/action/idempotency-replay replies. Finance journal list and the already-protected payment inspection accounting view are checked. Descendant history/related paths are included in the selector; routes that do not exist still return 404 rather than exposing another representation. Query-string attempts to request technical fields do not bypass protection. Public checkout is deliberately outside this selector and its existing safe response contract is unchanged; original public checkout/payment-link regressions pass.

This correction does **not** grant finance read permission to merchant developers. There is no existing engine role combining finance-journal read with technical permission: finance roles retain redacted business reads, while merchant developers retain their established link/payment technical reads and remain denied the finance endpoint. Authorized technical projection retention is also covered by a unit regression. No financial access was expanded to demonstrate an otherwise forbidden request.

## Fresh test results

| Suite / command | Exact result |
| --- | --- |
| `vitest run --config vitest.pilot.config.mts` | **202 passed**, 28 files. |
| `vitest run --config vitest.pilot.integration.config.mts` | **150 passed**, 6 files, 182.18 seconds. |
| `npm --prefix backend test` | **166 passed**, 19 files. |
| `npm --prefix frontend test -- --run` | **198 passed**, 25 files. |
| Final focused API rerun for the two new security cases | **2 passed, 52 skipped**, 1 file; final command-reply assertions included. These two are not added again to the full-suite total. |
| Core/API build and typecheck, lint and import-boundary checks | PASS. |
| Frontend build/lint and console backend typecheck/lint | PASS. Existing frontend chunk-size advisory remains non-blocking. |
| Expanded installed direct API matrix | **42 read-only requests**, zero unauthorized internal-field disclosures. |
| Expanded installed console-proxy matrix across five identities | **91 read-only requests**, zero unauthorized internal-field disclosures. Expected permitted developer technical responses remain available. |
| Desktop/mobile Chrome | **8 groups passed**, zero JavaScript errors, zero financial commands against installed records. |

**Full regression total: 716 passed (202 + 150 + 166 + 198).** API tests use disposable fictional sandbox databases. No installed payment/link/journal/KYC records were written by these tests. A test-only TypeScript optional-array assertion initially failed compilation; it was corrected, and final build/typecheck/tests pass. No unrelated application change resulted.

Logs: [Core](artifacts/2026-12-04-phase1-security/unit.log), [API](artifacts/2026-12-04-phase1-security/integration.log), [Console](artifacts/2026-12-04-phase1-security/console.log), [Frontend](artifacts/2026-12-04-phase1-security/frontend.log), [Focused cases](artifacts/2026-12-04-phase1-security/focused-security.log), [Build](artifacts/2026-12-04-phase1-security/build.log), [Typecheck](artifacts/2026-12-04-phase1-security/typecheck.log), [Lint/boundaries](artifacts/2026-12-04-phase1-security/lint.log).

Browser/API evidence: [Proxy matrix](artifacts/2026-12-04-phase1-security/access.json), [Eight browser groups](artifacts/2026-12-04-phase1-security/browser-after.json), [Desktop](artifacts/2026-12-04-phase1-security/filters-1440.png), [Mobile](artifacts/2026-12-04-phase1-security/filters-390.png), [Historical accounting view](artifacts/2026-12-04-phase1-security/accounting-and-no-technical.png).

## Financial, KYC and permission preservation

- **25 protected table fingerprints identical** before/after this correction and against the original pre-Phase-1 baseline. Includes payments/refunds/attempts/provider evidence/timeline, journals/entries/links/seals, disputes and KYC evidence/history/decisions/holds. Normal authentication budgeting and HTTP access audit events are outside this no-financial-write comparison.
- **18/18 historical operations** still resolve to their correct original journals; exactly one journal per effect, two balanced entries each. No reposts or recreated journals.
- Read-only financial audit: **13 checks, zero violations**; 74 journals, captured 260900 USD minor units, refunded 60000 minor units remain unchanged. Duplicate posting and invalid refund totals remain zero.
- **24/24 legacy-held applications remain DENY** through the actual existing backend eligibility method. All preserve `legacy_authorized_reverification_required`.
- Existing integration regressions for independent corrections/export, large-refund and routing approval, KYC maker-checker and tenant isolation pass. Underlying execution, finance and KYC service source hashes are unchanged.

[Summary](artifacts/2026-12-04-phase1-security/summary.json), [DB before](artifacts/2026-12-04-phase1-security/database-before.json), [DB after](artifacts/2026-12-04-phase1-security/database-after.json), [18 journal checks](artifacts/2026-12-04-phase1-security/historical.json), [24 eligibility checks](artifacts/2026-12-04-phase1-security/legacy.json), [Financial audit](artifacts/2026-12-04-phase1-security/financial.log).

## Runtime and rollback

Only the local sandbox API image was rebuilt and its API container restarted with `--no-deps --no-build`. No installed migration was run and no database/worker/provider configuration was changed. No commit or push was performed.

No database rollback or accounting reversal is necessary. For an approved rollback, preserve these artifacts, stop only the sandbox API, and first check reversal of the [three-file patch](artifacts/2026-12-04-phase1-security/security.patch) using `git apply --check -R docs/reports/artifacts/2026-12-04-phase1-security/security.patch`. Reverse only this patch in the existing working copy; do not reset unrelated work. Rebuild packages before further testing. **Do not restart an unprotected API:** reversing the selector restores the two confirmed disclosures. Retain the projection, or keep the API stopped until an approved secure replacement is available. No journals, KYC records or legacy holds should be restored, reset or rewritten.

Existing five open governance review cases and external-provider/live-readiness dependencies remain outside this correction. No genuine external-provider activity is claimed. **Both approved security gaps are closed within the tested scope. Live payments remain disabled. Stop here; no Phase 2 without separate approval.**
