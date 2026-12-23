# Zoiko Pay Provider Sandbox Integration Readiness

Date: 2026-12-17
Scope: Sumsub, Trulioo and Cashfree local integration readiness
Status: implementation present; real sandbox testing blocked

This report records readiness for provider configuration and future sandbox testing only. It does not authorize credentials, external API calls, callbacks, automated approval or live payments.

## Executive status

| Provider | Local adapter | Contract tests | Real sandbox credentials | Real sandbox test | Live activation |
|---|---|---|---|---|---|
| Sumsub | Implemented | Passed in local contract suite | Blocked | Blocked | Blocked |
| Trulioo | Implemented | Passed in local contract suite | Blocked | Blocked | Blocked |
| Cashfree | Implemented | Passed in local contract suite | Blocked | Blocked | Blocked |

No provider runtime is configured by repository defaults. Provider status remains NOT_CONFIGURED until explicitly supplied in a private sandbox configuration.

## Sumsub

### Implemented support

- Hosted identity capture and business/identity sessions.
- Country and residence-country eligibility checks.
- Country-specific individual and business levels.
- Identity name, DOB and document-number matching.
- Sumsub business and ownership routing.
- AML screening labels for sanctions, PEP and adverse media where covered.
- Beneficiary linking for linked individual ownership.
- Aadhaar masking guard.
- Signed callback authentication.
- Non-sandbox event circuit breaker.
- Refresh, retry, lease and exhaustion handling.
- Controlled fallback to Veriff after technical or inconclusive outcomes.

The implementation is in [verificationRuntime.ts](/Users/kailanaresh/Desktop/Zoiko_pay/zoikopay-platform/backend/src/onboarding/verificationRuntime.ts).

### Supported checks

Where the account level and country entitlement cover it:

- Identity
- Document authenticity
- Address
- Sanctions
- PEP/adverse-media screening
- Business registry
- Ownership and linked applicants

Coverage is account-specific. Published provider coverage is not proof of entitlement.

### Required account setup

- Issued sandbox app token.
- Signing secret.
- Webhook signing secret.
- Explicit Dashboard Sandbox mode confirmation.
- Approved individual and business level names.
- Exact coverage for every level.
- Country and residence-country allowlists.
- Approved fictional tenant IDs.
- Approved fictional application IDs.
- Approved capture origins.
- Policy approval reference.
- Webhook registration only after callback approval.

The exact sandbox app-token format remains to be confirmed against the issued account. The implementation rejects a token that does not satisfy the existing private configuration check.

### Remaining blockers

- No issued sandbox credential.
- Exact token format unconfirmed.
- Levels, coverage and country entitlements unconfirmed.
- UBO/beneficiary entitlement unconfirmed.
- India is excluded by owner decision.
- Public callback exposure is not approved.
- No real applicant or real reviewer evidence exists.

## Trulioo

### Implemented support

- OAuth2 client-credentials authentication.
- Normalized API v3 Business Verify request.
- Transaction record read support.
- Sandbox-only private configuration.
- Exact business name and registration number comparison.
- Active business-status handling.
- US, CA and DE jurisdiction holds.
- Account-specific field and jurisdiction approvals.
- Opt-in UBO Discovery.
- Ownership hierarchy mapping.
- Controlled fallback order after technical or inconclusive outcomes.

The implementation is in [trulioo.ts](/Users/kailanaresh/Desktop/Zoiko_pay/zoikopay-platform/backend/src/onboarding/trulioo.ts).

### Supported checks

Where the issued package and country entitlement cover it:

- Business registry name
- Business registration number
- Business status
- Jurisdiction of incorporation where required
- Beneficial ownership and UBO hierarchy where separately entitled

The implementation does not use Trulioo for India.

### Required account setup

- OAuth2 sandbox client ID.
- OAuth2 sandbox client secret.
- Issued package UUID.
- Account region.
- `VerificationType=Demo` confirmation.
- Approved sandbox-only account confirmation.
- Approved countries.
- Approved tenant IDs.
- Approved fictional application IDs.
- Country/package field metadata.
- US/CA/DE literal jurisdiction and required-field approvals.
- UBO Discovery country/package entitlement.
- DPA, residency and policy approval.

### Remaining blockers

- No issued Trulioo credentials.
- Package and entitlement unconfirmed.
- Account sandbox mode unconfirmed.
- US/CA/DE jurisdiction formats are not assumed.
- UBO entitlement and completeness unconfirmed.
- Callback signing is unconfirmed, so no callback is mounted.
- Real package/country responses are unavailable.
- India remains excluded.

## Cashfree

### Implemented support

- PAN synchronous verification.
- GSTIN synchronous verification.
- CIN verification for supported company CIN records.
- Bank account verification.
- DigiLocker Aadhaar identity capture.
- Masked Aadhaar last-four matching.
- Callback signature validation.
- Callback handling schedules a status read rather than carrying a provider outcome.
- IP allowlist configuration requirement.
- Fixed sandbox host.
- Retry and unknown-result handling.

The implementation is in [cashfree.ts](/Users/kailanaresh/Desktop/Zoiko_pay/zoikopay-platform/backend/src/onboarding/cashfree.ts).

