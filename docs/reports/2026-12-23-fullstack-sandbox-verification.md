# Zoiko Pay full-stack SANDBOX verification and authorized fixes (2026-12-23)

Status: **COMPLETE & LOCKED** (owner approval, 2026-12-23): the complete full-stack SANDBOX payment implementation, with every internally achievable SANDBOX requirement implemented and verified (final full-stack run 138/138). No changes without the owner's explicit approval.
Not committed, pushed or deployed. LIVE payments stay disabled and refused. Every payment was simulated through the mock
PSP; no real money moved and no real customer data was used (synthetic fixture users and documented test cards only).

This report sits alongside the 2026-12-22 lock (`2026-12-22-sandbox-payments-outstanding-requirements.md`). It records
the fixes authorized after that lock, which are listed separately in section 3, and the evidence for them.

Related documents:

- `2026-12-23-sandbox-api-changes.md`: API, configuration and behaviour changes.
- `2026-12-23-payments-production-readiness.md`: architecture, configuration and activation checklists.
- `docs/OPEN_QUESTIONS.md` Q45: ledger posting, resolved for TEST.

## 1. Test environment (isolated; nothing shared with the normal local stack)

| Component | Isolated instance |
|---|---|
| PostgreSQL 18 | Docker Compose project `zpfst`, port 56432. Databases: `zoikopay`, `zoikopay_vault` and `zp_bff_sandbox`. Fixture data only. |
| Temporal, Keycloak, Mailpit, MinIO | `zpfst` on ports 17233, 18180, 18025 and 19000 |
| Go services, built from the working tree | gateway 18080, execution 18081, finance 18082, governance 18083, outbox-relay 18084, vault 18085, mock PSP 18090 (mTLS between services with the dev PKI) |
| Console backend and frontend | 14000 and 15173 |
| Harness | `scripts/fullstack-sandbox/` (`up.sh`, `start.sh`, `e2e.mjs`, `kit-e2e.mjs`, `env.sh`) |

The normal local stack (55432, 8080–8090, 4000, 5173 and the ts-pilot on 4100) was not touched. `make e2e-auth`, which
deletes local data, was not run. Fixture users: merchant.owner, merchant.ops, merchant.finance, merchant.viewer (other
tenant) and super.admin, all with synthetic data.

## 2. Results

### 2.1 Full-stack browser and API suite (`scripts/fullstack-sandbox/e2e.mjs`, real services, no mocked connections)

| Run | Result | What it found |
|---|---|---|
| 1 | Partial | The vault outage section left the vault stopped and the following sections failed. The harness now restores any stopped service after each section. |
| 2 | Blocked | Fallout from run 1 |
| 3 | 94/113 | Recurring card save failed (vault consent length); webhook checks counted older runs; ledger posting missing (Q45) |
| 4 | 127/132 | All 5 failures: Go finance rejected the console backend's service assertion (401) |
| 5 | **138/138** | Clean, including the new PostgreSQL-restart checks |
| 6 (after fixes F9 and F10) | 137/138 | Harness defect: the ledger-net check compared GBP ledger with all-currency console totals (the kit journey added INR payments). Fixed to compare per currency. |
| 7 (final) | **138/138** | Clean |

Final run (7), by section (same as run 5):

| Section | Checks |
|---|---|
| Preflight: all real services up, TEST only, no non-TEST intents | 11 |
| Sign-in, merchant permissions (MOWN, MOPS, MFIN, MVIEW, no grants), cross-tenant and cross-origin refusals, dashboard | 14 |
| Merchant setup: domains, return URLs, sandbox key, webhook; LIVE key only a locked placeholder | 7 |
| Card payments: Go vault tokens, Go execution, BC-04, mock PSP; non-test PAN refused; declines | 13 |
| Saved cards in the Go vault: reuse, expiry update, removal | 7 |
| Apple Pay and Google Pay simulators, clearly labelled as not genuine | 9 |
| Subscriptions: mandate, renewal, replay, cap, concurrent renewals, outage and retry, revoke, 0341 decline and retry, webhooks | 23 |
| Manual capture (full only), void, refunds: replay, concurrency, over-refund | 11 |
| Reconciliation: BC-03 ↔ console ↔ BC-05 ledger ↔ BC-06 statement matching, exceptions, adjustment, balances | 14 |
| Concurrency: five simultaneous pays on one checkout → one charge | 1 |
| Persistence across a console-backend restart; single sign-on session recovery | 6 |
| Failure recovery: execution, vault, gateway and **PostgreSQL** restarts | 20 |
| Dashboard after activity; no layout overflow | 2 |

Key reconciliation evidence (final run 7, merchant `mer_…0101`; cumulative over every run on the isolated database):

