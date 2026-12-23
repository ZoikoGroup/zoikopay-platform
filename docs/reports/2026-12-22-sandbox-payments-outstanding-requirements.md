# Zoiko Pay SANDBOX payments, checkout, wallets and subscriptions: outstanding requirements

Status: **COMPLETE & LOCKED for the current local development scope** (owner approval, 2026-12-22).
Not committed, pushed or deployed. Not production-ready. LIVE payments stay disabled and refused.
Every transaction is simulated; nothing moves real money.

This document lists what is outside the locked scope. Decisions still open are tracked in `docs/OPEN_QUESTIONS.md` (Q43 for Apple Pay, Q44 for recurring payments).

## Evidence at lock

| Check | Result |
|---|---|
| Backend: lint, typecheck, tests, build | Pass: 1,055 tests passed, 3 skipped |
| Frontend: lint, typecheck, tests, build | Pass: 505 tests |
| Go `make test` and `make lint` | Pass: 32 packages; golangci-lint 0 issues; Spectral clean |
| Go integration (`-tags integration -p 1`: vault, payment, merchant, contract) | Pass |
| PostgreSQL restart test (throwaway database, dropped afterwards) | Pass |
| Hosted checkout browser test (`frontend/scripts/checkout-browser-e2e.mjs`) | 34/34 |
| ZoikoTime kit browser test (`examples/zoikotime-kit/scripts/journey-e2e.mjs`) | 50/50 |
| ZoikoTime kit unit tests | 21/21 |

## Update 2026-12-23: full-stack verification done (COMPLETE & LOCKED, owner approval 2026-12-23)

The full-stack SANDBOX verification ran everything below against the real running services in an isolated TEST stack:
Go gateway, execution, vault, finance, governance, outbox relay and mock PSP, with the console backend, frontend,
Keycloak and PostgreSQL. Results, the fixes it needed and the evidence are in
`2026-12-23-fullstack-sandbox-verification.md`. API and behaviour changes are in `2026-12-23-sandbox-api-changes.md`;
production-readiness checklists are in `2026-12-23-payments-production-readiness.md`.

- Section 1 is **done**. The items there are kept below as history.
- In section 3, "Engine outage during a mandate charge" is **fixed**: the charge returns 503, nothing is charged, and a retry with the same Idempotency-Key charges once. Q45 (BC-03 captures and refunds not posted to the BC-05 ledger) is **resolved for TEST**.
- Still open: the MDEV decision (section 3) and every external dependency in section 4.

## 1. Full-stack integration tests not yet run (done 2026-12-23; kept as history)

- **BFF to Go mandates** (register, charge with `mandate_id` and confirm, revoke) was tested against a stand-in for Go BC-03 that follows `execution.v1.yaml`, in `backend/test/mandates.test.ts`. It has not been run against the running `cmd/execution` with `cmd/vault`.
- **Gateway mandate routes** were tested in front of a stand-in execution service, in `payments_proxy_integration_test.go`. The real mandate rules are covered by the `internal/payment` integration tests.
- **The BFF's Go vault client** (`RemoteGoVaultClient`, including `update_expiry`) was tested against a local HTTP stand-in, in `backend/test/remoteVaultClient.test.ts`. It has not been run over mTLS against `cmd/vault`.
- **Browser tests** run the BFF in-memory sandbox processor and local vault. No browser test drives the Go engine or the Go vault.
- **Still to do:** one end-to-end run with the Go engine, the Go vault and the gateway in front of the hosted checkout and the kit.

## 2. Persistence limitations

- **Saved cards.** The local sandbox vault (`IsolatedLocalVaultStore`) is in memory, so saved cards are lost when the BFF restarts. A mandate charge after that fails safely: nothing is charged and the mandate is not revoked. Saved cards persist only through the Go vault.
- **BFF payment records.** Sessions, payments, refunds, mandates and the balance projection persist only when the BFF runs with PostgreSQL (`PgPaymentStore`). Without it, they are in memory.
- **Sandbox balance.** `GET /api/v1/checkout/balance` is a read-only projection. It is not a ledger and posts nothing to BC-05 (ADR 0003).
- **3-D Secure challenges and request rate limits** are kept in process memory.
- **ZoikoTime kit.** It persists to SQLite (`KIT_DB_PATH`). It is a TEST reference for the selling platform, not a production billing system.

## 3. Known gaps

- **API documentation.** Mandates are documented in `execution.v1.yaml`, not `public.v1.yaml`. That file generates the gateway's own handlers, so adding them there would register the same routes twice.
- **Developer role (MDEV).** It cannot reach payment-intent or mandate writes through the gateway, because the gateway's merchant check needs a profile-read permission MDEV lacks. This was already true before this work; the decision belongs to the lead.
- ~~**Engine outage during a mandate charge.** The payment is recorded as TIMED_OUT with its outcome unknown. Resolving it relies on the engine's inquiry recovery.~~ Fixed 2026-12-23. When the engine is not reached, nothing is charged: the charge returns 503 and can be retried safely. A timeout after the engine was reached still relies on inquiry recovery.

## 4. External dependencies (needed before anything beyond sandbox)

- **Genuine Apple Pay:** an Apple merchant ID, a payment processing certificate, domain verification, and a TEST processor that can decrypt and authorize tokens (Q43, Q8).
- **Genuine Google Pay:** a Google Pay merchant ID and a processor or gateway token configuration.
- **3-D Secure:** a real EMV 3DS server or directory server. The sandbox challenge screen stands in for the issuer's authentication screen.
- **Card processing:** a PSP or acquirer decision (Q8), network transaction IDs and card-on-file provenance.
- **Recurring payments:**
  - strong customer authentication on the first payment, and exemption flags for merchant-initiated charges;
  - per-market rules, such as RBI e-mandate pre-debit notice and limits for India, and UK/EU rules for merchant-initiated charges;
  - pre-renewal notices;
  - compliance sign-off for the 06-12 gate.
- **Billing services:** a real tax engine, an FX rate source, and receipt email delivery.
- **Approvals:** lead, Compliance, Partnerships and Security reviews listed in Q43 and Q44.

## 5. Rules that stay in force

- No commit, push, deploy or LIVE enablement without the owner's explicit approval.
- Simulated wallets stay labelled "SIMULATOR (sandbox, not Apple Pay / Google Pay)" and separate from genuine Apple Pay.
- The kit's mandate cap headroom defaults to 0% (`KIT_CAP_HEADROOM_BPS`). Any higher charge needs a new authorization from the customer.
- Synthetic test data only. Never store a CVV or accept real card data in the simulators.
