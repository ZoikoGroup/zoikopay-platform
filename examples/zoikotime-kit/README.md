# ZoikoTime TEST billing kit

A TEST-only reference integration showing how a Zoiko platform that sells subscriptions (ZoikoTime) bills its
customers through Zoiko Pay. The ZoikoTime product code is not in this repository; this kit stands in for its
billing side only.

The split follows spec 02-08 (the selling platform keeps its sales invoice) and OPEN_QUESTIONS Q44.

| Concern | Owner |
|---|---|
| Accounts and email OTP, organization and workspace, 14-day trial | ZoikoTime (this kit) |
| Plans, worker pricing, promotion codes | ZoikoTime (this kit) |
| Tax, FX, invoices | ZoikoTime (this kit) |
| Renewal schedule, plan changes and proration, failed-payment recovery, cancellation | ZoikoTime (this kit) |
| Receipts and payment history, entitlement / dashboard access | ZoikoTime (this kit) |
| Hosted checkout, card vault, buyer's recurring authorization (mandate) | Zoiko Pay |
| Merchant-initiated renewal charges, refunds, signed webhooks | Zoiko Pay |

No dependencies: Node 24+ runs the TypeScript directly. Synthetic data only. Everything is TEST:

- the kit refuses non-`sk_test_` keys and any webhook or response that is not `livemode: false`;
- payment outcomes come from the Zoiko Pay sandbox and are labelled simulated;
- OTP codes go to a TEST outbox (`GET /api/test/outbox`) instead of a mailbox;
- receipts say "SANDBOX — simulated payment, no money moved" and show only the masked card (`card ••••4444`).

