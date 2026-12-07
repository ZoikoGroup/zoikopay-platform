# Merchant KYC/KYB completion and integrity — 2 December 2026

This report continues the [earlier integrity audit](2026-12-02-kyc-integrity-audit.md). Existing application, evidence, submission, consent, job, provider, review and decision records were retained. Work is restricted to the isolated sandbox. No live payments, paid subscriptions, production configuration or real merchant test submissions were enabled.

## What changed

### Review ownership and escalation

`modules/control/src/application/kyc.ts::review`, migration `0029_kyc_review_operations.sql`, the existing review API contract and MerchantOnboarding UI now support:

- Reviewer claim, supervisor assignment to a registered reviewer in the same tenant, workload counts and visible case ownership.
- Backend maker exclusion, authorized human role checks and supervisor-only reassignment. Assignment uses the existing narrow `control.resolve_membership` identity resolver; no new access to identity tables is granted.
- Assigned-reviewer enforcement for recommendations. The existing recommendation action atomically claims an unassigned case, preserving working browser flows.
- Escalation clears ownership, invalidates the old recommendation through a new application version, and requires compliance review plus a separate compliance approver. Payment operations authority cannot approve an escalated case.
- Reassignment, claim and escalation run under the existing application row lock, version check, idempotency receipt and atomic append-only history requirement. Reasons are mandatory. Existing simultaneous-decision tests remain in place.
- Suspension is not directly reversible into approval: information request, merchant remediation, fresh submission, verification and independent approval remain required. No exception can invent a provider pass.

This provides case ownership and basic queue/workload visibility, not a claim of a full staffing/SLA or automatic allocation product.

### Legacy applications: additional immutable hold

The original 24 approvals are preserved. Migration 0029 adds immutable `control.kyc_reverification_holds` records and an additive classification event for legacy APPROVED records lacking immutable decision binding. The UI displays **REVERIFICATION REQUIRED**. It does not rewrite original approval events or silently backfill a binding.

`kyc-binding.ts::legacyReverificationFailure`, review approval and `service.ts::canExecute` enforce that local simulator success cannot satisfy a legacy hold. Fresh passing provider-sandbox evidence is required for every non-document check; the existing current-plan, receipt/digest, consent, active evidence and independent-decision gates must also pass. Provider-sandbox evidence remains test evidence, never genuine production verification.

`scripts/pilot/audit-legacy-kyc.mjs` checks the exact original 24 IDs from the restricted baseline artifact. It opens a read-only local database connection, verifies each hold and invokes the actual backend payment-eligibility method. It does not create payments or modify applications. Detailed per-record proof is written to `.sandbox/validation/kyc-legacy-eligibility-proof.json`.

### Investigation history and sensitive notes

- `KycService::historyPage` and `GET /v1/merchant_applications/{application_id}/history` provide application, attempt and decision/assignment categories, search, and 50-item keyset pagination.
- Cursors include the exact PostgreSQL timestamp text and unique event ID. This avoids losing events at microsecond boundaries, including events sharing an identical timestamp.
- The existing console proxy has a specific history allowlist; arbitrary URLs remain refused. Query length is bounded. Tenant access is enforced by application lookup and forced database RLS.
- `kyc-history.ts` masks PAN patterns, email addresses, long numbers and common grouped numeric identifiers in new notes and returned historic note projections. Original immutable records are retained. This is structured-identifier redaction, **not reliable automatic anonymization of arbitrary prose or names**; reviewers must avoid unnecessary personal data.
- Historic field-review notes are masked on read. Reviewer form views mask PAN, identity references and bank-account numbers by default; merchant forms retain authorized editing. Authorized evidence preview/transcription remains a separate action.
- `KycHistoryExplorer.tsx` adds category/search/older-page controls inside the existing audit card. Timestamps are stored in UTC and displayed in local time. Drafts with zero attempts have a normal empty state.
- Existing approval/evidence-change, suspension, consent withdrawal and remediation events now append an explicit payment-eligibility reevaluation event. It deliberately does not assert ALLOW merely because a status changed.

### Verification states

`kyc-state.ts` exposes presentation states without replacing durable worker states: NOT_STARTED, QUEUED, IN_PROGRESS, PASSED, FAILED, MANUAL_REVIEW, UNAVAILABLE, UNKNOWN and EXPIRED. Expired passing evidence is displayed as expired; unknown/unavailable results are never displayed as passed. Raw job status and findings remain available.

## Existing functionality retained

The previous evidence policies, per-entity and per-person checklists, compatible reuse links, security scanning/OCR separation, encrypted storage, material-change remediation, frozen verification manifests, independent recommendation/checker, provider receipt validation, callback replay/order protection, bounded retries, unknown-result recovery and stale-worker fencing were retained. The suite covers missing/failed evidence, information requests, resubmission, rejection, suspension and recovery. No unrelated payment module was introduced.

## External-provider status and exact blockers

