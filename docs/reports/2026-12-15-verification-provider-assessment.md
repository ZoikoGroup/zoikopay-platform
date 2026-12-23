# KYC/KYB verification provider integration: technical assessment and plan (2026-12-15)

**Status:** assessment only. No code has changed. The plan below needs owner approval before implementation.
Country matrix: `2026-12-15-verification-coverage-matrix.csv` (249 rows).
Scope: TEST/sandbox only. Nothing here is verification, compliance approval or production readiness.

## 1. Existing verification architecture

| Component | File | State |
|---|---|---|
| Provider contract (`VerificationAdapter`, outcome set PASSED/FAILED/PENDING/UNAVAILABLE/UNKNOWN) | `backend/src/onboarding/providers.ts` | Interface only. Cashfree, Sumsub and CKYCR are listed as static `UNAVAILABLE` dependencies |
| Generic check worker (leases, retry budget, inquire-after-crash, binding/consent checks) | `verificationWorker.ts` | Built and tested, but **no adapters are wired in** |
| Sumsub hosted capture (WebSDK link, applicant status refresh, identity matching, level-to-check coverage) | `hostedProvider.ts`, `verificationRuntime.ts` | Built and tested. Enabled only when not in production **and** `ONBOARDING_SUMSUB_CONFIG_FILE` is set. Not configured locally, so it reports "not configured" |
| Request signing, callback HMAC, strict transport | `providerSecurity.ts` | Built and tested |
| Webhook route `POST /api/v1/onboarding/providers/sumsub/callback` | `app.ts` | Mounted outside production. A callback only queues a status refresh and never passes a check |
| Approval gate | `service.ts` `approvalIssues` / `activationReadiness` | Every required check must be `PASSED` from `PROVIDER_SANDBOX`. Approval needs two different reviewers. `liveEnabled:false` and settlement `NOT_ACTIVATED` are hard-coded |

Controls already in place: sandbox-only token, private credential files, a tenant and application allowlist, separate hosted and biometric consent, idempotent dispatch, and no pass from callbacks, transport errors or missing credentials.

### Gaps found in the code

1. **India cannot reach approval.** Required checks include PAN, GST, BUSINESS and BANK. No adapter produces these, because Cashfree exists only as a static dependency entry and the worker has no adapters. Sumsub coverage cannot produce them either. This is correct fail-closed behaviour, but it means the India sandbox journey is incomplete.
2. **Aadhaar identity can never match.** Only the last 4 digits are stored, but `verificationRuntime.refresh` compares them with the provider's full `documentNumber`. Sending a full Aadhaar to a provider is itself restricted (see §3).
3. **One level for every country.** `individualLevel` and `businessLevel` are global, and submission is hard-coded to India (`supportsVerification`).
4. **KYB is one applicant only.** UBOs and directors are not created as linked applicants, and AML results are not mapped separately from the overall review answer.
5. **Unpublished token prefix.** The `sbx:` sandbox token prefix is enforced, but Sumsub does not publish it. It must be confirmed against the real sandbox account.
6. **Unmasked Aadhaar uploads.** There is no technical masking safeguard, and an uploaded card image can carry the full number. This is a known production blocker.
7. **FATF jurisdictions.** No verification-layer rule exists for FATF call-for-action jurisdictions.

## 2. Provider capabilities

All facts below are from official sources and are listed in the research files (see §7).

| Capability | Sumsub (integrated) | Cashfree Secure ID (India) | CKYCR (India) | Alternatives |
|---|---|---|---|---|
| Individual ID documents | 235 of 249 countries have a published list. None for AQ BV EH FK GS HM IO KP NF SJ TF TK UM; CC is unclear | DigiLocker, face match, liveness, name match | KYC record download | Onfido about 195, Jumio 200+, Trulioo "nearly every"; Veriff and Persona publish no count |
| Non-document database checks | 22–31 countries | PAN, PAN-Aadhaar link | Yes (IN) | Veriff about 40 published |
| Company registry (KYB) | Automated in 219, manual only in 3 (BQ CK NU), not listed in 27 | GSTIN, CIN, Udyam | — | Trulioo 83, Kyckr about 100; Middesk US only |
| UBO and directors | Linked applicants. Registry UBO advertised for Global/Europe sources, but per-country coverage is unconfirmed | — | — | Trulioo 75+ markets; UK Companies House PSC (free) |
| Document authenticity, proof of address | Yes | Aadhaar masking API | — | Yes (most) |
| AML | Sanctions (UN, OFAC, EU, UK HMT and more), PEP, adverse media, ongoing monitoring | — | — | ComplyAdvantage and others |
| Bank account | — | Penny drop and reverse penny drop, IFSC | — | — |
| Data residency | Indonesia, Singapore, UAE, US. **Not India** | India | India | Onfido EU/US/CA, Jumio US/EU/SG |
| Sandbox | No real checks. Results are set by hand through the API. 500 applicants per day | Yes | Needs CERSAI registration | — |

