# Zoiko Pay Production Readiness and Automated Approval Proposal

Date: 2026-12-17
Scope: Sumsub, Trulioo and Cashfree readiness plus a proposed low-risk automated approval policy
Status: planning and review only

No implementation or approval activation is authorized. No credentials, external calls, callbacks, migrations or payments are authorized.

## 1. Current verified state

Completed locally:

- Lifecycle states and escalation derivation.
- Retry and timeout architecture.
- Provider availability and entitlement routing.
- Sumsub, Trulioo and Cashfree adapters and fake-gateway contract tests.
- Fail-closed provider, consent, binding and country gates.
- Existing two-reviewer approval requirement.
- Existing hard-coded payment activation restriction.
- Super Admin navigation test.
- OCR synthetic acceptance and offline verification.

Not production-ready:

- No real provider credentials.
- No real provider subscriptions or entitlements.
- No real provider sandbox transaction.
- No real callback endpoint.
- No real independently labelled outcomes.
- No humanless approval policy.
- No production database migration.
- No compliance/Legal sign-off.
- No payment activation.

## 2. Sumsub production/sandbox readiness checklist

### Account and subscription

- [ ] A Sumsub account with sandbox/test mode is approved.
- [ ] The account owner confirms the environment is sandbox.
- [ ] Sandbox product entitlement is active.
- [ ] A sandbox app token is issued.
- [ ] Sandbox secret and webhook secrets are issued.
- [ ] Trusted IP allowlisting is approved if required.
- [ ] Sumsub may retain or process the approved fictional data.
- [ ] DPA, data residency and deletion terms are approved.

### Credentials

- [ ] App token stored as a private 0600 file outside Git.
- [ ] Signing secret stored separately outside Git.
- [ ] Webhook secret stored separately outside Git.
- [ ] The implementation's exact token-prefix check matches the issued sandbox token.
- [ ] Token, secret and webhook secret are not present in logs or reports.
- [ ] Secret rotation and loss procedures are approved.

### Entitlements

- [ ] Individual identity level names are confirmed.
- [ ] Business level names are confirmed.
- [ ] Exact coverage per level is confirmed.
- [ ] AML/sanctions/PEP/adverse-media coverage is confirmed.
- [ ] Country-specific identity documents are confirmed.
- [ ] Address proof coverage is confirmed.
- [ ] Business registry coverage is confirmed.
- [ ] UBO and beneficiary linking are confirmed for each proposed country.
- [ ] Provider manual-review behavior is confirmed.
- [ ] Sandbox applicant review answers and test identities are approved.

### Country approvals

- [ ] Test countries are listed in the private account configuration.
- [ ] India remains blocked unless separately authorized.
- [ ] KP and IR remain blocked.
- [ ] FATF restriction review is current.
- [ ] Residence countries are checked independently of incorporation countries.
- [ ] US/CA/DE requirements are account-confirmed where applicable.

### Callback configuration

- [ ] Public HTTPS callback endpoint is approved.
- [ ] Certificate/domain/proxy configuration is approved.
- [ ] Callback route is registered with Sumsub.
- [ ] Raw-body signature verification is enabled.
- [ ] Timestamp and replay handling are tested.
- [ ] Non-sandbox event circuit-breaker behavior is tested.
- [ ] Callback delivery failure leaves status available through polling.

### Required sandbox evidence

- [ ] Correct identity and DOB pass.
- [ ] One-character identity mismatch fails.
- [ ] Sanctions hit fails.
- [ ] PEP/adverse-media follows approved EDD policy.
- [ ] Missing/expired capture remains restricted.
- [ ] Provider timeout is recorded and retried.
- [ ] Retry exhaustion produces ESCALATED.
- [ ] Callback replay produces one effect.
- [ ] Signed non-sandbox event disables provider integration.

## 3. Trulioo production/sandbox readiness checklist

### Account and subscription

- [ ] A sandbox-issued OAuth2 account is approved.
- [ ] Sandbox-only account mode is explicitly confirmed.
- [ ] Package subscription is active.
- [ ] API region is issued and approved.
- [ ] Package country entitlement is active.
- [ ] Data-processing and DPA terms are approved.
- [ ] UBO Discovery subscription is approved separately if needed.
- [ ] Billing/rate-limit terms are approved.

### Credentials

- [ ] OAuth2 client ID is stored privately.
- [ ] OAuth2 client secret is stored privately.
- [ ] Both credentials are mode 0600.
- [ ] Token request uses the documented API scope.
- [ ] Token expiry and refresh behavior are tested.
- [ ] Region-specific API host is confirmed.
- [ ] Credentials are never exposed in logs or reports.

### Entitlements and fields

- [ ] Exact package UUID is confirmed.
- [ ] Country-code package membership is confirmed.
- [ ] Exact required fields are read from account metadata.
- [ ] US jurisdiction requirements are confirmed.
- [ ] Canada jurisdiction requirements are confirmed.
- [ ] Germany jurisdiction requirements are confirmed.
- [ ] Business name field is confirmed.
- [ ] Registration number field is confirmed.
- [ ] Active-status field is confirmed.
- [ ] UBO hierarchy data source is confirmed.
- [ ] Ownership completeness rules are confirmed.

