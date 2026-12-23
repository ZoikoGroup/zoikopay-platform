# ADR 0009: Phase 0 architecture and contract alignment

- Status: **PROPOSED (Phase 0 baseline)**, ready for Phase 1 implementation sign-off. Security scope: yes. Financial scope: yes.
- Date: 2026-12-19
- Authors: ZoikoPay Platform Architecture
- Accountable architecture owners: Global CTO (01-02 §6 D-02), CISO / Security Lead, Chief Financial Officer / Financial Engineering
- Specs: 02-05 (Money, Currency, Timezones), 02-06 (Eligibility Matrix), 02-07 (Unknown Outcomes), 03-03 (Four-Deployable Topology, Module Contracts), 03-04 (Regional Cell, Residency, Legal Entity), 03-05 (Authorization), 04-01 (Public API Standards), 04-06 (Events), 04-08 (Idempotency), 06-01 (Payment Lifecycle), 09-01 (Chart of Accounts), 09-02 (Ledger Schema)
- Builds on: ADR 0001 (Contract freeze), ADR 0002 (Module boundaries), ADR 0005 (Financial data foundation), ADR 0006 (Payments module), ADR 0007 (Access-token verification)
- Resolves for Phase 0: OPEN_QUESTIONS Q1–Q4, Q13, Q26–Q34

## 1. Context

The Zoiko Pay platform combines a TypeScript/React administrative console & sandbox gateway (`backend/`, `frontend/`) with a nine-context Go Core (`zoikopay-platform/internal/`), PostgreSQL schema isolation (`db/migrations/`), and OpenAPI/CloudEvents contracts (`api/`).

Before building Phase 1 runtime services (direct acquiring connectors, smart routing, refunds, and double-entry ledger execution), five architectural and contract gaps identified during the repository audit must be aligned cleanly in Phase 0:

1. Currency support drifted between the Node sandbox (`GBP`, `USD`, `EUR`, `INR`) and the Go Core / PostgreSQL / OpenAPI / CloudEvents contracts (`EUR`, `GBP`, `USD`).
2. `OPEN_QUESTIONS` Q1–Q4 and Q26–Q33 remained unresolved defaults lacking a formal Phase 0 baseline contract for rounding, refunds, cancellation boundaries, retry policies, and resolution deadlines.
3. Secure D1-to-D2 service-to-service authentication (`Q34`, `03-03 §4`, `ADR 0006 §7`) needed a concrete zero-trust design before `cmd/execution` can safely mount routes in Phase 1.
4. Refunds (`re_`), smart routing/fallback (`BC-02`), provider-independent connectors (`BC-04`), and double-entry ledger interfaces (`BC-05`) lacked finalized machine-readable OpenAPI and CloudEvents schemas.
5. Existing KYC/KYB workflows, unified merchant sidebar + backend authorization, and hard sandbox guardrails (`liveEnabled=false`, `paymentsEnabled=false`) must remain strictly preserved.

## 2. Decisions resolved for Phase 0

### 2.1 Wire representation and status naming (Q1, Q2, Q3, Q4, Q26, Q27, Q29)

| Question | Phase 0 resolution | Contract / enforcement |
|---|---|---|
| Q1, Q2 | `amount_minor` is always a base-10 integer string (`^-?(0\|[1-9][0-9]*)$`) on every JSON/HTTP/CloudEvent boundary and `int64` / `BIGINT` in Go and PostgreSQL. JSON numbers and floats are forbidden (`zp-no-float`). | ADR 0001 §3, `api/openapi/.spectral.yaml`, `internal/platform/money` |
| Q3 | `currency_spec_version` is persisted internally on financial aggregates (`payment_intents`, future `refunds`) and omitted on external HTTP wire contracts unless an audit endpoint explicitly surfaces it. | `internal/platform/money.SpecVersion`, `db/migrations/payment/` |
| Q4, Q29 | `06-01` canonical state and operation names are authoritative. External/HTTP contracts (`execution.v1.yaml`, `public.v1.yaml`, `connector.v1.yaml`, `finance.v1.yaml`) use `lower_case` enum strings (e.g. `requires_confirmation`, `succeeded`), while PostgreSQL and internal Go domain/CloudEvents (`operation_kind`, `environment`) preserve `UPPER_CASE`. | ADR 0001 §2, `internal/payment/app/views.go` |
| Q26 | Keep the 15-digit minor-unit per-transaction maximum (`MaxTransactionMinor = 999_999_999_999_999`) for payment intents and refunds; ledger account balances remain bounded only by signed `int64` overflow checks. | `internal/platform/money.MaxTransactionMinor` |
| Q27 | Idempotency identity rows (`payment.idempotency_registry`) remain strictly append-only / non-deletable (enforced by database triggers and role grants). Full response-body caching remains excluded until a legal data-retention policy is signed off. | `db/migrations/payment/00001_platform_tables.sql` |

### 2.2 Aligned Currency Registry (`iso-2026-12-r1`)

