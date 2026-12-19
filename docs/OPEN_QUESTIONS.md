# Open questions

Each question records a conflict or gap in the specs. Code follows the
"Proposed" answer until an owner decides; the decision then goes into an ADR.

**Payments review (closed 2026-11-16):** the owner approved Payments `251e46e`
and confirmed that **Q29–Q34 stay open** as owner decisions. Until each is
decided, the conservative "Proposed" behaviour stays in force: no invented event
names (Q30), retry limits (Q31), escalation times or default expiry (Q32),
cancellation rules (Q33) or authentication mechanism (Q34). Q1 and Q26–Q28 are
also still open.

| # | Question | Sources in conflict | Proposed | Needed by | Owner |
|---|---|---|---|---|---|
| Q1 | Is `amount_minor` a JSON string (`"1999"`) or a JSON integer (`1999`)? | 02-05 and 02-06 say string; 02-01, 01-05, 01-09 and 04-10 examples show integer | String (ADR 0001 §3) | M2 OpenAPI | CTO, Payments |
| Q2 | Is money stored as `BIGINT`/`int64` or `NUMERIC(38,0)`? | 02-05 says NUMERIC(38,0); build prompt says int64 | `int64` with an API maximum (ADR 0001 §3) | M1 money | CTO, Financial Engineering |
| Q3 | Does 02-05's `currency_spec_version` field go on every Money value on the wire? | 02-05 shows it on Money; other specs omit it | Not on the wire for the pilot; stored with the intent | M1 money | Payments |
| Q4 | Status-name drift: 04-01 `requires_action` vs 06-01 `requires_customer_action`; 01-03 intent states `CREATED`/`CAPTURED`/`AUTHORIZED` | 04-01, 01-03 vs 06-01 | 06-01 wins (ADR 0001 §2) | M2 | Payments |
| Q5 | Separate logical databases per deployable, or one database with a schema and a role per context? | 03-03 §5.1 | Schema plus role per context (ADR 0002 §2) | M1 | CTO, Security |
| Q6 | Is a PostgreSQL outbox relay acceptable instead of a durable broker for the pilot? | 03-03 §5.1 vs build prompt | Yes (ADR 0002 §3) | M1 | CTO |
| Q7 | BC-02 is listed as "A/D" in 03-02. 03-03 proposes ADR-03: D is the only policy authority and A and B only enforce. Has the Architecture Board signed it? | 03-02 vs 03-03 | Follow 03-03 | M4 | Architecture Board |
| Q8 | Which market, PSP, payment method and merchant cohort is the pilot? | 03-02 §14 P0 gaps | Unknown; mock PSP only until G0/G2 | M5 | Legal, Partnerships |
| Q9 | What S3-compatible store is approved for evidence objects, now that MinIO community images are withdrawn? | Build prompt names MinIO | Frozen `bitnamilegacy/minio` locally only | M6 | Platform |
| Q10 | 04-03 uses merchant prefix `mrch_` (e.g. `/v1/merchants/mrch_example_001`); every other spec uses `mer_`. No spec defines a refund prefix. | 04-03 vs the v3.0 Gap Analysis, 02-05, 02-09, 04-06, 03-06, 06-01 and wireframe 07 | `mer_` (majority, incl. 06-01); 04-03 to be corrected. `re_` for refunds (ADR 0001 §6) | M2 | Payments, Integrations |
| Q11 | sqlc cannot run with zero modules or a module with no queries. Is it acceptable that `make gen` skips sqlc until a module has its first query? | Founder brief asks for sqlc wired with empty placeholders | Yes; `make gen` prints "skipped" | M1 | Engineering |
| Q12 | Persona codes differ: the Business Requirements screens use `PAY-OPS`, `PAY-FIN`, `PAY-COMP`, `PAY-RISK`, `PAY-SEC`, `MER-OWNER`, `MER-OPS`, `MER-FIN`, `MER-DEV`, plus `PAY-PROD`, `QA`, `PAY-QA`, `CTO`, `AUD-RO`, which have no 02-02 equivalent. 02-02 uses `POR`, `PFIN`, `PCOMP`, `PRISK`, `PSEC`, `MOWN`, `MOPS`, `MFIN`, `MDEV`, … | 01-05 §07 vs 02-02 | Console enforces 02-02 codes; BR codes are shown on screen specs only. Map PAY-OPS→POR, PAY-FIN→PFIN, PAY-COMP→PCOMP, PAY-RISK→PRISK, PAY-SEC→PSEC, MER-*→M*. Define PAY-PROD, QA, CTO, AUD-RO in 02-02 | Console screens 001, 006, 009, 014 | Product, Security |
| Q13 | No 02-02 persona is given routing access, so the Routing item (ZP-BRW-006) is hidden for everyone | 02-02 vs 01-05 (006 personas PAY-PROD, PAY-OPS, PAY-COMP) | Grant `routing.read` once Q12 maps PAY-PROD | Console 006 | Product |
| Q14 | Settlement batch states (`RECONCILED`, `AWAITING_EVIDENCE`, `EXCEPTION`) shown on the Overview are console fixture vocabulary; the 09-series reconciliation specs that own them are not supplied | Missing 09-03 … 09-12 | Replace when the specs arrive | Console 009 | Financial Engineering |
| Q15 | Console-only identifier prefixes: `xa_` (exceptional-access grant), `ben_` (beneficiary, from the 04-05 example), `po_` (payout, from the 04-05 example), `ten_`, `cell_` | ADR 0001 §6 lists pi_, op_, re_, mer_ only | Add `po_`, `ben_` to ADR 0001 §6; `xa_` stays console-internal. **`ten_` (2026-11-25):** now used by BC-01 `merchant.tenants` as `ten_` + UUIDv7, proposed in ADR 0001 §6 pending approval | M2 | Payments, Security |
| Q16 | Brand colours: Business Requirements §07 specifies "Zoiko Pay official navy/green"; the console brief mandates black and white only | 01-05 §07 vs console brief | Black and white, as the brief requires | Console | Brand, Product |
| Q17 | ZP-BRW-001 is a requirements-traceability "control center", not an operations dashboard; the console brief calls the dashboard "Control Center" | 01-05 §07 vs console brief | Overview is the dashboard; 001 is a separate, not-yet-built screen under QA & Release | Console | Product |
| Q19 | Can Super Admin request exceptional access? 03-05 §10.1 lets Super Admin coordinate; 02-02 names only PSUP as requester (approver PSEC) and PSRE/PSEC for break-glass | 03-05 §10.1 vs 02-02 §3, WF-007, WF-011 | No: Super Admin sees counts of grants only (ADR 0004) | M4 | Security |
| Q20 | Maximum duration of exceptional access is not given ("Max scope + TTL") | 02-02 §3 | Support JIT 4 hours, break-glass 2 hours, no extension (new request instead) | M4 | Security |
| Q21 | How long an unapproved request stays open, and how soon a review is due | 03-05 §10.2 | Request lapses after 30 minutes; review due within 2 business days | M4 | Security |
| Q22 | Which ticketing system supplies ticket and incident ids, and how merchant consent (WF-007) is recorded | 02-02 WF-007, WF-011 | Free-text ticket id with a fixed format until a system is chosen; consent reference stored as text | M4 | Support, Legal |
| Q23 | 02-02 lists a DPO and PAUD for export and access review, but neither is a persona in the register | 02-02 §3 | PSEC covers both in the pilot | M4 | Security, Privacy |
| Q26 | What is the maximum amount of a single transaction? | Q2 ("int64 with an API maximum"); 02-05 (explicit maximum magnitude) | **Provisional (owner decision 2026-11-16): 15 digits in minor units per transaction**, `BIGINT`, overflow-protected. Does not apply to balances, ledger totals or aggregates. ADR 0005 §3 | Before Payments goes live | CTO, Financial Engineering |
| Q27 | How long are idempotency records retained, and when may full responses be stored? | 04-08 §6.2 proposes "≥ 30 days", pending approval | Identities (scope, key digest, fingerprint, operation) are **never deleted**; enforced by trigger and grants. Only status and resource reference are stored; full response bodies wait for an approved retention policy. ADR 0005 §5 | Before Payments goes live | Payments, Finance, Legal, SRE |
| Q28 | Which rounding policies (02-05 §2.3: HALF_EVEN, HALF_UP …, per basis) are approved? | 02-05 requires a versioned, approved RoundingPolicy | None approved: arithmetic is exact and any result needing rounding returns `ErrRoundingPolicyRequired`; posting is blocked. ADR 0005 §3 | Before fees, FX or allocations | Finance |
| Q29 | Wire casing of status and enum values: 04-02 §5.1 requires UPPER CASE in the OAS contract; ADR 0001 §2 and 06-01 §11.2 use lower case on the wire | 04-02 §5.1 vs ADR 0001 §2, 06-01 §11.2 | Lower case (ADR 0001); internal events and the database use upper case. Needs an API Council decision (06-01 DEC-09) | Before any external API release | API Council |
| Q30 | The 04-06 registry has no event for an intent becoming FAILED, CANCELED or EXPIRED, for a cancel request in flight, or separate command types for capture and void | 04-06 §5 registry vs 06-01 §5 | Capture and void travel as `payment.attempt.requested.v1` with `operation_kind`; terminal outcomes are only in the transition audit until the registry adds events. No event names invented (ADR 0006 §5) | Before BC-09 notifications | Payments, Event Platform |
| Q31 | 06-01 allows a retry after a retryable decline "within policy budget" but no budget is defined | 06-01 §5.1 | BC-03 counts nothing; BC-04/BC-02 classify retryable vs final (and `retry_eligible` for no-effect proofs) | Before pilot | Payments, Risk |
| Q32 | How long may an operation stay PENDING/UNKNOWN before a recovery case opens, and is there a default intent expiry? | 06-01 §12 ("inherit approved 02-04 and partner contracts; do not invent") | No defaults: the escalation horizon must be configured; intents expire only if the merchant sets `expires_at` (ADR 0006 §6) | Before pilot | SRE, Payments, PSP |
| Q33 | Can an intent in REQUIRES_PAYMENT_METHOD (e.g. after a retryable decline) be canceled? The 06-01 §5 matrix has no such transition | 06-01 §5.1 vs 04-02 §6.4 | Refused (409) until the matrix adds it; the intent can still expire via `expires_at` | Before pilot | Payments |
| Q34 | How does D1 authenticate to D2's private payment command API (mTLS, signed service token), and how are tenant/merchant/cell claims carried? | 03-03 §4 "A caller identity plus tenant/merchant/legal-cell claim required" | Not built; the payment HTTP handler requires an Authenticator and is not mounted in `cmd/execution` (ADR 0006 §7) | M4 | Security, Platform |
| Q35 | (a) No spec defines tenant lifecycle states (e.g. suspended or closed tenants), although 02-02 §2.3 requires an active membership and live grant. (b) 04-03 §4 marks the merchant states as "Proposed canonical states" and gives no transition rules for SUSPENDED and CLOSED (for example, whether CLOSED is final) | 01-03 "tenant", 02-02 §2.3 vs 04-03 §4 | `merchant.tenants` has no status column. `merchant.merchants.status` accepts the eight 04-03 states (upper case); the database fixes identity, tenant and environment and requires revision +1 per update, but enforces no transition graph until the BC-01 reducer is specified | Before tenant suspension or merchant onboarding | Product, Compliance |
| Q36 | Tenant memberships hold the merchant personas only. How are platform-staff grants (POR, PFIN, PRISK, PRECON, PCOMP, PSEC, PIAM, PSRE, PSUP, PPSP, SUPER_ADMIN) stored and scoped, given 02-02 "No default cross-tenant search" and that no tenant, legal-entity or environment boundary may be bypassed, even by super administration? Also: are invitations (TENANT.USERS.INVITE, "Invitation TTL") and pending maker-checker requests stored by BC-01, and is "never grant above delegator" checked in the database or only in the application? | 02-02 §0.3 (boundaries), §01 (cross-tenant search), §3 Identity/Tenancy register; 03-05 §10.1 | `merchant.memberships` (2026-11-25): one approved, effective grant per row, keyed by the verified (issuer, subject); maker ≠ checker ≠ member enforced by CHECK; revocation final; forced tenant RLS plus a SELECT-only policy for the caller's own active grants. Staff grants, invitations and the delegator rule are not built; the console keeps its in-memory directory until they are. **Lead (2026-11-25): follow 02-02 and 03-05; where they are silent, choose the safest option. Answered item by item in [Q36 decisions](#q36-decisions-2026-11-25) below** | Before the Go principal resolver (plan step 5) | Security, Product |
| Q37 | Which HTTP status and trace behavior apply when the gateway authenticates requests (plan step 6), where 02-02 §6.3, 03-05 and 04-01 leave choices open? | 02-02 §2.3, §6.3; 04-01 §8; 03-05 §6.2 | Answered item by item in [Q37 decisions](#q37-decisions-2026-11-25-request-authentication-and-response-codes) below; defaults pending lead review | Before the gateway serves real traffic | Security, API Council |
| Q38 | Where does the business audit log live, and how do other deployables write to it? (Raised as question 9 of the authentication plan; not the same as Q9 above, which is about the S3 evidence store) | ADR 0005 §6 "Business audit belongs to governance"; 03-03 `evidence-audit` in D; 03-05 §14; 04-06 has no audit event | **Decided, lead said choose the best place (2026-11-25).** Answered item by item in [Q38 decisions](#q38-decisions-2026-11-25-audit-log) below | Plan step 7 | Security, Compliance |
| Q39 | How does the admin console get roles and scope from merchant.memberships instead of its in-memory list, and what happens to its TEST data, cell scope, staff users and the Access screen, which the specs do not cover? | 03-05 §11.2; 02-02 §2.3, WF-002; ADR 0003; Q36 36.1, 36.17, 36.19 | **Decided by default, pending lead review (2026-11-26).** Items 39.1–39.3 were chosen by the developer from options; the rest follow the safest option. Answered item by item in [Q39 decisions](#q39-decisions-2026-11-26-console-roles-from-memberships) below | Plan step 8 | Security, Product, API Council |
| Q40 | How do owners invite people and grant, approve and revoke their roles (02-02 WF-002, TENANT.USERS.INVITE, TENANT.ROLE.GRANT, TENANT.ROLE.REVOKE), where the specs leave the API, states, lifetimes, delivery and owner lifecycle open, and 02-02 JRN-03 conflicts with maker ≠ member? | 02-02 §2.4, §3, §6.1, §6.3, WF-002, JRN-01, JRN-03, AT-012–AT-022; 03-05 §9.2, §13.1, §14; Q36 36.10–36.15 | **Decided by default, pending lead review (2026-11-26).** Items 40.1–40.5 were chosen by the developer from options; the rest follow the safest option. Answered item by item, with what was left out, in [Q40 decisions](#q40-decisions-2026-11-26-grant-administration) below | Gap list item 3 | Security, Product, API Council |
| Q41 | One sign-in page for every user (merchants and Zoiko staff): where is it hosted, how do create account, verify email, forgot password and step-up work, and what do the specs leave open (session length, MFA, SSO, legal links, brute-force values)? | 02-02 §2.4, ZP-PER-WF-001, §6.1; 03-05 §7.1, §7.2; ADR 0003; Q36 36.5, 36.10 | **Decided by default, pending lead review (2026-12-10).** Items 41.1–41.7 were chosen by the developer from options; the rest follow the safest option. Answered item by item in [Q41 decisions](#q41-decisions-2026-12-10-one-sign-in-page) below; ADR 0008 | Before production identity (Zoiko iD) | Security, Product, Legal |
| Q42 | May a newly verified person create their own TEST sandbox (a new TEST tenant and merchant with them as owner) right after sign-up, like Stripe, when Q36 says new accounts get no access and Q40 says owner grants come only from tenant provisioning? | Q36 36.5, 36.10; Q40 40.2, 40.6; Q41 41.10; 02-02 TENANT.ROLE.GRANT; 03-05 §2.1; ADR 0003 | **Decided by default, pending lead review (2026-12-10).** TEST only, one per person, daily cap, required grant lifetime, dedicated provisioning role, audited; LIVE refused until KYB. Answered item by item in [Q42 decisions](#q42-decisions-2026-12-10-instant-test-sandbox-after-sign-up) below | Before LIVE onboarding | Lead, Security, Product, Compliance |
| Q44 | How is the onboarding SANCTIONS check screened without a paid vendor, and who clears a possible match? | `providers.ts` ("No adapter may infer PASS"); no spec covers screening | **Decided by the developer, pending lead and Compliance review (2026-12-17).** Self-hosted TEST screening against the official OFAC (SDN and non-SDN), UK and UN lists; a possible match goes to manual review, never an automatic rejection; four-eyes on clearing. Answered item by item in [Q44 decisions](#q44-decisions-2026-12-17-self-hosted-sanctions-screening-test) below | Before LIVE onboarding | Lead, Compliance, Security |
| Q25 | 02-02 §03 grants `PAYMENT.READ` only to MOWN, MOPS, MFIN, MVIEW, POR. Should Finance (PFIN), Reconciliation (PRECON) and Risk (PRISK) also open individual payment records, e.g. to investigate a reconciliation break or a risk alert? | 02-02 §03 register vs the roles' stated intent ("approve reconciliations", "review risk alerts") | Follow the register: these roles see counts (and amounts for PFIN/PRECON), the payout queue and settlement where their own register rows allow, but no payment records. Risk details on a payment need `RISK.CASE.READ` (PRISK, PCOMP, POR); payout counts need `PAYOUT.READ` (MFIN, PRECON, PFIN); settlement needs `LEDGER.READ` (MFIN, MVIEW, PRECON, PFIN). Pinned by `backend/test/dashboard.test.ts` | Console | Product, Security, Financial Engineering |
| Q24 | Should Super Admin see the Overview dashboard? With aggregate-count access it could filter Overview to one merchant and see that merchant's fraud rate, success rate, settlement status and pending payouts | 03-05 §10.1 ("default dashboard shows service health, counts and redacted tenant metadata") vs 01-05 §07 Overview | No. Super Admin holds only `area.platform` and `health.view`, lands on the Super Admin page, and `/overview/*` returns 403. Platform counts follow the selected environment; LIVE returns 503 (ADR 0003) | Console | Security, Product |
| Q18 | The §07 side rail lists 12 items, but 03-05 §10.1 gives Super Admin a coordination view (health, counts, redacted tenant metadata) and 02-02 WF-002 a role-administration screen; neither fits a §07 item | 01-05 §07 vs 03-05 §10.1 and 02-02 WF-002 | Add two items after the 12: "Access" (MOWN, PIAM, PSEC; `area.access`; WF-002) "Exceptional access" (PSUP, PSRE, PSEC; ADR 0004) and "Super Admin" (Super Admin only; `area.platform`; alongside the Overview dashboard) | Console | Product, Security |
| Q35 | May one person finish a small money request alone (Stripe-like), or must every refund, payout, top-up and transfer have a second approver? | ZP-BRW-008 and ZP-BRW-010 ("maker ≠ checker, password re-entry") vs the user's request (2026-12-08) to work like Stripe | Console TEST only: the requester may approve and complete their own request when its amount is at most `SOLO_APPROVAL_LIMIT` (default 1000 whole units, e.g. £1,000.00; `0` turns it off). Larger amounts, and records without an amount (KYB, bank account checks, capabilities), still need a second person. Production config forces it off. Pinned by `backend/test/solo.test.ts` | Before pilot | Product, Risk, Compliance, Finance |
| Q43 | May the console send real (TEST) webhook events to a merchant's endpoint, and with which signature scheme and retry schedule? (Numbered Q36 until 2026-12-19, which duplicated the staff-grants Q36; renumbered by Q45 45.13.) | ADR 0003 ("nothing reaches a PSP"; TEST fixtures only) and Q30/Q31 (no invented event names or retry limits) vs the user's request (2026-12-11) to work like Stripe | Console TEST only: an endpoint added in Developers → Webhooks gets a `whsec_` signing secret shown once; events are POSTed as JSON signed with `ZoikoPay-Signature: t=…,v1=HMAC-SHA256` (Stripe's scheme), to https:// or http://localhost only, no redirects followed, 10 s timeout, 4 attempts (now, +10 s, +1 min, +5 min). Fixture endpoints are only recorded. `WEBHOOK_DELIVERY=off` turns it off; production config forces it off. Pinned by `backend/test/webhooks.test.ts`. **Superseded by Q45 (2026-12-19):** merchant webhooks move to BC-09 in Go with the 04-07 signature; this console sender is frozen and retired in Q45 phase 3 | Before pilot | Product, Security, Engineering |
| Q45 | How are merchant webhooks built for real: where they live, how they are signed, retried and protected, and which events exist? | 04-07 (controlling), 04-01 §10, 04-06 §11.2, 02-09, 02-02 WEBHOOK.CONFIG.UPDATE, 03-03 N2 call paths; ADR 0002, 0003, 0006 | **Partly decided by the developer (2026-12-19); seven items pending the lead.** BC-09 `notify` in Go with PostgreSQL and the outbox; the console becomes a thin layer. `ZP-WH-HMAC-V1` signature, two-phase secret roll, the 04-07 retry schedule, verification before activation, SSRF-safe egress. Answered item by item in [Q45 decisions](#q45-decisions-2026-12-19-merchant-webhooks-bc-09) below; plan in [docs/plans/webhooks.md](plans/webhooks.md) | Before pilot | Lead, Product, Security, Compliance, SRE |

## Q36 decisions (2026-11-25)

The lead's instruction for Q36: follow 02-02 and 03-05; where they are silent,
choose the safest option (deny by default, fail closed, no bypass of tenant
isolation). **Spec** rows follow the cited text. **Default** rows are
**decided by default, pending lead review**.

| # | Topic | Decision | Basis |
|---|---|---|---|
| 36.1 | Platform staff and tenant data | Staff personas (POR, PFIN, PRISK, PRECON, PCOMP, PSEC, PIAM, PSRE, PSUP, PPSP, SUPER_ADMIN) get **no standing tenant data access**: no wildcard tenant, merchant or environment scope. | **Spec:** 03-05 §4.1 "Roles never imply universal object visibility", "Human roles are scoped to exact tenant/merchant/cell"; 02-02 §0.3 no boundary bypass "including by super administration, customer support"; PSUP "No default cross-tenant search"; 03-05 §10.1 |
| 36.2 | How staff reach merchant data | Only through exceptional access (support JIT, break-glass): ticket, independent approver, read-only, expiring, owned by BC-08 (ADR 0004). Not through `merchant.memberships`, which accepts the five merchant personas only. | **Spec:** 03-05 §10.1–10.2; 02-02 `support_access` "Strict JIT TTL and read-only default"; ADR 0004 |
| 36.3 | Standing, tenant-scoped staff grants (for example POR assigned to one merchant) | **Not built; staff hold nothing until a staff-grant model is approved.** The Go resolver gives staff no tenant scope. The console's in-memory directory still gives staff wildcard scope, which conflicts with 36.1; it is replaced when the console reads grants from Go (ADR 0003). **Done 2026-11-26 (Q39 39.3): the console reads grants from Go and staff get nothing.** | **Default** (the specs require scoped staff roles but do not say where they are stored) |
| 36.4 | Super Admin | Coordination only: health, counts, redacted tenant metadata. Holds no tenant grant and is not a requester or approver of tenant grants. | **Spec:** 03-05 §10.1; Q19, Q24 |
| 36.5 | Which grants count | Only approved, unrevoked grants inside their validity window. Proposed or pending grants, invitations and approval requests confer **nothing**. | **Spec:** 03-05 §13.1 grant states; 02-02 §2.3 `live_grant`, "Unknown, stale … DENY" |
| 36.6 | Grant validity window | Every grant has a required `effective_from` and `expires_at`; both are immutable. There is no open-ended grant. | **Spec:** 03-05 §13.1 "Every grant has … effective_from, expires_at"; 02-02 §6.1 `tenant_membership.expires_at` |
| 36.7 | Maximum grant duration | Not invented. Expiry is required, but no maximum is set until Security sets one (02-02 entitlement review and recertification). | **Default** (spec silent on a number; same approach as Q32) |
| 36.8 | Grant suspension (03-05 §13.1 SUSPENDED) | Not supported. Revocation is final; reinstating access needs a new grant with a new maker and checker, so access is never silently restored. | **Default** (spec lists the state but not who may lift it) |
| 36.9 | Grant version | Grants are immutable rows; any change is revoke plus new grant, so the membership ID identifies the grant version. | **Default** (02-02 requires "version"; immutability gives it without a counter) |
| 36.10 | Invitations | Single use, expiring, tenant-scoped; an accepted invitation grants nothing until an approved grant exists; expired or replayed → deny. **Not built yet.** The expiry has no default value: it must be configured. | **Spec:** 02-02 TENANT.USERS.INVITE "Invitation TTL; tenant scope", JRN-01, AT-013, AT-014. **Default:** no TTL value invented |
| 36.11 | Pending approvals | Role-grant requests follow the 03-05 §9.2 approval state machine and the 02-02 §6.1 `approval_request` model (maker, approver, object hash, policy snapshot). Stored by BC-01 when built; confer nothing while pending. **Not built yet.** | **Spec:** 03-05 §9.2, 02-02 §6.1. **Default:** owner BC-01 |
| 36.12 | "Never grant above delegator" meaning | The maker and the checker must each hold a **live MOWN** grant for the same tenant and environment whose scope covers the new grant (a merchant-scoped MOWN covers only that merchant), and the new grant may not expire later than theirs. Self-grant and self-approval are already refused. | **Spec:** 02-02 TENANT.ROLE.GRANT, JRN-03, AT-016, AT-020, `role_grant` "Grant cannot outlive source mandate"; 03-05 §11.1. **Default:** MOWN is the only merchant persona that may grant |
| 36.13 | PIAM as maker or checker | Not possible until staff grants exist (36.3): a PIAM's authority cannot be verified, so it is refused. | **Default** (02-02 names PIAM; 03-05 §4.2 says an identity administrator "cannot directly create a payment transaction authorization grant") |
| 36.14 | First owner of a new tenant | Created only by governed tenant provisioning, never through the ordinary grant path. **Not built:** 05-03 (tenant provisioning) is missing. | **Spec:** 03-05 §2.1 tenant_id "Only governed tenant provisioning". **Default:** no bootstrap shortcut |
| 36.15 | Where the delegator rule is enforced | In the database (a trigger on new grants) **and** in the application, so an application bug cannot create an over-broad grant. Built with grant administration; step 5 builds only the read side. | **Default** |
| 36.16 | Sandbox and production principals | The environment comes from the deployment's configuration, never from the request. A subject with live grants in **both** TEST and LIVE is refused as ambiguous. | **Spec:** 02-02 §2.4 "distinct principals", §2.3 ambiguous → DENY, AT-008. **Default:** refuse the whole principal rather than pick one environment |
| 36.17 | Cell scope of grants | 03-05 §4.1 scopes human roles to a cell, but no cell registry exists (05-03 missing). Grants carry no cell, and the resolver gives **no** cell authority: any decision that needs a cell must deny until cells are modelled. **Narrowed for the admin console by 39.2 (2026-11-26):** its read-only TEST screens use the cells of the merchants a grant already covers; the Go side is unchanged. | **Spec** requirement noted; **Default:** fail closed |
| 36.18 | Human vs service identities | Not modelled yet (02-02 §6.1 `identity_subject.subject_type`). Meanwhile only the console client's access tokens carry the gateway audience (ADR 0007), so service-account tokens are refused before grants are read. | **Spec:** 02-02 SOD-11, AT-009. **Default:** keep service clients off the gateway audience |
| 36.19 | Revocation timing | Grants are read on every request, with no cache, so a revoked grant denies on the next request even while the token is unexpired. | **Spec:** 02-02 AT-005, AT-015; 03-05 §7.2 |

## Q37 decisions (2026-11-25): request authentication and response codes

Plan step 6 connects the token verifier (ADR 0007) and the principal resolver
(Q36) to the gateway's first route, `GET /v1/merchants/{merchant_id}` (04-03
`getMerchant`). Same convention as Q36: **Spec** rows follow the cited text;
**Default** rows are **decided by default, pending lead review**.

| # | Topic | Decision | Basis |
|---|---|---|---|
| 37.1 | Trace ID | The server generates one random ID per request (32 lower-case hex, the W3C trace-id format) and returns it on **every** response, including health checks, as `X-Trace-Id`, and in every error body as `trace_id`. Client-supplied `X-Trace-Id`, `X-Request-Id` and `traceparent` are never trusted or echoed. | **Spec:** 04-01 `X-Request-Id` "server-issued … accept client hint only as untrusted data", `Traceparent` "not accepted as identity". **Default:** the `X-Trace-Id` name and format (lead's rule; not in the specs) |
| 37.2 | Request ID | The same value is also returned as `X-Request-Id` and `request_id`, which 04-01 requires, so support and logs need one ID only. | **Spec:** 04-01 §8. **Default:** one value for both |
| 37.3 | Authentication failures | Missing, malformed, badly signed, expired, wrong-issuer or wrong-audience tokens all get **401** `authentication_required` with one identical generic body and `WWW-Authenticate: Bearer`. The specific reason goes only to the log, never a token. | **Spec:** 02-02 §6.3 "401: no authenticated identity"; RFC 6750 §3. **Default:** one body for all reasons |
| 37.4 | Dependency outages | Signing keys unavailable or grants unreadable: **503** `temporarily_unavailable`, never a permissive fallback. | **Spec:** 02-02 §6.3, AT-004 |
| 37.5 | 404 or 403 | **404** whenever the caller has no grant covering the resource: another tenant's merchant, a sibling merchant without a relation, another environment, or an unknown or malformed ID. All get the same body. **403** only when a grant covers the resource but lacks the permission. | **Spec:** 02-02 §2.3 "shall not reveal whether another tenant or merchant exists", §6.3 "use 404 masking", AT-006, AT-007. **Default:** masking also applies within a tenant |
| 37.6 | Where lookups run | Only in the caller's own tenants whose grants cover the requested merchant, one tenant transaction (`db.InTenantTx`) each, so row-level security applies. Other tenants' rows are never queried, so timing cannot reveal them either. | **Spec:** 03-05 §6.2; lead's rule 6. **Default:** query nothing outside the caller's scope |
| 37.7 | Valid token, no live grant | Nothing to search: **404** on resource routes, like 37.5 (deny by default). | **Default** |
| 37.8 | Subject with grants in TEST and LIVE (36.16) | **403** `permission_denied`, generic detail. | **Default** |
| 37.9 | Cell and legal entity in tenant transactions | The caller has no cell authority (36.17), so the session's `zp.cell_id` and `zp.legal_entity_id` are set to `zp:none`, which no real record carries. Any policy that checks a cell then denies. | **Default:** fail closed |
| 37.10 | Permissions | `MERCHANT.PROFILE.READ` = MOWN, MOPS, MFIN, MVIEW. POR is in the 02-02 register but is a staff persona with no tenant grants (36.1). Only permissions used by a route are added; the rest come with their routes. | **Spec:** 02-02 §3 Merchant actions. **Default:** add permissions route by route |
| 37.11 | Merchant status on the wire | Lower case (`draft`), following ADR 0001 §2 and Q29's proposal, although the 04-03 example shows `DRAFT`. | Follows Q29 (open) |
| 37.12 | Merchant response fields | `id`, `object`, `display_name`, `status`, `revision`, `created_at`, `updated_at`, plus `ETag: "merchant-rev-N"`. `business_model` and `country_of_establishment` are not stored yet, so they are omitted rather than invented. | **Spec:** 04-03 §6 example. **Default:** omit unstored fields |
| 37.13 | Logging | One line per request: trace ID, method, path without query, status and duration. Never the `Authorization` or `Cookie` header, the query string, the body or a token; tests capture the log and search it for the token. | **Spec:** 04-01 "Never include tokens"; 02-02 §6.4. **Default:** fields logged |
| 37.14 | Deployment environment | `ZP_ENVIRONMENT` (TEST or LIVE) is required, with no default. The gateway refuses to start without it. | **Default** (36.16 needs a configured environment) |
| 37.15 | Unknown routes under `/v1` | Authentication runs first, so an unauthenticated caller gets 401 for every `/v1` path and cannot discover which routes exist. Authenticated unknown routes get a 404 problem. | **Default** |

## Q38 decisions (2026-11-25): audit log

Q38 is **decided: the lead said to choose the best place**. Where the specs
and ADRs say something, it is followed (**Spec**). Where they are silent, the
lead's fallback is used: its own schema and database role, INSERT and SELECT
only, behind a small shared interface in `internal/platform`. The remaining
choices are **decided by default, pending lead review** (**Default**).

| # | Topic | Decision | Basis |
|---|---|---|---|
| 38.1 | Owner and location | BC-08 governance owns the log: table `governance.audit_events`, migrations in `db/migrations/governance/`, recorder in `internal/governance/store`. | **Spec:** ADR 0005 §6 "Business audit belongs to governance"; ADR 0003 "the governance evidence store"; 03-03 `evidence-audit` in deployable D; 03-05 Appendix B "Governance … tamper-evident audit" |
| 38.2 | Database role | A dedicated role `zp_audit` with **INSERT and SELECT only** on the log. No business role (`zp_gateway` and the others) can touch the log, and `zp_audit` can touch nothing else. | **Spec:** 03-05 §14 "role separation". **Default:** the lead's fallback |
| 38.3 | How other deployables write | Through the shared interface `internal/platform/audit.Recorder`. A deployable that records audit opens a second, small pool as `zp_audit` (`ZP_AUDIT_DATABASE_URL`). Not through outbox events, because 04-06 registers no audit event and event names are not invented (ADR 0006, Q30). Revisit when governance has an internal API or a registry event. | **Default** |
| 38.4 | Append-only | Enforced in the database: no UPDATE, DELETE or TRUNCATE grant, and triggers refuse all three even for the table owner. | **Spec:** 03-05 §14 "append-only" |
| 38.5 | Tamper evidence | Now: append-only guards plus role separation. Later: cryptographic chaining or signing, and copying to the immutable evidence object store (03-03; store choice is Q9). | **Default** |
| 38.6 | Clock | The database sets `occurred_at_utc` from its own clock and ignores any value the application supplies. | **Spec:** 03-05 §14 "trusted UTC clocks". **Default:** database clock |
| 38.7 | Fields | Trace ID, actor (issuer and subject), environment, tenant, action, resource type, **resource hash** (SHA-256 of the resource ID, not the ID itself), outcome, HTTP status and a reason code. | **Spec:** 03-05 §14 AuthorizationDecision and DeniedAttempt; 02-02 §6.4 |
| 38.8 | No tokens or secrets | No free-text column: every column is an ID, code, hash or URL with a strict format check, and values that look like a JWT are refused. The recorder validates the same rules before writing. | **Spec:** 03-05 §14 "No raw secrets"; 04-01 "Never include tokens". **Default:** format checks |
| 38.9 | Actor of a rejected request | Only a **verified** identity is recorded. A 401 has no actor: claims from a rejected token are untrusted and never stored. | **Default** |
| 38.10 | Denied access without an existence leak | 401, 403 and 404 are recorded. A 404 carries **no tenant** and only the hash of the requested ID, and is identical whether the resource exists in another tenant or not at all. A tenant is recorded only when the resource was found inside the caller's own tenant (200, 403). | **Spec:** 03-05 §14 DeniedAttempt "Avoid leaking target existence"; 02-02 §2.3. **Default:** the details |
| 38.11 | Who can read | In a tenant transaction, `zp_audit` sees only that tenant's entries (row-level security). Entries without a tenant (401, 404, outages) are readable by **no** runtime role yet; a security-review path for PAUD, PSEC and PCOMP comes with governance. | **Spec:** 02-02 AUDIT.LOG.READ (PAUD, PSEC, PCOMP) "Scoped immutable views"; 03-05 §14 "Log searches … are authorization-protected". **Default:** nobody until built |
| 38.12 | If the audit write fails | The entry is written **before** the response leaves. If the write fails, the caller gets 503 instead (fail closed), so no access goes unrecorded. | **Spec:** 03-05 §10.1 "Every privileged read and export leaves immutable evidence". **Default:** applies to denials too |
| 38.13 | Outcome codes | `ALLOWED` (2xx), `DENIED` (401, 403, 404) and `FAILED` (5xx). The reason is the problem code, for example `resource_not_found`. | **Default** |
| 38.14 | Retention | No deletion path at all. The retention policy waits for Legal, Privacy and Security. | **Spec:** 03-05 §14 "jurisdiction-dependent retention". **Default:** keep everything until a policy is approved |
| 38.15 | Existing local databases | `zp_audit` is created by `deploy/compose/postgres/init/01-roles.sql`, which runs only on a new data volume. A local database created earlier needs `make nuke` and `make up`, or the role created by hand, before `make migrate`. | **Default** (operational) |

## Q39 decisions (2026-11-26): console roles from memberships

Plan step 8 replaces the console backend's in-memory membership list
(`DEV_MEMBERSHIPS`) and its staff wildcard scope with the caller's own live
grants from `merchant.memberships`, read through the Go gateway. Every item is
**decided by default, pending lead review**. **Spec** marks text the decision
follows; **Default** marks a choice where the specs are silent. Items 39.1 to
39.3 are the options the developer chose (2026-11-26).

| # | Topic | Decision | Basis |
|---|---|---|---|
| 39.1 | Console TEST data and real IDs | The console's TEST fixtures use fixed synthetic tenant and merchant IDs in the real `ten_`/`mer_` UUIDv7 format (`backend/src/database/fixtures.ts`). `make seed-local` (`scripts/seed-local.sql`, **local stack only, synthetic data**) creates the same tenants and merchants in Postgres plus grants for the five merchant users (MOWN, MOPS, MFIN, MDEV, MVIEW), as `zp_gateway` under row-level security, with two synthetic seed identities as maker and checker. A test checks that the seed and the fixtures match. | **Default** (developer's choice 1(a)) |
| 39.2 | Legal entity (cell) scope in the console | A grant's legal entities are taken from the merchant records that grant **already covers**: a merchant grant gets that merchant's cell, a tenant-wide grant the cells of that tenant's merchants. This never reaches beyond the granted merchants. **This narrows 36.17 for the console:** 36.17 says that any decision needing a cell denies until cells are modelled; the console's read-only TEST screens now use the covered merchants' own cells instead. The Go side is unchanged: the gateway still gives no cell authority (`zp:none`, 37.9). Revisit when the cell registry (05-03) exists. | **Default** (developer's choice 2(a)); narrows **36.17** |
| 39.3 | Platform staff | Staff (SUPER_ADMIN, POR, PFIN, PRISK, PRECON, PCOMP, PSEC, PIAM, PSRE, PSUP, PPSP) hold **nothing**: memberships accept merchant personas only (36.1, 36.3). A staff user signs in and gets "no access". **The staff screens are therefore unreachable until staff access is built:** Super Admin, Exceptional access, the IAM and Security sides of the Access screen, and every staff persona's side-rail areas and data. A staff user's access is exactly their live rows in `merchant.memberships`, which can only ever hold merchant personas. | **Spec:** 36.1, 03-05 §4.1. **Default** (developer's choice 3(a)) |
| 39.4 | Where the console reads grants | New gateway route `GET /v1/principal` (`getPrincipal`): the caller's own live grants (tenant, merchant or tenant-wide, persona, validity window), the verified issuer and subject, and the deployment's environment. A valid token with no grant gets an empty list. It never lists another person's grants or exposes internal membership IDs. Personas and environment are lower case on the wire. 04-01 prefers plural nouns, so the path is **subject to API Council approval**, like 02-02's own `GET /v1/memberships` placeholder (which is the WF-002 admin list of a tenant's members, not the caller's grants). | **Spec:** 03-05 §11.2 "Zoiko Pay must still decide merchant membership"; ADR 0001 §2 lower case on the wire. **Default:** path and shape |
| 39.5 | Several grants | One **active grant** per request: the first live grant in a fixed order (tenant ID, tenant-wide before merchant, merchant ID, persona). Grants are **never merged**, so a persona held on one merchant can never apply to another. Other grants are not usable in the console until it has a grant switcher. | **Default** (merging would let MOPS on one merchant act on a tenant where the person is only MVIEW) |
| 39.6 | Access screen (WF-002) | Every Access-screen read and write is refused with **503 `GRANT_ADMINISTRATION_UNAVAILABLE`** and audited, after the `area.access` check (others still get 403). The console's in-memory grant list is removed: a grant made there looked real but gave nobody access. Grant administration comes with BC-01 in Go (36.11, 36.15). | **Default** |
| 39.7 | Revocation timing | No cache: the console reads grants from the gateway on **every** request, including sign-in, and the gateway reads `merchant.memberships` on every request. A revoked or expired grant stops working on the next console request while the session and token stay valid. | **Spec:** 36.19; 02-02 AT-005, AT-015 |
| 39.8 | Tokens | The console keeps the user's access and refresh tokens in the **server-side session only**; the browser holds only the session cookie, and tokens are never logged or returned. The console sends the access token to the gateway as `Authorization: Bearer` and nothing else from the browser's request. It renews the token 30 s before expiry; if the gateway refuses the token it renews once and retries; if Keycloak refuses the renewal the console session ends (401 `SESSION_EXPIRED`). | **Spec:** ADR 0003 "hold tokens server-side". **Default:** renewal rules |
| 39.9 | Failures | Fail closed with **503 `MEMBERSHIP_UNAVAILABLE`** and no data when the gateway is unreachable, slow (3 s timeout), redirects, errors, or answers with anything outside the contract: an unknown field, a staff or upper-case persona, a malformed ID, another subject or another issuer. At sign-in this creates no session and ends the Keycloak session. A gateway 403 (grants in both TEST and LIVE, 36.16) means no access. | **Spec:** 02-02 §6.3, AT-004. **Default:** the checks |
| 39.10 | Validity window | The console checks each grant's `effective_from` and `expires_at` again with its own clock and ignores a grant outside them. | **Default** (defense in depth; the database and the Go resolver already check) |
| 39.11 | Seed grant length | Seed grants last **30 days** from the run. Re-running `make seed-local` keeps live grants, revokes expired seed grants and adds new ones; a revoked grant comes back only as a new grant, because a revocation is final (36.8). | **Default** (local development only; no production maximum is implied, 36.7) |
| 39.12 | Gateway address | `GATEWAY_URL`. Defaults to `http://localhost:8080` in development; required and `https` in production. | **Default** |
| 39.13 | Other people's grants | The gateway answers only for the token's own subject, so the console cannot look up anyone else's grants. Exceptional-access grants close because the holder's role cannot be confirmed, and Super Admin people counts are empty. Both screens are unreachable anyway (39.3). | **Default** (fail closed) |
| 39.14 | Identity provider | Keycloak only, through the provider-agnostic verifier (ADR 0007). No Supabase code exists in the repository; a test checks the console's source for it. | Lead's decision (2026-11-25) |

## Q40 decisions (2026-11-26): grant administration

Item 3 of [the gap list](reports/auth-gap-list.md): owners of a tenant invite
people, request roles for them, approve or reject the requests and revoke
grants, through the gateway (`api/openapi/public.v1.yaml`, tag `grants`). Every
item is **decided by default, pending lead review**. **Spec** marks text the
decision follows; **Default** marks a choice where the specs are silent. Items
40.1 to 40.5 are the options the developer chose (2026-11-26).

| # | Topic | Decision | Basis |
|---|---|---|---|
| 40.1 | Step-up | 02-02 §2.4 requires fresh step-up before role approvals, and step-up is not built. So approvals and revocations are refused with **403 `step_up_required`** unless the deployment is TEST, which holds no real authority. Invitations, requests and rejections, which grant nothing, are allowed in LIVE. | **Spec:** 02-02 §2.4, §6.3. **Default** (developer's choice 1(a)) |
| 40.2 | Owner grants | Grant administration creates and revokes only **MOPS, MFIN, MDEV and MVIEW**. Owner (MOWN) grants come only from tenant provisioning, so no owner can be granted above or alongside the delegator and no tenant can lose its last owner. Enforced in the application and in the database. | **Default** (developer's choice 2(a)); 03-05 §2.1, 36.14 |
| 40.3 | A second owner for local testing | Maker-checker needs two owners. The local realm gains a synthetic user `merchant.owner.b`, seeded as a second Northwind owner. Realm changes take effect when the Keycloak container is recreated (`make e2e-auth` does). | **Default** (developer's choice 3(a)) |
| 40.4 | Delivering an invitation | No email is stored or sent: no notification service exists (BC-09), and 02-02 §6.1 says never to key identity on email. The inviter receives a one-time token (`zpinv_` plus 32 random bytes) in the first response only and passes it on out of band; the database stores only its SHA-256 hash. | **Spec:** 02-02 §6.1. **Default** (developer's choice 4(a)) |
| 40.5 | Console Access screen | Still refused (39.6). It is wired to these endpoints in a later piece. | **Default** (developer's choice 5(a)) |
| 40.6 | The provisioning role | The database's grant rules bind **every role except the database superuser**, which stands in for tenant provisioning until 05-03 exists. Test fixtures and the local seed (`make seed-local`) use it; no runtime path does. The runtime role `zp_gateway` creates a grant only from an approved access request that matches it exactly. | **Default** (05-03 missing; 36.14, 36.15) |
| 40.7 | Endpoints | Under the caller's own tenant: `POST/GET /v1/tenants/{tenant_id}/invitations`, `POST/GET …/access_requests`, `POST …/access_requests/{id}/approval` and `/rejection`, `GET …/memberships`, `POST …/memberships/{id}/revocation`; plus `POST /v1/invitations/accept`, not under a tenant because the invitee is not a member yet. 02-02's placeholders (`/v1/memberships`, `/v1/access-requests`, `/v1/revocations`) are "subject to API document approval"; these follow ADR 0001 snake_case. **Paths are subject to API Council approval.** | **Spec:** 02-02 WF-002. **Default:** paths |
| 40.8 | Three different people | Maker ≠ checker ≠ member, as database CHECKs and in the application; the inviter cannot accept their own invitation. A breach is **409 `sod_conflict`**. The maker may withdraw their own request (a rejection); the member can never decide it. | **Spec:** 02-02 TENANT.ROLE.GRANT, AT-012, AT-018, §6.3 SOD_CONFLICT. **Default:** withdrawal |
| 40.9 | Never grant above the delegator | Maker and checker must each hold a live owner grant in the same tenant and environment that covers the requested scope (a merchant owner covers only that merchant; only a tenant-wide owner covers a tenant-wide grant) and lasts at least as long. Checked when the request is made, when it is approved, and again by the database when the grant is written, so an owner revoked in between stops the grant. A breach is **403 `delegation_exceeded`**. | **Spec:** 36.12, 02-02 AT-016, AT-020, `role_grant` "Grant cannot outlive source mandate" |
| 40.10 | Revocation | Any owner whose grant covers it revokes a delegable grant at once, without a checker ("immediate effective deny"). 02-02 asks for an independent checker for "protected grants"; the only protected grants here are owner grants, which are not revoked through this API (40.2). | **Spec:** 02-02 TENANT.ROLE.REVOKE, AT-015. **Default:** what is protected |
| 40.11 | Who can be given a role | Only a person who accepted an invitation to this tenant and environment, or who holds a live grant there, named by `invitation_id` or `membership_id`, never by an identity typed into the request. The database checks it too. | **Spec:** 36.10, 02-02 JRN-01. **Default:** naming by ID |
| 40.12 | Lifetimes | `ZP_INVITATION_TTL` and `ZP_ACCESS_REQUEST_TTL` are required, with no default; the gateway refuses to start without them. The local stack sets 72 hours each, for development only. | **Spec:** 36.10 "no TTL value invented". **Default:** names |
| 40.13 | Request states | The 03-05 §9.2 names in use: `AWAITING_INDEPENDENT_APPROVAL` → `APPROVED` or `REJECTED`; `EXPIRED` is derived, not stored, once the decision date passes. VALIDATED, EXECUTED, VERIFIED, CANCELLED and SUSPENDED are not used: validation happens before the request is stored, approval executes at once, and a withdrawal is a rejection. | **Spec:** 03-05 §9.2. **Default:** the subset |
| 40.14 | Validity window | A requested start may be up to 5 minutes in the past (clock skew). The grant starts at the later of the requested start and the approval, and ends when requested. Changing a grant means revoking it and requesting a new one (36.9). | **Default** |
| 40.15 | Retries and concurrency | Every POST needs an `Idempotency-Key` (04-08; the repository's contract test); a retry replays the first result, and a retried invitation omits its token. Decisions need `If-Match` with the request's ETag (`"access-request-vN"`): stale is **409 `version_conflict`** (02-02 §6.3), missing is **428 `precondition_required`**. | **Spec:** 04-08; 02-02 §6.3. **Default:** ETag format |
| 40.16 | Evidence | Database triggers write an append-only `merchant.grant_events` row in the same transaction as every change: INVITATION_CREATED, INVITATION_ACCEPTED, ACCESS_REQUESTED, ACCESS_APPROVED, ACCESS_REJECTED, GRANT_CREATED and GRANT_REVOKED, with actor, maker, approver, member, scope, validity, purpose or reason and request versions. No role can change or delete them; the runtime role can only read its own tenant's. Each request also leaves its gateway audit entry (Q38) under its operation name; a 404 names no tenant. | **Spec:** 03-05 §14 GrantChanged, ApprovalRecorded. **Default:** event names |
| 40.17 | Who sees what | Only owners of the tenant read its invitations, requests and grants, and only those their owner grants cover. Tokens are never listed. Another tenant, or one that does not exist, is the same **404**. | **Spec:** 02-02 §2.3. **Default:** coverage filter |
| 40.18 | Public IDs | `inv_`, `acr_` and `mbr_`, proposed and not frozen (like Q15). Existing grants received an `mbr_` ID. | **Default** |

**Left out of this piece**, and what each waits for:

| # | Left out | Waits for |
|---|---|---|
| 40.L1 | A tenant's first owner, and adding or removing owners | Tenant provisioning, spec 05-03 (missing; 36.14) |
| 40.L2 | Platform staff (PIAM, PSEC) as maker, checker or revoker | A staff access model (36.3, 36.13; gap list item 6) |
| 40.L3 | Step-up | Security's assurance decision (gap list item 2); until then 40.1 applies |
| 40.L4 | Service-to-service login | Q34 (gap list item 5) |
| 40.L5 | **Self-service role requests: a conflict to resolve.** 02-02 JRN-03 ("Merchant employee access: MOWN, MOPS — Request specific role → assess conflicts → independent approval → grant") lets an employee ask for their own role. TENANT.ROLE.GRANT ("Independent MOWN/PIAM under policy"), 36.12 and the three-people rule make the maker an owner who is not the member. Not built. Options for the lead: (a) the employee files a request that an owner must adopt as maker before another owner approves; (b) allow the member as maker with two independent owner approvals. | Lead decision |
| 40.L6 | Narrowing, extending or suspending a grant in place | 36.8 and 36.9: revoke and grant again |
| 40.L7 | Bulk role changes (AT-021), recertification of orphaned identities (AT-022), TENANT.MEMBERSHIP.EXPORT | Entitlement review design |
| 40.L8 | Approver legal-entity or cell checks (AT-019) | A cell registry (36.17; 05-03) |
| 40.L9 | Email delivery of invitations | BC-09 notifications |
| 40.L10 | Wiring the console Access screen | A later piece (40.5) |
| 40.L11 | Ending sessions when a grant is revoked (SESSION.REVOKE) | Gap list item 4; grants are re-read on every request already (36.19) |

## Q41 decisions (2026-12-10): one sign-in page

The console login was redesigned as one sign-in page for everyone, recorded in
[ADR 0008](adr/0008-one-sign-in-page.md). Every item is **decided by default,
pending lead review**. **Spec** marks text the decision follows; **Default**
marks a choice where the specs are silent. Items 41.1 to 41.7 are the options
the developer chose (2026-12-10).

| # | Topic | Decision | Basis |
|---|---|---|---|
| 41.1 | Where the page lives | Zoiko iD's own page: a Keycloak login theme (`deploy/compose/keycloak/themes/zoikopay`), authorization code + PKCE through the BFF. The console never receives a password. The password grant and the `zoikopay-console-admin` service account are removed; one client remains. | **Default** (developer's choice); ADR 0008 |
| 41.2 | Single sign-on buttons | Hidden until a provider is connected in Keycloak; then the theme lists it with no console change. A brokered identity grants nothing by itself. | **Spec:** 03-05 §7.1 "A group login/SCIM import does not grant payment permissions". **Default** (developer's choice) |
| 41.3 | What people type | "Email or username" on one field; new accounts use their email as the username. Identity stays keyed on the verified (issuer, subject), never on the email. | **Spec:** 02-02 §6.1. **Default** (developer's choice) |
| 41.4 | Verify email | **Superseded by Q42 42.9 (2026-12-10):** no longer required before the first sign-in; verified later from the dashboard. Was: required before a new account can sign in. Local email goes to Mailpit (`http://localhost:8025`); SMTP is reachable only inside the compose network. | **Default** (developer's choice) |
| 41.5 | Step-up | Redirect to Zoiko iD with `prompt=login`, `max_age=0` and the user's own `login_hint`. The callback must carry the same subject and a fresh `auth_time`; then 5 minutes, as before. Someone else's sign-in is refused and their Zoiko iD session ended. | **Spec:** 02-02 §2.4 fresh step-up. **Default** (developer's choice) |
| 41.6 | Country on Create account | **Superseded by Q42 42.10 (2026-12-10):** asked and required (ISO 3166-1 list). Was: not asked. Create account asks for email, full name and password only. | **Default** (developer's choice) |
| 41.7 | Remember me | Remembers the **email only**, in that browser (`localStorage`); the session length does not change (Keycloak's own "remember me" is off). Longer sessions are Security's decision. | **Spec:** 02-02 §2.4 "target … established by Security". **Default** |
| 41.8 | MFA | **Not switched on.** 02-02 §2.4 asks for strong MFA for privileged and financial approvals, assigned by risk assessment; 03-05 §7.2 makes phishing-resistant MFA preferred. Keycloak can add OTP or WebAuthn to the same page later without console changes. **This is a gap against 02-02 §2.4.** | **Spec:** 02-02 §2.4, 03-05 §7.2. **Default:** wait for Security's assurance decision |
| 41.9 | Privacy and Terms links | Placeholders (`#`) in the footer of both pages until Legal publishes the pages. | **Default** |
| 41.10 | New accounts | **Changed by Q42 42.11:** people who Register get a TEST sandbox at once; staff and invited people keep this rule. Was: have no grant and see "You don't have access yet" until an owner invites them or a role request is approved. | **Spec:** Q36 36.5, 36.10 |
| 41.11 | Error wording | Sign-in and reset never say whether an account exists ("Email or password is incorrect."; "If an account exists…"). **Limit:** Create account with an email already registered must refuse, so it can reveal that the email exists; the text is neutral but the refusal itself is visible. | **Spec:** 02-02 ZP-PER-WF-001 "no tenant enumeration". **Default:** wording |
| 41.12 | Lockout | Keycloak brute-force protection: temporary lockout after 10 failures, waits from 1 to 15 minutes, never permanent. Values are placeholders for Security. | **Spec:** 02-02 §2.4 "initial target must be established by Security". **Default:** values |
| 41.13 | Accessibility | Labels on every field, `autocomplete` for password managers, paste never blocked, visible focus, 44 px targets, reduced motion, error text in words and linked to the field. Checked by tests, not yet by an assistive-technology audit. | **Spec:** 02-02 §2.4 "WCAG 2.2 AA including paste and password manager support" |
| 41.14 | Identity-provider events | Keycloak records LOGIN, LOGIN_ERROR, REGISTER, VERIFY_EMAIL, password reset and update, and LOGOUT events (local retention 7 days). The console still audits `auth.login`, `auth.step_up` and `account.password_change` (Q38). | **Default** |
| 41.15 | TEST and LIVE | "One page" means one page per environment's identity realm. TEST and LIVE keep distinct principals and consoles; the local realm is TEST only. | **Spec:** 02-02 §2.4 "Sandbox and production require distinct principals, secrets and consoles" |

**Open, and what each waits for:**

| # | Open | Waits for |
|---|---|---|
| 41.L1 | Production Zoiko iD must offer an equivalent branded page, or host this theme; issuer and protocol are still unverified (03-05 §7.1) | Zoiko iD team, Security |
| 41.L2 | MFA and its assurance level (41.8) | Security's risk assessment |
| 41.L3 | Step-up bound to one operation, amount or beneficiary, as 03-05 §7.2 asks, instead of a 5-minute window (unchanged by this work) | Security; gap list item 2 |
| 41.L4 | WF-001 shows the organisation's logo and a workspace switcher on the identity screen; the page shows Zoiko Pay's logo, and the workspace choice happens after sign-in | Product |
| 41.L5 | Session length and lockout values (41.7, 41.12) | Security |
| 41.L6 | Real Privacy and Terms pages (41.9) | Legal |

## Q42 decisions (2026-12-10): instant TEST sandbox after sign-up

**Decided by default, pending lead review.** After a new person verifies their
email, a setup wizard asks about the business (name, country, website, what it
does, products, setup path) and creates an **instant TEST sandbox**: a new TEST
tenant and a DRAFT TEST merchant, with the person as its owner, so they land on
the dashboard. This follows the user's request (2026-12-10) to work like Stripe.
The developer chose (1A) a real database write through the gateway and (2A) a
required owner-grant lifetime with no default. LIVE stays refused until the
business is verified (KYB, Member 1's area; not built here).

**Conflicts with earlier decisions.** Each one is an exception for TEST
sandboxes only; LIVE keeps the earlier rule.

| # | Earlier rule | Exception |
|---|---|---|
| 42.C1 | Q36 36.5 and 36.10: a new account has no grant until an owner invites it or a role request is approved | A verified person with no grant anywhere may create **one** TEST sandbox and becomes its owner |
| 42.C2 | Q40 40.2 and 40.6: owner (MOWN) grants come only from tenant provisioning; only the database superuser stands in for provisioning | A dedicated provisioning role `zp_sandbox_provisioner` (NOLOGIN, not superuser, no BYPASSRLS) owns one SECURITY DEFINER function, `merchant.zp_provision_test_sandbox`. The runtime role `zp_gateway` may only call it. Triggers confine the role to INSERTs of a new TEST tenant, a DRAFT TEST merchant at revision 1, the first membership in that tenant and the sandbox record |
| 42.C3 | Q41 41.10: new accounts see "You don't have access yet" | They see the setup wizard instead. "Skip setup" still leads to "You don't have access yet" for people waiting for an invitation |
| 42.C4 | 02-02 TENANT.ROLE.GRANT: maker and checker | The grant records a fixed system maker (`zp-sandbox-provisioner`) and checker (`zp-sandbox-policy`) under issuer `https://zoikopay.invalid/sandbox`. **This is not an independent second check**: it only satisfies the column rules. A real check needs 05-03 |
| 42.C5 | 03-05 §2.1 tenant provisioning (05-03 missing) and Q35 (no tenant lifecycle) | The sandbox tenant has no lifecycle state; nothing closes or deletes it yet |
| 42.C6 | ADR 0003: the console acts on TEST fixtures only | The console now causes its first real database write (through the gateway, with the person's own token). No money moves and no PSP is called |

**Decisions.**

| # | Topic | Decision | Basis |
|---|---|---|---|
| 42.1 | Who may create one | **Changed by 42.9:** `email_verified` is no longer required. Signed in; holds no live grant in any tenant; the deployment environment is TEST. Otherwise 403 or 409 | **Default** |
| 42.2 | How many | One per person (unique issuer and subject in `merchant.test_sandboxes`), and a deployment-wide daily cap `ZP_SANDBOX_DAILY_LIMIT` (required, no default; local 200). The console also limits attempts to 10 per 10 minutes per person | **Default** |
| 42.3 | Owner grant lifetime | `ZP_SANDBOX_GRANT_TTL` is required, no default (developer's choice 2A); local value 2160h (90 days), bounded 1 hour to 366 days in the database | **Default** (developer's choice) |
| 42.4 | Idempotency | Natural key: the sandbox row keeps the Idempotency-Key digest and the request fingerprint. The same key and body replay the same answer; the same key with another body is 422; a new key is 409 | **Spec:** ADR 0005 idempotency. **Default:** natural key instead of the shared table |
| 42.5 | Audit | Gateway audit `createTestSandbox` names the new tenant; the console audits `onboarding.sandbox.create`. Neither stores the answers | **Spec:** Q38 |
| 42.6 | Data kept | **Changed by 42.9:** the console now sends only the name ("<Full name>'s sandbox") and the Register country; the gateway still accepts the other fields. Business name, country, https website, a short description, products (payments, billing, payouts, platform, other) and setup path. TEST only (database CHECK) | **Default** |
| 42.7 | "Verify your business" | A multi-step form (business details, representative, public details, payout bank account, review) that stores **"Submitted for review (TEST)"** in the console's memory. No KYB check runs, no ID documents are taken, only the last 4 digits of the bank account are kept, and LIVE stays locked | **Default** (developer's choice 3); KYB is Member 1's |
| 42.8 | Sign-in look | The Keycloak theme takes the old console look (7d73486) on today's flow: one page, Log in and Register tabs, email verification, no Change password tab | **Default** (developer's choice) |

**Change of 2026-12-10 (second request, pending lead review).** The user asked
for a sign-up flow like the reference screenshots they shared: Register, then
straight to the TEST dashboard; verify the email from there; then verify the
business. The developer chose 1A (no wizard), 2A (only Register gets a
sandbox), 3A (verify-business progress in page memory only) and 4A ("Open
Gmail" only for Gmail addresses).

| # | Topic | Decision | Basis |
|---|---|---|---|
| 42.9 | Sandbox at Register | The setup wizard is removed. Right after Register, the console asks the gateway for the person's sandbox, named "<Full name>'s sandbox", in the Register country. **No email verification is needed for the sandbox any more.** If the gateway refuses (daily cap, outage), the person sees "We couldn't create your sandbox yet" and Try again | **Default** (user's request, developer's choice 1A) |
| 42.10 | Country on Register | Required, chosen from the 249 ISO 3166-1 codes (Keycloak user-profile `options` validator). It reaches the console in the ID token only (`country` claim), never in the gateway's access token | **Default** (user's request) |
| 42.11 | Who gets one | Only people who come back from Register with no access. Staff and invited people who sign in keep "You don't have access yet". The console remembers in memory who registered, so only they may Try again | **Default** (developer's choice 2A) |
| 42.12 | Verify your email | First task of the Setup guide. The console opens Keycloak's own page (`kc_action=VERIFY_EMAIL`): the address, Open Gmail (Gmail addresses only), Resend email, change your email, back to the dashboard. The link in the email marks the address verified; the console shows "Email verified" with Done. Change your email uses `kc_action=UPDATE_EMAIL`; the new address is unverified. The console reads `email_verified` from the ID token, never from the query string, and asks Keycloak again at most every 15 s | **Default** (user's request, developer's choice 4A) |
| 42.13 | Verify your business | Locked until the email is verified (console 403 `EMAIL_NOT_VERIFIED`). Its button sits at the top right of the sandbox strip; the yellow banner is removed. The page shows one card per step with its status and opens one screen at a time (Back, Skip, Continue). Same fields and TEST-only rules as 42.7. Progress lives in the page only (lost on reload) | **Default** (user's request, developer's choice 3A) |
| 42.15 | Who counts as self-registered (fix of 2026-12-10) | Not the button that started the sign-in: the Register tab on the sign-in page, or a second console tab, made the console miss real registrations. Zoiko iD now marks every account an administrator creates (seeded personas, staff, invitees made by admin) with `zp_account_origin` = `provisioned`, an attribute only administrators can see or set; it reaches the console in the ID token only. An account without it is self-registered: with no access and no sandbox it gets one at sign-in, and "Create my sandbox" while it has none. The console also keeps up to 5 sign-in attempts per session, so another tab does not cancel a Register in progress | **Default** (bug fix) |
| 42.16 | Setup wizard and setup screens (change of 2026-12-11) | **Replaces 1A ("no wizard").** The user asked for setup screens laid out like the Stripe onboarding (layout and flow only; Zoiko Pay's logo, colours and words). The sandbox is still made at Register (42.9). A setup wizard then opens over the TEST dashboard: business name and location (the Register country filled in), website and what the business does, what the person needs (online payments, payment links, invoicing, recurring billing, something else), and guided or developer setup; then three first steps and "Go to sandbox" or "Get your live account now" (opens Verify your business; LIVE stays refused). Each Continue saves that screen through `PATCH /api/v1/onboarding/setup` (owner of a sandbox made here only, strict fields, audit names the fields and never the values). Skip always works. The answers live in the console's memory like 42.7 and only shape the console: the business name shows in the sandbox strip and the Setup guide, developer setup puts API key and webhook first. The sandbox keeps its name (developer's choice 1A). Every setup screen uses one panel (logo, thin progress bar, one narrow column, Back, Skip, Continue); each "Verify your business" card opens its questions there, one or two per screen. The Setup guide is a floating panel at the bottom right for everyone with setup steps, with groups and locked steps that say why (choice 6A). Zoiko iD's email pages (verify, change, "Email verified") and the console's own get a small top bar with ✕ and the title (choice 7A) | **Default** (user's request, developer's choices 1A to 7A) |
| 42.14 | Outgoing email | Keycloak reads SMTP settings from the git-ignored `deploy/compose/.env` (`ZP_SMTP_HOST`, `ZP_SMTP_PORT`, `ZP_SMTP_USER`, `ZP_SMTP_PASSWORD`, `ZP_SMTP_FROM`). Empty means Mailpit, as before. `make e2e-auth` always uses Mailpit | **Default** (user's request) |
| 42.17 | "Next step" card on the TEST sandbox dashboard (2026-12-15) | The middle of a sandbox made at Register shows one card with the first Setup guide step that can be started now ("Next, verify your email") and one button that does what the guide's own link does. It skips steps that are done, locked or hidden, and disappears when nothing is left to start (LIVE stays locked, so it never counts as startable). The panel, the header's Setup guide button and the card share one hook (`frontend/src/hooks/useSetupGuide.ts`), so they always agree; the header button now counts every group the panel counts (before, only "Set up payments"). Decision D: the card skips locked steps | **Decided by the developer (delegated by the lead), 2026-12-15** |
| 42.18 | Setup guide follows "What do you need?" (2026-12-15) | One group per need picked in the setup wizard, between "Verify your account" and "Set up your live account": Payment links (create your first product, create a payment link, pay a link with a test card), Invoicing (add a customer, create a test invoice, finalise and send it), Recurring billing (create a product with a recurring price, start a test subscription). Each step links to a console screen that exists today and ticks itself from the user's own successful actions (`/setup-progress`); a step whose screen doesn't exist shows locked, "Not available yet", and isn't counted. A step in two groups is counted once. Decisions: (A) "Set up payments" always shows, also when Online payments wasn't picked, because it holds contact details, bank account, API key and webhook; (B) "Pay a link with a test card" and "Finalise and send" open the list, since there is no record yet to link to; (C) "Create a product with a recurring price" is its own step: only a product the user created with monthly or yearly billing ticks it. **Role (1b):** a sandbox made at Register has the merchant owner role only (MOWN), which can't open Customers & Billing, Payment Operations or Finance. Steps in a group the owner picked are shown locked, "Your sandbox role can't open this area yet", and not counted; elsewhere they stay hidden as before. Permissions are not changed (see 42.L10) | **Decided by the developer (delegated by the lead), 2026-12-15** |
| 42.19 | "Today" on the TEST sandbox dashboard (2026-12-15) | Gross volume today, Yesterday, an hourly chart and the balance, from the sandbox's own TEST records only, through `GET /api/v1/sandbox/today?tz=…` (owner of a sandbox made at Register only; that sandbox's merchant only; TEST only). Gross volume = succeeded TEST payments. The balance uses the same calculation as Reports → Balance summary (payments minus fees, refunds, disputes and payouts) and says it is a TEST figure, not a ledger balance. 0.00 is shown only when the source says 0; if it can't be loaded the figures show "—". Decisions: (E) calendar today and yesterday in the viewer's time zone (checked on the server, UTC if unknown), not rolling 24-hour windows; (F) the owner sees their own sandbox's balance although their role can't open Finance reports: it uses only their own TEST payments, which they can already read. A sandbox owner can make a test payment only with their TEST secret key today (the console's Create Payment needs Payment Operations, 42.L10) | **Decided by the developer (delegated by the lead), 2026-12-15** |
| 42.20 | Setup guide top bar (2026-12-15) | Edit (show or hide steps; hidden steps aren't counted in the panel, the header button or the progress bar, and the Next step card skips them; "Show all steps" brings them back), Expand (a bigger panel; full height on phones), Minimise (the pill, as before) and Close (no panel and no pill; the header's Setup guide button opens it again). Hidden steps, expanded and closed are remembered in this browser, like minimise. Decision G: "Verify your email" can't be hidden, because it gates the business step | **Decided by the developer (delegated by the lead), 2026-12-15** |
| 42.21 | Which "Verify your business" (2026-12-15) | After PR #11, the Setup guide's step, the Next step card and the wizard's "Get your live account now" open merchant onboarding (`/merchants?screen=ZP-BRW-002`) when it says its database is configured (`GET /api/v1/onboarding/options` → `databaseConfigured`); otherwise, and on any error, they keep using `/verify`. With merchant onboarding, a draft shows "Continue your application"; an application past Draft (verification pending, information required, under review, approved) counts as done; a rejected one starts again. "Verify your email first" stays either way. `VerifyBusinessPage.tsx` stays until merchant onboarding runs on the normal `make up` setup (42.L11) | **Decided by the developer (delegated by the lead), 2026-12-15** |

**Open, and what each waits for:**

| # | Open | Waits for |
|---|---|---|
| 42.L6 | Abuse: anyone who can reach the Register page now gets a tenant without proving they own the email. Only the daily cap (42.2) and Keycloak's brute-force settings limit it. Decide whether production needs CAPTCHA, a verified email first, or both | Lead review, Security |
| 42.L7 | With Gmail SMTP set, verification and reset emails (with one-time links) leave the developer's machine through Google. Local development only; a shared or production sender needs Security's approval | Security |
| 42.L8 | ~~Who registered is kept in the console's memory~~ Resolved by 42.15: it now comes from Zoiko iD, so a console restart changes nothing | — |
| 42.L9 | Production Zoiko iD must set the same "provisioned" marker on every account it creates for staff or invitees; an account it creates without it would be treated as self-registered and could get a TEST sandbox | Zoiko iD team, lead review |
| 42.L1 | Accept or reject the exceptions 42.C1 to 42.C6 | Lead review |
| 42.L2 | A real tenant provisioning process with an independent checker (05-03) to replace the system identities (42.C4) | 05-03, Security |
| 42.L3 | Sandbox lifecycle: expiry, closing, deleting, and what happens when the owner grant expires | Product, Q35 |
| 42.L4 | Real KYB and the move from TEST to LIVE | Member 1 (KYB), Compliance |
| 42.L5 | Store verification answers durably (today they live in the console's memory and are lost on restart). The setup wizard's answers (42.16) are kept the same way: after a console restart the wizard does not show again and the answers are gone | Member 1 (KYB) |
| 42.L10 | A sandbox made at Register gets the merchant owner role (MOWN) only, which can't open Customers & Billing, Payment Operations or Finance. Its owner can't create products, payment links, invoices or a test payment in the console (only with the TEST secret key), so most "Set up payments" and need steps show locked (42.18). Decide whether a TEST sandbox owner should also get those areas in TEST | Lead review, Security |
| 42.L11 | Merchant onboarding (PR #11) needs its own database, which `make up` doesn't provision, so `/verify` is still what a plain local setup uses (42.21). Remove `VerifyBusinessPage.tsx` once merchant onboarding runs on the normal setup | Lead review, PR #11 owner |

## Q44 decisions (2026-12-17): self-hosted sanctions screening (TEST)

**Decided by the developer, pending lead and Compliance review.** The onboarding
SANCTIONS check gets a self-hosted TEST provider, `ZOIKO_SANCTIONS`, that screens
names and dates of birth against the free official lists only (US OFAC, UK, UN).
No paid vendor. No spec covers sanctions screening yet; the binding rule is the
header of `backend/src/onboarding/providers.ts`: "No adapter may infer PASS".
Country rules (`policy.ts`) and the onboarding screens are not touched (Naresh is
changing them). Nothing here is LIVE, and nothing ever rejects an application
automatically.

**Decisions.**

| # | Topic | Decision |
|---|---|---|
| 44.1 | Outcomes | CLEAR (no candidate at or above the threshold) passes the check. POSSIBLE_MATCH opens an alert and keeps the check PENDING for manual review. No list, a stale list or an empty name gives UNAVAILABLE, never a pass. The provider never returns FAILED. |
| 44.2 | Clearing a match | A new result source `MANUAL_REVIEW` (beside `PROVIDER_SANDBOX`), accepted only for SANCTIONS. Four-eyes: whoever clears a match cannot approve the same application, and an approval by that person does not count for activation or the dashboard. A reviewer (PCOMP or PRISK, never the application's owner) clears or confirms an alert once, with a reason (same rule as review reasons). Clearing passes the SANCTIONS check the alert was raised for; confirming fails it. Neither approves, rejects or suspends the application: those stay separate review decisions. |
| 44.3 | Business name | Screened too. Until the business row gets a SANCTIONS check (Naresh), the business name is covered by rescreening. |
| 44.4 | Threshold | Score 0–100; possible match at **85** or more. Tuned with the invented-name fixture table in the tests (`backend/test/sanctionsMatch.test.ts`). Measured 2026-12-17: invented names score 0–81 against the four real lists (all clear), and one name takes about 0.2 s to screen against all of them. A full listed name in another spelling stays a possible match even with a clearly different date of birth; a partial name with a clearly different date of birth does not. Changing the threshold or the algorithm triggers a full rescreen. |
| 44.5 | Freshness | A list counts as fresh for **36 hours** after our last successful check of it (download, or the publisher saying "not modified"). Not the publish date: OFAC's non-SDN file can go months without a new publish date. If any of the four lists is stale, screening gives UNAVAILABLE. Refresh every 12 hours. |
| 44.6 | XML parser | `fast-xml-parser` 5.12.1, MIT, pinned exactly. DOCTYPE and ENTITY declarations are refused; input must be valid UTF-8. |
| 44.7 | OFAC lists | The SDN list **and** the non-SDN consolidated list, kept as two sources (`OFAC_SDN`, `OFAC_CONS`). |
| 44.8 | Rescreening | When a list changes, applications that are approved, suspended or still in review are screened again against the changed entries. |
| 44.9 | Scope this round | Alert and decision API only; no screens. |
| 44.10 | Schema upgrade | Sandbox SQL used to apply only to a fresh volume. `0003_screening.sql` is applied by `make sandbox-upgrade`, which keeps existing data: a ledger table `sandbox_meta.applied` records each file, old volumes are baselined, and each pending file runs once in one transaction as `zp_sandbox_owner`. New volumes record their files at init. |

**Official sources (checked 2026-12-17 on the publishers' own sites).**

| Source | File | Checked against |
|---|---|---|
| UK | `https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.xml` | gov.uk "The UK Sanctions List" (links this file) and "Format guide for the UK Sanctions List" (Name 6 is the surname or entity name, DOB `dd/mm/yyyy` with `dd`/`mm` for unknown parts) |
| OFAC SDN | `https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML` | OFAC Sanctions List Service notice (2024-05-07) and the file itself |
| OFAC non-SDN | `https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/CONSOLIDATED.XML` | Same |
| UN | `https://scsanctions.un.org/resources/xml/en/consolidated.xml` | The file and its schema `https://scsanctions.un.org/sc-sanctions.xsd`. The UN landing page answered automated requests with an empty page, so it could not be read; confirm the URL there by hand |

Downloads follow at most 4 redirects, each one HTTPS and on that list's own hosts
(OFAC redirects to its US-government S3 bucket, UN to a signed Azure blob URL that
is never logged). Size is capped per list. A new file that fails to parse, or has
fewer entries than the list's floor or than 80% of the previous snapshot, is
refused and the previous snapshot stays in use.

**Choices made while building.**

| # | Topic | Choice |
|---|---|---|
| 44.11 | Database role | Screening tables live in a `screening` schema in the onboarding sandbox database, owned by `zp_sandbox_owner`, used by the existing runtime role `zp_sandbox_runtime` through explicit grants (screening is part of onboarding; no new role). Snapshots and the snapshot log are append-only or guarded; runs and alerts have tenant row-level security; every row is TEST. |
| 44.12 | Storage | Each list snapshot is stored as gzip JSON with its SHA-256, source URL, ETag and counts. Runs keep list versions, algorithm, threshold, score and candidate list IDs, but no names or dates of birth. |
| 44.13 | Local file | `npm run sanctions:refresh -- --file SOURCE=path` imports a downloaded file; it counts as fresh from the import time. |
| 44.14 | Name matching | Normalised names (accents removed, titles and company suffixes dropped), per-word Jaro-Winkler with a consonant-skeleton phonetic key (not Double Metaphone), date-of-birth bonus or penalty; algorithm `ZP_NAME_DOB_1`. |
| 44.15 | Passing subject data | The adapter is given the subject's name and date of birth in memory for each check. `providers.ts` gets one new entry; its interface and the verification worker are unchanged. |
| 44.16 | Audit | Every screening result and alert is written to `onboarding.audit` with the application, without names or dates of birth. |
| 44.17 | Who is rescreened | Only TEST tenants the console knows (`merchants('TEST')`, which includes Register sandboxes). A registration still on its temporary `reg_…` tenant can't be listed (row-level security, no bypass role), so it is screened only by its own check. Every application of a tenant is read, 100 per page in creation order, by both the onboarding sweep and rescreening. |
| 44.18 | Turning it on | Off by default. `ONBOARDING_SANCTIONS_SCREENING=enabled` (with the onboarding database) starts it in the console backend; never in production. It refuses to run, and logs why, if a Sumsub configuration is set and covers SANCTIONS or cannot be read to confirm that it doesn't: only one provider may decide the check. Lists refresh every 12 hours; submitted applications are swept every minute and after each list change. While the lists are stale nothing is screened, so a check doesn't spend its five attempts on UNAVAILABLE. A check with an open alert is not screened again until a person decides the alert. |
| 44.19 | Alerts API | `/api/v1/onboarding/screening`: `GET /status` (list freshness, algorithm, threshold, refusal), `GET /alerts?tenant=&status=`, `GET /alerts/:id?tenant=` (the alert, its run and the listed entries it matched: public list data, no applicant data), `POST /alerts/:id/decision?tenant=` with `{decision: clear\|confirm, reason}`. Reviewers only, TEST only. The alert is decided first, so two reviewers can't both decide it; then the application records `screening.alert.cleared` or `screening.alert.confirmed`. If that second step fails, the same reviewer repeating the same decision completes it. |
| 44.20 | How rescreening runs | Each person and the business of approved, suspended and in-review applications. When a list changes, only against the new or changed entries; on first start, for a list seen for the first time, and when the algorithm or threshold changes, against everything (recorded as an ALGORITHM log entry). One `screening.rescreen.recorded` audit event per application lists each subject's result. A possible match opens a RESCREEN alert; an approval is never withdrawn automatically. The audit event raises the application's version, so an owner editing an INFORMATION_REQUIRED application at that moment is asked to reload. |

**Open, and what each waits for:**

| # | Open | Waits for |
|---|---|---|
| 44.L1 | Accept the threshold, scoring and four-eyes rule; who may clear or confirm a match | Compliance, lead review |
| 44.L2 | What a confirmed match, or an open RESCREEN alert on an approved merchant, does to the application. Today a confirmed onboarding match fails the SANCTIONS check, so approval is blocked; an approved merchant stays approved until a reviewer suspends it. Nothing is rejected or suspended automatically | Compliance |
| 44.L3 | A SANCTIONS check on the business row (44.3) | Naresh (onboarding) |
| 44.L4 | Rescreening for registrations still on a `reg_…` tenant (44.17) | Tenant provisioning (05-03), a cross-tenant job role |
| 44.L5 | Reviewer screens for alerts (44.9) | Product |
| 44.L6 | LIVE screening, other lists (EU, national lists) and a paid provider if ever needed | Compliance, Member 1 (KYB) |
| 44.L7 | In LIVE, a confirmed sanctions match on an approved merchant must freeze that merchant's payouts at once (no money leaves; incoming funds held), until Compliance decides. Not built: TEST has no payouts, and a confirmed match today only records the decision and leaves the merchant approved until a reviewer suspends it (44.2, 44.L2). Needs a payout hold owned by the money-moving side, not the console (ADR 0003, 0006), and its own audit trail | Compliance, Finance, Payments (BC-03/BC-04), before LIVE |

## Q45 decisions (2026-12-19): merchant webhooks (BC-09)

**Partly decided by the developer (Integrations), the rest pending the lead.**
Plan: [docs/plans/webhooks.md](plans/webhooks.md). 04-07 controls: where it and
another spec disagree, the build stops and an ADR is raised (04-07 §1). Only
phase 1 is built (domain, schema and store, dispatcher and endpoint test events);
nothing that depends on a pending item is built. TEST only.

**Decisions.**

| # | Topic | Decision |
|---|---|---|
| 45.1 | Where | BC-09 `notify` in Go (deployable D4, governance): schema `notify`, runtime role `zp_governance`, PostgreSQL outbox and inbox (ADR 0002, 0006; 04-06 §11.2). The console becomes a thin layer that stores nothing (ADR 0003). The console TEST sender (Q43) is frozen and retired in phase 3. |
| 45.2 | Signature (D3) | `ZP-WH-HMAC-V1` (04-07 §6): HMAC-SHA256 over `zoikopay.webhook.v1`, timestamp, endpoint ID, event ID, delivery ID and the body's SHA-256, one per line; base64url without padding; header `ZoikoPay-Signature: v1,t=…,kid=…,sig=…`, plus `ZoikoPay-Event-Id`, `ZoikoPay-Delivery-Id`, `ZoikoPay-Endpoint-Id`. Receivers accept **±300 s**. The Stripe-style `t=,v1=` header is dropped. Pinned by the 04-07 §6.2 vector (checked from its published digest: the vector's body is in the spec's companion ZIP, which the repo does not have). |
| 45.3 | Secret roll (D4) | Two-phase. Start: a NEXT key is created and shown once; signing stays on the ACTIVE key. Switch: a test event signed with NEXT is acknowledged, then NEXT becomes ACTIVE and the old key RETIRED, never used again. A NEXT older than the overlap limit is revoked. Emergency roll: new key ACTIVE at once, the old and any NEXT revoked. The overlap limit is configuration (04-07 DEC-06). |
| 45.4 | Retries (D5) | The 04-07 §9 proposal: 10 attempts at 0, 1, 5, 15, 30, 60, 120, 180, 240 and 360 minutes after the previous one, 0–20 % jitter, hard 24-hour limit; Retry-After honored only inside the limit. Retry on 408, 425, 429, 5xx and no answer (a timeout or reset is "no answer", never a failure). Stop on 3xx (no redirects) and other 4xx. Block at once on unsafe egress or a bad certificate. A fast TEST schedule may be configured; it is refused in LIVE. |
| 45.5 | Activation (D7) | An endpoint starts in PENDING_VERIFICATION and becomes ACTIVE only after one signed test delivery is acknowledged with a 2xx. Changing the URL needs a new verification. |
| 45.6 | Endpoint and key states | Endpoint: PENDING_VERIFICATION, ACTIVE, DISABLED (paused by the merchant), SUSPENDED, REVOKED (deleted; terminal). 04-07's ROTATING_KEY is a key state here (NEXT), not an endpoint state, and DRAFT is not used: an endpoint is saved only with a checked URL. Key: NEXT, ACTIVE, RETIRED, REVOKED; at most one ACTIVE and one NEXT per endpoint. |
| 45.7 | Egress (D8) | Checked at registration and on every attempt (04-07 §8, WH-INV-19): https only, no userinfo, allowlisted ports, no IP literals or numeric hosts, no single-label or internal names, every resolved address checked against the blocked IPv4 and IPv6 ranges in the plan, the socket pinned to the checked address, no proxy, no redirects. `http://localhost` is refused unless a local-only TEST flag is set (off by default, refused in LIVE). |
| 45.8 | Who manages endpoints (D9) | MDEV, per 02-02 WEBHOOK.CONFIG.UPDATE ("Step-up / owner for production"). The console today also lets MOWN and MOPS manage them; that ends with the console sender. |
| 45.9 | First events (D10) | Endpoint test events first. Their type is the provisional `webhook_endpoint.test`, kept in one constant until the catalogue (45.L1) is approved; the body says `"simulated": true`. |
| 45.10 | Payload (D12) | No `aggregate_version` in public payloads. |
| 45.11 | Settlement and bank receipt (D14) | No settlement or bank-receipt events in the pilot. |
| 45.12 | Secrets at rest | 256-bit random secrets, AES-256-GCM under a key-encryption key from a key file (git-ignored locally), bound to tenant, endpoint and key ID; URLs are encrypted the same way. Shown once on create or roll; never logged. |
| 45.13 | Numbering (D15) | The webhook question numbered Q36 (a duplicate of the staff-grants Q36) is now Q43. Q35 is also used twice (tenant lifecycle and solo approval); not changed here. |

**Open, and what each waits for:**

| # | Open | Waits for |
|---|---|---|
| 45.L1 | Public event names and payloads (D1, 04-07 DEC-02): the proposed catalogue in the plan. Subscriptions and the projector wait for it | Lead, API Product |
| 45.L2 | The gateway (D1) calling notify (D4) is not a 03-03 N2 path (D1→D2, D2↔D4, D2→D3, D3→D4 only). Needs an ADR before gateway routes or console screens (D2) | Lead, Architecture |
| 45.L3 | Auto-suspend thresholds and what happens to held events (D6, 04-07 DEC-07). Built only as configuration placeholders, off until set | Lead, Product, SRE |
| 45.L4 | Onboarding event wording; no sanctions webhook (tipping-off, WH-INV-09) (D11) | Lead, Compliance |
| 45.L5 | Retention of events, deliveries and attempts, and what deleting an endpoint keeps (D13, 04-07 DEC-11) | Lead, DPO, Legal |
| 45.L6 | Held deliveries are not re-queued when an endpoint is re-enabled. Phase 1 holds a delivery (status `HELD`, off the schedule) when its endpoint cannot receive at send time, e.g. disabled after the event was queued; nothing sends it later. Whether re-enabling resends held deliveries, within what age, is phase 2 and ties in with 45.L3 | Lead, Product |
| 45.L7 | Proposed, not frozen: the public ID prefixes `we_` (endpoint), `kid_` (signing key), `evt_` (event), `dlv_` (delivery), `dlat_` (delivery attempt) in `internal/platform/ids` (ADR 0001 §6 names only `pi_`, `op_`, `re_`, `mer_`); and the placeholder API version `2026-12-19` (`app.DefaultAPIVersion`, configurable with `ZP_WEBHOOK_API_VERSION`) stamped on endpoints and events until the public API is versioned in phase 2 | Lead, API Product |

## Missing documents

The Master Register lists **199** engineering documents (ZP-EDS-01-01 to
ZP-EDS-19-10). Only **51** are in `docs/` (see `docs/spec/INDEX.md`).

**03-03 and 03-04 are not missing.** The founder brief lists them as missing,
but they are present: 03-03 is `Zoiko_Pay_Document_27_Topology_Module_Contracts.docx`
and 03-04 is `Zoiko_Pay_Document_28_Regional_Cell_Residency_Legal_Entity_Architecture.docx`.

Missing, by group:

| Group | Present | Missing |
|---|---|---|
| 01 Charter and governance | 01-01 to 01-12 | none |
| 02 Product requirements | 02-01 to 02-12 | none |
| 03 Architecture | 03-01 to 03-10 | 03-11 |
| 04 API and integration | 04-01 to 04-11 | 04-12 |
| 05 | none | 05-01 to 05-09 |
| 06 Payment lifecycle | 06-01 | 06-02 to 06-12 |
| 07 | 07-02 | 07-01, 07-03 to 07-10 |
| 08 | none | 08-01 to 08-09 |
| 09 Ledger | 09-01, 09-02 | 09-03 to 09-12 |
| 10, 11, 12 | none | all (10-01 to 10-10, 11-01 to 11-10, 12-01 to 12-10) |
| 13 | 13-01 | 13-02 to 13-12 |
| 14 to 19 | none | all (14-01 to 19-10) |

The skeleton does not need any of them. Each later milestone must confirm
its governing documents exist before it starts.
