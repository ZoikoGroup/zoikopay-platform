# Zoiko Pay payments: production-readiness architecture, configuration and activation checklists

Status: **planning document. Nothing here is activated.** The verified state is TEST only, local, not committed, pushed or
deployed. LIVE payments stay disabled and refused in code (gateway, BFF and BC-05 inbox). Every item in section 4 needs
the named owner's sign-off before it is done, and the owner's explicit approval is needed before any LIVE enablement.

KYC/KYB provider readiness (Sumsub, Trulioo, Cashfree) is already covered by
`2026-12-17-production-readiness-and-automated-approval.md` and is not repeated here.

## 1. Architecture as verified in the isolated full-stack SANDBOX

```
Browser ──► Console frontend (Vite/React) ──► Console backend (Express BFF, no payment or ledger logic, ADR 0003)
                                                │  OIDC code + PKCE (Keycloak) ── gateway (D1) grants
                                                │  mTLS + service assertion (EdDSA, ≤60 s, TEST identity)
             Hosted card fields ──► Go vault (D3): TEST cards only, tokens, consent, sandbox_behavior
                                                ▼
                    Go execution: BC-03 payments (reducer = sole state authority, Temporal) ─► BC-04 connector ─► mock PSP
                                                │ payment.outbox (PostgreSQL, ADR 0002)
                                                ▼
                    outbox-relay ──mTLS + per-event assertion──► Go finance: BC-05 ledger inbox ─► BC-06 reconciliation
```

| Property | How it is enforced | Verified by |
|---|---|---|
| One state authority per payment | BC-03 reducer and DB guards (ADR 0006) | Go integration tests; full-stack consistency checks |
| Exactly-once money effects | Idempotency keys (BFF, BC-03), `economic_effect_id` (BC-05), outbox per-aggregate ordering | Concurrency, replay and redelivery checks |
| No card data outside the vault | Hosted fields to vault; BFF and BC-04 see tokens only; CVV never stored | Vault tests; browser checks |
| Tenant isolation | RLS via `db.InTenantTx`, assertion scope equals event scope | Cross-tenant 403 checks; inbox 403 on scope mismatch |
| LIVE refusal | Gateway, BFF (LIVE key = locked placeholder), BC-05 inbox TEST-only | Full-stack "LIVE refused" section |
| Outage safety | Unreached engine → retryable decline, no charge; DB restart → services keep running | Execution, vault, gateway and PostgreSQL restart checks |

## 2. Configuration inventory

Secrets are never kept in the repository. The values below are the TEST values used by the isolated stack
(`scripts/fullstack-sandbox/env.sh`). Production values come from the secret manager chosen in section 4.

| Component | Setting | TEST value / source | Production requirement |
|---|---|---|---|
| All Go services | `ZP_ENVIRONMENT` | `TEST` | `LIVE` only after the activation gate (section 4.6) |
| All Go services | Workload PKI | `.data/dev-pki` (self-signed dev CA) | Real workload CA (e.g. SPIFFE/SPIRE); key rotation; per-service identities instead of the shared dev identity |
| Gateway | `ZP_SANDBOX_GRANT_TTL`, `ZP_SANDBOX_DAILY_LIMIT` | Set (no defaults) | Reviewed values |
| Execution | Temporal address and namespace | Local Temporal | Managed or HA Temporal; namespace per environment |
| Execution / BC-04 | Connector | `mockpsp` | Chosen PSP adapter and credentials (Q8) |
| Vault | Database `zoikopay_vault`, migrations through `00004` | Isolated DB | Separate cluster, encryption at rest, PCI DSS scope |
| Outbox relay | `ZP_OUTBOX_DESTINATIONS`, `ZP_OUTBOX_ASSERTION_AUDIENCES`, `ZP_OUTBOX_POLL_INTERVAL` | See API changes §2 | Same keys; alerting on parked events |
| Finance | Ledger inbox | TEST only | LIVE posting needs Finance sign-off on templates and fees (Q45) |
| Console backend | `GO_EXECUTION_URL`, `GO_FINANCE_URL`, `ZP_VAULT_URL`, `ZP_DEV_PKI_DIR` | mTLS ports | Production endpoints; no dev PKI directory |
| Console backend | `ONBOARDING_DATABASE_URL`, `SESSION_SECRET`, `OIDC_*` | Local-only values | Secret manager; persistent session store (sessions are in memory in development) |
| Console backend | `WEBHOOK_DELIVERY` | `on` | `on`, with delivery monitoring |
| Kit (ZoikoTime) | `KIT_CAP_HEADROOM_BPS` | `0` | Stays `0` unless the customer authorizes more |

