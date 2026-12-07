# Zoiko Pay — independent Phase 1 verification

December 4, 2026 · sandbox only · no application-code changes · Phase 2 not started.

**Acceptance result: CONFIRMED DEFECT.** Accounting visibility and preservation, tenant boundaries, legacy holds and regression behavior pass. The separate technical-data permission is not yet enforced on every related read path. This report supersedes an unconditional interpretation of the earlier completion report; passing tests alone do not close the two reproduced gaps below.

## Findings

| Verification | Classification | Evidence |
| --- | --- | --- |
| All 18 historical operations reference their correct existing journals | PASS | Independent SQL joins match the expected operation ID, payment ID, tenant, kind and effect key to each original journal ID. All operations succeeded, journals have `PROVIDER_EVIDENCE` source, one journal per effect and two balanced entries. Browser/API inspection exposes all 18 original journal relationships across 13 payments. |
| Posted journals not modified, duplicated or recreated | PASS | All 25 protected table fingerprints match both the pre-Phase-1 baseline and the beginning/end of this verification. Existing 74 journals and their entries/links/seals are unchanged. Duplicate journal effects: zero. |
| Primary transaction technical access | PASS | Unauthorized direct `/technical` requests return 403 despite forged permission headers. Ordinary inspection/timeline/operation/events reads are redacted. Authorized developer own-tenant technical access returns 200; foreign payment returns 404. |
| Technical protection across **all** related paths | CONFIRMED DEFECT | Payment-link detail/history and finance-journal reads bypass the new response projection. Reproductions below. |
| Required business and technical role access | PASS within tested matrix | Existing ordinary business reads remain available to permitted merchant/admin/operator accounts; developer technical reads remain available. Finance journal business access remains available. No extra financial permissions were granted to developers. The unchanged role restrictions still deny finance-only identities ordinary payment operations. |
| Tenant isolation | PASS in tested paths | Existing integration regressions and installed browser developer/foreign-payment check pass. No cross-tenant operation links in financial audit. This does not certify every unrelated module. |
| Maker-checker | PASS | Existing tests for independent corrections/export approval, large refund approval, routing approval and KYC reviewer controls pass. Relevant execution and KYC source files are unchanged; no installed decision was issued during verification. |
| All 24 legacy-held KYC applications | PASS | Each existing application returns DENY from the actual backend `canExecute` guard with `legacy_authorized_reverification_required`. Hold and KYC table fingerprints unchanged. |
| Existing payment/refund/financial integrity | PASS | Existing success, failure, duplicate request/callback, timeout recovery, partial/full/multiple refunds, refund reservation and immutable-journal regressions pass. Read-only installed ledger audit has zero violations across 13 checks. |
| No additional application changes | PASS | 279 source/contract/migration files fingerprinted before/after verification: zero changes. No migrations, provider activation, service restart, financial commands or live payment activation performed. Only this report and audit artifacts were added. |

## Two independently reproduced authorization gaps

### V1 — payment-link history bypass

`GET /v1/payment_links/pl_01a23acf3f1277c3be6a6a5b9d19ae63` returns 200 to fictional local merchant administrator and viewer identities whose `/technical` access is denied. The response includes `history[].detail` and `history[].trace_id`. The same path returns these fields through the console proxy for `ops.agent`.

Source: `modules/execution/src/application/service.ts`, `link()` selects history `detail,trace_id`; `packages/contracts/src/transaction-access.ts`, `transactionReadPath()` excludes `payment_links`; `apps/api/src/app.ts` therefore does not apply the technical/business projection to this response. Existing payment-link financial permissions remain enforced, but the separate technical permission does not protect these internal history fields.

### V2 — finance journal trace bypass

`GET /v1/finance/journals` returns 200 with `items[].trace_id` to the fictional direct-engine `finance` identity, while its `/technical` access returns 403. The console proxy also exposes journal trace IDs to `merchant.finance` and `fin.controller.a`, neither of which receives the separate technical permission.

Source: `modules/finance/src/application/service.ts`, `journals()` includes `j.trace_id`; `transactionReadPath()` excludes `finance/journals`. This is a technical-visibility policy gap, not a failure of the existing finance read permission.

Both findings are bounded: the observed fields are internal correlation/history data, not raw card numbers, CVV, identity documents or credentials. No cross-tenant disclosure was observed. Audit-only request correlation headers and error trace IDs are not classified as these defects. Authorized developer technical payloads are expected and were not counted as unauthorized disclosure.