No vendor publishes a complete per-country KYB list. Weak coverage everywhere includes sub-Saharan Africa, MENA, Central Asia, the Pacific islands and small territories. Registry UBO data is limited even in the US, EU, India and Germany.

## 3. Compliance, security and Aadhaar requirements

### RBI (India)

- **Merchant KYC duty:** under the RBI Payment Aggregator Master Direction (15 Sep 2025, amended 11 Nov 2026), para 13(a), merchant due diligence follows the RBI KYC Master Direction.
- **Accepted identity documents:** passport, driving licence, voter ID, Aadhaar proof of possession (as UIDAI issues it), NREGA job card and NPR letter. DigiLocker equivalents are also accepted.
- **Beneficial-owner thresholds:** more than 10% for companies and partnerships, and more than 15% for unincorporated associations.
- **Other obligations:** ongoing monitoring and FIU-IND registration. Merchants onboarded up to 31 Dec 2025 must meet the new rules within one year.

### Aadhaar

- **Authentication is not permitted for us.** A non-bank payment aggregator cannot perform Aadhaar OTP or biometric authentication or e-KYC. That needs government notification under PMLA s.11A plus AUA/KUA licensing.
- **Aadhaar must be optional.** Alternatives must be offered (KYC MD para 16(a); Aadhaar Act s.4(6)).
- **Offline verification is limited.** Offline verification (QR code, e-Aadhaar, offline e-KYC XML) must be done by the entity itself, after registering with UIDAI as an offline verification-seeking entity (reg 13A). It cannot be outsourced (reg 16A(2)), and the Aadhaar number must not be stored (s.8A(4)(b)). Cashfree has withdrawn its offline Aadhaar product for this reason.
- **Storage rules:**
  - Storing full Aadhaar numbers needs an Aadhaar Data Vault.
  - Copies must have the number redacted (KYC MD para 16, Explanation 1; UIDAI reg 14(1)(mb)).
  - Penalties are up to ₹1 crore per breach, plus up to ₹10 lakh per day while the breach continues (s.33A), with criminal liability under s.40 and s.42.
- **Minimum technical safeguard** (user confirmation alone is not enough):
  1. Mask the first 8 digits and the QR code before storage, in memory or on India-hosted infrastructure.
  2. Re-scan the masked result for any 12-digit Aadhaar pattern, and reject the upload if one is found or if masking fails.
  3. Never store, log or forward the original.
  4. Steer users to DigiLocker-masked Aadhaar or other identity documents.

### Data localisation

- **Indian payment data:** the RBI 2018 storage directive requires payment data, which explicitly includes Aadhaar and PAN numbers, to be stored only in India.
- **Effect on Sumsub:** Sumsub's published storage regions do not include India. Sending Indian KYC data to Sumsub as currently documented conflicts with this, unless a legal opinion or provider commitment resolves it.

### DPDP Act and Rules

- The DPDP Rules were notified on 14 Nov 2025, with an 18-month compliance window.
- They require notice and consent, purpose limitation, erasure once the purpose ends, and breach notification.
- The exact rule text was not retrievable, so it is listed as an open question.

### Sanctions and FATF

- **Lists to screen:**
  - UN Security Council consolidated list
  - OFAC SDN and non-SDN lists
  - EU consolidated list
  - UK Sanctions List (the OFSI consolidated list has not been updated since 28 Jan 2026)
- **FATF call for action (30 Oct 2026):** KP and IR (countermeasures), and MM (enhanced due diligence).
- **FATF increased monitoring (18):** AO BO BA CM HT IQ KE KW LA LB NP PG SS SY VE VN VG YE.

### Security

- Keep the existing controls: private credential files, HMAC signing, constant-time webhook checks, bounded responses, idempotency and no pass from callbacks.
- **Sumsub:**
  - Webhooks are retried 5 times.
  - IP allowlisting is not recommended, because Sumsub's IPs change.
  - Rate limits are 300 GET and 50 POST requests per 5 seconds.
  - Deletion is deactivation only, which is reversible. This matters for DPDP erasure.
- **Cashfree:** IP allowlisting is mandatory, webhooks use HMAC-SHA256, and an optional RSA signature is available.

