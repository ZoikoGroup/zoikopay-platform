# Merchant webhooks (BC-09): plan

- Status: phase 1 approved (2026-12-19); decisions in [OPEN_QUESTIONS Q45](../OPEN_QUESTIONS.md#q45-decisions-2026-12-19-merchant-webhooks-bc-09)
- Owner: Integrations
- Specs: 04-07 (webhook delivery, signing and replay protection; controlling), 04-01 §10 (public webhook rules),
  04-06 §11.2 (public payloads are derived, never internal events), 02-09 (notifications), 02-07 (unknown outcomes),
  02-02 WEBHOOK.CONFIG.UPDATE, 04-10 §14 (webhook tester), 04-11 (`webhook_endpoint:manage`), 03-03 (placement)
- ADRs: 0002 (schema and role per module, PostgreSQL outbox), 0003 (the console holds no business data),
  0005 (IDs, RLS), 0006 (BC-09 owns merchant webhooks)

Stripe's webhook setup was used only as a check-list of what a good flow covers. Names, layout, steps and
wording are our own.

## 1. Today (console TEST sender)

| Step | What happens |
|---|---|
| Add endpoint | Developers → Webhooks (screen ZP-BRW-013): URL (`https://…` or `http://localhost`), description, one of three fixed event choices. A `whsec_` secret is shown once. |
| Storage | In memory in the screen store; secrets in plain text, also in the git-ignored `backend/.data/test-state.json`. |
| Sources | The console's own TEST fixtures (TEST API payments, disputes, checkout, "Send test event"), with Stripe event names. |
| Routing | Each event goes to the first matching endpoint only. |
| Sending | In-process timers; `ZoikoPay-Signature: t=…,v1=<hex HMAC of "t.body">`; 10 s timeout; no redirects; 4 attempts (now, +10 s, +1 min, +5 min); only with `WEBHOOK_DELIVERY=on`, never in production. |
| Results | Events screen (ZP-STR-032) entry SENDING → RETRYING → DELIVERED/FAILED; Resend sends the same event again. Roll stops the old secret at once. No edit, no delete. |
| Go | `internal/notify` was an empty skeleton. |

Gaps against 04-07: Stripe-style signature instead of `ZP-WH-HMAC-V1`; invented event names; URL syntax check
only (any `https://` passes, including `https://169.254.169.254` and hosts that resolve to private addresses); a
timeout counted as a failure; timers lost on restart; no delivery or attempt records; plain-text secrets; MOPS
may manage endpoints, 02-02 says MDEV.

The console sender is frozen: no new features. It is retired when the console moves to the Go API (phase 3).

## 2. Where it lives

Option (a), approved: BC-09 `notify` in Go (deployable D4, governance), schema `notify`, runtime role
`zp_governance`, PostgreSQL outbox and inbox. The console becomes a thin layer that calls the Go API with the
user's token and stores nothing.

Option (b), improving the console sender, was rejected: business data in the BFF (ADR 0003), no access to Go
events (04-06 §11.2), cannot serve `/v1/webhook_endpoints` (04-01), and the work would be thrown away.

Open: 03-03 permits D1→D2, D2↔D4, D2→D3 and D3→D4 only. The gateway (D1) reaching notify (D4) needs an ADR
(Q45 45.L2). No gateway routes or console screens are built until then.

## 3. Product design

### Screens (Integrations → Webhooks)

1. **Endpoints list:** host, description, status, number of events, last result and 24-hour success rate; a
   banner for a suspended endpoint.
2. **Add endpoint** (side panel, three steps):
   - *Where:* URL and description, with a live check in words: https, resolves to a public address, valid
     certificate.
   - *What:* searchable event catalogue grouped by object. Each event says what it means and what it does not
     mean. Events not available yet are greyed out with the reason. A sample payload shows alongside. Choosing
     a group picks today's events only; new event types are never added silently.
   - *Confirm and verify:* the secret is shown once ("I have stored it"), then a signed test event is sent. The
     endpoint becomes **Active** only after a test delivery is acknowledged with a 2xx; until then it shows
     "Needs verification".
3. **Endpoint page:** Send test event, Pause, Edit, Delete (overflow). Tabs:
   - *Overview:* events, API version, health.
   - *Deliveries:* filters, search by `evt_`, `dlv_` or resource ID; a drawer with every attempt (time, key
     ID, HTTP status or "no answer", latency, our classification, exact signed headers and body). Resend one;
     bulk resend in a range with a cap and step-up.
   - *Signing secret:* current key ID; the two-phase roll; emergency roll.
   - *Settings:* changing the URL returns the endpoint to "Needs verification". Delete asks for the host to be
     typed, needs step-up, and keeps history read-only.
4. **Events log** (replaces ZP-STR-032): every public event of the merchant, "sent to N endpoints", "no
   endpoint listens".
5. **Event catalogue:** the picker's data as a reference page, with sample payloads and receiver code checked
   against the 04-07 §6.2 test vector.

Delivery status in words: Delivered · Retrying (next at …) · **No answer yet** (unknown, neutral colour, never
red) · Rejected by endpoint · Gave up · Held (endpoint paused or suspended).

### Event catalogue (proposal, pending lead: Q45 45.L1)

Names follow 04-01 (snake_case object, past-tense fact). One public event per verified internal 04-06 fact.
Minimal payload: `id`, `type`, `schema_version`, `api_version`, `occurred_at`, environment,
`data: {object, id, status}`; no `aggregate_version` (45.10). The merchant fetches details over the API.

| Group | Public event | From (04-06) | 02-09 | Meaning / not meaning |
|---|---|---|---|---|
| Intent | `payment_intent.created` | `payment.intent.created` | | Request accepted; nothing reached a provider |
| Provider result | `payment_intent.authorization_confirmed` | `payment.authorization.confirmed` | payment_authorized | Not captured |
| | `payment_intent.capture_confirmed` | `payment.capture.confirmed` | payment_captured | Not settled |
| | `payment_intent.outcome_unknown` | `payment.outcome.unknown` | payment_outcome_unknown | Not a failure: do not retry or cancel; wait or check the API |
| | `…failed`, `…canceled`, `…expired` | none (Q30) | | Greyed out until Q30 |
| Refunds | `refund.requested`, `refund.confirmed` | `payment.refund.*` | refund_* | Confirmed = processed by the provider |
| Disputes | `dispute.opened`, `dispute.closed` | `payment.dispute.*` | dispute_* | Money movement shown separately |
| Payouts (later) | `payout.requested`, `payout.sent`, `payout.failed`, `payout.outcome_unknown` | `payout.*` | payout_* | |
| Onboarding | `account_application.submitted`, `.information_required`, `.approved`, `.rejected` | console onboarding audit | merchant_onboarding_action | TEST approval is sandbox only |

Not in the pilot: settlement and bank-receipt events (45.11). No sanctions webhook at all: 04-07 WH-INV-09
forbids KYC material, and an unconfirmed match must not be revealed (tipping-off). Onboarding wording is
pending Compliance (45.L4).

"Unknown is not failed" applies three times: payment events (`outcome_unknown`), delivery attempts (a timeout
or reset is "no answer" and is retried), and monitoring (missing data is Unknown, never green).

## 4. Backend design

### Tables (schema `notify`, forced tenant RLS on every tenant table)

| Table | Contents |
|---|---|
| `webhook_endpoints` | `we_` public ID; tenant, merchant, cell, legal entity, environment; encrypted URL plus display host and URL hash; status; verified time; API version; row version |
| `webhook_signing_keys` | `kid_` public ID; encrypted secret; state NEXT, ACTIVE, RETIRED, REVOKED; at most one ACTIVE and one NEXT per endpoint |
| `public_events` | `evt_` public ID; type; schema and API version; exact payload bytes and SHA-256; append-only |
| `webhook_deliveries` | `dlv_` public ID; one per (endpoint, event); kind EVENT or TEST; status; attempts; next due; expiry; fence epoch; lease |
| `webhook_attempts` | `dlat_` public ID; key ID, signed time, HTTP status, latency, outcome class, response digest, connected IP; outcome written once |
| `delivery_schedule` | identifiers and due times only, so one cross-tenant dispatcher keeps tenant isolation (ADR 0006 §6 pattern) |
| subscriptions | phase 2, after the catalogue (45.L1) |

### Delivery

Internal event → relay → notify inbox → projector (phase 2) writes the public event and one delivery per
subscribed active endpoint in one transaction. The dispatcher leases a due delivery with a new fence epoch and
commits; signs and sends outside any transaction; records the attempt only if its fence is still current.

### Signature (`ZP-WH-HMAC-V1`, 04-07 §6)

```
signing_base = "zoikopay.webhook.v1\n" + t + "\n" + endpoint_id + "\n" + event_id + "\n"
             + delivery_id + "\n" + lowercase_hex(SHA256(raw_body)) + "\n"
ZoikoPay-Signature: v1,t=<unix seconds>,kid=<key id>,sig=<base64url, no padding, HMAC-SHA256>
```

Also sent: `ZoikoPay-Event-Id`, `ZoikoPay-Delivery-Id`, `ZoikoPay-Endpoint-Id`. Receivers accept ±300 s.
Pinned by the 04-07 §6.2 vector.

### Secrets

256-bit random `whsec_` secrets, AES-256-GCM under a key-encryption key from a key file (git-ignored locally).
The ciphertext is bound to tenant, endpoint and key ID. Shown once on create or roll; never logged; decrypted
only to sign.

### Rolling (two-phase, 45.3)

1. Start: a NEXT key is created and shown once; signing continues with the ACTIVE key; the receiver starts
   accepting both key IDs.
2. Switch: a test event signed with NEXT is acknowledged; NEXT becomes ACTIVE, the old key RETIRED (never used
   again). A NEXT not switched within the overlap limit is revoked.
3. Emergency: step-up and reason; new key ACTIVE at once, old and NEXT revoked.

### Egress (SSRF, 04-07 §8, 45.7)

At registration and again on every attempt: https only; no userinfo; allowlisted ports; no IP literals or
numeric hosts; no single-label or internal names. Every resolved address is checked; any blocked address
refuses the URL:

- IPv4: 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16,
  198.18/15, 198.51.100/24, 203.0.113/24, 224/4, 240/4.
- IPv6: ::/96 (incl. ::/128, IPv4-compatible), ::1/128, 64:ff9b:1::/48 (local-use NAT64), 100::/64,
  2001::/23 (incl. Teredo), 2001:db8::/32, fc00::/7, fe80::/10, fec0::/10, ff00::/8, and any zoned address;
  IPv4-mapped, well-known NAT64 (64:ff9b::/96) and 6to4 (2002::/16) are checked as their embedded IPv4 address.

The socket connects to the checked address (hostname kept for TLS), so DNS rebinding cannot switch it. No proxy,
no redirects (a 3xx is a configuration fault), TLS 1.2+, connect 5 s, total 15 s, body ≤ 64 KiB, response
read capped and discarded. `http://localhost` only with the local-only TEST flag (off by default).

### Retries (04-07 §9, 45.4)

Attempts at 0, 1, 5, 15, 30, 60, 120, 180, 240, 360 minutes, 0–20 % jitter, hard 24-hour limit; Retry-After
honored within the limit. Retry on 408, 425, 429, 5xx and no answer. Stop on 3xx and other 4xx. Block at once
on unsafe egress or a bad certificate. A fast TEST schedule comes from configuration and is refused in LIVE.

Auto-suspend thresholds are pending (45.L3): configuration placeholders, off until set.

### Permissions (45.8)

Manage endpoints: MDEV (02-02 WEBHOOK.CONFIG.UPDATE), step-up for roll, delete and bulk resend; owner approval in
LIVE (not built). API clients: `webhook_endpoint:manage` (04-11). Platform staff: nothing (Q36 36.1).

### API (phase 2, after 45.L2)

`GET /v1/event_types` · `POST /v1/webhook_endpoints/validate` · `POST|GET /v1/webhook_endpoints` ·
`GET|PATCH|DELETE /v1/webhook_endpoints/{id}` · `POST /v1/webhook_endpoints/{id}/disable|enable` ·
`POST /v1/webhook_endpoints/{id}/signing_secrets` · `POST /v1/webhook_endpoints/{id}/signing_secrets/{kid}/activate|revoke` ·
`POST /v1/webhook_endpoints/{id}/test_events` · `GET /v1/webhook_endpoints/{id}/deliveries` ·
`GET /v1/webhook_deliveries/{id}` · `POST /v1/webhook_deliveries/{id}/resend` · `GET /v1/events`, `GET /v1/events/{id}`.
snake_case, strict bodies, `Idempotency-Key` on every POST, RFC 9457 errors, secrets only in create and roll
responses.

## 5. Phases

| Phase | Scope | Waits for |
|---|---|---|
| 1 (built 2026-12-19) | Domain (endpoint and key state machines, signature, retry classifier and schedule, egress policy); schema, migrations, store, RLS; dispatcher and endpoint test events | none |
| 2 | Gateway API, subscriptions, projector from the payment outbox, roll and resend use cases, re-queueing held deliveries on re-enable, audit | 45.L1, 45.L2, 45.L6, 45.L7 |
| 3 | Console screens; retire the console sender and fixture endpoints | phase 2 |
| 4 | Auto-suspend, retention and delete rules, onboarding events | 45.L3, 45.L4, 45.L5 |

## 6. Tests

- Unit: the 04-07 §6.2 vector and negative cases; the retry classifier for every status; schedule, jitter,
  limit and Retry-After cap; every state transition; the full egress table (decimal, octal and hex hosts,
  mapped, NAT64, 6to4, metadata).
- Integration (Testcontainers): RLS on every table; one delivery per (endpoint, event); guards (append-only,
  one ACTIVE key); no plain secret at rest; two dispatchers send once; a stale worker's result is ignored;
  DNS rebinding blocked; retries, rejections, redirects and timeouts against local servers.
- Later: OpenAPI contract and Spectral, console permissions per persona, the brand-palette check for the
  neutral "no answer" status.
