# Cashfree SecureID runtime integration — sandbox only

## Delivered

The existing KYC application, document, leased-job and independent-review system is retained. Cashfree core checks now have runtime wiring through API and worker configuration. The backend/BFF/UI expose a persisted external-consent workflow; this is not a second login or a replacement onboarding system.

- PAN, GSTIN, company CIN and bank ownership request/response adapters use documented Cashfree sandbox endpoints. Exact approved fixture digests, configured credentials, authorized tenant and version-bound consent are required before disclosure.
- Normal identifiers route to external verification. Explicit TEST references remain labelled local simulation; an external failure never falls back to a synthetic pass.
- Migration 0024 adds tenant-isolated consent and durable outbound-attempt records, with job/application/consent foreign keys. Existing append history/outbox mechanisms capture consent and verification events.
- Consent records authenticated actor, policy, saved profile version, immutable submission version, grant/expiry/revocation. Profile/document edits invalidate the version binding. Reviewers cannot grant merchant consent.
- A dispatch receipt commits before the HTTP call. Completed receipts are reused; interrupted/ambiguous dispatches are not repeated. Only rate-limit rejection permits bounded retry (maximum three outbound attempts, increasing delay). Existing worker leases and stale-completion fencing remain intact.
- Credential JSON errors are sanitized to prevent secret disclosure. Private server-only credential configuration rejects insecure permissions, symlinks, wrong ownership, oversized files and non-sandbox mode. Neither keys nor raw provider responses are exposed in UI/audit receipts.
- Provider evidence retains reference and response digest. A reference-bearing sandbox match maps to a passing **test check**, a negative maps to failed, and uncertain/untraceable responses remain inconclusive. Source, simulated flag, SANDBOX_TEST_ONLY assurance and live_eligible=false remain explicit.
- UI includes external-disclosure explanation, unchecked consent opt-in, grant/revoke actions, version/expiry display, provider readiness and dispatch history. Existing merchant/reviewer access separation remains enforced.
- Normal-format applications now explicitly include liveness and document-authenticity jobs. Unavailable products remain unverified, and final approval checks the complete current verification plan as well as the frozen manifest, passing checks, evidence, independent recommendation and maker-checker controls.

## Actual integration status

| Area | Status |
|---|---|
| API, worker, consent and job persistence | Implemented and locally tested |
| PAN/GST/CIN/bank connector | Implemented; offline HTTP contract and database integration tests passed |
| Actual Cashfree sandbox connectivity | Not tested: no approved provider account or credentials |
| Identity, liveness capture, document authenticity, sanctions and other non-core products | Explicitly unavailable; authorized product access and additional adapters/capture flows remain required |
| CIN for sole proprietors, LLPs, partnerships or trusts | Not substituted; separate appropriate verification product required |
| Unknown-outcome provider inquiry / signed external callbacks | Not implemented; unknown dispatches fail closed for reconciliation rather than repeating POSTs |
| Merchant approval using a complete real-provider verification set | Not available while required products remain unverified |
| Existing fictional local-simulator approval lifecycle | Retained and browser tested |
| Live payments | Disabled; no production credentials/hosts/configuration enabled |

This is a functioning sandbox orchestration foundation, **not completion of real merchant verification**. No provider account was created, no subscription purchased, no merchant PII transmitted to Cashfree, and no existing personal merchant application was used for external testing.

## Validation evidence

430 automated tests passed in total.

- Post-upgrade read-only payment/ledger integrity audit: passed (`.sandbox/transaction-audit.json`).
- Pilot unit/workflow suite: 61 passed.
- API/database integration suite: 94 passed, including new consent, tenant and job/application isolation, receipt reuse, unknown recovery, retry, result-mapping, worker-routing and approval-blocking tests.
- Frontend: 113 passed, including explicit opt-in and reviewer restrictions.
- Console backend: 162 passed.
- API/worker TypeScript, frontend/backend builds, ESLint, generated contracts, module boundaries and whitespace checks passed. Frontend build retains its bundle-size advisory.
- Browser evidence: `.sandbox/kyc-browser/result.json`, `.sandbox/kyc-browser-edd/result.json` and screenshots, rerun against the final healthy local API/worker. Covers fictional merchant login, consent grant/revoke, invalid-file rejection, persisted draft reopening, document submission, worker completion, independent recommendation/approval, reload and mobile layout. Standard and enhanced-review journeys passed. These use the local simulator, not Cashfree verification.
- One concurrent build/test run timed out; sequential database regression passed without increasing timeouts. A resource-sensitive frontend navigation test also passed on the clean rerun.

## Next access-dependent work

Obtain an approved Cashfree sandbox account and entitled test products without accepting a paid plan unless approved. Securely provision the configuration file and provider-designated fixtures. Validate authentication, any required IP/signature controls, API contracts and rate limits against that account. Implement and test the appropriate identity/biometric/document-fraud/screening products and documented inquiry/callback reconciliation. Keep unavailable checks blocked throughout; do not bypass them to approve an application.

See [configuration and merchant test instructions](../pilot/CASHFREE_SANDBOX.md) and the [provider comparison](2026-12-01-verification-provider-readiness.md).

Official contract: [Cashfree Verification OpenAPI](https://www.cashfree.com/docs/openapi/vrs/vrsv2.yaml). Official fixtures: [Cashfree test data](https://www.cashfree.com/docs/api-reference/vrs/data-to-test-integration).