| Service | Implemented integration | What remains externally blocked |
|---|---|---|
| Cashfree SecureID | Existing sandbox PAN/GST/business/bank and supported direct identity/media adapters; authentication/2FA configuration; persisted consent, dispatches, references, result mapping and recovery | Authorized sandbox account, credentials, account-specific 2FA confirmation, product entitlements, approved fictional fixtures and authenticated connectivity tests |
| Sumsub | Existing sandbox-token request signing, hosted capture, subject/level configuration, scoped consent, encrypted reports, per-check mapping, signed callbacks and refresh/recovery | Authorized sandbox token and secrets, webhook secret/configuration, enabled individual/company verification levels and approved identity/media fixtures |
| CKYCR | Scoped consent recording, explicit access blockers, no fabricated retrieval | Reporting-entity/authorized partner eligibility, current approved API contract, credentials/certificates, consent/authentication process and entitled test access |

Preflight reports **zero provider network calls**, absent Cashfree credentials and no established genuine verification. It exits 2 for unresolved access prerequisites; that is expected, not a successful connectivity test. No provider account was purchased or external test result manufactured.

## Official documentation checked

- [Cashfree Udyam API and authentication headers](https://www.cashfree.com/docs/api-reference/vrs/v2/udyam/verify-udyam): client credentials and account-selected public-key signature requirements.
- [Official Cashfree verification SDK](https://github.com/cashfree/cashfree-verification-sdk-python/blob/master/api_client.py): verification sandbox endpoint and authentication headers.
- [Sumsub API authentication](https://docs.sumsub.com/reference/authentication): app token and request signature.
- [Sumsub webhook manager](https://docs.sumsub.com/docs/webhook-manager): raw-byte HMAC validation, signature algorithms and manual test-event distinction.
- [Sumsub sandbox documentation](https://docs.sumsub.com/docs/test-in-sandbox): sandbox has no real approval algorithms. Even an authentic provider sandbox response cannot establish genuine identity verification.
- [CKYCR official operating guidelines](https://uat.ckycindia.in/ckyc/assets/doc/Operating_Guidelines_version1.3.pdf): reporting-entity registry access. Public guidance is not an issued current integration contract or authorization for Zoiko Pay.

## Remaining limitations and readiness

Real provider-account access is still required. Production readiness is **NOT ESTABLISHED**. Live payments remain disabled. Legal/compliance policy sign-off, operational procedures, production security review and actual authorized provider validation remain external/independent requirements.

The supplied attachment ends mid-sentence at “Website absence must be treated”. No new mandatory-website rule was inferred; the existing contextual risk treatment was retained. Unsupported jurisdictions and unapproved compliance exceptions remain blocked.

The current application list remains bounded to the newest 100 applications; complete history is now paginated. Historic notes are not destructively rewritten, and free-text name/PII detection is not claimed complete. The legacy-hold table is immutable; future provider-verified review must satisfy its enforcement checks rather than delete its history.

## Executed validation

Final results, migration readback, per-record legacy proof and browser evidence are appended below after execution.

### Final validation evidence

- **155 unit tests** passed (`/private/tmp/kyc-final-unit3.log`). Includes note redaction, timestamp preservation and verification-state safety.
- **124 API/database integration tests** passed across all six files (`/private/tmp/kyc-final-integration4.log`). Includes assignment authorization/ownership, escalation authority, legacy simulator rejection, tenant isolation, redaction, invalid cursors, 53-event pagination and exact-microsecond tie pagination; existing concurrency, evidence, provider, recovery and lifecycle regressions remain passing.
- **163 console-backend tests** passed (`/private/tmp/kyc-final-bff.log`), including the specific history-proxy allowlist and encoded search handling.
- **128 frontend tests** passed on the final run (`/private/tmp/kyc-final-ui6.log`). Includes legacy warnings, masked reviewer fields, escalated approval restrictions, expired coverage, manual-transcription labels and paginated history controls.
- **570 distinct automated tests passed**. Repeated validation runs are not added to the count.
- API/worker TypeScript compilation, console backend typecheck/build/lint, frontend production build/lint, core lint, import boundaries and whitespace checks passed. The frontend retains its existing large-chunk warning.
- Additive migration **0029_kyc_review_operations.sql** applied; API and worker health checks passed. Readback shows **24 immutable legacy holds**.
- **24/24 original application IDs independently checked through actual backend eligibility: DENY**, each with `legacy_authorized_reverification_required`. The read-only per-record artifact is `.sandbox/validation/kyc-legacy-eligibility-proof.json`. No original decision was rewritten and no payment was executed by this audit.
- Standard fictional browser journey passed against the updated runtime, including compatible reuse, independent recommendation/approval, automatic reviewer ownership, reviewer-field masking, searched decision history through the actual proxy, persisted reload and responsive layout (`.sandbox/kyc-evidence-reuse/result.json`).
- Enhanced-risk fictional browser journey passed (`.sandbox/kyc-browser-edd/result.json`).
- Provider availability/assurance journey passed on desktop and mobile (`.sandbox/verification-provider-access/result.json`), without provider calls.

Intermediate validation found and corrected: a shared Vitest transform-cache race (suites subsequently run serially), an assignment query that needed the existing restricted membership resolver, an e2e harness assertion placed before checker creation, missing explicit accessible labels on history controls, and an unsupported Testing Library test option caught by the production TypeScript build. Assertions, timeout limits and financial/security gates were not weakened.

**Outcome:** the reviewed local sandbox workflow and added integrity controls are implemented and tested. Genuine external verification and production readiness remain blocked by the access and independent-validation requirements listed above. This is not a claim that a simulator or provider sandbox verifies real identities.
