# Merchant KYC provider pipeline implementation — 1 December 2026

The existing persisted KYC workflow has been extended in place. The local sandbox API and worker were rebuilt, migration 0025 applied forward without deleting volumes, and standard/enhanced merchant journeys exercised in Chrome. Live payments remain disabled. No verification account, paid subscription or external verification request was created.

## Completed implementation

- Cashfree core PAN/GST/CIN/bank plus typed voter-ID, driving-licence, passport-file, Udyam, selfie-liveness and face-match request builders, strict source-response mapping and sandbox-only dispatch.
- GST-to-PAN linkage, applicable PAN entity type and bank-holder-to-merchant/proprietor binding. A provider matching an unrelated entered holder cannot establish merchant bank ownership.
- Hosted Sumsub applicant/session, WebSDK capture, authenticated result/verification-step/AML retrieval and check-specific identity, address, document-review, sanctions, associated-party, business and enhanced-review mappings. Configured products and actual source evidence are both required; overall approval alone is insufficient.
- Beneficial-owner name/identity/role/share matching and undeclared-owner discrepancy flags. Directors and signatories require associated reviewed identities and the appropriate source roles. Screening hits remain unresolved until source adjudication; rule scores are triage, not identity proof or a probability of fraud.
- Provider-specific, scoped, version-bound consent with durable disclosure records. Private server credentials, sandbox token validation, explicit tenant/fixture gates and fixed HTTPS hosts.
- Tenant-isolated hosted sessions, encrypted capture links/reports, signed immutable webhook receipts, safe transient merchant-only launch, current-submission fencing and reviewer read-only access.
- Waiting job processing, interrupted applicant-create recovery through documented GET lookup, bounded create/link attempts, session expiry and known-reference bank/PAN inquiry. Unknown POST dispatches are never blindly repeated.
- Raw-byte signed callback validation, sandbox-mode/timestamp/binding checks, duplicate/replay conflict handling and authenticated recheck. Webhook payload approval fields never approve a merchant. A new event for an approved merchant withdraws eligibility pending recheck and independent review.
- Immediate approval/eligibility guards for withdrawn consent and stale evidence, plus background expiry/recovery. Existing maker-checker, immutable submissions, document scanning, suspension and payment safeguards preserved.
- UI fields for registration type, capture channel and typed identity details; provider-specific disclosure controls; hosted capture/session status; explicit unavailable-source labels and per-check results.

## Actual validation

| Suite | Result | Captured log |
|---|---:|---|
| Pilot unit/property/contract tests | 111 passed | `/private/tmp/zoiko-kyc-final-unit2.log` |
| API/database/payment/KYC integration tests | 105 passed | `/private/tmp/zoiko-kyc-final-integration3.log` |
| Frontend tests | 115 passed | `/private/tmp/zoiko-kyc-final-frontend-tests2.log` |
| Console backend tests | 162 passed | `/private/tmp/zoiko-kyc-final-bff-tests.log` |
| Total automated tests | **493 passed** | Provider HTTP responses are offline fixtures |
| Standard browser journey | Passed | `.sandbox/kyc-browser/result.json` |
| Enhanced due diligence browser journey | Passed | `.sandbox/kyc-browser-edd/result.json` |
| API/worker and console type checks, builds, lint | Passed | Final check/build logs in `/private/tmp/` |
| Module boundaries, generated contracts, whitespace | Passed | Boundary command and `git diff --check` |
| Read-only accounting audit | Passed | `.sandbox/transaction-audit.json` |
| Real antivirus/OCR/capture tool checks | Passed sequentially | `/private/tmp/zoiko-kyc-final-file-tools3.log` |

Real ClamAV scanning and extraction passed for generated PDF/PNG/JPEG evidence; PNG/JPEG capture validation passed without inferring authenticity, invalid capture inputs were rejected, and the harmless EICAR antivirus marker was detected. Earlier concurrent runs failed closed with scanner unavailability under container resource contention; the sequential rerun passed without weakening scanner limits or bypassing malware checks.

The accounting snapshot found 49 journals and zero unbalanced/incomplete journals, duplicate journal effects, duplicate charge operations, invalid refund totals, cross-tenant links or final operations lacking matching evidence. This is a snapshot of the local sandbox, not a production certification.

The 10 managed-provider integration cases use actual migrations, PostgreSQL RLS, persisted jobs, encryption and KYC/eligibility services with offline HTTP fixtures. They cover all-required-check progression, independent approval, encrypted links, concurrent idempotent session starts, tenant/role restrictions, disconnected-create recovery without duplicate POST, rate-limit recovery, missing per-check evidence, undeclared ownership, signed/replayed callbacks, revoked consent and expired evidence. Persisted direct-provider tests additionally cover dispatch receipts and pending bank GET recovery.

Browser journeys cover login, draft reopening, upload visibility for the merchant, denied upload for reviewers, unsupported/malformed file rejection, explicit local simulation, persisted grant/revocation of disclosure consent, worker completion, independent review/checker approval, reload persistence and responsive layout. They do **not** demonstrate a real provider-hosted verification: no provider credentials exist.

## External blockers and practical limits

| Area | External blocker / limit |
|---|---|
| Cashfree connectivity | Authorized SecureID account, sandbox keys, enabled products, approved fixtures and account-specific access requirements are unavailable. All direct-provider contracts remain unverified against an actual account. |
| Hosted KYC/KYB/AML | Authorized Sumsub sandbox account, sandbox token/secrets, entitled individual/company levels and approved document templates are unavailable. Exact account response-field coverage needs provider testing. |
| Webhook delivery | Local signature/replay behavior is tested; provider-to-public-HTTPS delivery has not been exercised. |
| Actual identity/authenticity | Neither offline fixtures nor provider sandbox presets prove an actual identity/document. Sumsub documents that sandbox approval logic is test-only. Missing required evidence blocks approval. |
| Liveness/face matching | Capture transport and source mapping exist; no actual biometric request has run. Static uploaded images are not an independent locally implemented live-person challenge. Use the entitled hosted capture flow where the required liveness product needs interactive capture. |
| Business legitimacy and complex ownership | No independent website crawler or arbitrary-site fetch was added. Website matching and provider company/questionnaire evidence are not a guarantee of lawful business. Complex ownership requires provider-covered associated-party evidence and EDD; no unsupported ownership chain is silently resolved. |
| Country coverage | Current operational policy remains India sandbox. Other-country verification rules are not invented or enabled. |
| Unknown external dispatch | Without a source reference or documented lookup, uncertain Cashfree requests remain blocked for provider reconciliation. An operator cannot convert them into a pass. |
| Live operation | No live verification, production credentials or real-money activation. Separate authorized access, real-provider tests and release approval remain necessary. |

No provider purchase is required to review this code. Operator setup is documented in [KYC provider sandbox](../pilot/KYC_PROVIDER_SANDBOX.md), including the fixed endpoints, secrets-file schema, consent/fixture gates, access blockers and official source links.
