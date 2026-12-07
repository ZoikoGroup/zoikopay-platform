# Merchant verification provider runtime

Updated 1 December 2026. This extends the existing persisted onboarding system. It does not replace the payment sandbox, ledger, document vault or independent compliance workflow.

## What is implemented

| Check | Adapter and documented route | Evidence needed |
|---|---|---|
| PAN | Cashfree `/pan` | Reference, exact PAN/name, valid status, applicable entity type |
| GST | Cashfree `/gstin` | Active GSTIN, exact legal name and linkage to declared PAN |
| Company registration | Cashfree `/cin` | Active CIN, exact company name and request identifier |
| Proprietor MSME registration | Cashfree `/udyam` | Exact Udyam registration/name and request identifier |
| Voter ID | Cashfree `/voter-id` | Exact EPIC/name and request identifier |
| Driving licence | Cashfree `/driving-license` | Licence number, DOB, name and request identifier |
| Passport application-file check | Cashfree `/passport` | File number, DOB, name and request identifier; does not authenticate an uploaded passport image |
| Bank account | Cashfree `/bank-account/sync`, GET `/bank-account?reference_id=…` | Valid account, exact bank-returned holder name, holder linked to merchant/proprietor |
| Direct selfie liveness | Cashfree multipart `/face-liveness` | Scanned current selfie, explicit biometric consent, provider liveness result/score/reference |
| Direct face comparison | Cashfree multipart `/face-match` | Scanned selfie and identity image, explicit consent, provider match result/score/reference |
| Hosted identity, selfie/liveness, authenticity signals, address | Sumsub applicant + hosted WebSDK + authenticated result/verification-step APIs | Correct applicant/level, current per-check evidence and exact subject fields; overall GREEN alone is insufficient |
| Sanctions/PEP screening | Sumsub AML case API | Bound case, adjudicated hits, independent-review flags for unresolved/positive results |
| Ownership, directors and signing authority | Sumsub company evidence and associated applicants | Reviewed company, reviewed associated identity, role, share and declared-party reconciliation |
| Website/business context and EDD | Sumsub company/questionnaire evidence, local rule assessment | Explicitly enabled product, required source fields; no invented website scan or fraud probability |

All endpoints are sandbox integrations. Cashfree uses the fixed `sandbox.cashfree.com/verification` host. Sumsub uses its documented shared API host with a mandatory `sbx:` token. Product availability and response fields must be confirmed against the authorized account before enabling each feature. Unsupported or absent evidence stays INCONCLUSIVE; it never falls back to a simulated pass.

**No provider credentials or accounts were available during implementation. No actual provider request has been verified.** Offline contract fixtures test the code, not provider connectivity or identity authenticity. Sumsub explicitly states its sandbox does not run real approval algorithms and offers forced presets. Every provider sandbox outcome is labelled `SANDBOX_TEST_ONLY`, `simulated: true`, `live_eligible: false`. Local TEST references remain a separate, explicitly labelled simulation path.

## Merchant and reviewer sequence

1. Merchant administrator saves business details, people, registration type, requested capabilities and capture channel. Complete identity type/DOB/file number where the chosen API requires them. Direct capture requires current selfie evidence.
2. Upload the required private documents. Files must pass local validation, malware scanning, decoding/OCR and expiry checks. OCR or matching text is not authenticity verification.
3. Grant explicit provider-specific, version-bound consent. Hosted consent must cover every feature configured on the selected level; direct biometric/extended identity APIs require the extended scoped policy. All external disclosure also requires an operator-authorized tenant and approved fictional fixture digest.
4. Submit. The existing worker creates frozen, traceable checks. Missing access or evidence produces a visible unverified outcome.
5. With an entitled hosted sandbox configured, start the business/person capture sessions and open the transient provider-hosted link. Only the merchant administrator can retrieve the link; reviewer access is read-only. No provider key enters the browser.
6. The worker reads current authenticated provider results. Signed callbacks wake a fresh read; callback fields never approve a merchant. Incomplete capture waits; final rejects fail; missing products remain unverified.
7. Inspect per-check source, reason, reference, risk flags and retry history. Correct information/documents through remediation and resubmit. A different reviewer recommends; an independent checker decides. Positive/unresolved screening or missing required checks blocks approval.
8. Sandbox approval permits only the existing eligible simulator capabilities. Live payments stay disabled. Suspension, revoked provider consent, expired evidence or recheck events remove eligibility.

## Configuration and exact external blockers

Use the existing server-only `PILOT_CASHFREE_SANDBOX_CONFIG_FILE`. API and worker load the same private JSON file: runtime owner, mode 0600, no symlink, at most 64 KB. Leave unset when no authorized account exists. Do not commit secrets or paste them into chat.

The root accepts optional Cashfree `clientId`/`clientSecret`, `authorizedTenants` and `fixtureHashes`. Optional `sumsub` contains:

- `appToken`: an authorized sandbox `sbx:` token; production tokens are rejected.
- `secret`, `webhookSecret`: separate API-signing and webhook secrets, at least 32 characters.
- `authorizedTenants`, `fixtureHashes`: explicit operator authorization; empty lists allow no disclosure.
- `individualLevel` and `companyLevel`: `{name, features}`. Feature values come from `managedKinds` in the adapter. Enable only products entitled and validated for that sandbox account. A declared feature cannot manufacture missing provider evidence.

