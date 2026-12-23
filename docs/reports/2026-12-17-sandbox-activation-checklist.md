# Zoiko Pay Sandbox Activation Checklist

Date: 2026-12-17
Status: blocked until explicit authorization and credential supply

No credential, subscription, callback or external provider activation is authorized by this checklist.

## Shared prerequisites

- [ ] Separate owner approval for the provider scope.
- [ ] Approved country scope.
- [ ] Approved tenant IDs.
- [ ] Approved fictional application IDs.
- [ ] Approved fictional names, identifiers and documents.
- [ ] Compliance and Legal policy approval.
- [ ] DPA, data residency and retention approval.
- [ ] Dedicated sandbox database.
- [ ] Reviewed migration/grant procedure.
- [ ] Private credential directory outside Git.
- [ ] 0600 regular-file credential and config permissions.
- [ ] Independent reviewer grants.
- [ ] Public callback approval if required.
- [ ] Automated approval remains DISABLED.
- [ ] Live verification remains DISABLED.
- [ ] Payments remain DISABLED.

## Sumsub activation

### Account and subscription

- [ ] Issued Sumsub sandbox account.
- [ ] Explicit sandbox-mode confirmation.
- [ ] Identity and business verification subscriptions active.
- [ ] Individual level names issued.
- [ ] Business level names issued.
- [ ] Sanctions/PEP/adverse-media coverage active.
- [ ] Country-specific document entitlements active.
- [ ] UBO/beneficiary entitlement active where required.

### Credentials

- [ ] App token private file.
- [ ] Signing secret private file.
- [ ] Webhook secret private file.
- [ ] Account-issued token format confirmed.
- [ ] Exact level names and coverage configured.
- [ ] Country list restricted to entitled countries.
- [ ] Hosted capture origins approved.

### Callback

- [ ] Public HTTPS callback URL approved.
- [ ] Domain, certificate and proxy approved.
- [ ] Sumsub callback registration complete.
- [ ] Raw-byte HMAC verification active.
- [ ] Timestamp/replay/stale-event tests pass.
- [ ] Non-sandbox event circuit breaker tested.

### Country and outcome authorization

- [ ] India excluded unless separately approved.
- [ ] KP and IR remain blocked.
- [ ] Residential and incorporation countries are checked separately.
- [ ] Exact match, mismatch, sanctions and retry cases pass.
- [ ] Provider manual-review states remain restricted.

## Trulioo activation

### Account and subscription

- [ ] OAuth2 sandbox client account issued.
- [ ] Sandbox-only account mode confirmed.
- [ ] Package UUID issued.
- [ ] API region confirmed.
- [ ] Package subscription active.
- [ ] Country entitlement active.
- [ ] UBO Discovery package/country entitlement active only if required.
- [ ] DPA/residency terms approved.

### Credentials

- [ ] OAuth2 client ID private file.
- [ ] OAuth2 client secret private file.
- [ ] Exact package ID configured.
- [ ] API region configured.
- [ ] `napi.api` scope tested.
- [ ] Token expiry refresh tested.

### Entitlements and fields

- [ ] Exact country-code membership confirmed.
- [ ] Business name field confirmed.
- [ ] Registration number field confirmed.
- [ ] Active-status field confirmed.
- [ ] US jurisdiction value confirmed.
- [ ] Canada jurisdiction value confirmed.
- [ ] Germany jurisdiction value confirmed.
- [ ] Required-field metadata recorded per approved application.
- [ ] UBO hierarchy completeness rules confirmed.

### Callback

- [ ] No callback mounted unless vendor signing is confirmed.
- [ ] Synchronous verify plus transaction-record polling remain the default.
- [ ] Public callback remains blocked unless explicitly approved.

### Outcome authorization

- [ ] Exact name and registration pass.
- [ ] Mismatch, inactive and missing status fail or remain restricted.
- [ ] UBO graph mismatch remains restricted.
- [ ] Fallback stops after a provider decision.

## Cashfree activation

### Account and subscription

- [ ] Cashfree Secure ID/Verification Suite sandbox account.
- [ ] Sandbox account differs from Payment Gateway keys.
- [ ] PAN entitlement active.
- [ ] GST entitlement active.
- [ ] CIN entitlement active.
- [ ] Bank entitlement active.
- [ ] DigiLocker entitlement active if identity is required.
- [ ] IP allowlisting confirmed.
- [ ] India Compliance and RBI localisation approval complete.

### Credentials

- [ ] Sandbox client ID private file.
- [ ] Sandbox client secret private file.
- [ ] Account-confirmed API version configured.
- [ ] Secure ID webhook secret confirmed.
- [ ] Callback timestamp contract confirmed.
- [ ] Credentials are never committed.

### Entitlements and fields

- [ ] PAN and exact-name check active.
- [ ] GST and active-status check active.
- [ ] CIN and active-status check active.
- [ ] Bank holder and IFSC check active.
- [ ] DigiLocker masked UID/name/DOB check active.
- [ ] LLP/partnership/trust routes remain restricted unless approved.
- [ ] Aadhaar card uploads remain forbidden.

### Callback

- [ ] Public HTTPS callback URL approved.
- [ ] Raw-body HMAC verification active.
- [ ] Timestamp unit and freshness window confirmed.
- [ ] Callback schedules status read only.
- [ ] Replay and stale callback tests pass.

### Outcome authorization

- [ ] PAN/GST/CIN/bank exact-match tests pass.
- [ ] Mismatches fail.
- [ ] Pending/timeout/unknown states remain restricted.
- [ ] Masked Aadhaar only passes.
- [ ] Full Aadhaar is refused.

## Shared activation sequence

1. One provider scope receives approval.
2. Private credentials are supplied outside Git.
3. Country, tenant and application allowlists are recorded.
4. Sandbox database migration/grants are approved.
5. Callback endpoint is approved if required.
6. The provider runtime is restarted.
7. Availability reports configured=true.
8. Contract tests are rerun.
9. Exact pass/mismatch/timeout tests run.
10. Callback/replay tests run.
11. Independent reviewer grants are verified.
12. Automated approval remains disabled.
13. Payments remain disabled.
14. Live activation remains blocked.
