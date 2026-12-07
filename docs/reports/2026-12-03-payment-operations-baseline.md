# Payment operations baseline and implementation matrix

3 December 2026. Sandbox/SIM/USD only; preserve the KYC implementation and all legacy holds.

Inspected: Product Charter and existing bounded-context/Module 1–2 decisions from the prior document review; `ExecutionService`, evidence reducer, `SimAdapter`, Control eligibility/capability enforcement, Finance posting/corrections/reconciliation, API/BFF routes, generated contract source, payment/channel migrations, EngineWorkspace, PaymentWorkspaces, SandboxTransactions, CardCheckout and regression fixtures.

| Page | Existing backend / persistence | Current UI | Missing / targeted work |
| --- | --- | --- | --- |
| Payments Overview | Latest-100 intent list; operator metrics | Honest latest-100 cards | Full-period aggregation, shared filters and deep links |
| Create Payment | Persisted intents, money/idempotency, eligibility | Minor-unit form and test token selector | Authorized merchant selection, purpose/customer metadata, precision-safe major amounts, explicit scenarios |
| Transactions | Intent, operations, attempts, provider evidence, timeline persisted | Client-side filtering latest 100; detail/timeline drawer | Server filters/sort/keyset pages, operational state, full inspection/linked financial evidence |
| Test Card Checkout | Existing authenticated SIM token flow, WEB_CHECKOUT capability checks | Success/decline/auth/recovery presets, no raw card input | Expiring intent-bound sessions and payment-link checkout reuse |
| Payment Links | Missing | Truthful unavailable screen | Persistent configuration/lifecycle/redemption/history using same engine and eligibility |
| Refunds & Adjustments | Serialized balance reservation, idempotency, SIM dispatch/recovery, ledger; Finance approved reversal records | Generic payment list and command tool | Refund queue/detail/approval policy, reasons/receipts, explicit adjustment UI using existing Finance corrections |
| Routing Policies | Only registered SIM/USD adapter; no policy admin | Truthful unavailable | Draft/versioned deterministic policies, independent activation, explainable decisions and fail-closed supported-provider checks |

Foundation retained: append-only timeline/evidence/financial records; one unresolved effect per payment; evidence-derived status; no blind fallback after unknown outcomes; signed/deduplicated callbacks; operation lookup/recovery; balanced unique-source capture/refund journals; explicit bank settlement/reconciliation separation; backend role and tenant guards.

Plan in requested order: confirm and extend foundation; add full queries and inspection/create/session fields; extend refunds with governed approvals while retaining existing small sandbox refunds and existing correction accounting; add SIM-only versioned routing; implement bounded fixed-amount payment links; run full regressions, browser journeys and ledger/legacy audits. Unsupported currencies/providers, customer-variable amounts, recurring mandates and external acquiring are not to be invented or called complete.