### Supported checks

Where the Secure ID account is entitled:

- PAN
- GST
- Company CIN
- Bank account
- IFSC
- DigiLocker Aadhaar identity

### Not supported or blocked

- India LLPIN, partnership and trust verification remains reviewer-only where applicable.
- Aadhaar card upload remains forbidden.
- Offline Aadhaar/OTP Aadhaar is not implemented.
- India sanctions screening has no approved provider.
- India document authenticity and address verification are not covered.
- Constitution and governing-document review has no provider endpoint.
- CKYCR is deferred.

### Required account setup

- Sandbox Secure ID client ID.
- Sandbox Secure ID client secret.
- Correct API version confirmed by the account.
- Server IP allowlisting confirmation.
- Entitled PAN, GST, CIN, bank and identity services.
- Approved tenant and fictional application IDs.
- Policy approval reference.
- DigiLocker redirect URL and approved hosted origins.
- DigiLocker purpose and user flow.
- Secure ID webhook contract and secret confirmation.
- India compliance and residency approval.

### Remaining blockers

- No issued Cashfree credentials.
- Product activation per check unconfirmed.
- IP allowlisting unconfirmed.
- Webhook timestamp unit/payload contract unconfirmed.
- DigiLocker entitlement and consent wording unconfirmed.
- India sanctions, document authenticity and address providers unconfirmed.

## Shared security prerequisites

All provider tests require:

- Private credential files outside Git.
- Mode-0600 credential and config files.
- NOSUPERUSER/NOBYPASSRLS onboarding runtime role.
- Approved sandbox tenant and application allowlists.
- One provider check per bound application version.
- Current consent and binding.
- Exact identifier/name matching.
- No provider fallback after a passed or failed decision.
- Signed callback verification and replay protection.
- Raw-body handling for callbacks.
- Tenant isolation and encrypted application evidence.
- Retry budgets and lease timeout handling.
- No raw sensitive provider fields in logs or reports.
- Live environment and live payments disabled.
- Independent reviewer approval unchanged.

## Application lifecycle support

The implementation has application-level derived lifecycle states:

- DRAFT
- AWAITING_PROVIDER
- PROVIDER_UNAVAILABLE
- NEEDS_RESUBMISSION
- MANUAL_REVIEW_REQUIRED
- ESCALATED
- WAITING_INDEPENDENT_REVIEW
- APPROVED
- REJECTED
- SUSPENDED
- RESTRICTED
- EXPIRED

Each submitted application can expose:

- Lifecycle reason.
- Updated timestamp.
- Consent deadline.
- Next-action timestamp.
- Retry count.

The lifecycle derives status only. It does not approve or activate the application.

## Automated approval readiness

Automated merchant approval is architecture-only.

No default policy exists. The existing Governance model has:

- Automated approval policy list, default empty.
- Approved policy required for a country/entity combination.
- Blocked-jurisdiction refusal.
- EDD refusal.
- Enhanced-due-diligence refusal.
- Existing sanctions and mandatory-provider controls unchanged.
- Existing two-person independent review unchanged.
- Payment activation remains restricted.

Before enabling automated approval, Compliance must approve:

- Exact countries.
- Exact entity types.
- Mandatory check kinds.
- Provider evidence source for each check.
- Sanctions and restriction exclusions.
- False-approval and false-rejection limits.
- Independent audit procedure.
- Review/revalidation period.
- Escalation and rejection policy.
- Revoke/rollback procedure.
- Separate financial activation policy.

## Required approval gates

1. Exact provider scope.
2. Exact country scope.
3. Approved fictional application IDs and test data.
4. OCR implementation approval.
5. Sumsub credential/configuration approval.
6. Trulioo credential/configuration approval.
7. Cashfree credential/configuration approval.
8. Callback exposure approval.
9. Database migration approval.
10. Independent reviewer approval.
11. Automated approval policy approval.
12. No-deployment and no-payment confirmation.

## Current disposition

## Final local validation

- Backend Vitest: 960 passed, 1 skipped.
- Focused lifecycle/provider orchestration: 47 passed.
- Frontend Vitest: 479 passed.
- Super Admin navigation: 8 passed.
- Merchant onboarding frontend: 322 passed.
- Backend typecheck: passed.
- Frontend typecheck: passed.
- Backend build: passed.
- Frontend build: passed.
- Go/migration suite: passed.
- Provider external calls: none.
- Live verification: none.
- Payment activation: none.
- Deployment/commit/push: none.

The frontend build retains its existing bundle-size warning. It is not a provider or payment blocker.

## Local implementation disposition

Working locally:

- Provider contract mappings.
- Country and jurisdiction eligibility.
- Retry/recovery workers.
- Callback authentication.
- Lifecycle derivation.
- Fail-closed provider absence.
- Separate reviewer and payment gates.

Blocked externally:

- Credential configuration.
- Entitlement confirmation.
- Real provider calls.
- Real callback delivery.
- Real sandbox outcomes.
- Automated approval activation.
- Production deployment.
- Payment activation.
