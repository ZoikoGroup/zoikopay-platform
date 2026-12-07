# Zoiko Pay sandbox backend

The standalone TypeScript backend now supports a complete local test journey: generate test keys, create and confirm a simulated payment, recover an uncertain result, refund part of the payment, receive signed webhooks, reconcile synthetic statements and export draft accounting to a CoreX stub.

All money and bank evidence in this environment are fictional. The dashboard now has an actual-record mode through its Express BFF (4000) to this sandbox API (4100). The console login now supplies a short-lived signed server-to-server identity assertion; the engine independently checks stored workspace membership, so users do not enter sandbox credentials again. Production mode and live keys are disabled.

## Identify the environment before testing

This setup is **Zoiko's local SIM sandbox**, not a Stripe-hosted sandbox. Zoiko `zp_sk_test_` / `zp_pk_test_` keys and `tok_sim_*` values work only with Zoiko's local API. Stripe test credentials and Stripe Checkout are separate; the staging Stripe connector is not registered in the running payment engine. No Stripe connectivity or live acceptance is implied by healthy local services.

Run `npm run sandbox:doctor` from the repository root for read-only frontend/console/API/simulator/identity health diagnostics. It creates no payments, credentials or applications and never prints secrets. A PASS is service health, not full payment verification. `npm run sandbox:audit` performs a separate read-only database integrity audit.

The Docker sandbox does not start the console web servers. Keep these running in two terminals after installing their dependencies:

```sh
# Terminal 1
cd backend
npm run dev
```

```sh
# Terminal 2
cd frontend
npm run dev
```

The dashboard is at http://localhost:5173, the console BFF at port 4000, and the payment API at port 4100. Docker health alone does not mean the dashboard is running. Sign into the console once. The payment workspace uses that verified console session automatically; no separate sandbox password or Stripe API key is entered in the dashboard.