## 3. Operational readiness checklist (internal; can be prepared without external parties)

- [ ] Run `make migrate-verify` and apply the vault migration `00004` in each environment through `cmd/migrate` (never by hand).
- [ ] Alerts: parked outbox events, inbox 4xx/5xx, reconciliation exceptions (AMOUNT_MISMATCH, MISSING_IN_LEDGER, duplicates), engine unreachable.
- [ ] Runbook for parked events: investigate, fix, then `Relay.Requeue` (audited in `outbox_requeue_log`). Never edit outbox rows by hand.
- [ ] Daily reconciliation: statement import, then the exception queue with resolution by adjustment (verified in TEST).
- [ ] Backups and point-in-time recovery for the payment, ledger and vault databases; quarterly restore test.
- [ ] Load test: concurrency at target throughput, with the outbox lag measured.
- [ ] Disaster drill: database restart and failover, Temporal restart, execution and vault outages (TEST drills pass, §1).
- [ ] Persistent console session store and audit log (in memory in development).
- [ ] Decide MDEV (developer role) access to payment writes through the gateway (lead decision; open since before this work).

## 4. Activation checklists (external dependencies and approvals; none can be done locally)

### 4.1 Processor
- [ ] PSP or acquirer selected and contracted (Q8); BC-04 adapter built against its sandbox, then certified.
- [ ] Network transaction IDs and card-on-file provenance stored for merchant-initiated charges.
- [ ] Settlement file format agreed; BC-06 importer added for it (today: `SIMULATED_ACQUIRER` CSV).

### 4.2 Card security and compliance
- [ ] PCI DSS scope assessment and attestation (vault, hosted fields, key management).
- [ ] EMV 3-D Secure server and directory-server access; SCA on the first payment; exemption flags for merchant-initiated charges.
- [ ] Security review and penetration test of gateway, vault, execution, finance and console backend.

### 4.3 Wallets
- [ ] Apple Pay: Apple merchant ID, payment processing certificate, domain verification, a processor that decrypts tokens (Q43).
- [ ] Google Pay: merchant ID and processor token configuration.
- [ ] Until then, the simulators stay labelled "SIMULATOR (sandbox, not Apple Pay / Google Pay)".

### 4.4 Recurring payments (Q44)
- [ ] Compliance sign-off for the 06-12 gate.
- [ ] Per-market rules: RBI e-mandate (pre-debit notice, limits) for India; UK/EU merchant-initiated rules.
- [ ] Pre-renewal customer notices and receipt email delivery.

### 4.5 Finance
- [ ] Finance sign-off on the capture and refund journal templates, fees and FX for LIVE posting (Q45).
- [ ] Tax engine and FX rate source.
- [ ] Settlement and payout accounts.

### 4.6 LIVE activation gate (last step, owner approval required)
- [ ] All of 4.1 to 4.5 signed off by the named owners (lead, Compliance, Partnerships, Security, Finance).
- [ ] Production workload PKI and secrets in place (section 2).
- [ ] The code paths that refuse LIVE are changed only in a reviewed change, with the owner's written approval.
- [ ] A staged rollout plan with a single TEST merchant first, then limits, then monitoring, with a rollback switch.
- [ ] Commit, push and deploy only with the owner's explicit approval.
