# Zoiko Pay — Reusable Sandbox Payment Integration Guide

**Environment:** `SANDBOX ONLY` (`liveEnabled = false`, `paymentsEnabled = false`)  
**Scope:** Connect any **external website** (HTML/JS, React/Next.js, Node/Python/Go backend), **mobile app** (iOS, Android, React Native, Flutter), or **SaaS platform** (multi-tenant checkout & recurring billing) to Zoiko Pay.

---

## 1. End-to-End Architecture & Security Model

```text
Client App (Website / Mobile / SaaS UI)
   │ 1. POST /your-backend/checkout (never holds sk_test_…)
   ▼
Merchant / SaaS Backend
   │ 2. POST /api/v1/checkout/sessions (Authorization: Bearer sk_test_… + Idempotency-Key)
   ▼
Zoiko Pay Hosted Checkout (/pay/cs_sbx_…)
   ├─▶ Simulated Processor (MOCK_CARD | MOCK_UPI | MOCK_NETBANKING | MOCK_WALLET | MOCK_SUBSCRIPTION)
   ├─▶ Signed Webhook POST (ZoikoPay-Signature: t=…,v1=…, ZoikoPay-Event-Id) ─▶ Merchant Backend
   └─▶ Safe Return Redirect (?session_id=…&order_ref=…&status=…)
            │
            ▼
Merchant / SaaS Backend confirms via GET /api/v1/checkout/sessions/:id
```

**Mandatory Safeguards:**
- **Never expose `sk_test_...` in browser, mobile app binaries, or client code.** Only your backend calls `/api/v1/checkout/*`.
- **Never collect real card numbers or CVVs in sandbox.** Use simulated sandbox methods only.
- **Never mark an order `PAID` solely from redirect query parameters.** Fulfill orders only after verifying signed webhooks (`ZoikoPay-Signature`) or querying `GET /api/v1/checkout/sessions/:id` from your backend.
- **Open-redirect & price tampering defense:** `successUrl`, `cancelUrl`, and `pendingUrl` must belong to your dashboard-registered `allowedDomains` and `allowedReturnUrls`; amount and tax (`amountMinor`, `taxMinor`, `currency`) are locked server-side when the session is created.

---

## 2. Dashboard Onboarding & Credential Setup (Local Sandbox)

1. Open `http://localhost:5173/integrations` and sign in via Keycloak (e.g. local sandbox `merchant.owner`).
2. Confirm the banner reads **`SANDBOX ACTIVE · liveEnabled=false`**.
3. Under **Registered Domains & Allowed Return URLs**, save your app domains (e.g. `localhost, 127.0.0.1` or `checkout.yourapp.test`) and exact return URLs (`https://...` or `http://localhost:...` in local sandbox).
4. Under **Merchant Webhooks & Secret Rotation**, add your HTTPS (or sandbox `http://localhost` / `http://127.0.0.1`) webhook receiver URL and copy the one-time `whsec_sbx_...` signing secret.
5. Under **API Keys (Sandbox & Live)**, click **Create sandbox key** and store the one-time `sk_test_...` secret key securely on your backend. Live credentials (`INACTIVE_UNAPPROVED`) remain locked until KYC/KYB compliance and acquiring authorization are approved.

---

## 3. Integrating External Websites

