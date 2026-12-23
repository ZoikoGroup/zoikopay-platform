# Cashfree Secure ID — India Sandbox Setup & Verification Plan

> **Scope & Guardrails:** India (`IN`) merchants only (`D2` / `D6`). Live payments (`liveEnabled: false`), production verification (`ONBOARDING_LIVE_VERIFICATION_AUTHORIZED=false`), two-reviewer approval, and Aadhaar last-4 masking controls remain strictly enforced. Do **not** reuse Cashfree Payment Gateway keys.

---

## 1. Local Infrastructure Availability Check
- **Persistent Sandbox PostgreSQL:** Not yet configured in `backend/.env` (`ONBOARDING_DATABASE_URL` and `ONBOARDING_DATA_KEY_FILE` are unset). Only local dev Postgres (`backend/.data/onboarding-local/`) exists for non-provider local testing.
- **Public HTTPS Webhook URL:** Not yet available locally (`cloudflared`, `ngrok`, `tailscale`, and `caddy` are not installed; `CONSOLE_PUBLIC_ORIGIN` is `http://localhost:5173`). You need an HTTPS reverse proxy/tunnel exposing `POST /api/webhooks/kyc/cashfree` with unmodified raw JSON body and headers.

---

## 2. Creating Your Cashfree Secure ID Sandbox Account & Credentials
1. Sign in or register at the **Cashfree Merchant Dashboard** (`https://merchant.cashfree.com`), switch to **Test / Sandbox** mode, and request activation of **Secure ID (Verification Suite)** — *not* Payment Gateway alone.
2. Navigate to **Verification Suite (Secure ID) -> Developers -> API Keys** (Sandbox environment) and generate:
   - **Sandbox Client ID** (`x-client-id`)
   - **Sandbox Client Secret** (`x-client-secret` — also used as the Secure ID webhook HMAC secret)
3. Record the **API Version** (`YYYY-MM-DD`, e.g., the version published in your Verification Suite Sandbox API keys panel).
4. In **Developers -> IP Whitelisting (Sandbox)**, add the static outbound public IP address of the machine/container calling `https://sandbox.cashfree.com/verification`.

---

## 3. Enabling Required Verification Products in Cashfree Sandbox
Enable and verify sandbox entitlements for:
1. **PAN Verification** (`POST /pan` — synchronous): Used for Indian business PAN and representative/owner personal PAN (`mapPan`). Requires exact `pan` and `registered_name` match.
2. **GSTIN Verification** (`POST /gstin` — synchronous): Used when `gstApplies = true` (`mapGst`). Requires `gst_in_status === "Active"`, exact `GSTIN`, and exact `legal_name_of_business`.
3. **CIN Verification** (`POST /cin` — synchronous): Used **only** for `entity === "COMPANY"` with valid 21-character CIN (`mapCin`). Requires `cin_status === "ACTIVE"` and exact `company_name`. *(LLPIN, Partnership, Sole Proprietor, and Trust remain reviewer-only per B5.)*
4. **Bank Account Verification** (`POST /bank-account/sync` + async/RPD webhooks): Validates `account_status === "VALID"`, `account_status_code === "ACCOUNT_IS_VALID"`, and exact `name_at_bank` (`mapBank`).
5. **DigiLocker (Aadhaar — Conditional)** (`POST /digilocker`, `GET /digilocker`, `GET /digilocker/document/AADHAAR` + async webhooks): Enable **only** if Aadhaar DigiLocker is entitled on your Cashfree account. Add `"IDENTITY"` to `checks` and supply `digilocker` settings:
   - `redirectUrl`: exact HTTPS return URL on your console origin
   - `hostedOrigins`: Cashfree DigiLocker consent origins (`["https://sandbox.cashfree.com"]` or vendor-confirmed subdomain)
   - `purpose`: `^[A-Za-z0-9 _]{1,50}$` (e.g., `"Merchant identity verification"`)
   - `userFlow`: `"signin"` or `"signup"`
   - Full 12-digit unmasked Aadhaar responses are automatically refused (`provider_returned_unmasked_aadhaar_refused`).

---

## 4. Preparing Private Sandbox Files & Environment Variables (Outside Git)
Do **not** commit secrets or configs containing real IDs into Git. Run on the sandbox host:

```bash
# 1. Create private directory & 32-byte encryption key
sudo mkdir -p /etc/zoikopay/sandbox
sudo chmod 700 /etc/zoikopay/sandbox
openssl rand -hex 32 > /etc/zoikopay/sandbox/onboarding-data.key
chmod 600 /etc/zoikopay/sandbox/onboarding-data.key

# 2. Save Cashfree Secure ID sandbox credentials (single line, no trailing newline issues)
printf '%s' '<YOUR_CASHFREE_SECUREID_SANDBOX_CLIENT_ID>' > /etc/zoikopay/sandbox/cashfree.client-id
printf '%s' '<YOUR_CASHFREE_SECUREID_SANDBOX_CLIENT_SECRET>' > /etc/zoikopay/sandbox/cashfree.client-secret
chmod 600 /etc/zoikopay/sandbox/cashfree.client-id /etc/zoikopay/sandbox/cashfree.client-secret

# 3. Copy docs/runbooks/cashfree-sandbox.config.example.json -> /etc/zoikopay/sandbox/cashfree-sandbox.config.json
# Fill tenants, approvedFictionalApplications, policyApprovalReference, apiVersion, and ipAllowlistConfirmed.
chmod 600 /etc/zoikopay/sandbox/cashfree-sandbox.config.json
```