## 4. Credentials, webhooks and configuration needed

| Provider | Credentials (private files, mode 0600) | Webhook | Configuration |
|---|---|---|---|
| Sumsub (sandbox) | App Token, secret key, webhook secret | Existing `/api/v1/onboarding/providers/sumsub/callback` (HMAC SHA256/512) | Individual and company levels per country group, level-to-check coverage, tenant and application allowlist, policy approval reference, hosted origins, biometric flag |
| Cashfree Secure ID (sandbox) | Client ID, client secret, optional RSA public key | New `/api/v1/onboarding/providers/cashfree/callback` (HMAC-SHA256) | Enabled products per check, server IP allowlist with Cashfree |
| CKYCR | CERSAI reporting-entity registration, certificates | — | **Deferred:** needs a regulatory decision |

A local TEST machine cannot receive provider webhooks without a public HTTPS endpoint. Locally, the existing status refresh and recovery loop is used instead, and no tunnel will be opened without approval.

## 5. Implementation plan (for approval)

These changes are additive and limited to the backend verification layer. They do not change the 249 onboarding configurations, the UI, the CSS, the layout, the navigation or the step order. The plan never simulates a pass and never activates payments.

| Phase | Work | Files |
|---|---|---|
| P1 Coverage registry | Replace the static `providerDependencies` with a typed per-provider capability and per-country coverage registry, generated from the matrix and separate from the onboarding country configuration. `/providers` reports coverage per country | new `verificationCoverage.ts`, `providers.ts` |
| P2 Sumsub per country | Config maps a country (or group) and entity to levels. Token prefix becomes configurable. AML results map to the SANCTIONS check separately. UBOs and directors become linked applicants. Sumsub's own verification of Aadhaar is never used. DigiLocker-masked Aadhaar is compared on the last 4 digits only | `hostedProvider.ts`, `verificationRuntime.ts` |
| P3 Cashfree adapter | `VerificationAdapter` for PAN, GST, BUSINESS (CIN/LLPIN) and BANK. Sandbox only, with signed webhook, private credentials and IP-allowlist documentation. The worker is wired with the adapters map | new `cashfreeAdapter.ts`, `app.ts`, `routes` |
| P4 Aadhaar safeguard | Depends on decision D3 | `documents.ts`, `service.ts` |
| P5 Eligibility gate | Verification can start only where the country has an approved policy reference, a configured provider covering every required check, and is not FATF call-for-action (KP and IR are refused at the verification layer, and their drafts are unchanged). Submission stays India-only until you approve other countries. Activation stays `liveEnabled:false` | `verificationRuntime.ts`, `service.ts` |
| P6 Tests and docs | Fake transports only: signature, binding, stale, failure and UNKNOWN paths, and "no pass without provider". Full lint, typecheck, tests and builds. Backup before and after. Update the matrix and outstanding-requirements report | `backend/test/*`, `docs/reports/*` |

## 6. Decisions needed from you

| # | Decision | Recommendation |
|---|---|---|
| D1 | Global identity, KYB and AML provider | **Sumsub**: it is already integrated and has the widest published coverage (235 identity, 219 KYB) |
| D2 | India identity route, given Sumsub has no India data residency | **Cashfree** (DigiLocker, face match, liveness) for India identity, plus PAN, GST, CIN and bank checks. Use Sumsub for India only after a legal opinion on RBI localisation |
| D3 | Aadhaar upload safeguard | **For TEST now:** refuse Aadhaar card image uploads in the verification layer and accept only DigiLocker-masked Aadhaar or other identity documents. **Later:** add masking (Cashfree masking API or India-hosted masking) with a 12-digit re-scan |
| D4 | FATF call-for-action countries (KP, IR) | Refuse verification start; drafts stay unchanged; compliance sets policy |
| D5 | CKYCR | Defer until a CERSAI registration decision |
| D6 | Sandbox credentials | You provide sandbox credentials as private files. Until then, everything stays "not configured" and is tested with fake transports only |

## 7. Sources

Research files, which are also copied into the backup when implementation starts:

- `v_sumsub.json`: official Sumsub docs and trust centre
- `v_india.json`: UIDAI, the Aadhaar Act and Regulations, RBI KYC and Payment Aggregator Master Directions, the RBI 2018 storage circular, CERSAI, Cashfree docs, MeitY
- `v_global.json`: vendor docs, government registries, sanctions authorities and FATF

**To re-check on the live pages before any policy decision:** facts taken from search summaries where the official site blocked automated access. These cover FATF, EUR-Lex, the Australian Business Register, INPI and the DPDP Rules text.