- Supported Phase 0 platform currency registry across Go (`internal/platform/money`), PostgreSQL (`payment.payment_intents`, `payment.payment_operations`), OpenAPI (`execution.v1.yaml`, `connector.v1.yaml`, `finance.v1.yaml`, `mockpsp.v1.yaml`), CloudEvents (`api/events/`), and the TypeScript sandbox (`backend/src/payments/types.ts`) is aligned to:
  - `EUR` (ISO 4217 exponent `2`)
  - `GBP` (ISO 4217 exponent `2`)
  - `INR` (ISO 4217 exponent `2`)
  - `USD` (ISO 4217 exponent `2`)
- `money.SpecVersion` advances to `iso-2026-12-r1`.
- Zero-decimal (`JPY`, exponent `0`) and three-decimal (`BHD`, exponent `3`) currencies remain fail-closed (`ErrCurrency`) until Phase 1+ FX/display formatting contracts add explicit per-currency exponent assertions and migration approval.
- Forward migration `db/migrations/payment/00003_align_currency_registry.sql` updates the PostgreSQL `CHECK` constraints on `payment.payment_intents.currency` and `payment.payment_operations.currency` using `-- zp:contract` annotations.

### 2.3 Exact arithmetic & versioned RoundingPolicy contract (Q28)

