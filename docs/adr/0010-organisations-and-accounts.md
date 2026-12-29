# ADR 0010: Organisations with several accounts, and choosing who signs in

- Status: **PROPOSED**, needs lead, CTO and Security approval. 01-02 §10.2 state: DRAFT. TEST only. Security scope: yes. Financial scope: none (no money moves between accounts, no combined balances).
- Date: 2026-12-29
- Author: to be named
- Accountable architecture owner: Global CTO; person to be named
- Mandatory concurrence: CISO / Security Engineering Lead (tenant provisioning, authorization scope, identity protocol); person to be named
- Amends:
  - [ADR 0003](0003-admin-console-bff.md): the console keeps an account selection, re-checked against live grants on every request.
  - [ADR 0008](0008-one-sign-in-page.md): a sign-in chooser, and sign-out through Zoiko iD.
  - OPEN_QUESTIONS Q39 39.5: the grant switcher it was waiting for.
  - OPEN_QUESTIONS Q42 42.C1 and 42.C2: more TEST organisations and accounts per person, with limits.
- Builds on: ADR 0002 (one schema and one database role per context), ADR 0005 (IDs, idempotency, tenant RLS), ADR 0007 (provider-agnostic token verification)
- Specs: 02-02 WF-001, §2.2, §2.3, AT-005 to AT-007; 03-05 §2.1, §2.2, §3.2, §4.1, §6.3, §11.1, §13.1, §17 A01, A02, A06, A16, A30; 03-04 §5 CELL-001, CELL-002; 04-03 MER-INV-01, 02, 07 to 09, 19, 24, §1.1; 04-08 §5, §6
- Still open in the specs: 03-05 D-003 (merchant hierarchy and delegation), 04-03 DEC-11 (legal entities per tenant), 05-03 (tenant provisioning; not in the pack)
- Related: [OPEN_QUESTIONS.md](../OPEN_QUESTIONS.md) Q46 (payment tables and the tenant of a merchant), Q47 to Q52

## Words

The console says **organisation** and **account**. The API and the database keep
**tenant** (`ten_…`) and **merchant** (`mer_…`). An organisation is one tenant; an
account is one merchant of that tenant.

## Context

- People asked for one sign-in that reaches several businesses: more accounts in
  their own organisation, and separate organisations that share nothing.
- The tables already allow many merchants per tenant, and grants for a whole
  tenant or one merchant. But only the Register sandbox could create anything
  (one per person, Q42), and the console used one grant only (Q39 39.5).
- 02-02 WF-001 asks for a "verified workspace switcher" and "choose authorized
  workspace" with "no tenant enumeration".
- 03-05 §11.1 and A02: membership of a parent does not authorize every
  sub-merchant. 03-05 §6.3: no figures combined across tenants.
- 04-03 §1.1: no unbounded merchant switching.
- Keycloak 26.4.7 (local Zoiko iD) does not support `prompt=select_account`
  (checked in its discovery document); it supports `prompt=none` and logout
  with `client_id` and a confirmation page.
- While planning this, a fault was found in the gateway's payments proxy: it
  could pair a merchant with another tenant's grant. It was fixed first, on its
  own branch (Q46).

## Options considered

**Creating organisations and accounts (database):**

- (A, chosen) Two SECURITY DEFINER functions. "Separate account" runs as the
  existing `zp_sandbox_provisioner`, whose rules already allow exactly a new
  tenant, its first DRAFT merchant and its first organisation-wide owner grant.
  "Account in this organisation" runs as a new `zp_account_provisioner` that
  may insert one DRAFT TEST merchant into an existing TEST tenant and nothing
  else.
- (B) Widen `zp_sandbox_provisioner` to add merchants to existing tenants:
  more power in one role.
- (C) Let `zp_gateway` insert merchants directly (it holds INSERT under RLS):
  the database would not check who is an owner, or any limit.

**Sign-in:**

- (A2, chosen) A silent check with Zoiko iD (`prompt=none`), then "Continue as
  <email>" or "Use another account"; the second ends the Zoiko iD session
  through its own logout page (`client_id`, registered
  `post_logout_redirect_uri`, confirmation). No token reaches the browser.