### Country approvals

- [ ] Each proposed country is listed in private configuration.
- [ ] India remains excluded.
- [ ] Restricted jurisdictions remain blocked.
- [ ] EDD jurisdictions remain independently reviewed.
- [ ] Account-specific coverage is not inferred from marketing.

### Callback configuration

- [ ] Callback signing support is confirmed with the account/vendor.
- [ ] If unavailable, synchronous verify plus transaction-record polling remains the approved method.
- [ ] No undocumented Trulioo callback is exposed.

### Required sandbox evidence

- [ ] Active matched business passes exact name and registration.
- [ ] One-character name mismatch fails.
- [ ] One-character registration mismatch fails.
- [ ] Missing status remains pending or inconclusive.
- [ ] Strike-off/inactive status remains restricted.
- [ ] Incomplete UBO graph remains restricted.
- [ ] UBO mismatch fails ownership evidence.
- [ ] Technical timeout remains UNKNOWN and retried.
- [ ] Retry exhaustion produces ESCALATED.
- [ ] Fallback is never used after a provider decision.

## 4. Cashfree production/sandbox readiness checklist

### Account and subscription

- [ ] Cashfree merchant account is approved.
- [ ] Secure ID/Verification Suite sandbox is activated.
- [ ] The account explicitly distinguishes Secure ID keys from Payment Gateway keys.
- [ ] PAN service entitlement is active.
- [ ] GST service entitlement is active.
- [ ] CIN service entitlement is active.
- [ ] Bank verification entitlement is active.
- [ ] DigiLocker entitlement is active if identity is used.
- [ ] IP allowlisting is approved.
- [ ] India sanctions, residency and data-retention terms are approved.

### Credentials

- [ ] Sandbox client ID stored privately.
- [ ] Sandbox client secret stored privately.
- [ ] Secure ID API version is account-confirmed.
- [ ] Webhook secret is confirmed separately.
- [ ] Public webhook key/certificate requirements are confirmed.
- [ ] Credentials are never committed or included in reports.

### Entitlements and checks

- [ ] PAN validation and exact-name comparison are enabled.
- [ ] GSTIN active-status validation is enabled.
- [ ] Company CIN validation is enabled.
- [ ] LLPIN/partnership/trust routes remain reviewer-only unless an approved endpoint exists.
- [ ] Bank holder/account/IFSC validation is enabled.
- [ ] DigiLocker Aadhaar only uses masked UID, name and DOB.
- [ ] Aadhaar card upload remains prohibited.
- [ ] No OTP/offline Aadhaar service is assumed.

### India compliance

- [ ] RBI and payment-data localisation review is complete.
- [ ] India sanctions provider is approved.
- [ ] Address verification provider is approved.
- [ ] Document authenticity provider is approved.
- [ ] CKYCR decision is complete.
- [ ] Aadhaar purpose and consent copy are approved.
- [ ] PMLA retention terms are approved.
- [ ] DPDP retention/erasure terms are approved.
- [ ] Aadhaar masking and erasure procedures are approved.

### Callback configuration

- [ ] Public HTTPS callback endpoint is approved.
- [ ] Secure ID webhook signature contract is confirmed.
- [ ] Timestamp unit is confirmed.
- [ ] Timestamp freshness window is confirmed.
- [ ] Exact raw-body signature handling is implemented.
- [ ] Callback never carries or replaces an outcome.
- [ ] Callback schedules an authenticated status read.
- [ ] Replay and stale callbacks are tested.

### Required sandbox evidence

- [ ] PAN valid/match passes.
- [ ] PAN number or name mismatch fails.
- [ ] GST active/match passes.
- [ ] GST cancelled or mismatch fails.
- [ ] CIN active/match passes.
- [ ] Bank valid/match passes.
- [ ] Bank holder mismatch fails.
- [ ] DigiLocker masked Aadhaar, name and DOB pass.
- [ ] Full Aadhaar is refused.
- [ ] Pending, expired and consent-denied states remain restricted.
- [ ] 401/403, 429, timeout and malformed responses remain unavailable/unknown.

## 5. Database and operations readiness

- [ ] Dedicated sandbox database approved.
- [ ] Migration 0001 applied as migrator.
- [ ] Attempt migration 0002 applied if metric storage is required.
- [ ] Runtime role NOSUPERUSER.
- [ ] Runtime role NOBYPASSRLS.
- [ ] Runtime role owns no onboarding tables.
- [ ] Tenant RLS enforced.
- [ ] Append-only audit and command history verified.
- [ ] Evidence retention schedule approved.
- [ ] Provider result and raw-payload retention approved.
- [ ] Retry jobs monitored.
- [ ] Provider outage alerts configured.
- [ ] Stuck application threshold configured.
- [ ] Escalation notifications configured.
- [ ] Consent expiry sweeps verified.
- [ ] Operator runbook and incident process approved.

## 6. Security and compliance readiness