**Recommended correction, not implemented:** retain finance/payment-link business access and histories, but apply permission-aware projection to these alternate responses, with direct-engine and proxy regression cases. Recheck that bearer link sharing and authorized business history remain usable. No financial processing or posted accounting change is needed. Separate approval is required before any implementation.

[21 direct API requests](artifacts/2026-12-04-phase1-independent/direct.json) · [66 console-proxy requests across five identities](artifacts/2026-12-04-phase1-independent/access.json). Evidence stores status codes and field names rather than credential or payload contents.

## Exact fresh test results

| Existing suite / run | Result |
| --- | --- |
| Core: `vitest run --config vitest.pilot.config.mts` | 28 files, **200 passed**. |
| Database/API: `vitest run --config vitest.pilot.integration.config.mts` | 6 files, **148 passed**, 128.18 seconds. Disposable Docker test databases only. |
| Console backend: `npm --prefix backend test` | 19 files, **166 passed**. |
| Frontend initial run: `npm --prefix frontend test -- --run` | **197 passed, 1 failed**. Existing Super Admin landing-page test could not find its heading during the concurrent run. |
| Frontend unchanged full rerun, after the integration suite | 25 files, **198 passed**, 15.44 seconds. No test or code edits. The initial intermittent navigation failure remains disclosed; it was not repaired or declared permanently resolved. |
| Installed desktop/mobile Chrome journeys | **8 groups passed**, zero JavaScript errors, zero financial commands. Includes URL state, delayed-query scoping, all 18 accounting relationships, ordinary technical denial and authorized developer/cross-tenant checks. |
| Expanded installed read-only access checks | **66 proxy + 21 direct API requests executed**. These are observations, not “87 passing security tests”; they reproduced V1 and V2. |
| Installed financial audit | **13 checks passed, zero violations**. Existing five open review cases remain open and were not cleared by this audit. |

Final unchanged-code suite results total **712 passed** (200 + 148 + 166 + 198). The earlier frontend run was 711 passed / 1 failed across those suites. No new regression tests were added because this task prohibits code changes. Builds/typechecks were not rerun in this verification; their prior results are not represented as fresh runs.

Logs: [Core](artifacts/2026-12-04-phase1-independent/unit.log), [API](artifacts/2026-12-04-phase1-independent/integration.log), [Console](artifacts/2026-12-04-phase1-independent/console.log), [Initial frontend](artifacts/2026-12-04-phase1-independent/frontend.log), [Frontend rerun](artifacts/2026-12-04-phase1-independent/frontend-rerun.log), [Browser results](artifacts/2026-12-04-phase1-independent/browser-after.json).

## Installed records and preservation proof

- [Individual 18-operation SQL results](artifacts/2026-12-04-phase1-independent/historical.json): correct journal identities, tenant/payment/effect association, unique effect, entry count and balance.
- [Individual 24-application backend denials](artifacts/2026-12-04-phase1-independent/legacy.json).
- [Protected database before](artifacts/2026-12-04-phase1-independent/database-before.json), [after](artifacts/2026-12-04-phase1-independent/database-after.json), compared with the saved pre-Phase-1 baseline. Includes payment/refund/attempt/provider evidence/timeline, journal/link/seal, dispute and KYC document/approval/hold records. Normal authentication budgets and append-only HTTP access auditing are outside this protected-record fingerprint comparison.
- [Financial checks](artifacts/2026-12-04-phase1-independent/financial.log): 74 journals, 52 stored intents, captured 260900 USD minor units, refunded 60000 minor units; no duplicate effects, invalid refund totals, unbalanced journals, unsupported final outcomes or cross-tenant operation links.
- [Source preservation](artifacts/2026-12-04-phase1-independent/source-preservation.json) and [verification summary](artifacts/2026-12-04-phase1-independent/summary.json).

Screenshots: [Desktop URL state](artifacts/2026-12-04-phase1-independent/filters-1440.png), [Mobile URL state](artifacts/2026-12-04-phase1-independent/filters-390.png), [Original historical accounting display](artifacts/2026-12-04-phase1-independent/accounting-and-no-technical.png).

No genuine external-provider transaction or verification is claimed. The existing execution configuration remains SIM-only, source and protected records are unchanged, and no activation was performed. **Live payments remain disabled. No Phase 2 work. Wait for separate approval.**
