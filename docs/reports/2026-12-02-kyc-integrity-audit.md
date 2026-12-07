# Merchant verification integrity audit — 2 December 2026

## Scope and readiness

Sandbox only. Existing onboarding, encrypted evidence, versioned submission manifests, consent, workers, Cashfree/Sumsub adapters, independent review and audit records were retained. No real merchant details were used in tests or submitted to providers. No live capability was enabled. This is **not production-ready KYC** and does not complete unavailable external verification.

## Database inspection

Read-only inspection found 40 applications: 24 APPROVED, 12 DRAFT, three UNDER_REVIEW and one INFORMATION_REQUIRED. Every APPROVED application was inspected through a metadata-only query; the complete population is recorded in `.sandbox/validation/kyc-approved-before.json` (local restricted artifact).

All 24 approved applications rely on simulator checks; zero have provider-sandbox checks. Eighteen use an earlier evidence policy. None had missing approval history, invalid active documents or incomplete current checks in the initial query. These counts establish stored sandbox workflow state, **not identity authenticity, legal sufficiency or external verification**. Historic authority/consent cannot be retroactively certified by this audit.

Existing approvals lacked a frozen snapshot of the exact evidence and check results reviewed. Their statuses and decisions have been preserved. The hardened execution gate denies approvals without a binding: remediation requires fresh submission, verification and independent review. Do not backfill approval hashes onto old decisions.

## Confirmed defects fixed

1. **High: insufficient approval binding.** Approval history previously retained lists of IDs, without immutable result/evidence digests. `modules/control/src/application/kyc-binding.ts` builds a sorted snapshot of current evidence versions, source links, hashes, validity metadata and check/result digests, bound to encrypted profile digest and submission. New decisions retain the snapshot, reviewer role, reviewed application version and previous decision reference in the existing append-only history. Payment eligibility recomputes the digest and denies missing or changed bindings. Provider receipt/consent/expiry checks remain independently enforced.
2. **High: overbroad manual transcription update.** `kyc.ts::fieldReview` previously updated any INCONCLUSIVE job linked to the document. It now updates only a DOCUMENT job with the document-review-required code. Existing malware/alteration/readability checks, matching-field validation and independent checker rules remain. Transcription is explicitly identified as `MANUAL_TRANSCRIPTION`, `FIELDS_ONLY`, not authenticity or real verification.
3. **Medium: provider callback ordering.** Sumsub stale-event detection previously depended only on completed review time. `kyc-managed.ts::callback` now locks and uses a persisted callback timestamp watermark; older/equal events and superseded submissions are audited without clearing current evidence or changing application state. Signed callbacks still only trigger authenticated status retrieval, never establish a pass themselves.
4. **Medium: append-only TRUNCATE gap.** Migration 0028 adds statement-level truncation rejection to KYC application history, job history, field reviews, profile versions, submissions and callback inboxes. Existing update/delete guards, grants and forced tenant RLS remain intact.
5. **Visibility/history:** history and attempt records now include correlation/submission context. Application responses expose a separate decision-history projection of the existing immutable records. The existing UI shows reviewer authority, UTC decision time, versions, binding status and explicit legacy approval warnings. The application list flags old approvals for fresh review. No parallel decision workflow was introduced.

## Existing controls inspected and preserved

- `kyc.ts`: create/update/upload/reuse/submit/retry/review/fieldReview/process/finish/finalize/recover/expire/remediate/callback. Version locking, tenant-scoped idempotency receipts, frozen job manifests, independent recommender/checker and maker rejection remain.
- `kyc-policy.ts`, `kyc-evidence.ts`, `kyc-risk.ts`: entity/person scope, ownership threshold/control, evidence compatibility, policy mapping, risk and supported India policy. Unsupported countries and unimplemented exceptions remain blocked.
- `kyc-external.ts`, `verification-sandbox.ts`, `cashfree-auth.ts`, `verification-config.ts`: private credentials, fixed sandbox endpoints, authorized tenants and approved fictional fixtures, scoped/expiring consent, transport uncertainty and provider response mapping.
- `kyc-managed.ts`, `sumsub-sandbox.ts`, `provider-proof.ts`: hosted sessions, request signing, encrypted reports/links, response-specific evidence, durable attempts, replay checks, authenticated refresh and provider-receipt binding.
- `service.ts::canExecute`: backend sandbox execution eligibility, current policy, completed manifest, active evidence, duplicate identity, provider receipts, consent and new immutable decision binding.
- Existing migrations 0014–0027, frontend MerchantOnboarding/VerificationCenter, console proxy permissions and browser smoke scripts.