Templates created locally:
- Env template: `backend/.env.cashfree.sandbox.example`
- Config template: `docs/runbooks/cashfree-sandbox.config.example.json`

---

## 5. Manual Cashfree Dashboard Checklist
Complete these manually in the Cashfree Sandbox Dashboard before enabling:
1. Activate **Verification Suite / Secure ID** sandbox products (`PAN`, `GSTIN`, `CIN`, `Bank Account Verification`, and optionally `DigiLocker Aadhaar`).
2. Confirm the `x-api-version` date supported by your Secure ID sandbox account.
3. Generate and store **Secure ID Client ID** and **Client Secret** (not Payment Gateway keys).
4. Add your server egress public IP to **Cashfree Secure ID Sandbox IP Allowlist**.
5. Obtain vendor-documented **Cashfree sandbox test data** (test PANs, GSTINs, CINs, bank accounts/IFSCs, and sandbox DigiLocker flow behaviour).
6. In **Verification Suite -> Webhooks (Sandbox)**:
   - Set URL: `https://<your-sandbox-domain>/api/webhooks/kyc/cashfree`
   - Subscribe to: `DIGILOCKER_VERIFICATION_SUCCESS`, `DIGILOCKER_VERIFICATION_LINK_EXPIRED`, `DIGILOCKER_VERIFICATION_CONSENT_DENIED`, `DIGILOCKER_VERIFICATION_CONSENT_EXPIRED`, `DIGILOCKER_VERIFICATION_FAILURE`, `BANK_ACCOUNT_VERIFICATION_SUCCESS`, `BANK_ACCOUNT_VERIFICATION_PENDING`, `BANK_ACCOUNT_VERIFICATION_REJECTED`, `BANK_ACCOUNT_VERIFICATION_FAILED`, `RPD_BANK_ACCOUNT_VERIFICATION_SUCCESS`, `RPD_BANK_ACCOUNT_VERIFICATION_EXPIRED`, `RPD_BANK_ACCOUNT_VERIFICATION_FAILURE`.
   - Ensure webhook signature version uses `x-webhook-signature` (`Base64(HMAC-SHA256(x-webhook-timestamp + rawBody, clientSecret))`).

---

## 6. Genuine Cashfree Sandbox End-to-End Test Plan (Post-Approval)
Run only with fictional test merchant applications explicitly listed in `tenants` and `approvedFictionalApplications`:
1. **Sync PAN / GSTIN / CIN / Bank Success (`IN` Company):**
   - Submit an eligible fictional Indian `COMPANY` application via browser UI with exact Cashfree sandbox test values -> confirm sync API calls (`POST /pan`, `/gstin`, `/cin`, `/bank-account/sync`) succeed, checks become `PASSED`, and `verification_attempts` + `audit` record sanitized field matches.
2. **Single-Character Mismatch Rejection:**
   - Submit a 1-character altered legal name or PAN/GSTIN/CIN/account number -> confirm strict matcher marks check `FAILED` (`*_mismatch`), `Verified` is never displayed, and `recommendation` is cleared.
3. **DigiLocker Aadhaar Consent Flow (if enabled):**
   - Initiate DigiLocker hosted consent -> complete sandbox DigiLocker flow -> receive signed `DIGILOCKER_VERIFICATION_SUCCESS` on `POST /api/webhooks/kyc/cashfree` (`202 Accepted`) -> verify `GET /digilocker` & `GET /digilocker/document/AADHAAR` store only masked last-4 match and **no** photo/XML/full Aadhaar number.
   - Test `DIGILOCKER_VERIFICATION_CONSENT_DENIED`, `DIGILOCKER_VERIFICATION_LINK_EXPIRED`, and `DIGILOCKER_VERIFICATION_FAILURE` -> confirm `IDENTITY` check transitions to `FAILED`.
4. **Bank Webhook Rejected / Pending / Duplicate / Replay:**
   - Trigger/deliver signed `BANK_ACCOUNT_VERIFICATION_PENDING` -> dashboard `Verification pending`.
   - Trigger signed `BANK_ACCOUNT_VERIFICATION_REJECTED` -> check `FAILED`, dashboard `Failed`.
   - Redeliver identical webhook -> verify `duplicate: true` (`IGNORED_DUPLICATE`) and no duplicate check updates.
   - Inspect via reviewer `GET /api/v1/onboarding/webhooks/events?tenant=...` and metrics.
5. **Two-Reviewer & Payment Isolation Check:**
   - Confirm single-reviewer `approve` returns `409`; complete `recommend` (Reviewer A) + `approve` (Reviewer B); confirm `paymentEligibility.liveEnabled` stays `false`.
