# KYC / KYB Provider Webhook Setup & Operations Guide

> **Scope & Status Note:** This guide documents the sandbox and production configuration model for **Sumsub**, **Trulioo Normalized API v3**, and **Cashfree Secure ID** webhooks on Zoiko Pay. No external provider sandbox credentials or live connections exist in this repository; external live connections remain **BLOCKED** until authorised sandbox/production accounts, secrets, and compliance approvals are provisioned.

---

## 1. Where to Create Each Provider Account

| Provider | Role in Zoiko Pay | Portal / Onboarding Surface | Product / API Scope |
|---|---|---|---|
| **Sumsub** | Primary KYC identity outside India; backup KYB outside India | Sumsub Cockpit (`https://cockpit.sumsub.com`) | WebSDK / Applicant API + Sandbox Webhook integration |
| **Trulioo** | Primary KYB & UBO verification outside India | Trulioo Customer Portal / Developer Portal | **Normalized API v3** (`api.globaldatacompany.com` / sandbox v3) Business Verify + UBO Discovery |
| **Cashfree Secure ID** | Sole provider for India (`IN`) identity, PAN, GSTIN, CIN, bank | Cashfree Merchant Dashboard -> **Secure ID / Verification Suite** | **Verification APIs (`sandbox.cashfree.com/verification`)**, NOT Cashfree Payment Gateway |

---

## 2. Required Sandbox Credentials & File Security

Secrets must never be committed to Git, baked into container images, or hardcoded in source files.

- Store secrets in `chmod 0600` service-owned files outside the repository (or secret mounts in deployment), referenced by path:
  - `ONBOARDING_WEBHOOK_ENV=sandbox`
  - `ONBOARDING_LIVE_VERIFICATION_AUTHORIZED=false`
  - `ONBOARDING_SUMSUB_CONFIG_FILE` / `ONBOARDING_SUMSUB_WEBHOOK_SECRET_FILE`
  - `ONBOARDING_TRULIOO_CONFIG_FILE` / `ONBOARDING_TRULIOO_WEBHOOK_SECRET_FILE`
  - `ONBOARDING_CASHFREE_CONFIG_FILE` / `ONBOARDING_CASHFREE_WEBHOOK_SECRET_FILE`
- Production paths (`ONBOARDING_*_PROD_WEBHOOK_SECRET_FILE`) are **fail-closed (`BLOCKED`)** unless `NODE_ENV=production` / `ONBOARDING_WEBHOOK_ENV=production`, `ONBOARDING_LIVE_VERIFICATION_AUTHORIZED=true`, and private `0600` files exist.
- **Cashfree separation:** Do **not** reuse Cashfree Payment Gateway (`PG`) keys or webhook secrets for Cashfree Secure ID.

Required credentials per provider:
- **Sumsub Sandbox:** App Token (`sbx:...`), App Secret, and Webhook Secret Key (separate from API secret).
- **Trulioo Sandbox:** Normalized API v3 OAuth Client ID + Client Secret (`scope=napi.api`), Package ID, `VerificationType=Demo`, and Webhook HMAC Secret.
- **Cashfree Secure ID Sandbox:** Secure ID Client ID + Client Secret (used both for API headers and Secure ID webhook signature calculation), plus approved IP allowlisting and DigiLocker redirect origins.

---

## 3. Webhook URL Configuration

All incoming webhooks preserve exact raw request bytes (`express.raw`) before JSON parsing or browser origin middleware:

| Provider | Backend Endpoint | Method |
|---|---|---|
| **Sumsub** | `/api/webhooks/kyc/sumsub` | `POST` |
| **Trulioo** | `/api/webhooks/kyc/trulioo` (also passed per request via `CallBackUrl` if `ONBOARDING_TRULIOO_CALLBACK_URL` is set) | `POST` |
| **Cashfree Secure ID** | `/api/webhooks/kyc/cashfree` | `POST` |

Use HTTPS URLs backed by a reverse proxy that forwards the exact unmodified request body and provider signature headers.

---

## 4. Configuring the Signing Secret & Headers

| Provider | Headers Verified | Signature Algorithm | Replay / Mode Guard |
|---|---|---|---|
| **Sumsub** | `x-payload-digest`, `x-payload-digest-alg` | Hex `HMAC-SHA256` or `HMAC-SHA512` of raw JSON body | `createdAt` / `createdAtMs` within `[-24h, +5m]`; `sandboxMode === true` required (otherwise circuit breaker disables adapter with `403`) |
| **Trulioo** | `x-trulioo-signature`, optional `x-trulioo-timestamp` | Hex `HMAC-SHA256` of raw JSON body | Timestamp within window; `VerificationType === "Demo"` required in sandbox (Live mode trips circuit breaker with `403`) |
| **Cashfree Secure ID** | `x-webhook-signature`, `x-webhook-timestamp` | Base64 `HMAC-SHA256(timestamp + rawBody, secret)` | Timestamp within `±5m` of server clock |

---

## 5. Subscribed Events & Sync vs Async Behaviour

### Sumsub
Subscribe to:
- `applicantCreated`
- `applicantPending`
- `applicantReviewed`
- `applicantOnHold`
- `applicantActionPending`
- `applicantActionReviewed`
- `applicantActionOnHold`
- `applicantPersonalInfoChanged`
- `applicantDeleted`
- `applicantReset`
- `applicantWorkflowCompleted`
- `applicantLevelChanged`

> Even when `reviewAnswer === "GREEN"`, Zoiko Pay performs an authoritative Sumsub API status/info check and character-by-character matching before marking the check `VERIFIED`. No webhook auto-activates a merchant account.