- 122 console payments agree with Go BC-03 (captured amount, or nothing captured); 0 mismatches.
- Card payment capture posted once (2,500). Refund journals equal Go refunds (2 journals, 2,500).
- 0 captured intents without a journal. 0 economic effects posted twice.
- Ledger net (captures − refunds) equals the console net in every currency:
  - GBP 181,708 = 181,708, which also equals the console balance projection (181,708);
  - INR 27,160,014 = 27,160,014, from the kit journey.
- Statement import: 1 MATCHED line, plus AMOUNT_MISMATCH and MISSING_IN_LEDGER exceptions. Duplicate lines are detected.
- Each run resolves one exception with a 700 adjustment journal. Finance payable 183,808 = 181,708 + 3 × 700 (runs 5–7).
- Recurring: a declined renewal (card 0341) is FAILED in Go, leaves the mandate active, sends `payment.failed`, and posts nothing to the ledger.
- Concurrent renewals for one order: exactly one charge (409 and 201).
- A renewal during an execution outage returns 503 with nothing charged. The retry with the same key charges exactly once.

### 2.2 Other suites

| Suite | Result |
|---|---|
| ZoikoTime kit journey against the isolated real stack (`kit-e2e.mjs`, new) | 51/51; 1 step skipped by design (see 4.2) |
| ZoikoTime kit journey, internal mode (`examples/zoikotime-kit`, `npm run e2e`) | 50/50 (unchanged) |
| Hosted checkout browser test (`frontend/scripts/checkout-browser-e2e.mjs`) | 34/34 |
| ZoikoTime kit unit tests | 21/21 |
| Console backend: lint, typecheck, tests, build | Pass. 1,065 passed, 3 skipped (1,055 at the lock) |
| Console frontend: lint, typecheck, tests, build | Pass. 505/505 |
| Go `make test` (race) and `make lint` (golangci-lint and Spectral) | Pass. 0 lint issues |
| Go `make test-integration` (Testcontainers, PostgreSQL 18; race, `-p 1`) | Pass. 37 packages ok, 0 failures |
| `make migrate-verify` and `make migrate-verify-vault` | ok: 25 migration files; vault 4 migration files |

## 3. Authorized fixes after the 2026-12-22 lock (documented separately from the locked implementation)

Each fix addresses a defect that only appeared with the real services running together. No UI, CSS, layout or copy
changed, no frozen contract changed, and country onboarding (KYC/KYB) was not modified.

| # | Defect (how it showed) | Fix | Files | Tests |
|---|---|---|---|---|
| F1 | Saving a recurring card failed with "Vault operation failed" (500). The consent text (~270 characters) broke a 160-character DB check. | Limit raised to 2,000 characters; over-length input returns 422 | `db/vault_migrations/vault/00004_consent_purpose_length.sql`, `internal/vault/app/service.go` | Vault domain tests; full stack |
| F2 | Documented decline test cards were ignored once saved in the Go vault | The vault carries `sandbox_behavior`; BC-04 honours it; the BFF peeks it without consuming the token | `internal/vault/{domain/types.go,app/service.go,vault.go}`, `internal/connector/{app/dispatcher.go,domain/spi.go,adapters/mockpsp.go}`, `cmd/execution/main.go`, `backend/src/payments/{vaultClient.ts,store.ts,goEngine.ts}` | `TestDocumentedTestCardsCarryTheirSandboxBehavior`, `sandbox_behavior_test.go`, `mockpsp_behavior_test.go`, `goEngineFullStackFixes.test.ts` |
| F3 | Mandate renewals could not be declined through Go | New test card 4000 0000 0000 0341 declines merchant-initiated charges only, using BC-03's derived initiator. No event schema change. | Same as F2; `backend/src/payments/types.ts` | `mandates.test.ts` (0341), connector tests, full stack |
| F4 (Q45) | Go captures and refunds never reached the BC-05 ledger, so BC-06 could not match | BC-05 TEST inbox `POST /v1/ledger/payment_events`; the outbox relay signs a per-event mTLS service assertion; existing journal templates; exactly once per `economic_effect_id` | `internal/ledger/app/payment_events.go`, `internal/ledger/http/{payment_events.go,handler.go}`, `internal/platform/outbox/worker.go`, `cmd/outbox-relay/{assertions.go,main.go}` | `payment_events_test.go`, `TestLedger_PostsBC03PaymentEventsOnce` (integration), `assertions_test.go`, full stack |
| F5 | A payment while execution was down was recorded TIMED_OUT ("outcome unknown") | An engine that was never reached gives a retryable FAILED `processor_unavailable`; a mandate charge returns 503 "nothing was charged" | `backend/src/payments/{goEngine.ts,store.ts}` | `goEngineFullStackFixes.test.ts`, `mandates.test.ts`, full stack |
| F6 | Manual-capture sessions were captured immediately on Go; partial capture was inconsistent | `capture_method=manual`, then a full capture or void in Go BC-03; partial refused (400); second capture 409 | `backend/src/payments/{goEngine.ts,store.ts,processor.ts}` | `goEngineFullStackFixes.test.ts`, full stack |
| F7 | Finance reconciliation and balances always returned 401 from Go | The console's finance assertion uses the TEST workload identity and Go's claim set | `backend/src/payments/financeClient.ts` | `goFinanceClientAssertion.test.ts`, full stack |
| F8 | The console backend **crashed** when PostgreSQL restarted (unhandled pool `error`) | A startup guard logs and replaces dropped pooled connections for every pg pool, without editing the locked onboarding modules | `backend/src/database/poolErrorGuard.ts`, `backend/src/server.ts` | `pgPoolErrorGuard.test.ts`, full-stack PostgreSQL restart |
| F9 | Go-path payments showed a bare `pm_…` instead of the masked card (receipts lost "card ••••4444") | The engine still gets the bare token; the record stores the masked summary from a non-consuming vault peek | `backend/src/payments/store.ts` | `goEngineFullStackFixes.test.ts`, kit journey receipt check |
| F10 | On Go, a mandate charge with `scenario: "FAILED"` was silently charged successfully | Refused with 400, nothing charged, pointing to card 0341. Go's frozen intent contract has no per-charge outcome selector. | `backend/src/payments/store.ts` | `mandates.test.ts`, kit journey |