- (A1) Logout with `id_token_hint`: the ID token would pass through the browser.
- (B) A Keycloak extension: not provider-agnostic (ADR 0007).
- (C) `prompt=login` only: the old session survives.
- (D) Keycloak Organizations: Keycloak would own membership, against 03-05
  §11.2 (Zoiko Pay's own grants decide authority).
- (E) No chooser.

## Decision

1. **Data.** Organisations and accounts are created and read only by the merchant
   module (BC-01), through the gateway. The database makes every ID. The console
   holds only the selected account, as a hint that is checked against live
   grants on every request; it never sends a tenant or merchant that the
   gateway does not check again.
2. **Create, TEST only.** Both functions refuse LIVE, take the same advisory
   lock as sandbox creation (so the limits cannot race), and replay the first
   answer for the same Idempotency-Key and body (04-08); the same key with
   another body is refused.
   - **Separate account** (`POST /v1/tenants`): a new tenant, one DRAFT TEST
     merchant and an organisation-wide owner (MOWN) grant for the caller, with
     the sandbox system maker and checker (Q42 42.C4) and the sandbox grant
     lifetime. It shares nothing with the caller's other organisations. Allowed
     even if the caller already holds grants elsewhere (unlike Register's ZS003).
   - **Account in this organisation** (`POST /v1/tenants/{tenant_id}/merchants`):
     one DRAFT TEST merchant in an organisation where the caller holds a live
     **organisation-wide owner** grant (`MERCHANT.CREATE`, Q49). The gateway
     checks it, and the function checks it again inside its own transaction, so
     an owner revoked a moment before is refused. No grant is created.
   - Then the account's setup answers are stored per account in BC-01 (answer
     1a), not in the console.
3. **Limits.** Organisations per person (the Register sandbox included),
   accounts per organisation, and a deployment-wide cap per rolling 24 hours.
   All three are required gateway settings with no defaults
   (`ZP_TEST_ORGANISATIONS_PER_PERSON`, `ZP_TEST_ACCOUNTS_PER_ORGANISATION`,
   `ZP_TEST_ACCOUNT_DAILY_LIMIT`; local 3, 5 and 200). Nothing can be deleted yet
   (Q51), so the first two are lifetime totals. The console adds a per-person
   rate limit (local 5 per 10 minutes).
4. **Who sees a new account.** Only grants that already cover it: the
   organisation's organisation-wide grants. From now on a new grant for any
   role other than owner must name one account (answer 2b, Q48, pending the
   lead); existing organisation-wide grants are not changed.
5. **One account at a time.** The console's scope is exactly the selected
   account, also for an organisation-wide grant. The active grant is one grant
   covering it, in Q39 39.5 order. Roles are never merged across accounts or
   organisations. No combined totals or balances ("All businesses" is removed,
   Q52).
6. **Reading.** `GET /v1/access_context` (02-02 WF-001 `GET /me/access-context`)
   lists the caller's organisations and, in each, only the accounts their live
   grants cover, with the roles held on each. It never counts hidden accounts,
   and an organisation the caller has no grant in is never named.
7. **Sign-in.** Option A2 above. "Use another account" and Sign out both end
   the Zoiko iD session. Only the logout return address changes in the realm.
8. **Payments.** The payments proxy takes the tenant from the merchant's stored
   record and accepts only a grant in that tenant (Q46).

## Consequences

- A person can hold grants in several organisations; the console handles one
  account at a time.
- Organisation-wide grants made before this ADR still widen each time an
  account is added to their organisation (Q48).
- Two more TEST exceptions to governed tenant provisioning (05-03 is missing),
  recorded as Q47.
- Staff and admin-made Zoiko iD accounts may not create organisations. Only the
  console can see that marker (an ID-token attribute); the gateway cannot, so a
  caller with a valid access token can create organisations up to the limits
  (recorded for Security in Q47).
- An existing local database needs the new role `zp_account_provisioner`
  created once before `make migrate` (runbook `local-auth-e2e.md`).
- A production Zoiko iD must support `prompt=none` and RP-initiated logout with
  `client_id`.

## Tests required before acceptance

- Another tenant: creating in, or reading, an organisation without a grant is
  the same 404 as an unknown one; idempotency keys never replay across people.
- Sibling account: a grant on one account only does not list or reach the
  other accounts of the organisation, and cannot create one (403).
- Revoked role: creating after the owner grant is revoked is refused by the
  gateway and, if the revoke lands in between, by the database.
- Double click: two concurrent requests with the same key make one
  organisation or account and get identical answers.
- Limits and LIVE: each limit, the daily cap, and LIVE are refused.
- Database: neither provisioner role can write outside its rules (RLS and the
  scope triggers), and runtime roles can call nothing else.

## Rollback

Revert the gateway and console commits. Migrations are forward-only (ADR 0005):
the new tables, functions and role stay and are unused, and the organisations
and accounts already created stay, as nothing is deleted.
