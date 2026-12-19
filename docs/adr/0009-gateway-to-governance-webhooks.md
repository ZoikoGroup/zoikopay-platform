# ADR 0009: Gateway to governance for webhook configuration (D1 → D4)

- Status: **PROPOSED**, drafted by the developer for the lead (OPEN_QUESTIONS Q45 45.L2). Security scope: yes. Financial scope: none.
- Date: 2026-12-19
- Author: to be named
- Accountable architecture owner: Global CTO; person to be named
- Mandatory concurrence: CISO / Security Engineering Lead (new private call path); person to be named
- Amends: 03-03 §2.2 N2 call paths, for one purpose only (below)
- Builds on: ADR 0002 (module boundaries), ADR 0006 (BC-09 owns merchant webhooks), ADR 0007 (token verification)
- Specs: 03-03 §2.2 and §04 manifests, 04-01 §10, 04-07, 04-11 (`webhook_endpoint:manage`), 02-02 WEBHOOK.CONFIG.UPDATE
- Related: [OPEN_QUESTIONS.md](../OPEN_QUESTIONS.md) Q45 (45.8, 45.15, 45.L2, 45.L8), [plan](../plans/webhooks.md)

## Context

Merchant webhooks live in BC-09 `notify`, in deployable D4 governance (Q45 45.1): endpoints, sealed signing
secrets, public events, deliveries and attempts are in schema `notify`, written only by `zp_governance`.

Merchants and the console must manage them through the public API, and only D1 (the gateway) faces the
internet (03-03 §2.2 N1). The N2 table allows D1→D2, D2↔D4, D2→D3 and D3→D4 only, so the gateway has no
permitted way to reach notify.

The 03-03 §04 manifests already have D1 calling D4 privately for one purpose: the authorization adapter
reads "Private D4 policy + cached signed snapshot", and the policy decision service is "Private A/B → D". The
N2 table does not list that path. This ADR adds a second, equally narrow D1→D4 use.

Delivery itself does not need this ADR: internal events reach D4 through the broker path ("notification-workers:
Broker → D"), which the pilot implements with the PostgreSQL outbox and an intake table (Q45 45.14).

## Options considered

| # | Option | For | Against | Outcome |
|---|---|---|---|---|
| A | **Private D1→D4 call, webhook routes only** | One hop; the owner of the data answers; matches the §04 manifest pattern for policy | Adds a call path to N2 | **Proposed** |
| B | D1→D2→D4 (execution forwards to governance) | Uses only listed N2 paths | Puts webhook configuration and signing secrets in payment execution's trust boundary; an extra hop and failure point; D2 gains a non-payment API | Rejected |
| C | Webhook configuration owned by D1, sent to D4 as events | No new call path | Signing secrets would cross deployables in events; verification and delivery results must flow back; two copies of endpoint state | Rejected |
| D | Expose D4's webhook API on the internet | No gateway change | Breaks N1 (only D1 is public) and duplicates edge controls (WAF, rate limits, authentication) | Rejected |
| E | Option A, but D4 resolves permissions from its own grants copy fed by merchant events | D4 does not trust the gateway's view of grants | Stale grants risk ("never invent a permission from stale or missing authority", 03-03 §04); more moving parts | Kept as a fallback if the lead rejects trusting the gateway's resolution |

## Decision (proposed)

1. **One new private path, D1 → D4, for merchant webhooks only.** The gateway forwards an allowlist of routes
   and nothing else:
   - `GET /v1/event_types`
   - `/v1/merchants/{merchant_id}/webhook_endpoints` and everything below it
   - `/v1/merchants/{merchant_id}/webhook_deliveries` and everything below it
   - `/v1/merchants/{merchant_id}/events` and everything below it

   No other D4 capability (policy authoring, risk, audit) becomes reachable from the gateway. D4 never calls D1.
2. **Authentication and authorization at both ends.**
   - The gateway verifies the user's access token (ADR 0007) and resolves their grants, because it owns
     memberships.
   - It forwards the token, plus a short-lived **authorization context** it signs: subject, tenant, merchant,
     environment, personas for that merchant, `auth_time`, request ID, and a hash of method, path and body.
     The context lives 60 seconds.
   - D4 verifies the token again, verifies the context's signature, audience, lifetime and request binding,
     and then applies its own rules: tenant row-level security, deny by default, MDEV or MOWN to manage and
     the Developers area to view (Q45 45.8, 45.L8), step-up where required.
3. **Transport.**
   - In a cell: mTLS with workload identity on N2, with an egress allowlist on D1 for D4's address only.
   - Locally: the compose network. The gateway's context-signing key is an Ed25519 key in a git-ignored key
     file; governance is configured with its public key only.
4. **Limits.** Per-merchant rate limits at the gateway; 10-second timeout and no retries for non-idempotent
   calls (POSTs carry `Idempotency-Key`, so the client may retry); request size cap; error bodies passed
   through as RFC 9457 problems without D4 internals.
5. **Audit at both ends.** The gateway records the call it forwarded; governance records the decision and
   the change (Q38 audit log, `zp_audit`). Secrets never appear in either.

## Consequences

- The console's webhook screens can use real data once this is approved. Until then they run on TEST fixtures
  that match the OpenAPI contract (plan, phase 3).
- The gateway gains a small, tested reverse-proxy component with a fixed route allowlist.
- A second key pair to manage (the context-signing key), rotated like other service keys.
- If the lead prefers option E, only point 2 changes: D4 would read permissions from its own grants copy
  instead of the gateway's context.

## Tests required before acceptance

- Only allowlisted routes are forwarded; any other path through the gateway to D4 is refused.
- A missing, tampered, expired or wrong-audience context, or one bound to another request, is refused by D4.
- A token for tenant A cannot reach tenant B's endpoints (404, not 403), through the gateway and directly.
- MOPS can read but not change endpoints; MDEV and MOWN can change them; nobody else can see them.
- End to end through the gateway: create an endpoint, send a test event, see the delivery.

## Rollback

Remove the route allowlist from the gateway. Nothing else depends on the path; the webhook data stays in D4.
