# Provider sandbox credentials and the next real test run

Status: **NOT CONFIGURED / REAL PROVIDER TESTS BLOCKED**, confirmed by the owner for the 2026-12-16 test run. These are future setup instructions; no credential was created, collected, configured or transmitted by the test run. Never paste secrets into chat, reports, command arguments or Git. Keep the implementation locked; any code correction requires explicit approval.

## Prerequisites and limits

- Obtain the provider account owner's approval, approved processing policy/DPA, service/country entitlements and an approved list of fictional applications and tenant IDs. Use only vendor-authorised sandbox data, never customer documents or identifiers.
- Put secrets in a private directory outside the checkout, owned by the service account, with directory mode 0700 and regular-file mode 0600. The current loaders require absolute POSIX paths, reject symlinks and group/world-readable files, and read credentials as single-line text. Native Windows credential loading is not validated by this Mac test run; do not weaken file protection to work around it.
- Obtain tenant/application IDs from authorised TEST views. Use the submitted version's actual binding wherever required. Do not invent an approval reference, mark an application submitted in SQL, inject a passed check, or edit a provider decision to get past a gate.
- Non-India submission remains draft-only. Credentials alone do not authorise an international UI submission. India keeps its existing sanctions/document/processing restrictions. Full successful approval is blocked until every genuinely required check and independent review is satisfied.
- No public endpoint, tunnel, production endpoint, payment or country activation is authorised. Real external webhook delivery stays BLOCKED without a separately approved existing endpoint and secret. Existing authenticated polling can be exercised only where the provider supports it and the account is approved.

## Sumsub — primary identity