### Trulioo (Normalized API v3)
- Trulioo Business Verify callbacks arrive at `CallBackUrl` (`POST /api/webhooks/kyc/trulioo`) when asynchronous registry checks complete or fail.
- Always reconcile via `GET /v3/verifications/transactionrecord/{TransactionRecordID}` (`TruliooAdapter.inquire`) and run exact `BusinessName`, `BusinessRegistrationNumber`, `BusinessStatus === "active"`, and UBO discovery checks.

### Cashfree Secure ID
- **Synchronous checks:** PAN (`/pan`), GSTIN (`/gstin`), CIN (`/cin`), and sync Bank Account (`/bank-account/sync`) results are processed directly through `CashfreeAdapter.verify()`.
- **Asynchronous webhooks (`POST /api/webhooks/kyc/cashfree`):** Subscribe only to Secure ID events:
  - `DIGILOCKER_VERIFICATION_SUCCESS`, `DIGILOCKER_VERIFICATION_EXPIRED`, `DIGILOCKER_VERIFICATION_DENIED`, `DIGILOCKER_VERIFICATION_FAILED`
  - `BANK_ACCOUNT_VERIFICATION_SUCCESS`, `BANK_ACCOUNT_VERIFICATION_FAILED`, `BANK_ACCOUNT_VERIFICATION_PENDING`
  - `RPD_BANK_ACCOUNT_VERIFICATION_SUCCESS`, `RPD_BANK_ACCOUNT_VERIFICATION_FAILED`
  - `PAN_VERIFICATION_SUCCESS`, `PAN_VERIFICATION_FAILED`, `GSTIN_VERIFICATION_SUCCESS`, `GSTIN_VERIFICATION_FAILED`, `CIN_VERIFICATION_SUCCESS`, `CIN_VERIFICATION_FAILED`
- Aadhaar rule: full 12-digit unmasked Aadhaar values from providers are refused (`provider_returned_unmasked_aadhaar_refused`), never logged or stored. Payment gateway webhook event names are rejected (`400`).

---

## 6. Testing Webhook Delivery

1. **Automated Synthetic Verification Suite (Local, Zero External Calls):**
   - Run `npm test --prefix backend` (includes `verificationWebhooks.test.ts`).
   - Verifies valid HMACs, tampered/missing signatures (`401`), malformed JSON (`400`), unknown merchant/transaction (`404`), deduplication (`202` `IGNORED_DUPLICATE`), out-of-order `STALE` rejection, single-character mismatches (`Failed`), post-approval adverse regression (`APPROVED -> SUSPENDED` / `INFORMATION_REQUIRED`), dead-letter handling, and authorized reviewer replay (`200` / `403` for non-reviewers).
2. **Provider Sandbox Portal Delivery (Once Credentials Are Provisioned):**
   - Trigger test webhook events from the Sumsub Cockpit / Trulioo sandbox / Cashfree Secure ID test console against your tunnelled HTTPS URL.
   - Confirm HTTP `202 Accepted` JSON response `{ accepted: true, eventId, provider, status: "RECEIVED" }`.

---

## 7. Inspecting Verification Results

Compliance reviewers (authenticated with `area.merchants` reviewer privileges) can inspect webhook events and health metrics via:
- `GET /api/v1/onboarding/webhooks/events?tenant=<tenantId>` — sanitized event log (no secrets, raw payloads, or Aadhaar numbers).
- `GET /api/v1/onboarding/webhooks/metrics?tenant=<tenantId>` — counts for `received`, `processed`, `duplicates`, `stale`, `failedRetryable`, `deadLetter`, `signatureFailures`, `providerOutageAlerts`.
- `POST /api/v1/onboarding/webhooks/events/:id/replay?tenant=<tenantId>` (with `Idempotency-Key` header) — authorized replay of verified failed/dead-letter/stale events.
- **Merchant Dashboard:** Displays `Not started`, `Verification pending`, `Verified`, `Failed`, `Resubmission required`, `Additional review required`, or `Provider unavailable`, alongside provider name and latest update timestamp, strictly separate from merchant approval & payments.

---

## 8. Troubleshooting Failures

| Symptom / Status | Likely Cause | Resolution |
|---|---|---|
| `401 Unauthorized` on webhook POST | Wrong secret, stale `x-webhook-timestamp`, or body re-serialized by proxy before signature check | Ensure reverse proxy preserves exact bytes; check clock skew (NTP within `±5m`); confirm Sandbox secret vs Prod secret. |
| `403 Forbidden` & `PROVIDER_UNAVAILABLE` | Signed event had `sandboxMode: false` (Sumsub) or `VerificationType !== "Demo"` (Trulioo) | Circuit breaker tripped intentionally. Rotate compromised credentials, verify sandbox-only token configuration, and complete compliance review before re-enabling. |
| `400 Bad Request` (`VALIDATION_FAILED`) | Malformed JSON, unsupported event type, or Cashfree Payment Gateway event sent to KYC endpoint | Subscribe only to documented KYC/KYB/Secure ID event types. |
| `404 Not Found` | `applicantId` / `TransactionRecordID` / `verification_id` unknown or mismatched merchant/country | Confirm merchant verification session/check was initiated in the same tenant & binding first. |
| `processingStatus: STALE` | Event timestamp older than an already-processed update or belongs to prior application binding | Safe no-op; verify latest check status on application. |
| `FAILED_RETRYABLE` / `DEAD_LETTER` | Provider status inquiry API timed out (`5xx`/`429`/network outage) | Exponential backoff retries automatically up to 5 attempts. Once provider recovers, use `reconcileMissed` or authorized reviewer `POST /api/v1/onboarding/webhooks/events/:id/replay`. |