Data operations, all on the isolated TEST database only:

- Vault migration 00004 applied.
- 25 payment outbox events that had been parked before F4 existed were requeued through the audited path: `outbox_requeue_log` rows, actor `fullstack-sandbox-operator`.
- After that, all events were delivered, and the ledger matched BC-03 and the console exactly.
- No other row was edited or deleted.

## 4. Outstanding items

### 4.1 Needs a decision (cannot be settled locally)

- **MDEV (developer role)** cannot reach payment or mandate writes through the gateway. This was true before this work. It is a lead decision.
- **Ledger inbox in the OpenAPI spec.** The inbox is documented in the API-changes report and Q45, not in `finance.v1.yaml`, whose generated handlers and POST-idempotency rule do not fit an event inbox. This needs a contract decision.
- **Q45 for LIVE.** Finance must sign off on fees, FX and the journal templates before any LIVE posting.

### 4.2 Limitations by design (documented, not defects)

- The per-charge `scenario` selector works only with the in-memory sandbox processor. With the Go engine, outcomes come from the card (documented test cards), as with a real processor. The kit's "decline, then retry on the same card succeeds" step is therefore selector-only and skipped in external mode. Go declines, retries and recovery are covered with card 0341.
- Console sessions are in memory in development; after a backend restart the user gets a new one through single sign-on, which was verified.
- Partial capture is disabled in BC-03, so only full captures are accepted.

### 4.3 External dependencies (unchanged; see the readiness checklists)

- A PSP or acquirer (Q8).
- PCI DSS assessment and EMV 3-D Secure.
- Genuine Apple Pay and Google Pay (Q43).
- Recurring-payment compliance per market (Q44).
- Tax engine, FX source and receipt email delivery.
- Production workload PKI and secrets.
- Sign-off from lead, Compliance, Partnerships, Security and Finance.

## 5. Backup

Location: `/Users/kailanaresh/Desktop/Zoiko_pay/backups/fullstack-sandbox-verification-2026-12-23/`

| File | Contents |
|---|---|
| `tracked-changes.patch` | `git diff HEAD --binary` against base `dbbd6bd` (branch Naresh-65) |
| `files/` | Every modified and untracked, non-ignored file, including the harness, the reports and the vault migration |
| `filelist.txt` | The file list |
| `evidence/` | Logs and `results.json` from runs 5–7, the kit journeys, the browser test, and the Go, backend and frontend suites |
| `MANIFEST.txt` | Status and restore notes |
| `MANIFEST.sha256` | A checksum for every file |

To verify the backup, run `cd <backup> && shasum -a 256 -c MANIFEST.sha256`. To restore:

1. `git checkout dbbd6bd`
2. `git apply tracked-changes.patch`
3. Copy the untracked files from `files/`.

Data directories, databases, `node_modules`, build output and private keys are excluded. The 2026-12-22 lock backup is untouched.

## 6. Rules still in force

- No commit, push, deploy or LIVE enablement without the owner's explicit approval.
- Synthetic data only. Never store a CVV or accept real card data.
- Simulators stay labelled as not genuine Apple Pay or Google Pay.