Cashfree fixture hashes use `fixtureHash(kind, fields)`; media digests cover exact outbound bytes. Hosted fixture hashes use `managedFixture(profile, subjectId)`. Use only provider-approved fictional fixtures and document templates. The existing personal draft must not be used as a connectivity fixture.

Blocked external prerequisites:

1. Authorized Cashfree SecureID sandbox account, credentials, enabled verification products and account-specific network/signature requirements.
2. Authorized Sumsub sandbox account/token/secrets; correctly configured individual/company levels and access to KYB, AML, liveness and relevant evidence fields.
3. Provider-approved fictional identities, bank/test references, document templates and explicit scoped consent.
4. A reachable HTTPS webhook destination for `POST /webhooks/verification/sumsub`, configured for SHA256 or SHA512 signatures. Polling works independently, within bounded session expiry.
5. Actual account contract testing, including enabled algorithms/presets, reject/retry cases, capture links and source-field semantics. No trial billing or paid subscription was activated.

No live credential path is enabled here. Real-money activation needs a separate authorized release and actual production verification; sandbox approval is insufficient.

## Persistence, recovery and security

Migration 0025 extends 0024 rather than creating a second onboarding system. It adds scoped consents, hosted sessions, encrypted report/link storage, immutable signed-event receipts and WAITING verification jobs under forced tenant RLS.

Applicant creation is committed as a durable intent before HTTP. Interrupted or unknown creation is recovered with the documented GET existence lookup by external ID; uncertain POSTs are not repeated. A 429 rejected creation has a three-attempt budget. Hosted link issuance is recorded before sending; uncertain issuance is not blindly repeated. Sessions expire after 24 hours, links after 30 minutes; reads are spaced and capped. Safe known-reference PAN/bank inquiries never repeat the original POST. Unknown Cashfree dispatches without a documented inquiry reference remain blocked for provider reconciliation.

Network calls have an eight-second timeout, fixed hosts, no redirects and bounded response bodies. Provider errors are sanitized. API credentials remain in the private file; documents, raw hosted reports and capture links are encrypted at rest. Public application responses omit raw reports, links and secrets; the separately authorized launch endpoint audits transient URL access.

Callbacks validate raw-byte HMAC SHA256/SHA512, sandbox mode, timestamp, applicant/external identity and tenant-bound session. Duplicate events are idempotent; changed bodies reusing an event identity fail. Manual provider test notifications are non-authoritative. A callback for an approved merchant withdraws approval pending authenticated recheck and independent review. Cached reports and stale worker leases cannot bypass submission fencing. Revoked consent and expired provider evidence block approval synchronously and payment execution, as well as through background recovery/expiry.

## Official contract sources

