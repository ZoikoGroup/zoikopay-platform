# Zoiko Pay — Phase 1 completion and preservation evidence

Date: December 4, 2026 (Asia/Kolkata). Scope: the three expressly approved corrections only. Phase 2 has not started. All installed records inspected were sandbox records; no external provider was connected and live payments remain disabled.

## Outcome

| Approved correction | Before, independently reproduced | After | Result |
| --- | --- | --- | --- |
| Transaction URL state | URL search, merchant, dates and sorting were ignored by the form; refresh showed default filters. | Supported parameters initialize the form and requests. Filter changes reset the cursor, pagination updates the URL, refresh/back preserve scope, invalid dates are rejected rather than broadened. Previous-query rows are hidden while the next scope loads or fails. | PASS |
| Historical accounting inspection | Posted journals existed, but 18 operations lacked journal-link records and inspection omitted their accounting. | Read-only matching uses persisted operation IDs, CHARGE/REFUND kinds and canonical effect keys to expose the existing journals. All 18 installed operations show their original journal and both entries exactly once. | PASS |
| Technical-data authorization | Ordinary inspection exposed technical trace/payload information, with no separate permission. | `payments.technical.read` is separately enforced by the console proxy and payment API. Ordinary inspection is projected to business facts; alternate transaction endpoints and successful command replies cannot bypass the projection. | PASS |

[Original reproduction](artifacts/2026-12-04-phase1/reproduced-before.json) · [Browser/API results](artifacts/2026-12-04-phase1/browser-after.json).

## Implementation boundaries

**No database migrations.** The accounting correction intentionally does not backfill immutable links. Historical relationships are derived at read time from existing authoritative operation/effect keys; responses identify `HISTORICAL_EFFECT_KEY` versus `PERSISTED_LINK`. It does not infer relationships from amounts, customer names or timestamps. Existing correction relationships remain included. No journals, entries, seals, links or financial events were recreated, modified or reposted.

No changes to execution services, payment reducers, KYC services, worker processing or dispute financial behavior. API changes are response projection and a read-only technical endpoint; command execution and state transitions are unchanged. Existing OpenAPI definitions compare identically after excluding the new technical GET path. Existing records and earlier uncommitted work were preserved.

The shared frontend data hook has an opt-in scope reset used only by the transaction list and overview summary. Other callers retain their previous refresh behavior. Financial totals and amount arithmetic were not rewritten.

## Exact changed source, test and contract files

| File | Purpose |
| --- | --- |
| [frontend/src/pages/paymentUrlState.ts](../../frontend/src/pages/paymentUrlState.ts) | Validated URL parameter parsing, defaults, date ordering and cursor limits. |
| [frontend/src/pages/paymentUrlState.test.ts](../../frontend/src/pages/paymentUrlState.test.ts) | Ten URL parsing regression cases. |
| [frontend/src/pages/PaymentOperations.tsx](../../frontend/src/pages/PaymentOperations.tsx) | URL-driven form/navigation/query state; scoped loading; permission passed to inspection. |
| [frontend/src/pages/PaymentOperations.test.tsx](../../frontend/src/pages/PaymentOperations.test.tsx) | Refresh, back, pagination, filter reset, invalid dates and delayed/failed-query scope regressions. |
| [frontend/src/hooks/useApi.ts](../../frontend/src/hooks/useApi.ts) | Opt-in clearing/hiding of prior query data, including aborted requests. |
| [frontend/src/pages/PaymentInspection.tsx](../../frontend/src/pages/PaymentInspection.tsx) | Permission-controlled, lazy technical read; business summary retained. |
| [frontend/src/pages/PaymentInspection.test.tsx](../../frontend/src/pages/PaymentInspection.test.tsx) | Authorized technical display and denied/no-fetch cases. |
| [frontend/src/types/api.ts](../../frontend/src/types/api.ts) | Named technical permission. |
| [backend/src/authorization/permissions.ts](../../backend/src/authorization/permissions.ts) | Separate console permission grant. |
| [backend/src/routes/engine.ts](../../backend/src/routes/engine.ts) | Backend proxy authorization for exact technical endpoint. |
| [backend/test/engine.test.ts](../../backend/test/engine.test.ts) | Proxy permissions and forged-header/query denial. |
| [apps/api/src/app.ts](../../apps/api/src/app.ts) | Engine role gate, response projection, read-only accounting lookup inputs. |
| [apps/api/test/sandbox.test.ts](../../apps/api/test/sandbox.test.ts) | Eighteen-operation historical fixture; alternate/command API redaction and tenant tests. |
| [modules/finance/src/application/service.ts](../../modules/finance/src/application/service.ts) | Only the payment-journal read query changed. |
| [packages/contracts/src/transaction-access.ts](../../packages/contracts/src/transaction-access.ts) | Shared permission decisions, recursive business/technical response projections and endpoint scope. |
| [packages/contracts/src/transaction-access.test.ts](../../packages/contracts/src/transaction-access.test.ts) | Four authorization/projection regression cases. |
| [packages/contracts/src/index.ts](../../packages/contracts/src/index.ts) | Export shared projection/permission helpers. |
| [packages/contracts/openapi.yaml](../../packages/contracts/openapi.yaml) | New technical inspection GET contract only. |
| [packages/contracts/src/document.generated.ts](../../packages/contracts/src/document.generated.ts) | Regenerated contract document. |
| [packages/contracts/src/api.generated.ts](../../packages/contracts/src/api.generated.ts) | Regenerated API types. |