- [ ] Restrictions table reviewed by Compliance.
- [ ] KP and IR remain blocked.
- [ ] EDD policy is explicit.
- [ ] Manual-review policy is explicit.
- [ ] SANCTIONS is never manual.
- [ ] Identity and document authenticity are never manual.
- [ ] PAN and GST are never manual.
- [ ] Two independent reviewers remain mandatory unless a future approved policy changes only the automated approval scope.
- [ ] OCR mismatch cannot be replaced or overridden.
- [ ] Provider mismatch cannot be retried to another provider after a decision.
- [ ] Provider ownership and identity facts remain independent.
- [ ] Payments remain liveEnabled=false.
- [ ] Live country activation remains separate.

## 7. Automated approval proposal

No automated approval is implemented or activated by this proposal.

### Eligible scope

Proposed future scope only:

- Country and entity type named in an approved policy.
- No blocked jurisdiction.
- No enhanced-due-diligence trigger.
- No PEP, sanctions, adverse-media or fraud alert.
- No ownership ambiguity.
- No provider manual-review result.
- No document mismatch.
- No missing or expired evidence.
- No unresolved OCR result.
- No consent, binding or stale-evidence issue.
- Complete mandatory provider checks.
- Complete current authoritative evidence.
- No manual-review check required.

The current implementation should remain on two-person review until an explicit automated approval policy is loaded and tested.

### Proposed mandatory checks

A policy must name the mandatory provider checks exactly.

Examples of possible low-risk scope:

- Sumsub identity and document authenticity.
- Sumsub sanctions clear.
- Trulioo exact business registration match.
- Trulioo active status.
- Cashfree PAN/GST/bank only for India if the separate India compliance blockers are closed.

The following must not be included initially:

- Sanctions as manual override.
- PEP/adverse-media automatic pass.
- Incomplete UBO graph.
- Blocked or enhanced-due-diligence country.
- Superseded India business rows.
- Aadhaar-only approval.
- OCR-only approval.
- Manual-review confirmed check.

### Policy fields

- Policy ID.
- Approval reference.
- Approved entities and countries.
- Mandatory check kinds.
- Required provider IDs.
- Maximum risk tier.
- Prohibited screening labels.
- Consent and binding requirements.
- Maximum application age.
- Evidence freshness window.
- Provider result timestamp window.
- Retry and inconclusive limits.
- False-approval threshold.
- False-rejection threshold.
- Sample/test population.
- Independent accuracy-label review.
- Revalidation period.
- Automatic suspension conditions.
- Audit event and retention requirements.
- Rollback and disable switch.

### Proposed decision algorithm

Only after explicit policy activation:

1. Verify the application is in the approved state and binding.
2. Verify country and entity type are in the approved policy.
3. Reject blocked, EDD or manual-review jurisdictions.
4. Verify every mandatory check is authoritative.
5. Verify every mandatory check source is a provider, not manual review.
6. Verify every provider result is current and bound.
7. Verify sanctions and screening are clear.
8. Verify ownership structure is complete.
9. Verify OCR matches and evidence is clean.
10. Verify no failed, unknown, unavailable or pending check remains.
11. Generate an immutable automated-recommendation record.
12. Apply the policy's final automated decision only if it explicitly permits it.
13. Keep payment activation separate and restricted.
14. Emit audit and notification outcomes.

### Existing controls that must remain

- Human or automated final approval must be recorded separately from verification.
- Two-reviewer approval must remain unless a specific approved policy replaces only merchant approval.
- Provider mismatch never becomes pass.
- OCR mismatch never becomes pass.
- Provider fallback stops after a decision.
- Sanctions is never manual or provider-shopping.
- Payments remain disabled until financial activation.
- Any policy loading failure disables automated approval.
- The kill switch disables new automated decisions immediately.

## 8. Required regulatory approvals

- Compliance approves the provider set and country matrix.
- Compliance approves sanctions and EDD handling.
- Compliance approves manual-review exclusions.
- Legal approves DPA, data residency and processor terms.
- Privacy approves consent, notice and retention.
- For India, RBI/localisation and Aadhaar purposes are approved.
- For international providers, cross-border transfer terms are approved.
- Risk approves low-risk eligibility.
- Financial operations approves separate payment activation.
- Security approves callback, credential and key controls.
- Internal audit approves evidence and review trails.

## 9. Exact transition from local development to sandbox

1. Obtain one approved sandbox account at a time.
2. Obtain approved credentials in private files.
3. Obtain and record account entitlements.
4. Obtain approved fictional tenant/application IDs.
5. Obtain a dedicated sandbox database.
6. Apply reviewed migration/grants.
7. Supply private environment paths only.
8. Restart the local backend.
9. Verify provider availability reports configured=true.
10. Run offline contract tests again.
11. Open no public callback unless separately approved.
12. Use provider polling where callback exposure is unavailable.
13. Run exact pass/mismatch/missing/timeout scenarios.
14. Record redacted transaction evidence.
15. Run two independent reviewer workflow tests with real grants.
16. Keep automated approval disabled.
17. Keep payments disabled.
18. Review sandbox evidence with Compliance.

Only after separate written authorization may real sandbox calls begin.