- [Cashfree SecureID OpenAPI](https://www.cashfree.com/docs/openapi/vrs/vrsv2.yaml)
- [Sumsub authentication](https://docs.sumsub.com/reference/authentication)
- [Create applicant](https://docs.sumsub.com/reference/create-applicant)
- [Recover applicant by external ID](https://docs.sumsub.com/reference/check-applicant-existence-by-externaluserid)
- [Hosted WebSDK link](https://docs.sumsub.com/reference/generate-websdk-external-link)
- [Verification-step statuses](https://docs.sumsub.com/reference/get-status-of-verification-steps)
- [AML case data](https://docs.sumsub.com/reference/get-aml-case-data)
- [Verification webhooks](https://docs.sumsub.com/docs/user-verification-webhooks)
- [Sandbox limitations](https://docs.sumsub.com/docs/test-in-sandbox)

See the dated implementation report for executed tests and remaining gaps. These sources document public contracts, not a claim that commercial access is already granted.

## Provider connection phase — 2 December 2026

Runtime inspection confirmed `configuration_path_set:false` and `configuration_file_exists:false` in the local API. There is no mounted authorized provider configuration. No connectivity claim or real identity verification can be made from the existing adapters or offline tests.

### Added runtime wiring

- Cashfree Secure ID Public Key 2FA is implemented using its documented RSA-OAEP/SHA1 encryption of the client ID and current UNIX seconds. A fresh encrypted `x-cf-signature` is generated per outbound request, including recovery inquiries. IP-whitelist mode sends no signature. Only the operator-selected account method should be used.
- The same private JSON configuration accepts optional `twoFactor:{mode:"IP_WHITELIST"}` or `twoFactor:{mode:"PUBLIC_KEY",publicKey:"<Cashfree-issued sandbox PUBLIC KEY PEM>"}`. Public-key mode rejects malformed, private, EC and unsupported RSA key material. Startup validation does not prove that a key belongs to the provider/account; an authorized account test is still required. Never substitute a locally generated test key for a Cashfree-issued key.
- Per-subject `verification_readiness` on the existing application API now identifies provider-account, tenant, product/level, exact fixture, consent, capture and 2FA blockers. It distinguishes configuration from persisted provider response evidence. It does not issue network calls or mark an account connected.
- Approval and payment execution now both verify external PASSED results against the existing durable receipts. Cashfree evidence must match its job, submission, request, consent scope, reference and response digest. Hosted evidence requires a current bound session, stored encrypted report, consent scope and provider reference. A PASSED flag, configured secret or test preset cannot stand in for that evidence.
- Existing receipt persistence, worker leases, unknown-result recovery, signed callback rechecks and independent review are reused. No duplicate KYC system or database migration was introduced in this phase.

### Exact external handoff

| Area | Required external access | Current state |
| --- | --- | --- |
| Cashfree PAN/GST/CIN/Udyam/supported identity/bank | Authorized **Secure ID** test account and product entitlements; test client ID/secret; active 2FA method; matching provider-approved fixtures | Not configured; no provider call executed |
| Cashfree 2FA | Either server public IPv4 approved in the account's active whitelist method, or the matching downloaded sandbox RSA public key with Public Key selected as the active method | Code implemented; actual account method/key unverified |
| Identity, sanctions and document-review signals | Authorized Sumsub sandbox token/API signing secret/webhook secret; correct entitled individual and company levels; permitted fictional captures and current per-check evidence | Code and mapping exist; account and entitlement unavailable |
| LLP/partnership KYB and associated parties | Provider-confirmed jurisdiction/entity coverage, registry/ownership source and field contract; independent discrepancy review | Hosted path prepared; actual coverage and responses unverified |
| CKYCR retrieval | Registered reporting entity or authorized partner access; current authorized search/download/consent API specification; keys/certificates/network approval; provider-required customer authentication/consent; sandbox certification | Blocked; no public retrieval endpoint or account was invented |
| Real verification / live activation | Authorized production verification access, applicable real-data consent and independent production readiness approval | Not established; live payments remain disabled |

The existing CKYCR consent action records a merchant declaration only. It does not prove completed customer authentication, reporting-entity authorization, successful retrieval, or authenticity. The official CKYC portal returned HTTP 403 during this research; the current authorized retrieval contract could not be independently inspected. Accessible consent/operating guidance does not supply that missing contract.

### Local configuration inspection

After building the API/control packages, run `node scripts/pilot/verification-provider-preflight.mjs`, or run it inside the API container to inspect that runtime's mounted configuration. It prints only safe configuration presence, authorization counts, product codes and external blockers. It makes zero provider calls and returns exit code 2 when required provider access is absent. Overall readiness remains exit code 2 while CKYCR access is unprovisioned, even if other credential files are present; credential presence never establishes real verification.

### Sources checked in this phase

- [Cashfree Secure ID quickstart and documented 2FA format](https://www.cashfree.com/docs/api-reference/vrs/getting-started)
- [Cashfree account-active whitelist/Public Key requirements](https://www.cashfree.com/docs/secure-id/get-started/integration/ip-whitelisting-verification)
- [Cashfree GSTIN API](https://www.cashfree.com/docs/api-reference/vrs/v2/gstin/verify-gstin)
- [Sumsub sandbox limitations](https://docs.sumsub.com/docs/test-in-sandbox)
- [CKYCR reporting-entity download-consent notice](https://uat.ckycindia.in/ckyc/assets/doc/Download_Consent_Notification.pdf)

Sandbox responses and offline transport fixtures remain explicitly test-only. No production credential path or real-money capability was enabled.

### Browser-blocking console delegation defect

During the enhanced journey, sandbox audit entries showed `invalid_console_session`; the console had displayed a misleading membership message. An offline reproduction confirmed that a correctly signed token just one second ahead was rejected by JOSE's zero-tolerance max-age check, despite the application's existing explicit five-second skew allowance. The console verifier now uses the same five-second skew tolerance and explicitly refuses expired tokens; the sixty-second lifetime limit, excessive-future rejection, signature, issuer, audience, tenant and membership checks remain enforced. Integration assertions cover small skew, excessive skew, overlong lifetime and expired tokens. No membership was edited to work around this failure.

### Executed validation for this phase

149 unit, 119 disposable API/database integration, 123 frontend and 162 console-backend tests passed (553 total). The final integration run includes Cashfree 2FA, altered/missing provider receipts, both response-digest checks, forged assurance, payment eligibility after receipt corruption, and strict console-token timing checks. A concurrent build/test attempt hit existing timeouts; the final complete suite passed serially without increasing timeouts.

Three browser journeys passed against the rebuilt sandbox: per-subject provider blockers on desktop/mobile, standard onboarding/PAN reuse/independent approval, and enhanced review/approval. The enhanced journey was repeated successfully after fixing the reproduced console delegation timing defect. API/worker compilation, frontend/backend builds, lint, public module boundaries and whitespace checks passed. No new migration, production configuration change, provider purchase or real verification request was made.

Evidence: `.sandbox/validation/2026-12-02-provider-connections.json`, `.sandbox/verification-provider-access`, `.sandbox/kyc-evidence-reuse`, `.sandbox/kyc-browser-edd`. Runtime preflight still reports both provider credential sets absent and CKYCR retrieval disabled. These are offline/sandbox results, not evidence of authorized provider connectivity or real merchant verification.