### A. Backend: Create a Checkout Session (`POST /api/v1/checkout/sessions`)
```js
const response = await fetch('http://localhost:4000/api/v1/checkout/sessions', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${process.env.ZOIKOPAY_SANDBOX_SECRET}`, // sk_test_...
    'Idempotency-Key': `order_${order.id}_attempt_${attemptNumber}`,
  },
  body: JSON.stringify({
    orderId: order.id,
    amountMinor: 50000, // ₹500.00 in paise (minor units)
    taxMinor: 0,
    currency: 'INR',
    productDescription: 'Annual Pro Plan',
    customerReference: customer.id,
    customerEmail: customer.email,
    successUrl: 'http://localhost:5199/return',
    cancelUrl: 'http://localhost:5199/cancel',
    pendingUrl: 'http://localhost:5199/pending',
    expiresInSeconds: 1800,
  }),
});
const { data: session } = await response.json();
// Return session.checkoutUrl (e.g. http://localhost:5173/pay/cs_sbx_...) to the frontend
```

### B. Frontend HTML / JavaScript (`Pay with Zoiko Pay` Button SDK)
```html
<div id="zoiko-pay-container"></div>
<script src="/sdk/zoikopay-checkout.js"></script>
<script>
  ZoikoPayCheckout.mountButton('#zoiko-pay-container', {
    label: 'Pay with Zoiko Pay',
    createSession: function () {
      return fetch('/api/merchant/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId: 'ORD-1001' }) })
        .then(function (r) { if (!r.ok) throw new Error('Failed to start checkout'); return r.json(); });
    }
  });
</script>
```

### C. React / Next.js Button Component
```tsx
import { ZoikoPayButton } from '@zoikopay/sdk/ZoikoPayButton';

export function MerchantCheckoutButton({ orderId }: { orderId: string }) {
  return (
    <ZoikoPayButton
      label="Pay with Zoiko Pay"
      createSession={async () => {
        const res = await fetch('/api/merchant/checkout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderId }),
        });
        if (!res.ok) throw new Error('Could not create checkout session');
        return res.json();
      }}
    />
  );
}
```

### D. Authoritative Order Status Check on Return
When the buyer lands back on `/return?session_id=cs_sbx_...&order_ref=...&status=succeeded`, have your backend fetch `GET /api/v1/checkout/sessions/${sessionId}` with `Authorization: Bearer sk_test_...` and confirm `data.paymentStatus === 'PAID'` (or `PENDING`).

---

## 4. Integrating Mobile Applications (iOS / Android / React Native / Flutter)

Mobile apps must **never** bundle `sk_test_...` keys or embed raw WebViews for payment authentication if native custom tabs are available:
1. **Register return routes:** Add your backend HTTPS App Link / Universal Link landing URL (e.g. `https://api.yourapp.test/payments/return`) to `allowedDomains` and `allowedReturnUrls` in `/integrations`.
2. **Create session on your server:** Mobile app calls your authenticated API (`POST /mobile/v1/orders/:id/pay`). Your server creates the Zoiko Pay checkout session and returns `checkoutUrl`.
3. **Open secure system browser:** Launch `checkoutUrl` inside **Chrome Custom Tabs** (Android) or **`ASWebAuthenticationSession` / `SFSafariViewController`** (iOS).
4. **Handle redirect & verify:** The HTTPS return page deep-links back into your app (`yourapp://payment-result?order_ref=...`), and your app polls your own backend (`GET /mobile/v1/orders/:id`), which checks authoritative status via webhooks + `GET /api/v1/checkout/sessions/:id`.

---

## 5. Integrating SaaS Platforms & Multi-Tenant Billing

For SaaS platforms (e.g., workspace subscriptions, usage top-ups, marketplace payouts):
- **Idempotency per invoice/billing attempt:** Always send `Idempotency-Key` tied to `(tenantId, invoiceId, billingAttempt)` so network retries replay the same `cs_sbx_...` session rather than double-charging.
- **Mandates & Metadata:** Restrict `allowedPaymentMethods` (e.g. `['MOCK_SUBSCRIPTION', 'MOCK_CARD', 'MOCK_UPI']`) and attach structured SaaS identifiers in `metadata` (`{ workspaceId, planId, billingCycle }`).
- **Cryptographic Webhook Verification & Replay Guard:**
  - Read exact **raw request bytes** before JSON parsing.
  - Parse `ZoikoPay-Signature` header (`t=<unixSeconds>,v1=<hexSignature>`).
  - Reject timestamps older than 300 seconds.
  - Compute `HMAC_SHA256(whsec_sbx_..., "${t}.${rawBody}")` and compare using constant-time `timingSafeEqual`. Check against both current and previous secrets during the 24-hour rotation grace window.
  - Deduplicate `ZoikoPay-Event-Id` in your database/cache so webhook retries (`[0, 250ms, 1s, 3s]` exponential backoff) remain idempotent.

---

## 6. Supported Platforms & External Readiness Status

| Integration Target | Sandbox Status | Notes & External Dependencies |
| :--- | :--- | :--- |
| **Custom Websites (HTML/JS & React/Next.js)** | **Implemented & Tested (Local E2E)** | Uses `sdk/zoikopay-checkout.js`, `ZoikoPayButton.tsx`, and `/api/v1/checkout/*`. |
| **SaaS Platforms (Subscriptions & Webhooks)** | **Implemented & Tested (Local E2E)** | Idempotent sessions, metadata tracking, `MOCK_SUBSCRIPTION`, HMAC webhooks with secret rotation and retries. |
| **Mobile Applications (iOS / Android / RN)** | **Backend Contract Ready** | Uses backend session creation + Custom Tabs / `ASWebAuthenticationSession` + HTTPS Universal/App Link return. Native mobile wrapper packages not yet published. |
| **WooCommerce** | **Architectural Blueprint Only** | Maps to WC `process_payment()` + `ZoikoPay-Signature` webhook callback; WordPress PHP plugin zip is not packaged or published yet. |
| **Shopify** | **Blocked / Future** | Requires Shopify Payments Partner approval and Hosted Payment SDK onboarding. |
| **Live Production Payments** | **Disabled (`liveEnabled = false`)** | Blocked pending acquiring bank contracts, PCI DSS certification/vaulting, and compliance go-live sign-off. |