Additional deliverables: this report and its evidence directory. The existing local `.sandbox/transaction-audit.json` inspection artifact was refreshed by the read-only ledger audit. [Machine-readable file list](artifacts/2026-12-04-phase1/changed-files.json) · [Phase-only patch](artifacts/2026-12-04-phase1/phase1.patch).

## Security and permission evidence

| Principal / access path | Verified behavior |
| --- | --- |
| Console merchant developer / stored engine `merchant_developer` membership | Separate technical permission granted; own-tenant technical endpoint returns 200 with permission marker. Existing financial permissions were not expanded. |
| Merchant administrator, viewer and payment operator without technical permission | Direct engine technical endpoint returns 403, including forged permission headers. Ordinary inspection/timeline/operation/events/payment responses omit technical fields. |
| Ordinary command writer | Create/cancel replies also omit internal metadata/technical fields. Processing and persistence remain unchanged. |
| Anonymous request | Engine technical endpoint returns 401. |
| Cross-tenant developer | Foreign payment unavailable (404 in installed browser/API journey; unauthorized tenant membership rejected in integration tests). |
| Browser manipulation | No technical control for ordinary operator; query-string bypass rejected by proxy; UI permission does not replace backend enforcement. |
| Authorized technical response | Credential, bearer-token and sensitive authentication fields remain redacted. |

Business responses preserve amounts, payment/refund outcomes and safe provider references, while removing internal payloads, metadata, routing explanations, raw request/response content and record trace details. Request correlation IDs required by the existing error contract remain available; they are not credentials. KYC and dispute response policies were not changed by this projection.

Technical access uses existing authenticated, stored membership roles, not caller-supplied role or permission claims. It is not a new arbitrary permission-management UI. A valid merchant server API credential retains the existing engine merchant-developer role behavior; tenant and existing read controls still apply. Console merchant developers were not silently granted ordinary financial-dashboard permissions.

## Tests and exact results

Final local runs, not carried-forward implementation claims:

| Command / evidence | Result |
| --- | --- |
| `vitest run --config vitest.pilot.config.mts` — [log](artifacts/2026-12-04-phase1/unit-tests.log) | 28 files; **200 passed**. |
| `vitest run --config vitest.pilot.integration.config.mts` — [log](artifacts/2026-12-04-phase1/api-tests.log) | 6 files; **148 passed**. Includes existing payment/refund, idempotency, duplicate posting, tenant, KYC and upgrade regressions. |
| `npm --prefix frontend test -- --run` — [log](artifacts/2026-12-04-phase1/frontend-tests.log) | 25 files; **198 passed**. |
| `npm --prefix backend test` — [log](artifacts/2026-12-04-phase1/backend-tests.log) | 19 files; **166 passed**. |
| Existing startup/readiness tests — [log](artifacts/2026-12-04-phase1/startup-tests.log) | **3 passed**, separately counted. |
| `pnpm pilot:build`, `pilot:typecheck`, `pilot:lint` | PASS; module boundary checks pass. |
| Frontend build/lint; console backend typecheck/lint | PASS. Frontend build retains a non-blocking large-chunk advisory. |
| Real local Chrome, desktop 1440px and mobile 390px — [results](artifacts/2026-12-04-phase1/browser-after.json) | **8 browser/API groups passed; zero JavaScript errors; zero financial commands** against installed records. |

Total: **712 regression tests passed**, plus 3 startup checks. API integration tests create disposable isolated test databases and fictional SIM transactions, not installed financial records. The historical test reproduces the old event shape rather than disabling immutable triggers or deleting journal links. Docker access was needed to run integration tests; a restricted-runtime attempt could not initialize test containers and was rerun successfully with Docker access. An early pagination assertion was updated to wait for the newly scoped fetch before clicking Previous; the final suite is green.

Screenshots: [Before](artifacts/2026-12-04-phase1/before.png) · [Desktop URL filters](artifacts/2026-12-04-phase1/filters-1440.png) · [Mobile URL filters](artifacts/2026-12-04-phase1/filters-390.png) · [Historical accounting and hidden technical control](artifacts/2026-12-04-phase1/accounting-and-no-technical.png).

## Financial and KYC preservation

- **18/18 historical operation relationships verified** against actual installed journal IDs and original entries, across 13 payments. [Operation inventory](artifacts/2026-12-04-phase1/historical-operations.json).
- Read-only ledger audit: **13 integrity checks, zero violations**, including balance, duplicate journal effects, refund totals, signed outcome evidence, tenant links and successful-operation journal coverage. Existing 74 journals, captured 260900 USD minor units and refunded 60000 minor units retained. [Audit](artifacts/2026-12-04-phase1/financial-audit.log).
- **25 protected tables: identical before/after row counts and ordered row fingerprints.** Includes financial journals/entries/links/seals, payment/refund/attempt/evidence/timeline records, disputes and KYC applications/documents/jobs/history/submissions/consent/holds. Authentication budgets and normal HTTP request audit activity are outside this no-financial-write comparison. [Preservation proof](artifacts/2026-12-04-phase1/preservation.json) · [Before](artifacts/2026-12-04-phase1/database-before.json) · [After](artifacts/2026-12-04-phase1/database-after.json).
- **24/24 legacy-held applications still DENY** through the actual existing backend eligibility method; all retain `legacy_authorized_reverification_required`. No approval, document or hold records changed. [Individual eligibility results](artifacts/2026-12-04-phase1/legacy-after.json).

## Runtime, remaining issues and rollback

Only the local sandbox API image was rebuilt and its API container restarted after checks. No migration was run against the installed database; databases, workers and provider configurations were not restarted or changed for this correction. The development console/frontend use the updated local source.

Historical immutable link rows remain absent by design; inspection now resolves those relationships without modifying accounting. This is a visibility repair, not an accounting rewrite. The UI bundle-size advisory remains. Existing non-closed governance cases reported by the ledger audit were not resolved as part of Phase 1. External provider connectivity, live readiness and unapproved audit recommendations are not certified or implemented by these results. No Phase 2 work, commit or push was performed.

Rollback requires **no database rollback, down migration or financial reposting**. Preserve the evidence and use the phase-only patch/file list to reverse only these changes in a separate reviewable working copy; do not reset the whole repository because it contains prior work. Regenerate contracts, rebuild the affected packages/console and restart only the sandbox API if reverting its read logic. Reverting to the old response behavior would reintroduce the confirmed disclosure defect: keep technical access disabled and retain response redaction until an approved replacement is available. Removing the historical fallback only hides the affected accounting relationships again; it must never be replaced with journal recreation.

**Phase 1 complete. Sandbox only; live payments disabled. Stop for review.**