Stripe references: [sandboxes](https://docs.stripe.com/sandboxes), [test data](https://docs.stripe.com/testing), [API and webhook keys](https://docs.stripe.com/keys). Test environments must stay isolated from live data. Never use real cards to test this simulator or paste Stripe secret keys into the console.

## Start the test environment

Install Node 22 and start Docker Desktop. Run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm sandbox:up
pnpm sandbox:keys
pnpm sandbox:demo
```

If pnpm is unavailable, use `npx --yes pnpm@12.23.0` in place of `pnpm`. First startup downloads and builds dependencies. Later starts reuse the Docker dependency layer. No Stripe or Razorpay account is needed for this simulator.

The demo verifies duplicate confirmation, a successful payment, timeout recovery through inquiry, a $15.00 partial refund of a $49.00 charge, balanced draft accounting, synthetic bank matching and independently approved CoreX export.

## Your test keys

`pnpm sandbox:keys` creates two private credentials in `.sandbox/test-keys.json`:

| Integration | Tenant | Merchant |
| --- | --- | --- |
| billing | ten_demo | mer_demo |
| external_merchant | ten_negative | mer_negative |

Each credential contains a `secret_key` beginning `zp_sk_test_`, a `publishable_key` beginning `zp_pk_test_`, and a `key_id`. The two integrations cannot read or change each other's records. Both keys belong to the same key record; revoking that record invalidates both immediately.

The secret key authenticates server-to-server requests through `X-Api-Key`. Keep it on your application's backend. The publishable key can be used with `X-Publishable-Key` at the sandbox payment-method endpoint. It cannot create charges, read payments or issue refunds. Webhook signing secrets are separate credentials.

The private directory uses owner-only permissions, is ignored by Git, and is not copied into Docker images. Key generation reuses existing active credentials and replaces invalid ones. Key listings never return secret keys. These credentials work only with Zoiko's sandbox API; they do not work against Stripe or Razorpay.

## Where an app connects

```mermaid
sequenceDiagram
    participant Buyer as Customer's browser
    participant App as Billing or merchant backend
    participant Pay as Zoiko Pay sandbox
    participant Sim as PSP simulator
    Buyer->>App: Click Pay for an invoice
    App->>Pay: Create intent with secret test key and Idempotency-Key
    Pay-->>App: Payment intent ID
    App->>Pay: Confirm intent with another stable Idempotency-Key
    Pay-->>App: 202 Processing
    Pay->>Sim: Durable operation with stable attempt reference
    Sim-->>Pay: Success, decline, authentication or uncertainty
    Pay->>Sim: Inquire if the result is uncertain
    Pay-->>App: Signed webhook with confirmed evidence
    App-->>Buyer: Show verified result
```

Your backend determines the invoice price and stores the payment intent ID against the order. It must reuse the same idempotency key when retrying the same command. A 202 response means processing, not payment success. Check the payment state or verify the signed merchant webhook before marking the order paid.

For this simulator, pass a documented test token when creating the intent. No raw card number, PAN, CVV or CVC is accepted. A real customer checkout and a real provider adapter are separate integrations.

## Test scenarios

| Token | Result |
| --- | --- |
| tok_sim_success | Successful automatic capture |
| tok_sim_decline | FAILED, with no capture journal |
| tok_sim_timeout_success | UNKNOWN / PROCESSING, then inquiry proves success |
| tok_sim_timeout_declined | UNKNOWN / PROCESSING, then inquiry proves failure |
| tok_sim_requires_action | REQUIRES_CUSTOMER_ACTION until simulated authentication completes |
| tok_sim_conflict | Capture evidence followed by contradictory signed evidence; opens a review case without rewriting success |

UNKNOWN never becomes failure because of a timeout. The worker inquires using the same provider attempt reference and does not create another charge. Its explicit local policy polls once per second for 30 iterations, then opens an unresolved case and leaves the operation unresolved. Subsequent recovery runs can continue inquiry. This is a sandbox policy, not an approved production retry budget.

## API routes

The complete machine-readable contract is served at `http://localhost:4100/openapi.json`. Request schemas generate TypeScript types and runtime validation from `packages/contracts/openapi.yaml`.

| Area | Routes |
| --- | --- |
| Identity and mode | GET /v1/me, GET /v1/sandbox |
| Test keys | GET/POST /v1/api_keys, DELETE /v1/api_keys/{id} |
| Test method | POST /v1/payment_methods, body `{ "scenario": "success" }`, publishable key |
| Payments | POST/GET /v1/payment_intents; GET /v1/payment_intents/{id} |
| Payment commands | POST /v1/payment_intents/{id}/confirm, /cancel, /complete_authentication |
| Evidence | GET /v1/payment_intents/{id}/timeline; GET /v1/operations/{id}; GET /v1/events |
| Refunds | POST /v1/refunds; GET /v1/refunds/{id} |
| Webhooks | POST /v1/webhook_endpoints; GET /v1/webhook_deliveries; POST /webhooks/providers/sim |
| Finance | GET /v1/finance/journals, /balances, /exceptions, /sandbox_files; POST /v1/finance/imports, /reconcile |
| Settlement proof | GET /v1/payment_intents/{id}/settlement |
| Reviews | GET /v1/cases; POST /v1/cases/{id}/resolve; POST /v1/finance/exceptions/{id}/resolve |
| Corrections | POST /v1/finance/corrections; POST /v1/finance/corrections/{id}/approve |
| CoreX stub export | POST /v1/finance/corex_batches; POST /v1/finance/corex_batches/{id}/approve, /send |

Payment creation requires `merchant_id`, `amount_minor` as a positive integer string, `currency: "USD"`, `external_reference` and `payment_method_token`. Creation, confirmation, cancellation, authentication completion and refund commands require an `Idempotency-Key`. Confirm, cancel and authentication completion accept `{}`. Saved responses are replayed for the same command and key; reusing a key with changed parameters returns 422. Payment idempotency records are retained without automatic expiry in this pilot.

A refund body contains `payment_intent`, `amount_minor` and `reason`. Pending and unknown refunds reserve the amount; concurrent requests cannot exceed the refundable balance. The original intent remains SUCCEEDED after a refund.

Key creation and webhook endpoint registration return their secrets once. Financial imports deduplicate by file hash; journal postings, corrections and exports have their own durable business identifiers. These routes are not a Stripe-compatible API clone.

## Webhooks

Run this in another terminal before the payment demo:

```sh
pnpm sandbox:webhook
```

It registers a local receiver, stores its signing secret privately in `.sandbox/merchant-webhook.json`, verifies signatures and records received test events in `.sandbox/merchant-events.ndjson`. The Docker sender connects to `host.docker.internal:4200`; the sample receiver binds that host port for Docker access.

Both provider and merchant hooks use `X-Zoiko-Signature: t=<unix-seconds>,v1=<hmac-sha256>`. The signed material is `<timestamp>.<exact raw request body>`. Reject a timestamp outside five minutes and verify the signature before using the JSON. Merchant consumers must deduplicate `event_id` before updating an order. Delivery retries use a fresh timestamp and stop after five sandbox attempts; inspect `/v1/webhook_deliveries` for failures.

Webhook destinations are restricted to configured local origins. Redirects are refused. Provider inboxes deduplicate authenticated event IDs. Invalid signatures or malformed payloads are retained by hash, so untrusted card data is never saved as raw webhook evidence.

## Accounting and reconciliation

The implementation uses the build plan's draft accounts. Captures debit PSP receivable and credit merchant payable; refunds reverse that economic direction. Confirmed evidence is required before posting. Every journal has a unique effect key, balanced entries checked at commit, source evidence and a trace ID. Entries cannot be edited, deleted or truncated.

All journals carry `DRAFT_SANDBOX`; Finance has not signed the production oracle. Proposed corrections create reversal journals only after approval by another Finance approver. Exports also require a second person and receive idempotent acknowledgements from the CoreX stub.

Finance can fetch `/v1/finance/sandbox_files` for synthetic files covering currently unmatched economic facts, then POST each returned file to `/v1/finance/imports`. PSP matching requires the operation, amount, currency, kind and accounting fact to agree. Bank matching requires a matching payout reference, amount, currency and a three-business-day date window. BANK_RECEIVED is derived from matches and labelled SYNTHETIC_SANDBOX; it cannot be set by an API command.

Reports must describe complete synthetic payout batches. Once a payout journal seals a batch, additional instructions need a new batch identifier. Bad or duplicate lines create reconciliation exceptions. Corrected files retain the original evidence; `/v1/finance/reconcile` can match stored lines after their journal arrives. Recording a review resolution never manufactures payment or bank evidence.

## Local services and accounts

| Service | Port |
| --- | --- |
| API | 4100 |
| PSP simulator | 4101 |
| CoreX stub | 4102 |
| PostgreSQL 16 | 55433 |
| Keycloak | 8181 |
| Temporal / UI | 7243 / 8243 |
| Optional merchant receiver | 4200 |

Demo users: `admin`, `viewer`, `finance`, `approver`, `ops`, `other`. Their development password is `pilot-local-demo`. Membership and role come from PostgreSQL, not token role claims. The local password grant exists for CLI testing; production browser login requires approved Zoiko iD / PKCE configuration.

The previous stack uses ports 4000/5173 and PostgreSQL 18 on 55432. Its source and data are preserved. Run `pnpm sandbox:down` to stop the sandbox without deleting its volumes.

## Verify and extend

```sh
pnpm pilot:lint
pnpm pilot:typecheck
pnpm pilot:test
pnpm pilot:test:integration
pnpm sandbox:demo
pnpm sandbox:recovery-test
pnpm sandbox:audit
```

The recovery smoke test deliberately kills only the sandbox worker after a persisted UNKNOWN result, restarts it, and verifies inquiry recovery with exactly one simulator charge.

Integration tests use isolated PostgreSQL 16 containers and real HTTP simulator/stub servers. The Docker demo additionally exercises actual Temporal workflows. The worker is durable across restarts because operation IDs, provider instruction references, inboxes, outboxes and workflow history persist.

Scope limits: this is the fictional, one-cell backend pilot from Build Plan #2, not the whole production payment company. Live provider adapters and credentials, production approval gates, signed financial rules, approved commercial pricing, production operations, real bank connectivity, public customer checkout and frontend cutover remain separate work. The backend does not bypass a blocked provider account or provide banking authorization.

References for the test-key and developer experience: [Stripe testing](https://docs.stripe.com/testing), [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests), [Razorpay API keys](https://razorpay.com/docs/payments/dashboard/account-settings/api-keys), and [Razorpay webhook validation](https://razorpay.com/docs/webhooks/validate-test). Implementation decisions and pending contract mappings are recorded in [ADR 0007](../adr/0007-typescript-replacement-pilot.md).

`pnpm sandbox:audit` reads every stored sandbox transaction in a consistent read-only database snapshot. It checks provider evidence, duplicate charges, refund reservations, money totals, balanced journals and export acknowledgements. The complete report is saved privately at `.sandbox/transaction-audit.json`; pending queues and review items are reported separately from invariant failures.


## Own simulator and operational controls (2026-11-25)

The owner selected Zoiko's own simulator. No external provider credentials are needed for this stage. `GET /v1/sandbox` returns the thirteen supported scenarios and SIM v2 capability descriptor; `GET /v1/providers/health` checks the simulator over HTTP. `GET /v1/readiness` reports live **NO_GO**. The SIM registry advertises automatic capture, authentication, inquiry and refunds only. Manual capture, void, disputes and payouts are future capabilities, not working provider operations.

Use `tok_sim_pending`, `tok_sim_provider_unavailable` or `tok_sim_network_interruption` to exercise ambiguous results. Pending resolves on the third inquiry; unavailable is proven failed by inquiry; disconnect persists a simulated success before cutting the response. The same instruction reference is always reused. Duplicate, delayed, out-of-order and invalid-signature webhook tokens test callback handling. Refund requests optionally accept `simulation` from the documented refund scenario enum; omitted means success. These scenarios never charge a real account.

`GET /v1/sandbox/execution_control` shows the tenant new-charge control. A human merchant admin or operations approver may POST `{"enabled":false,"reason":"Operational investigation"}`. Re-enabling requires the human `payops_approver` role (local user `ops`). New tenants start disabled. Existing fictional demo tenants are explicitly enabled by migration. The control is checked before new charge dispatch; it cannot recall an already sent instruction. Inquiry, evidence ingestion and refunds remain available for recovery. It is not a switch for every financial operation or production activation.

Database-backed fixed-minute request budgets apply across API instances: 6,000 unauthenticated socket-IP requests and 3,000 authenticated principal requests per minute in this local sandbox. Exceeding a budget returns 429, `Retry-After: 60` and a trace ID. Forwarded-IP headers are not trusted. These local limits do not constitute production DDoS protection. Old operational counters expire after 24 hours; financial history is never deleted. Human operations/finance users can GET `/internal/v1/metrics` for tenant-scoped database counts; this is not a production alerting system.

Finance exports now require `POST /v1/finance/corex_batches` with `{"business_date":"YYYY-MM-DD"}` (UTC journal date). Missing or invalid dates fail validation. Only reconciled journals for that date can be reserved, independently approved and sent. Any unresolved **blocking** reconciliation exception in the tenant stops new exports; duplicate-file informational cases are nonblocking. Approval and sending recheck eligibility, with database guards as well as service checks. A prior remote ACK is recovered using the same batch and payload hash, never a new export.

Missing bank receipts and overdue settlement cases are assigned to `queue:finance`, deduplicated and recorded in immutable exception history. Finance users can POST an empty JSON body to `/v1/finance/exceptions/{id}/claim`. Correct bank evidence closes missing/late cases; manual resolution does not create a bank match. Existing journal and acknowledged export history is retained. Unacknowledged legacy batches without a business date are refused.

Local CoreX stub dispatch holds a bounded Finance transaction/control lock during its HTTP exchange. A production dispatch outbox, fine-grained blocker policy, signed financial rules, complete operator replay workflows and dashboard connection are still pending. See [implementation plan](enterprise-implementation-plan.md) and [verification report](../reports/2026-11-25-enterprise-sandbox-controls.md).

## Stripe screenshot comparison and console navigation (2026-11-25, before actual-record connection)

This section records the earlier UI discovery change. The actual-record connection below supersedes its fixture/disconnected status descriptions.

The owner supplied 29 distinct photo files (some repeated as attachments). All visible screens were compared with current console routes and the separate sandbox API. Reference photos are design/product evidence, not authorization to access the Stripe accounts shown. No account identifiers, contact details or credentials from the photos were imported.

| Screenshot area | Existing Zoiko capability | Console destination / remaining work |
| --- | --- | --- |
| Home, gross volume, balance, reporting | Scoped TEST dashboard fixtures | Existing Dashboard, Reports and Analytics retained; not connected to the payment engine |
| Balances, payouts, transactions | Console fixture views; separate sandbox ledger/payment engine | Existing Funds & Payouts and Transactions retained; add-funds, send, issuing and real payouts remain unavailable |
| Customers | Masked email on scoped console payment records; no customer service | New `/customers` shows paginated payment contacts, explicitly not unique customer accounts; no customer mutation or saved-payment feature |
| Product catalog, create product, one-time/recurring pricing | No catalog/price service | New `/catalog` discovery view with All products, Features, Coupons, Shipping rates, Tax rates and Pricing tables; unavailable services have empty states, not invented records or successful creation |
| Invoices, subscriptions, simulations and migrations | No invoice/subscription scheduler | New `/billing` discovery views; existing recurring-payment fixture view retained; no automatic renewals or tax calculation claimed |
| Workbench overview, API keys, webhooks | Console masked examples; actual test keys/webhook engine exist separately | Developer overview, `/developers?view=keys` and `?view=webhooks`; source labels and connection warning retained; no secret retrieval/rotation introduced |
| Workbench events and logs | Sandbox event/audit APIs exist; console feed adapter absent | `?view=events` and `?view=logs` explicitly say feed not connected; permitted users can navigate to console activity/audit |
| API reference, SDKs, browser components, CLI | OpenAPI and repository test scripts | Local contract link and setup guide; no published SDK, browser checkout component or interactive CLI claimed |
| Account picker, other accounts, organization/separate-account creation | Console has an authorized merchant scope list; no tenant provisioning | Searchable merchant-scope picker uses only the existing server-issued scope list; it does not switch tenants or create accounts |
| Switch to sandbox, create/manage sandboxes | One local own-simulator pilot; live disabled | Sandbox Guide explains actual scope; existing environment authorization retained; no multi-sandbox provisioning or automatic live activation |
| Getting-started/product-selection wizard | Backend runbook and demo scripts | Setup Guide describes test integration steps; no fake wizard completion or live onboarding |
| Connect, Treasury, Apps, Tax, Link/Profiles | No equivalent complete services | `/apps` contains explicitly unavailable discovery views for Apps, Connected accounts, Treasury, Tax and Profiles; related onboarding/balance links remain permission filtered |
| Personal details/settings | Existing verified console session and settings | Existing Settings retained; no screenshot profile or external Google-account linking imported |

Photo coverage: `5.20.32` shows the developer menu; `5.20.33` variants show catalog, customer and transaction views/product pricing; `5.20.34` variants show home/balances and repeats; `5.20.35` variants show account creation and setup recommendations; `5.20.36` variants show subscription/product views and account/sandbox menus; `5.20.37` variants show personal settings, customers and Workbench; `5.20.38` shows the account picker. Duplicate photographs map to the same capability rows.

The navy/green design, expandable navigation, route guards, fixture badges and source distinctions remain. New routes use existing permissions; no backend financial commands, migrations, credentials or live settings were changed. The earlier backend audit defects remain open and are not repaired by this UI work.

Official research: [Workbench](https://docs.stripe.com/workbench), [Sandboxes](https://docs.stripe.com/sandboxes), [Products and prices](https://docs.stripe.com/products-prices), [Billing](https://docs.stripe.com/billing), [Customers](https://docs.stripe.com/api/customers), [API keys](https://docs.stripe.com/keys), [Connect](https://docs.stripe.com/connect). Stripe documentation describes Stripe capabilities; their presence here is a comparison, not evidence those services have been implemented in Zoiko Pay.


## Actual-record console connection (2026-11-25)

The owner selected actual sandbox records only. `backend/src/config.ts` defaults `WORKSPACE_MODE=sandbox-engine`. The UI follows the server-issued `/api/v1/me.workspaceMode`; client query parameters cannot enable fixture fallback. Existing fixture code is retained for explicit legacy development/tests (`WORKSPACE_MODE=fixtures`), not silently selected when the engine is unavailable.

1. Start the sandbox and console normally. The existing frontend is at 5173, BFF at 4000, engine at 4100 and pilot identity realm at 8181.
2. Sign in to the console with your existing console account.
3. The payment workspace uses your existing verified console session automatically; do not enter a second sandbox username/password. Workspace Settings can select another tenant only if both systems approve your access.
4. The BFF signs a short-lived, tenant-bound assertion of your own console identity. The engine checks the signature and resolves a separate persisted membership. The browser receives only subject, tenant, role and expiry. Roles are never taken from browser fields or assertion claims. Unknown accounts and unauthorized tenants are denied rather than mapped to a shared admin. Encrypted local sessions preserve valid console sign-ins across restarts; logout ends further gateway access. See the November 30 one-login section below for the local-only trust model.
5. Use the sidebar to read actual records and select available sandbox actions. Both console permission and the sandbox backend's permission must permit each request. A Finance approver must still approve another user's export/correction; changing a UI label never changes the authenticated actor.

Server endpoints: GET `/api/v1/engine/session`, GET `/api/v1/engine/capabilities`, POST `/api/v1/engine/connect`, POST `/api/v1/engine/disconnect`, and the allowlisted `/api/v1/engine/proxy?path=...`. The caller cannot supply arbitrary destinations, upstream authorization, API keys or tenant headers. HTTP is permitted only for explicit loopback addresses; configured remote destinations require HTTPS. This password-grant connection is local development only; startup refuses production with this mode. Production session storage and approved browser OIDC/PKCE remain pending.

In actual-record mode, old business/notification/search/screen/IAM fixture endpoints are blocked at the BFF. The UI does not mount their legacy views, fetch fixture notification badges or show fictional account scopes. Each page is either wired to an existing sandbox API or explicitly unavailable. Operational views currently expose inspectable backend records and action forms; they are not full Stripe-style polished dashboards or full-history aggregates.

| Sidebar destination | Actual source / availability |
| --- | --- |
| Dashboard, Transactions | `/v1/payment_intents`, at most 100 current returned records; no invented totals |
| Activity Feed, Events | `/v1/events` |
| Create Payment | Intent create/confirm/cancel/authentication commands with stable idempotency keys; worker proves the final outcome |
| Refunds & Adjustments | Actual payment references, refund creation and refund retrieval |
| Balances & Accounts | `/v1/finance/balances`, draft ledger balances, not a real available-funds promise |
| Settlements | Actual `/v1/finance/journals`; synthetic bank/PSP evidence only |
| Reconciliation, Exceptions & Reviews | Actual `/v1/finance/exceptions`, import/reconcile/claim/resolve commands |
| Finance actions | Correction propose/approve and dated CoreX batch create/approve/send; existing backend controls retained |
| Fraud & Risk | `/v1/cases`; no risk-scoring/rule engine claimed |
| API Keys | Actual key metadata, create once and revoke; newly generated secrets appear only in the command reply |
| Webhooks | Actual delivery records and endpoint registration |
| Logs, Audit Trail | Actual persisted sandbox `/internal/audit`, requiring both console audit permission and upstream operator role; not raw application log streaming |
| Reports, Analytics, Exports | Actual operator metrics; scheduled/custom report services remain unimplemented |
| Service Health, Super Admin | Actual `/v1/providers/health`; no fixture platform-wide business statistics |
| API & Developer, Sandbox Guide, Setup Guide, Settings, Release Gates | Actual sandbox configuration/readiness or connection status; not sandbox provisioning, live activation or signed release approvals |
| Customers, Product Catalog, Billing Overview, Invoices, Subscriptions | No corresponding sandbox business APIs; explicitly unavailable, no demo record fallback |
| Payment Links, Recurring Payments, Disputes & Chargebacks, Compliance & Policies | Corresponding business services not implemented; explicitly unavailable |
| Routing Policies, Provider Connections, Payouts, KYC / KYB, Entities & Accounts | Corresponding administration/execution APIs not implemented; explicitly unavailable |
| TOKs, Apps & Extensions, Users & Permissions, Exceptional Access | No corresponding sandbox service APIs; explicitly unavailable |

Actual application data is labelled `sandbox-service` / ACTUAL SANDBOX DATA, never `live-service` or a bank-confirmed balance. Error, permission and disconnected states do not substitute fixture data. The earlier critical backend audit findings remain open; connecting views does not repair them or authorize live money.

Verification: console-to-engine boundary tests cover authentication, fixed tenant binding, origin checks, allowlists, expiry, both authorization layers, token non-disclosure and offline/no-fallback behavior. Frontend tests cover actual records, connection errors, pending results, idempotent retry and suppressed fixture calls. `node scripts/pilot/console-smoke.mjs` exercises the real running BFF, both identity realms, actual payment create/confirm/retry, worker outcome, Finance reads and Developer reads. It creates one fictional sandbox payment; it does not reconcile or export that payment automatically.

Run `pnpm sandbox:console-test` for the running console connection smoke check. Final verification for this increment: 119 console backend tests and 61 frontend tests passed; lint, typecheck and builds passed. The real console smoke verified payment creation/confirmation/idempotency, Finance and Developer reads and denial of fixture/audit bypass. No browser visual pass or production acceptance is claimed.

## Persisted merchant onboarding

See [Merchant KYC sandbox](MERCHANT_KYC.md) for application, document, review and eligibility workflows. Verification is mocked and never authorizes live payments.


## Sandbox setup verification — 30 November 2026

The local investigation found the Docker payment API, simulator and sandbox identity healthy while both console web processes were stopped. The console backend (4000) and Vite frontend (5173) were restored using their existing configuration. `sandbox:doctor` now checks all five services and explicitly reports Stripe NOT_INTEGRATED independently of local health. The UI identifies the active provider as ZOIKO SIMULATOR and Provider Connections states that Stripe is disconnected. `/v1/sandbox` includes the explicit `zoiko-local-sim` environment identifier and disconnected Stripe status.

Verification: 38 unit/diagnostic tests (including seven offline Stripe connector boundary tests), 78 disposable-database integration tests and 101 frontend tests passed. TypeScript builds, frontend production build, lint and module boundaries passed. The running-console smoke created/confirmed one fictional payment and checked idempotency, actual-record Finance/Developer access, fixture blocking and permissions. The read-only transaction audit found no financial invariant failures. Stripe test credentials were confirmed not configured by the owner; no real Stripe API or webhook integration test was performed. The staging connector is still not registered as a payment adapter or API. Live execution remains disabled.


## One console login for sandbox workspaces — 30 November 2026

The old two-form connection is replaced in the local server by signed gateway delegation. Console authentication remains Keycloak-backed. Every engine handoff includes a namespaced `console:<subject>`, exact tenant, audience, issuer, issue time, expiry (60 seconds) and unique assertion ID, signed with a private 32-byte key. No role is trusted from the assertion: Control resolves the identity's persisted membership on every request. The BFF also checks current console permissions and tenant scope. Normal pilot-realm bearer tokens cannot impersonate console-prefixed subjects. Tokens and keys stay server-side; no passwords are retained or forwarded.

`sandbox:up` initializes `.sandbox/console-session.key` with owner-only permissions before Compose. A root-only initialization container copies it into the private runtime volume, owned by the unprivileged API UID; the API mounts that volume read-only. The BFF independently reads the same private host key. The key is ignored by Git and excluded from Docker image context. Missing/unsafe keys fail closed. This local trust arrangement does not enable production or live payments.

Migration 0019 creates explicit fictional identity memberships. Merchant owner/operations/developer/finance accounts use their declared Northwind tenant; the merchant viewer uses Alder. Internal operations/compliance/finance identities have explicit database grants for the local workspaces. Super Admin, unknown identities and unassigned users receive no automatic payment membership. Merchant-operations engine privileges are additionally restricted by the console permission allowlist. Existing demo payments and KYC evidence stay in their original tenant; they are not copied into another merchant's workspace.

Workspace Settings can switch only to an approved tenant, without another password. Stored connections from the former separate-login flow are ignored when selecting the current console user's default workspace. Signing out destroys the console session and stops further gateway requests. An already-issued server-only assertion has at most its remaining 60-second lifetime; this is not a production revocation service.

The identity server's local direct-password CLI remains available for API-only scripts. The browser no longer shows that secondary login form. The existing legacy connect route remains testable when the local delegation key is explicitly absent in test app configuration; the real development server always initializes its private key. An unmapped account is shown an access/retry message rather than a password request.

Validation: 161 console-backend tests, 101 frontend tests, 79 API/database integration tests and 38 unit/diagnostic tests passed. Coverage includes signature/tenant mismatches, expired assertions, fake role claims, prefixed-subject spoofing, anonymous access, unassigned accounts, safe key files and unchanged payment/KYC permissions.