State is stored in SQLite (Node's built-in `node:sqlite`), write-through after every change. The server uses
`data/kit.sqlite` (git-ignored) unless `KIT_DB_PATH` is set; `KIT_DB_PATH=:memory:` keeps nothing. Stored: accounts
(OTP hash only, never the code), session token hashes, organizations, workspaces, subscriptions, invoices,
receipts, processed webhook event IDs, promo redemptions, the TEST clock offset and the TEST outbox.

## Run

```sh
npm test                 # unit tests (node:test)
npm run e2e              # browser journey: isolated BFF (4300) + hosted checkout (5181) + kit (4500), Chrome
```

`npm run e2e` never touches the running console, its database or Keycloak. It starts the in-memory
`backend/scripts/checkout-e2e-server.mts` with `E2E_KIT_WEBHOOK_URL` and `E2E_KIT_ORIGIN`.

Against a running console sandbox merchant, set:

- `ZOIKOPAY_BASE_URL`, `ZOIKOPAY_SECRET_KEY` (an `sk_test_` key) and `ZOIKOPAY_WEBHOOK_SECRET`;
- `KIT_PORT` and `KIT_PUBLIC_ORIGIN`;
- optionally `KIT_DB_PATH` and `KIT_CAP_HEADROOM_BPS` (default 0, see below).

The merchant's allowed return URLs must include `<origin>/billing/return` and `<origin>/billing/cancel`. Its
webhook endpoint `<origin>/webhooks/zoikopay` must subscribe to:

- `payment.*`
- `checkout.session.completed`
- `checkout.session.expired`
- `mandate.created`
- `mandate.revoked`

## Order totals

All amounts are integer minor units. Steps, in order:

1. **Subtotal.** USD price-book subtotal = unit price × workers.
   - Monthly is $8.00 per worker per month.
   - Annual is $76.80 per worker per year, which is $96.00 less 20%.
2. **Discount, in USD.**
   - A percent promo is rounded half-up.
   - A fixed promo is capped at the subtotal.
   - A `once` promo is not applied to renewals.
3. **Conversion.** The subtotal and the net are each converted once, half-up, at the TEST fixture rate. The
   discount shown is the converted subtotal minus the converted net, so the lines always add up.
4. **Tax.** Tax = the converted net × the country rate, half-up.
   - The rates are TEST fixtures.
   - The US and unlisted countries are flagged "not determined" rather than silently 0% final.
5. **Total.** Total = net + tax. It is sent to Zoiko Pay as `amountMinor` (the net) plus `taxMinor`.

The summary is computed from the current form values on every change, and older responses are discarded.
This fixes the stale-summary defect seen in the reference screenshots, where Monthly showed the annual price.

## API

| Route | Purpose |
|---|---|
| `POST /api/register`, `/api/otp/verify`, `/api/otp/resend` | Account and email OTP |
| `POST /api/organizations` | Organization, workspace, 14-day trial |
| `POST /api/quote` | Order summary for a selection |
| `POST /api/subscriptions/checkout` | First invoice in hosted checkout with recurring authorization |
| `POST /api/subscriptions/change/preview` | Price a plan or worker change (no side effects) |
| `POST /api/subscriptions/change` `{plan, workers}` | Apply it: upgrade now (prorated), downgrade at period end |
| `POST /api/subscriptions/recover` | Pay an overdue renewal in hosted checkout with a new card and authorization |
| `POST /api/subscriptions/cancel` | Cancel at period end; revokes the Zoiko Pay mandate |
| `POST /api/invoices/:id/refund` `{amountMinor}` | Full or partial refund |
| `GET /api/receipts/:id` (`?format=json`) | Printable receipt (payment or refund) |
| `GET /api/dashboard` | Entitlement, subscription, invoices, payment history |
| `POST /webhooks/zoikopay` | Signed Zoiko Pay webhooks |
| `/api/test/*` | TEST controls: outbox, clock, renewals (with sandbox scenario), reconcile, events |

## Recurring authorization cap

The buyer's authorization (Zoiko Pay mandate) states a per-charge maximum. By default the kit asks for exactly
the regular renewal total (a first-invoice-only promo is not renewed): 0% headroom. Renewals at that price are
charged without the buyer present; any higher charge (an upgrade, more workers) needs a new hosted checkout where
the buyer explicitly authorizes the new amount, and the previous authorization is then revoked.

The policy is configurable with `KIT_CAP_HEADROOM_BPS` (integer basis points, 0 to 10000; anything else stops the
server from starting). With headroom, the cap is the renewal total plus that percentage, half-up, and it is stated
in the consent text the buyer accepts. A yearly authorization is never used for monthly charges.

## Plan changes and proration

Let `S`/`E` be the current period start and end, `t` now, `remaining = E - t` and `period = E - S`, both in whole
seconds. Let `currentNet` be the full-period net price of the current plan, and `newNet` the full-period net
price of the new plan (forever promos only, and only if valid for that plan). All rounding is half-up on integers.

- **Upgrade, same interval (more workers):**
  - `credit = currentNet × remaining / period`
  - `newCharge = newNet × remaining / period`
  - `net = newCharge − credit`
  - The period is unchanged and seats change immediately.
- **Upgrade, monthly → annual:**
  - `credit = currentNet × remaining / period`
  - `newCharge = newNet` (a full year)
  - `net = newCharge − credit`
  - A new annual period starts now.
- **Tax and total:** `tax = net × rate`, and `total = net + tax`.
- **Credit:** if `net ≤ 0`, the change applies now with no payment, and `−net` is kept as a credit. That credit
  reduces the next renewal's net before tax.
- **How the charge is collected:**
  - Within the cap (the new renewal total and the prorated total are both ≤ cap, same interval): charged now
    through the mandate. The order ID is the proration invoice; the Idempotency-Key is `zt-<invoice>-<n>`.
  - Otherwise: hosted checkout for the prorated total. It requests a new authorization capped for the new plan.
    Once paid, the new mandate replaces the old one, which is revoked.
- **Downgrades** (fewer workers, or annual → monthly): scheduled for the period end, with no refund. Choosing the
  current plan again removes the scheduled change.
  - Annual → monthly needs a new monthly authorization. That renewal is marked `requires_action`, and the buyer
    uses "Update payment method".

Example (unit-tested): 4 → 5 workers, monthly, GBP, 21 of 31 days left.
- Credit: 2528 × 21/31 = 1713
- New charge: 3160 × 21/31 = 2141
- Net: 428
- VAT: 86
- Total: £5.14

## Failed-payment recovery

- A declined renewal is retried up to 3 times through the mandate. Meanwhile the subscription is `past_due` and
  access stops.
- "Update payment method" opens hosted checkout for the overdue invoice, with the same order ID and a new
  authorization. On payment the invoice is paid, the subscription is active again, and the new mandate replaces
  and revokes the old one.

## Idempotency and duplicates

**Checkout**
- One open initial invoice per workspace.
- A repeat or double submit reuses the open Zoiko Pay session.
- The session Idempotency-Key is `zt-<invoice>-<attempt>`.

**Webhooks**
- The signature is verified (`ZoikoPay-Signature`, 300-second tolerance).
- Event IDs are de-duplicated.
- The payment is read back from Zoiko Pay, and the invoice is paid only if the order, amount and currency match.
- `POST /api/test/reconcile` recovers missed webhooks.

**Renewals**
- There is one renewal invoice per subscription period, with a deterministic ID.
- Each charge uses Idempotency-Key `zt-<invoice>-<n>`, with at most 3 attempts.
- Zoiko Pay also refuses a second charge for an order that has already been paid.

**Refunds**
- Refunds are capped locally and by Zoiko Pay.
- There is a per-invoice lock and a keyed request.

## Not implemented (TEST reference only)

- Real email delivery, and rate limiting across instances. The SQLite store is single-process: locks are in
  memory, so run one kit process per database file.
- Mid-period downgrades with refunds, and a separate dunning schedule: retries run when the renewal job runs.
- A real tax engine (US sales tax, reverse charge, VAT ID validation), a live FX source, dunning emails and
  pre-renewal notices.
- The ZoikoTime workforce product screens: the kit only gates access to a placeholder.
