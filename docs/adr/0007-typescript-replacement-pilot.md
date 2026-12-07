# ADR 0007: TypeScript replacement pilot

Date: 2026-11-24. Status: implementation authorized by the project owner; formal CTO, Product and Finance sign-off pending.

The owner requested a replacement backend based on *Zoiko Pay Engineering Build Plan #2.docx* and then instructed us to continue building. The new implementation is a parallel local pilot, not a migration of production data. Existing Go services and the Express/React console remain available until replacement behavior and cutover are reviewed.

Decisions implemented:

- Node 22, TypeScript, NestJS, pnpm/Turbo and PostgreSQL 16 in a separate database/volume.
- D1 Control, D2 Execution, D3 Finance and D4 Governance expose public package entry points. Cross-module private imports are rejected. SQL remains with its owning module and runtime role.
- PostgreSQL tenant RLS, transaction-scoped tenant settings, restricted runtime roles, hashed/revocable sandbox keys and signed OIDC access tokens. User membership and role come from the database, not JWT role claims.
- Identity bootstrap uses two narrowly scoped SECURITY DEFINER functions owned by the migration administrator. Runtime roles cannot read the underlying user/membership tables. These functions are an explicit exception to ordinary tenant-bound reads and must remain fixed and parameterized.
- API key writes and D1 outbox records share one transaction. D4 consumes through its public interface, recording inbox and audit evidence atomically. Delivery is at least once; inbox deduplicates replay.
- Wire money uses integer strings; internal arithmetic uses bigint. The inherited provisional 15-digit transaction cap remains provisional. Currency support currently covers USD, GBP and EUR for validation; eligibility permits only USD in the fictional pilot.
- OpenTelemetry generates the trace ID used by response headers, request logs and audit rows. Optional OTLP export uses PILOT_OTLP_ENDPOINT. Exporter delivery itself has not been acceptance-tested.

Scope and contract decisions still pending:

- The pilot scope and module ownership sheets require actual human signatures; no signature is inferred from an instruction to build.
- Canonical existing state names remain FAILED and REQUIRES_CUSTOMER_ACTION. Build Plan #2 uses alternative terminology in places; do not silently rename controlled contracts.
- The pilot API follows the existing snake_case URL convention, while the new document shows some hyphenated routes. Freeze the final public API before client cutover.
- Pilot key lifecycle event names are provisional and are not registered payment events. Before Stage 2, agree canonical payment event names, token creation timing, role mapping and the signed Finance oracle.
- Public IDs use prefixed UUIDv7 values, but this pilot schema has not yet adopted the full legacy internal/public ID separation. That migration is a prerequisite to claiming legacy contract parity.
- Local Keycloak realm, demo users and password grant are development fixtures only. Hosted Zoiko iD, approved browser PKCE clients, external provider sign-in and production key configuration remain separate work.

The owner subsequently requested completion of the sandbox backend and test keys with Stripe/Razorpay-style developer patterns. The local pilot now implements simulated payment create/confirm/cancel/authentication completion, stable provider instructions, UNKNOWN inquiry recovery in Temporal, reserved partial refunds, provider and merchant signed webhooks, draft balanced journals, synthetic reconciliation, independent correction/export approvals and an idempotent CoreX stub. Runtime database roles are checked before startup. Payment final outcomes and economic totals require persisted matching evidence at the database boundary.

`zp_sk_test_` keys authenticate merchant servers; `zp_pk_test_` keys identify the sandbox token endpoint and cannot execute financial commands. Both are revoked together. Webhook secrets are encrypted with an environment key; the checked-in all-zero key is explicitly a disposable local development default and cannot be used in a production deployment. Generated merchant test credentials are owner-readable files under ignored `.sandbox/`.

The simulator and stub have separate schemas and restricted roles. Temporal activities reuse persisted attempt references; UNKNOWN never causes another charge or a fallback PSP. The explicit 30-iteration, one-second recovery window and five-attempt webhook delivery policy are fictional sandbox settings, not approved production policies. Stored economic instructions, evidence, journals and import files are immutable; corrected files and reversal journals preserve prior evidence.

State and contract differences remain owner decisions. The sandbox retains canonical FAILED and REQUIRES_CUSTOMER_ACTION and requires the simulator token at intent creation. Cancel is allowed only before dispatch from REQUIRES_CONFIRMATION. Capture uses the registered payment.capture.confirmed.v1 name. Provisional local refund/conflict/recovery events remain sandbox-prefixed. Finance uses the guide's draft oracle and labels every journal DRAFT_SANDBOX; no production accounting approval is inferred. Financial D2 POST commands use tenant/principal/route/key idempotency. Other operations use their documented durable business identifiers (file hash, effect key, correction or batch ID); this is not exact Stripe API compatibility.

The existing frontend still uses its original BFF and fixtures. Real PSP adapters, hosted buyer checkout, external provider credentials, production approval gates and deployment operations remain outside this fictional backend pilot. No live money or real provider credentials are enabled.

See [pilot runbook](../pilot/README.md) and [scope sheet](../pilot-scope.md).
