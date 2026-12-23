# Zoiko Pay SANDBOX: API and behaviour changes from the full-stack verification (2026-12-23)

Status: **TEST only, local, not committed, pushed or deployed.** LIVE stays disabled and refused. Every amount is simulated.
These changes were authorized after the 2026-12-22 lock. They were made to fix defects that only appeared once the real
services ran together (see `2026-12-23-fullstack-sandbox-verification.md`). Each change is listed with what callers see.

No frozen contract changed: no event schema (ADR 0001, `additionalProperties: false`), no state name and no public
endpoint shape. The generated OpenAPI files were not edited. The reasons are given in section 1.

## 1. New internal endpoint: BC-05 ledger inbox for BC-03 payment events

`POST /v1/ledger/payment_events` on the finance service (mTLS listener). It is internal service to service, not public.

| Item | Value |
|---|---|
| Caller | `cmd/outbox-relay` only (payment domain) |
| Transport | mTLS workload client certificate. The certificate SAN must equal the assertion `sub`. |
| Auth header | `X-Zoiko-Service-Assertion`: EdDSA JWT, audience `zoikopay-d3-finance`, at most 60 s lifetime |
| Assertion scope | `tenant_id`, `merchant_id`, `cell_id` and `legal_entity_id` copied from the event envelope; `env` = `TEST` |
| Body | The CloudEvents envelope exactly as stored in `payment.outbox` (at most 1 MiB) |
| Environment | TEST only. Any other environment, or an event whose scope differs from the assertion, returns 403. |

Events that post a journal:

| Event type | Journal (existing BC-05 templates) |
|---|---|
| `com.zoiko.pay.payment.capture.confirmed.v1` | `BuildCaptureJournal`: DR `merchant_clearing.default` gross, CR `merchant_payable.available` net |
| `com.zoiko.pay.payment.refund.confirmed.v1` | Refund template: the reverse of the capture, for the refunded amount |

Every other payment event is acknowledged and not posted.

Responses:

| Status | Meaning | What the relay does |
|---|---|---|
| 201 `{"status":"posted","journal_id":…}` | Journal posted | Marks the event delivered |
| 200 `{"status":"posted",…}` | Replay: this `economic_effect_id` is already posted | Marks it delivered |
| 202 `{"status":"ignored"}` | Not a posting event | Marks it delivered |
| 400 | Malformed envelope, bad `pi_`/`re_`/effect id or money | Retries with backoff, then parks |
| 401 / 403 | No or invalid assertion, wrong environment, scope mismatch | Retries with backoff, then parks |

Money is read as a decimal string (`money.Minor`), never a float. Exactly-once posting comes from the ledger's existing
`economic_effect_id` idempotency, so a redelivery cannot post twice.

**Why it is not in `api/openapi/finance.v1.yaml`:** that spec drives generated handlers, and its rule "Idempotency-Key on
every POST" does not fit an event inbox, where idempotency comes from the event itself. Documenting the inbox there
would need a contract decision, so it is recorded here and in `docs/OPEN_QUESTIONS.md` Q45.

## 2. Outbox relay configuration

| Variable | Example (isolated stack) | Effect |
|---|---|---|
| `ZP_OUTBOX_DESTINATIONS` | `payment=https://127.0.0.1:18483/v1/ledger/payment_events` | Where each domain's events are delivered |
| `ZP_OUTBOX_ASSERTION_AUDIENCES` (new) | `payment=zoikopay-d3-finance` | Domains that need mTLS and a per-event service assertion. Malformed entries stop startup. |
| `ZP_OUTBOX_POLL_INTERVAL` | `1s` | Poll interval (unchanged variable) |

With audiences set, the relay needs the workload signing key and mTLS client certificate (`serviceauth.SignerAndTLSFromEnv`).
It refuses to start without them. Each assertion is signed per event with principal `outbox-relay`, client
`zoiko-outbox-relay` and grant version `relay_v1`.

Parked events are put back in the queue only through `Relay.Requeue`. It writes an append-only `outbox_requeue_log` row
(actor and reason) before unparking.

## 3. Vault

| Change | Caller effect |
|---|---|
| `consent_purpose` limit raised from 160 to 2,000 characters (migration `db/vault_migrations/vault/00004_consent_purpose_length.sql`, `-- zp:contract`) | The full recurring-payment consent text can now be saved. Before, it failed with a 500 "Vault operation failed". |
| Over-length consent purpose (more than 2,000 characters) | 422 validation error instead of a 500 |
| `sandbox_behavior` on TEST card summaries and in `DescribeInstrument` | The documented test-card behaviour (`decline`, `insufficient_funds`, `expired_card`, `three_ds_challenge`, `decline_recurring`) travels with the token, so services that never see the card number can honour it. Empty for every other card. |

## 4. Test cards (TEST only)

| Card | Behaviour |
|---|---|
| 4000 0000 0000 0002 | Declined |
| 4000 0000 0000 9995 | Insufficient funds |
| 4000 0000 0000 0069 | Expired card |
| 4000 0000 0000 3220 | 3-D Secure challenge (simulated) |
| **4000 0000 0000 0341 (new)** | The first, customer-present payment succeeds and saves the card. Every later merchant-initiated charge (subscription renewal) is declined. Use it to test failed renewals and retries. |

BC-04 reads the behaviour through the vault, and reads "merchant-initiated" from BC-03's derived initiator. The mock PSP
then returns `declined_final` only where the card says so.

## 5. Console backend (BFF) behaviour

| Area | Before | Now |
|---|---|---|
| Card payment while the execution service is down | Recorded as TIMED_OUT with an unknown outcome | FAILED with `processor_unavailable` (retryable). The engine was never reached, so nothing was charged, and the buyer can pay again on the same checkout. |
| Mandate (renewal) charge while execution is down | TIMED_OUT, outcome unknown | 503 "Nothing was charged; retry with the same Idempotency-Key". The retry charges exactly once. |
| Manual-capture sessions on the Go engine | Captured immediately | Authorized only (`capture_method=manual`). Capture and void go to Go BC-03 with deterministic idempotency keys. |
| Partial capture of a Go-held authorization | Not supported consistently | Refused with 400. Only a full capture is allowed; the Go intent is untouched. A second capture returns 409. |
| Test-card behaviour on saved (vault) cards | Ignored on the Go path | Honoured, using the vault summary |
| Finance reconciliation and balances (`/api/v1/finance/...`) | Always 401 from Go finance | The service assertion now uses the TEST workload identity and Go's claim set (`env`, `client_id`, `grant_version`, cell and legal entity). |
| PostgreSQL restart | The backend process crashed on a dropped idle connection | The dropped connection is logged and replaced; the backend keeps serving. |
| `tokenSummary` of Go-engine card payments | Bare `pm_…` reference | `pm_… (brand ••••last4)`, like every other path. Receipts and payment views show the masked card. The engine still receives only the bare token. |
| Mandate charge with `scenario` other than `SUCCEEDED` on the Go engine | Ignored: the charge went through | 400 `VALIDATION_FAILED`, nothing charged. With the Go engine, outcomes come from the saved card; use test card 0341 to simulate declined renewals. The in-memory sandbox processor still honours the selector. |

## 6. Unchanged

- Public API routes and request and response shapes. Error codes are unchanged, except:
  - the 503 for an unreachable engine during a mandate charge;
  - the 400 for an outcome selector on Go-engine mandate charges.
- UI, CSS, layout, copy and permissions.
- Event schemas, state names and gateway routes.
- LIVE: still refused everywhere.
