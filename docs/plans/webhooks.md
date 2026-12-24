# Merchant webhooks (BC-09): plan

- Status: phase 1 built (2026-12-19); phases 2 and 3 approved (2026-12-19), except what needs D2 (ADR 0009, Proposed);
  decisions in [OPEN_QUESTIONS Q45](../OPEN_QUESTIONS.md#q45-decisions-2026-12-19-merchant-webhooks-bc-09)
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
(Q45 45.L2), drafted as [ADR 0009](../adr/0009-gateway-to-governance-webhooks.md). No gateway routes are built
until it is approved; the console screens are built first on TEST fixtures that match the OpenAPI contract.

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

### One console journey (user decision 2026-12-21; replaces "sidebar option A")

A real merchant uses the same console as everyone, with a self-registered account and no demo role: Register
with their own email → dashboard → Verify your email → (Verify your business, optional in TEST) → Developers →
Webhooks → add an endpoint → send a test event → see it under Events.

- Developers → Webhooks (`/developers?view=webhook-endpoints|webhook-events|webhook-catalog`) is the console's
  one webhook screen. The side rail, the Developers bar (Webhooks and Events), the dashboard tip and the Setup
  guide's "Add a webhook endpoint" (which opens the add panel, `&add=1`) all open it. The old
  `/developers?view=webhooks` address redirects there.
- The Developer Hub (ZP-BRW-013) no longer shows its old webhook endpoint records, their figure or its "Add
  webhook endpoint" button, and links to Webhooks. The records and the console sender
  (`backend/src/services/webhooks.ts`) stay in the backend until commit 18.
- The Setup guide step ticks when an endpoint is added on the new page, at once.
- A sandbox made at Register starts with no endpoints or events; the demo merchants keep their sample data.
- On that sandbox, adding or changing endpoints needs a verified email, as its API keys do (403
  `EMAIL_NOT_VERIFIED`; the page shows "Verify email"). Business verification is not needed in TEST; LIVE stays
  refused. Demo accounts and their roles are unchanged.

Polished after a comparison with other providers' webhook screens (inspiration only; user decision 2026-12-21):
an empty list shows three steps (add an endpoint, check the signature on your server, send a test event) with a
link to the receiver check; the event picker half-ticks a partly chosen group, counts "x of y chosen" and can
show only the chosen events; the add panel shows a fourth step (store the secret, then test) and finished steps
can be reopened before "Add endpoint"; an endpoint's details sit beside every tab; the Overview charts its
attempts (Delivered, No answer yet, Refused; 24 hours or 7 days) and the response time of answers (Typical,
"95% faster than", Slowest) against the 15 s timeout. The charts read a console-only summary route until the
public API has one (Q45 45.L13); there is no endpoint name field (45.L14). The signing secret is still shown once.

### Event catalogue (proposal, pending lead: Q45 45.L1)

Names follow 04-01 (snake_case object, past-tense fact). One public event per verified internal 04-06 fact.
Minimal payload: `id`, `type`, `schema_version`, `api_version`, `occurred_at`, environment,
`data: {object, id, status}`; no `aggregate_version` (45.10). The merchant fetches details over the API.
Built in commit 9 without `data.status` until the public status names are confirmed with this catalog (45.L1).
Endpoints subscribe by stable catalog key; unavailable entries are refused, not stored.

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
| `webhook_subscriptions` | phase 2: the catalog entries an endpoint listens to, by stable catalog key (not public name), so renames (45.L1) need no data change |
| `event_intake` | phase 2: internal event envelopes written by the outbox relay (insert-only for `zp_relay`), processed through the notify inbox (45.14) |

### Delivery

Internal event → outbox relay → `notify.event_intake` (45.14) → notify inbox → projector writes the public event
and one delivery per subscribed active endpoint in one transaction. The dispatcher leases a due delivery with a new fence epoch and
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
   The limit is `ZP_WEBHOOK_ROLL_OVERLAP` (default 24 hours); an expired NEXT is revoked the next time the
   endpoint's keys are used, so it can never sign, and needs no cross-tenant housekeeping.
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

Manage endpoints: MDEV and MOWN (MOWN is a deviation from 02-02 WEBHOOK.CONFIG.UPDATE pending the lead, 45.L8:
a Register sandbox has the owner role only). View: MOPS, MFIN and everyone else with the Developers area, through
`WEBHOOK.CONFIG.READ`, which 02-02 does not name (pending the lead, 45.L9). Step-up for
roll, delete and bulk resend; step-up is not built in Go (Q40), so these work in TEST only. Owner approval in LIVE
(not built). API clients: `webhook_endpoint:manage` (04-11). Platform staff: nothing (Q36 36.1).

### API (contract in phase 2; served through the gateway after ADR 0009)

Merchant-scoped (45.15); `M` = `/v1/merchants/{merchant_id}`.

`GET /v1/event_types` · `POST M/webhook_endpoints/validate` · `POST|GET M/webhook_endpoints` ·
`GET|PATCH|DELETE M/webhook_endpoints/{id}` · `POST M/webhook_endpoints/{id}/disable|enable` ·
`POST M/webhook_endpoints/{id}/test_events` · `POST M/webhook_endpoints/{id}/signing_secrets` (start a roll, or
an emergency roll) · `POST M/webhook_endpoints/{id}/signing_secrets/{kid}/activate|revoke` ·
`GET M/webhook_endpoints/{id}/deliveries` · `GET M/webhook_deliveries/{id}` · `POST M/webhook_deliveries/{id}/resend` ·
`POST M/webhook_deliveries/resend` (bulk, capped) · `GET M/events`, `GET M/events/{id}`.
snake_case, strict bodies, `Idempotency-Key` on every POST, RFC 9457 errors, secrets only in create and roll
responses.

## 5. Phases

| Phase | Scope | Waits for |
|---|---|---|
| 1 (built 2026-12-19) | Domain (endpoint and key state machines, signature, retry classifier and schedule, egress policy); schema, migrations, store, RLS; dispatcher and endpoint test events | none |
| 2A | Everything in Go that needs no gateway route (commits 1–11 below) | none |
| 2B | Gateway to governance and the routes (commit 12) | ADR 0009 (45.L2) |
| 3 | Console screens on TEST fixtures (13–16); then real data and retiring the console sender (17, 18) | 13–16 none; 17–18 ADR 0009 |
| 4 | Retention and delete rules, onboarding events, LIVE | 45.L4, 45.L5, lead decisions |

What needs D2 (ADR 0009): the gateway routes; console screens showing real data; the live URL check against the
real egress check; end-to-end tests through the running stack; retiring the console sender. Everything else is
built first. The console screens are built against a BFF interface with two implementations: TEST fixtures
shaped exactly like the OpenAPI contract (labelled `source: "fixture"`, the default until ADR 0009 is approved)
and a gateway client. A contract test checks every fixture response against the OpenAPI schemas, so switching to
real data is configuration, not a rewrite.

### Phase 2A commits

| # | Commit | Tests |
|---|---|---|
| 1 | ADR 0009 draft; this plan; Q45 45.14–45.16, 45.L8 | none (docs) |
| 2 | `bootstrap` background workers | start after dependencies, stop on shutdown, a failing worker is logged without stopping the server |
| 3 | Governance runs the dispatcher and housekeeping (TEST only, off unless `ZP_WEBHOOKS=on`, key-encryption key from a git-ignored file, `make webhook-kek`) | refuses LIVE and a missing key; the worker delivers to a local TLS server |
| 4 | Migration `00003`: description, failure counters, subscriptions, resend deliveries, key override for roll confirmation; queries | RLS on new tables; guards; `migrate verify` |
| 5 | Edit, disable and enable, delete | every transition; a URL change needs verification again; delete keeps history; tenant isolation |
| 6 | Two-phase roll and emergency roll | both keys accepted during the overlap; NEXT expires; a retired key never signs; step-up refused outside TEST |
| 7 | Resend, held re-queue (45.16), auto-suspend (D6 placeholders) | resend cap; re-queue inside 24 hours, Gave up after; suspend only when both thresholds are set |
| 8 | `notify.event_intake` (envelope, tenant RLS) and `notify.intake_queue` (identifiers only); the relay's intake publisher; `cmd/outbox-relay` relays the payment schema, stamping its own `ZP_ENVIRONMENT` (envelopes carry none) | at least once with dedupe; a mismatched envelope parks in the relay; the relay can only insert. Unknown types park at intake processing (commit 9) |
| 9 | Event catalog (`notify/domain`, one table) and projector (governance worker `webhook-intake`); subscriptions on create and edit | names unique and well formed; each available entry has an `api/events` schema; payload golden files; a replay makes one public event; "no endpoint listens"; internal-only types make none; unknown types, other majors and unusable payloads park; ACTIVE sends, paused holds, unverified and deleted get none |
| 10 | OpenAPI contract: webhook paths and `Webhook…` schemas added to `public.v1.yaml` (nothing existing changed), excluded from the gateway's generated server (`exclude-tags: [webhooks]`, so D1 answers 404 until ADR 0009); exact copy in `governance.v1.yaml` for D4 | Spectral (schema `example`s validated); `make check-gen`; `test/contract`: the plan's operations, the copy is exact, secrets only in create and roll responses, no full URL in any response |
| 11 | D4 webhook API handlers (`internal/notify/http`, `governanceapi`), tested in-process, not mounted. `authz`: WEBHOOK.CONFIG.UPDATE (MDEV, MOWN) and WEBHOOK.CONFIG.READ (the Developers area: MDEV, MOWN, MOPS, MFIN). The merchant's tenant comes from a `MerchantTenants` lookup (the ADR 0009 signed context). Idempotency keys are reserved and completed in the use case's own tenant transaction; a replay re-reads the recorded resource and never shows a secret again. Read use cases and paging for deliveries and events. The emergency-roll reason is validated but not stored: audit entries hold no free text (Q38), so the action `emergencyRollWebhookSigningSecret` marks it | permissions per persona, deny by default, 404 across tenants and merchants, idempotent replay and key reuse, secrets only in create and roll, no URL in any response, audit entry for every request, If-Match, paging |

### Phase 2B and 3 commits

| # | Commit | Waits for | Tests |
|---|---|---|---|
| 12 | Gateway to governance with the signed authorization context; mount the routes | ADR 0009 | only listed routes forwarded; tampered, expired or wrong-audience context refused; end to end |
| 13 | BFF `WebhooksBackend` (`backend/src/webhooks/`): TEST fixtures (in memory; never a network call: test events, roll tests and resends are simulated from the host's first label, `reject…` 400, `busy…` 503, `slow…` no answer; no secret or full URL kept, only the host and a URL hash) and a gateway client (the user's own token; 404 until commit 12). `WEBHOOKS_BACKEND` = `fixture` (development default), `gateway` or `off` (production default; fixtures refused). Routes mirror the contract below `/api/v1`, plus `GET /api/v1/webhooks/context`. View: the Developers area; manage: MDEV, MOWN; merchant outside scope 404; step-up for emergency roll, delete and bulk resend | none | permissions per persona; 404 across merchants and tenants; fixtures validated against the OpenAPI schemas (ajv); routes, catalog and refused-URL text equal the contract and Go; secret once, no URL; idempotent replay; no fetch; step-up |
| 14 | Endpoints list and add-endpoint panel at `/developers?view=webhook-endpoints` (`frontend/src/webhooks/`; first reached by URL only, then made the one webhook screen, see "One console journey" in §3). List: host only, description, status in words, events, last delivery, delivered share over 24 h ("No data", never green, without finished deliveries), a banner per suspended endpoint, deleted endpoints on request. Panel: where (URL checked as you type, the rules in words), what (searchable catalogue by group; a group picks today's available events only; unavailable ones greyed with the reason; sample payload), confirm (secret shown once behind "I have stored it", then a test event; Active only after a 2xx). View-only roles see no change buttons | none | component tests; secret shown once and gone after "stored"; URL check messages; unavailable events cannot be chosen; Idempotency-Key per create |
| 15 | Endpoint page (`&endpoint=we_…&tab=…`): header Send test event and Pause/Resume; Overview (delivered share, last delivery, verified, API version, events with their meaning); Deliveries (status filter, search by `evt_`/`dlv_`, paging, a drawer with every attempt: time, key ID, HTTP status or "no answer", latency, our classification, the signed header names and the event body; resend of finished event deliveries; range resend with step-up); Signing secret (the keys; planned roll in three steps with the next secret shown once, a test signed with it, then the switch; cancel; revoke retired; emergency roll with a reason and step-up); Settings (edit with If-Match, a new URL needs verification again; delete by typing the host, with step-up) | none | roll flow; emergency roll asks for step-up; attempts in words, "no answer yet" neutral; resend only when allowed; filters; If-Match; delete asks for the host to be typed; view-only roles change nothing |
| 16 | Tabs Endpoints, Events and Event catalogue (`view=webhook-endpoints`, `webhook-events`, `webhook-catalog`). Events log: every event newest first, "sent to N endpoints" or "no endpoint listens" (neutral), type filter, search by `evt_`, paging, a drawer with the body. Event catalogue: each event with what it means and does not mean, a sample body, unavailable events with the reason; how deliveries work; the headers and a Node.js receiver check for ZP-WH-HMAC-V1 | none | receiver sample run against the 04-07 §6.2 vector and against refused requests; webhooks.css uses tokens only; status tones readable (WCAG 2.2 AA); events log paging and counts in the fixture |
| 16a | A sandbox made at Register starts empty; managing its webhooks needs a verified email (business verification not needed in TEST) | none | full journey without a demo role: register, refused before the email is verified, endpoint, test event, events log, LIVE refused; demo merchants keep their sample data |
| 16b | Developers → Webhooks is the one webhook screen: side rail, Developers bar, dashboard tip and Setup guide links; the old address redirects; the Developer Hub hides its old webhook records and button | none | links, redirect, Developer Hub without webhook rows, figure, button or record drawer; demo walkthrough step |
| 16c | The Setup guide's webhook step ticks from the new page, at once | none | progress from `webhooks.createWebhookEndpoint`; guide updates without a page change |
| 16d | Empty endpoints list in three steps, with a link to the receiver check; empty events log links to endpoints | none | steps per role (add, verify email first, view only); link scrolls to the check |
| 16e | Event picker: half-ticked groups, "x of y chosen", "Show chosen only" | none | half-tick, counts over the whole group, chosen-only with search |
| 16f | Add panel: four visible steps, finished steps reopen before "Add endpoint", event count on step 2 | none | values kept when going back; nothing goes back after create; step 4 ticks on Active |
| 16g | Endpoint details beside every tab: ID (copy), environment, events, active key ID, API version, verified, created, changed | none | on every tab; key ID never a secret; follows a roll |
| 16h | Overview charts from a console-only delivery summary (fixture: simulated response times, 15 s timeout) | none (45.L13 for the public API) | buckets and totals agree; no answer is never refused or timed; percentiles; view rights and 404s; gateway mode says "Not available yet"; legend, keyboard readout, table; colours validated for colour-blind readers |
| 17 | Real data locally; listener checks `ZP-WH-HMAC-V1` | ADR 0009 | `npm run test:e2e` against the stack |
| 18 | Retire the console sender | ADR 0009 | no references remain |

## 6. Tests

- Unit: the 04-07 §6.2 vector and negative cases; the retry classifier for every status; schedule, jitter,
  limit and Retry-After cap; every state transition; the full egress table (decimal, octal and hex hosts,
  mapped, NAT64, 6to4, metadata).
- Integration (Testcontainers): RLS on every table; one delivery per (endpoint, event); guards (append-only,
  one ACTIVE key); no plain secret at rest; two dispatchers send once; a stale worker's result is ignored;
  DNS rebinding blocked; retries, rejections, redirects and timeouts against local servers.
- Phase 2 and 3: listed per commit above. Every new Go test also runs under `-race` (CI runs both suites that way).