## Remaining gaps and external dependencies

- **Cashfree and Sumsub authorized sandbox accounts/credentials and entitled products are absent.** All transport tests use offline fictional fixtures. Genuine external verification and operational connectivity have not been established.
- **CKYCR is not connected:** authorized reporting-entity/partner access, current API contract, credentials/certificates and approved retrieval/authentication workflow are required. Recording consent does not grant registry access.
- Identity/liveness/authenticity/sanctions/associated-party coverage requires provider product/level entitlements, approved fictional identity/media fixtures, scoped consent and actual authenticated responses. Unavailable checks remain incomplete; OCR or a GREEN webhook cannot replace them.
- A dedicated persisted reviewer assignment queue, formal escalation ownership/SLA and independently approved exception policy remain incomplete. Existing current-version independent recommendation and separate checker are enforced; this report does not claim a full case-management system.
- Historical free-text review notes may contain sensitive content. Restricted reviewer access and encrypted underlying profiles do not make historical note content automatically redacted. Broader field-level history redaction/retention requires further work.
- History projections remain bounded (100 application events / 300 attempts), without cursor pagination. Complete records remain in the database.
- Production verification, regulatory/legal review, operating procedures, access/penetration review, provider availability and production readiness require independent validation. Sandbox approval never enables live payments.

## Test evidence

Final command results and browser artifacts are recorded below after execution. Regression tests use disposable PostgreSQL databases and fictional data. A direct database-owner mutation is used only inside an isolated test container to prove that changed results withdraw execution eligibility; no persisted workspace application was modified.

### Executed validation

- Unit: **152 passed**, 18 files (`/private/tmp/kyc-integrity-unit-final.log`).
- Complete API/database integration: **121 passed**, six files (`/private/tmp/kyc-integrity-integration-final.log`). The strengthened linked-provider manual-transcription fixture was subsequently rerun with the complete KYC test file: **52 passed** (`/private/tmp/kyc-integrity-focused.log`).
- Console backend: **162 passed**, 18 files (`/private/tmp/kyc-integrity-bff.log`).
- Frontend: **124 passed**, 16 files (`/private/tmp/kyc-integrity-ui-final3.log`). An intermediate run hit an unrelated navigation test failure; two subsequent full runs passed. No test timeout or assertion was weakened.
- Total distinct automated tests: **559 passed**. Repeated runs are not added to that total.
- API/worker TypeScript build, frontend production build, backend typecheck/build, backend/frontend/core lint, module boundaries and diff whitespace checks passed. Frontend build retains an existing >500 kB chunk-size warning.
- Docker sandbox API/worker build and health checks passed. Migration `0028_kyc_decision_integrity.sql` verified in the local sandbox database. Volumes, previous migrations, documents and historical decisions were preserved.
- Standard fictional KYC browser journey passed: independent approval, reusable evidence, persisted reload, responsive layout (`.sandbox/kyc-evidence-reuse/result.json`).
- Provider-blocker browser journey passed on desktop/mobile without external provider calls (`.sandbox/verification-provider-access/result.json`).
- Additional read-only aggregate audit of the 24 historic approvals: zero missing recorded creation-consent events, zero maker/decision actor conflicts, zero missing submissions, zero frozen-manifest count mismatches. These are database consistency checks, not proof of external identity verification or complete historical authority certification.
- Runtime readback after the standard browser journey: 25 APPROVED records, one new bound fictional test decision and 24 preserved legacy decisions. No historical application was upgraded silently.
- Enhanced-risk fictional browser journey also passed: independent compliance review, approval, persisted reload and responsive layout (`.sandbox/kyc-browser-edd/result.json`). Together, all three browser journeys passed against the updated runtime.