1. Obtain an account with authorised sandbox access. In the Dashboard, switch to Sandbox mode, then **Configurations → Developers → App tokens → Generate app token**. Select only the permissions and trusted IPs needed for the approved test. Save the issued token and signing secret immediately; the full values are shown once. See [Sumsub app tokens](https://docs.sumsub.com/docs/app-tokens) and [API flow](https://docs.sumsub.com/reference/get-started-with-api).
2. Obtain the exact approved individual/business level names, their entitled check coverage, provider capture origins and sandbox country list. Obtain a separate webhook signing secret through the provider's webhook configuration; keep public delivery disabled in this task.
3. Create three private secret files: token, signing secret and webhook secret. Create a configuration file with the following fields, replacing placeholders from the actual approved account:

```json
{
  "environment": "sandbox",
  "tokenFile": "/absolute/private/sumsub.token",
  "secretFile": "/absolute/private/sumsub.signing-secret",
  "webhookSecretFile": "/absolute/private/sumsub.webhook-secret",
  "tenants": ["<APPROVED_TEST_TENANT_ID>"],
  "approvedFictionalApplications": ["<APPROVED_APPLICATION_UUID>"],
  "individualLevel": "<APPROVED_INDIVIDUAL_LEVEL>",
  "businessLevel": "<APPROVED_BUSINESS_LEVEL>",
  "coverage": {
    "<APPROVED_INDIVIDUAL_LEVEL>": ["IDENTITY"],
    "<APPROVED_BUSINESS_LEVEL>": ["BUSINESS"]
  },
  "policyApprovalReference": "<EXISTING_APPROVAL_REFERENCE>",
  "hostedOrigins": ["https://in.sumsub.com"],
  "biometricCapture": false,
  "countries": ["GB"],
  "sandboxConfirmation": {
    "method": "DASHBOARD_SANDBOX_MODE",
    "confirmedBy": "<ACTUAL_AUTHORISED_OPERATOR>",
    "confirmedAt": "<YYYY-MM-DD>"
  }
}
```

The sample origin/country are examples, not approved values; replace them with the account's approved values. Declare only coverage the level actually supplies. Add separate biometric consent and approved capture coverage if biometrics are required.

**Current implementation constraints:** the Sumsub loader reads this JSON through its single-line credential reader, so it must be minified, private, 16–8192 bytes. It also requires an issued token starting with `sbx:`. The public token documentation does not establish that prefix. **Do not prepend it to a vendor token or remove the check.** If the issued sandbox token does not match, stop for provider confirmation and an approved implementation correction (existing B1).

After those prerequisites are met, set only the private path in the backend environment:

```text
ONBOARDING_SUMSUB_CONFIG_FILE=/absolute/private/sumsub.config.json
```

## Trulioo — international business and ownership

1. Request a sandbox API client and entitled package UUID from Trulioo's Customer Success Manager/support. Have them confirm the issued client is sandbox-only, its region, allowed countries, Demo behaviour and billing terms. The shared API hostname is not proof of sandbox mode.
2. Obtain client ID/secret and store each in its own private file. [Official authentication](https://developer.trulioo.com/reference/authentication) specifies OAuth client credentials at `https://auth-api.trulioo.com/connect/token` with `scope=napi.api`.
3. **Current test finding:** the adapter omits that documented scope. The offline request-inspection test failed. Do not assume credentials alone fix this; obtain an approved code correction/vendor contract clarification before claiming a successful integration.
4. Obtain package-specific fields/countries and incorporation-jurisdiction values using the documented [Get Fields](https://developer.trulioo.com/reference/get_v3-configuration-fields-packageid-countrycode) and [Country JOI](https://developer.trulioo.com/reference/get_v3-business-countryjoi-countrycode) APIs after actual access is approved. Do not infer US/CA/DE incorporation jurisdiction from an address or guess Germany's court/register format. Missing unsupported required fields remain blocked.
5. Obtain explicit [UBO Discovery](https://developer.trulioo.com/reference/ubo-discovery) country/package entitlement before adding any ownershipCountries entry. Start with ownership disabled:

```json
{
  "environment": "sandbox",
  "sandboxConfirmation": {
    "confirmedBy": "<ACTUAL_AUTHORISED_OPERATOR>",
    "confirmedAt": "<YYYY-MM-DD>"
  },
  "region": "eu",
  "clientIdFile": "/absolute/private/trulioo.client-id",
  "clientSecretFile": "/absolute/private/trulioo.client-secret",
  "packageId": "<ISSUED_PACKAGE_UUID>",
  "verificationType": "Demo",
  "countries": ["GB"],
  "tenants": ["<APPROVED_TEST_TENANT_ID>"],
  "approvedFictionalApplications": ["<APPROVED_APPLICATION_UUID>"],
  "policyApprovalReference": "<EXISTING_APPROVAL_REFERENCE>",
  "ownershipCountries": [],
  "fieldApprovals": []
}
```

Use the issued account region and approved country values. For an authorised US/CA/DE application, fieldApprovals must contain its UUID, current binding, country, exact provider-confirmed `jurisdiction`, supported `requiredFields`, and `evidenceReference`. Unsupported fields or stale bindings are not overridden.

```text
ONBOARDING_TRULIOO_CONFIG_FILE=/absolute/private/trulioo.config.json
```

## Veriff — controlled identity fallback

1. Obtain an authorised **sandbox/test integration** in the Veriff Customer Portal. Go to **Workspace → All Integrations → the integration → API Keys** and obtain its base URL, API key and shared secret. Store a new shared secret immediately because it is shown once. See [API keys](https://devdocs.veriff.com/apidocs) and [test integrations](https://devdocs.veriff.com/docs/how-to-create-an-integration).
2. Confirm the account's document/country coverage, approved capture origins, test-mode behaviour and DPA/residency/retention terms. The documented sandbox can require manually assigned decisions; these test communication handling, not genuine automated identity verification. **Do not manually mark a person approved to complete this application's workflow or describe that as identity proof.**
3. Configure the issued approved host and private files:

```json
{
  "environment": "sandbox",
  "testIntegrationConfirmation": {
    "confirmedBy": "<ACTUAL_AUTHORISED_OPERATOR>",
    "confirmedAt": "<YYYY-MM-DD>"
  },
  "apiHost": "api-saas.veriff.com",
  "hostedOrigins": ["<APPROVED_HTTPS_CAPTURE_ORIGIN>"],
  "apiKeyFile": "/absolute/private/veriff.api-key",
  "secretFile": "/absolute/private/veriff.shared-secret",
  "callbackUrl": "<ALREADY_APPROVED_HTTPS_CALLBACK_URL>",
  "countries": ["GB"],
  "tenants": ["<APPROVED_TEST_TENANT_ID>"],
  "approvedFictionalApplications": ["<APPROVED_APPLICATION_UUID>"],
  "policyApprovalReference": "<EXISTING_APPROVAL_REFERENCE>"
}
```

The callback placeholder is a blocker until a real permitted URL exists; do not invent one or expose a new endpoint. The code permits only its fixed provider hosts. Sumsub remains primary; Veriff cannot override a mismatch, rejection or sanctions decision.

```text
ONBOARDING_VERIFF_CONFIG_FILE=/absolute/private/veriff.config.json
```

## Cashfree Secure ID — India

1. Obtain a Cashfree merchant account and Secure ID/Verification Suite sandbox service access through the account team. See [Cashfree onboarding](https://www.cashfree.com/kyc-studio/) and the [official verification SDK](https://github.com/cashfree/cashfree-verification-sdk-nodejs).
2. Generate the **Verification Suite/Secure ID** sandbox client ID and secret in the merchant dashboard. Payment Gateway keys are a separate product and must not be substituted; see the [official product-key distinction](https://github.com/cashfree/agent-tools-js/blob/main/src/openai/README.md). Confirm the correct API version, service entitlements, trusted egress IP allowlist, approved test identifiers and limits with Cashfree.
3. The existing adapter uses `https://sandbox.cashfree.com/verification` and sends `x-client-id`, `x-client-secret`, `x-api-version`. Begin with only actually entitled services:

```json
{
  "environment": "sandbox",
  "clientIdFile": "/absolute/private/cashfree.client-id",
  "clientSecretFile": "/absolute/private/cashfree.client-secret",
  "tenants": ["<APPROVED_TEST_TENANT_ID>"],
  "approvedFictionalApplications": ["<APPROVED_APPLICATION_UUID>"],
  "policyApprovalReference": "<EXISTING_APPROVAL_REFERENCE>",
  "checks": ["PAN", "GST", "BUSINESS", "BANK"],
  "apiVersion": "<ACCOUNT-CONFIRMED-YYYY-MM-DD>",
  "ipAllowlistConfirmed": {
    "confirmedBy": "<ACTUAL_AUTHORISED_OPERATOR>",
    "confirmedAt": "<YYYY-MM-DD>"
  }
}
```

IDENTITY additionally requires an entitled DigiLocker configuration with `redirectUrl`, approved `hostedOrigins`, `purpose` and `userFlow` (`signin` or `signup`). Leave it off until these exist. The existing webhook verifier uses the Secure ID contract; do not reuse a PG webhook configuration or make up a secret. India sanctions, address/document coverage and independent review remain mandatory.

```text
ONBOARDING_CASHFREE_CONFIG_FILE=/absolute/private/cashfree.config.json
```

## Next genuine sandbox test: required evidence

Only after configuration approval, authorised file setup and any separately approved code correction:

1. Restart only the local backend with the authorised private config paths. Check availability and the allowed tenant/application/country before any outbound request. Never use a production account or disable sandbox/region guards.
2. Use the actual browser to reach an eligible submitted fictional application through normal controls. If a country is draft-only or evidence/security is incomplete, stop; do not mutate state to force a request.
3. For each entitled API, retain a redacted field-level request/response record, provider transaction reference, sandbox/account mode evidence and timestamps. Do not retain raw credentials, identity payloads, document images or auth headers in the report.
4. Test correct, missing and one-character-mismatched required identifiers, inactive registries, ownership completeness/percentages, bank holder mismatch, transport timeouts and auth refusal. An unexplained required-character mismatch must never pass or trigger decision-shopping fallback.
5. Exercise signed webhook delivery only to an already approved endpoint. Check signature, exact raw-body handling, binding, replay, duplicate and stale events, non-sandbox circuit breaker and authenticated read-back. Where unavailable, mark external delivery BLOCKED; offline HMAC/replay tests are not provider deliveries.
6. Complete two distinct authorised reviewer actions only after genuine required evidence exists. Keep live payment eligibility false. Vendor demo/manual results and contract doubles never establish real-world verification accuracy or an achieved 80–90% success rate.