- Fail-closed default remains enforced in `internal/platform/money.MulDivExact`: any division/percentage calculation producing a non-integer remainder returns `ErrRoundingPolicyRequired` when no explicit rounding policy is applied.
- For Phase 1+ fee splits, tax allocation, and multi-currency FX conversions in `BC-05` (`cmd/finance`), the governed contract freezes `RoundingPolicy` version **`round_v1_half_even`**:
  - Mode: `half_even` (IEC 60559 / IEEE 754 banker's rounding on exact rational numerators/denominators).
  - Determinism: rounding occurs once at the final minor-unit boundary per ledger leg; intermediate sub-unit remainders MUST be balanced against a designated rounding variance sub-account so every journal remains zero-sum in `currency`.
  - No implicit `float64` conversions are permitted at any stage.

### 2.4 Secure D1-to-D2 Service-to-Service Authentication (`Q34`, `03-03 §4`, `ADR 0006 §7`)

Deployment `cmd/execution` (D2) remains **unmounted** on public/network listeners during Phase 0. Before mounting `/v1/payment_intents*` or `/v1/refunds*` in Phase 1, all D1 (`gateway`) -> D2 (`execution`) and D2 -> D3 (`finance`) / Connector (`BC-04`) internal calls MUST satisfy dual cryptographic verification (`D1ToD2ServiceAuth`):

1. **Transport layer — Mutual TLS (mTLS 1.3):**
   - D2 verifies client X.509 certificate chain against the internal workload trust bundle and asserts an exact SPIFFE SAN (`spiffe://zoikopay.<environment>/workload/d1-gateway`).
   - Connections lacking a verified workload SAN fail closed before reading the HTTP body.
2. **Request-bound signed service assertion (`X-Zoiko-Service-Assertion` or internal `Authorization: Bearer`):**
   - Issued by the authenticated D1 gateway workload signer using `EdDSA` or `ES256` (`alg` allowlisted, no `HS*`/`none`), audience pinned to `zoikopay-d2-execution` (never accepting end-user console tokens directly).
   - Maximum lifetime: `exp - iat <= 60s` (`jti` single-use replay window checked in high-risk paths).
   - Required verified scope claims (mirroring `app.Scope` and PostgreSQL session RLS variables):
     - `iss` (workload issuer matching configured trust root)
     - `sub` (`spiffe://.../workload/d1-gateway`)
     - `aud` (`zoikopay-d2-execution`)
     - `env` (`TEST` | `LIVE` — MUST equal D2's configured `ZP_ENVIRONMENT`)
     - `tenant_id` (`ten_...`)
     - `merchant_id` (`mer_...`)
     - `cell_id` (regional residency cell)
     - `legal_entity_id` (operating entity)
     - `principal_id` (authenticated end-user or API client subject resolved by D1)
     - `client_id`
     - `grant_version` (membership/grant revision evaluated by D1)
     - `correlation_id` and `request_id`
3. **Fail-closed semantics (`02-02 §6.3`, `04-01 §8`):**
   - Missing/unverified mTLS SAN or invalid/expired/wrong-audience assertion -> HTTP `401` (`application/problem+json`, `code: authentication_required`).
   - Valid workload identity asserting an `env` differing from D2's deployment configuration or lacking required scope claims -> HTTP `403` (`code: permission_denied`).
   - Spoofable test headers (`X-Test-Merchant`, body `tenant_id`, caller-injected cell headers) are strictly prohibited outside isolated `*_test.go` unit/integration harnesses.

### 2.5 Refunds, Cancellation & Lifecycle Boundaries (`06-01 §8.3`, Q30, Q32, Q33)

1. **Separate Refund Aggregate (`re_`):**
   - Refunds never reverse or decrement `payment_intents.captured_minor`; they are independent aggregates prefixed `re_` (`re_<32-hex UUIDv7>`), referencing a parent `pi_` intent.
   - Each refund MUST reserve its own immutable `economic_effect_id` (`UUIDv7`) so `BC-05` double-entry ledger postings stay strictly idempotent.
   - Cumulative authorized/pending/succeeded refunds MUST satisfy `sum(refund.amount_minor) <= payment_intent.captured_minor`. Multiple partial refunds are supported up to remaining refundable minor units (`refundable_minor`).
   - State machine (`lower_case` on wire): `requested` -> `processing` -> (`succeeded` | `failed` | `unknown`).
   - CloudEvents schemas finalized:
     - `com.zoiko.pay.payment.refund.requested.v1`
     - `com.zoiko.pay.payment.refund.confirmed.v1`
2. **Cancel vs Refund Boundary (Q33):**
   - `POST /v1/payment_intents/{payment_intent_id}/cancel` applies **strictly pre-capture** (`captured_minor == 0`). Any intent with captured funds returns `409 operation_state_conflict` with guidance to create a refund (`re_`).
   - `cancel` from `requires_payment_method` (including after a retryable decline) is standardized in the Phase 0 API contract and scheduled for `BC-03` reducer table update in Phase 1.
3. **Escalation & Intent Expiry (Q32):**
   - Every effectful operation in `PENDING`/`UNKNOWN` requires a policy-supplied `resolution_deadline_utc`; `BC-03` sweepers open a `payment.recovery_cases` record upon breach rather than guessing a hardcoded timeout.
   - `payment_intents.expires_at` remains optional at intent creation unless mandated by the active `BC-02` policy for the rail/merchant.

### 2.6 Smart Routing, Eligibility & Provider-Independent Connectivity (Q13, Q31, `BC-02`, `BC-04`)

Zoiko Pay builds an **independent** payment orchestration and direct-acquiring connectivity plane with zero mandatory dependency on Stripe, Razorpay, Cashfree, or any competing aggregator:

1. **`BC-02` Eligibility & Smart Routing (`routing_decision`):**
   - Before dispatch, `BC-02` evaluates merchant KYC/KYB standing, cell/currency permissions, instrument capability, risk score band, and cost/availability telemetry to emit a versioned `RoutingDecision` (`policy_version`, ordered `candidate_routes[]` containing primary acquiring/connector profile + ordered fallback profiles, `max_retry_attempts`, and `resolution_deadline_utc`).
   - Governance separation (Q13): Merchant/product preferences map through server-enforced backend permissions; platform acquiring rail routing configuration remains restricted behind governance controls (`routing.read`, `routing.write`).
2. **`BC-04` Connector & Direct Acquiring Boundary:**
   - Normalized CloudEvents (`com.zoiko.pay.payment.attempt.dispatched.v1`, `com.zoiko.pay.provider.outcome.observed.v1`) isolate `BC-03` from raw acquiring/ISO-8583/scheme/local-rail error codes (`PI-INV-21`).
   - `BC-03` never silently retries inside one `operation_id`; each fallback/retry after `PROVIDER_DECLINED_RETRYABLE` or `PROVIDER_NO_EFFECT_PROVEN` (`retry_eligible: true`) advances through an auditable attempt/routing selection within `max_retry_attempts`.
   - Raw PAN/CVV never enter `cmd/execution`, `cmd/gateway`, or PostgreSQL `payment.*` tables; only opaque vault token references (`payment_method_token_ref`) cross `BC-03`/`BC-04` boundaries.
   - `api/openapi/mockpsp.v1.yaml` specifies the deterministic sandbox processor contract (`SANDBOX/TEST` only; simulates synchronous auth/capture/refund, async webhooks, inquiry under `provider_instruction_key`, and unknown-outcome recovery without live banking traffic).

## 3. Compliance & Safety Preservation

- **KYC/KYB:** All existing country verification rules, manual/provider modes, OCR fraud gates, reviewer independence, and audit trails remain untouched.
- **Authorization & Console:** Unified merchant sidebar (9 sections, 47 items) and backend RBAC/tenant isolation remain unchanged.
- **Kill-switches:** `liveEnabled=false` and `paymentsEnabled=false` remain enforced in configuration and code. Live acquiring adapters remain disabled pending licensing, sponsor-bank agreements, and PCI DSS / scheme certification.

## 4. Phase 1 Unblock Checklist

1. Wire `D1ToD2ServiceAuth` (mTLS + signed assertion) before mounting `cmd/execution`.
2. Implement `BC-01`/`BC-02` persistent routing policy evaluation and `max_retry_attempts` enforcement.
3. Add `refunds` PostgreSQL tables + reducer transitions in `db/migrations/payment/` and `internal/payment/`.
4. Implement `BC-04` connector dispatcher & `cmd/mockpsp` server against `connector.v1.yaml` and `mockpsp.v1.yaml`.
5. Implement `BC-05` double-entry ledger engine (`cmd/finance`) consuming `.confirmed.v1` events via `economic_effect_id` and `round_v1_half_even`.
