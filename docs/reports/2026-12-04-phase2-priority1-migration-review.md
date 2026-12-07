# Priority 1 migration review — before application

Scope: `0034_payment_recovery_resolution.sql`, reviewed before test or installed application.

Essential new fact: existing escalation and Finance hold records are immutable historical facts; neither can represent a separate independent approval bound to a particular successful observation. The migration adds append-only `execution.recovery_resolutions`; it does not change historical hold flags or delete records.

Source of truth: persisted tenant/payment/operation/attempt association and immutable provider evidence. Only successful registered SIM inquiry or signature-verified SIM callback evidence can support a proposal. Provider reference, amount, currency, operation, payment status/capture totals, conflict/review flags and tenant are revalidated for every effective hold read. Failed/unknown/unverified/contradictory evidence cannot resolve a hold. Neither the payment maker nor proposal author may approve. The endpoint additionally requires authenticated human approver membership; client role/tenant overrides are rejected.

Reviewed DDL: additive table/indexes with tenant RLS, composite operation FK, proof/proposal references, immutable update/delete/truncate triggers, and least-privilege SELECT/INSERT grants. A before-insert database guard rejects invalid proof and non-independent proposals/approvals. Narrow SECURITY DEFINER read functions use a fixed `pg_catalog` search path and require the caller's tenant setting; PUBLIC execution is revoked. Finance receives no new Execution table grants.

Existing Finance hold rows are retained. The application export precheck and database export trigger use the same current guard; only an unresolved-operation hold with a valid independent resolution can cease blocking. Conflict holds remain blocking, including a contradiction received after approval. Reconciliation requirements, journal posting/immutability, financial export approval and ACK behavior are unchanged. The migration contains no DELETE, TRUNCATE, journal INSERT/UPDATE, KYC change, provider activation or historical backfill.

Permitted operational transitions: unresolved escalation -> successful observation (still held) -> independent proposal (still held) -> independent approval/current proof (that operation's recovery hold resolved). Decline, conflict, review, changed proposal basis or unverified evidence remains held. Duplicate success and stale UNKNOWN cannot overwrite terminal state; new contradictory evidence reactivates effective blocking without deleting the decision.

Application gate: run the complete migration/upgrade and Priority 1 test suite in disposable PostgreSQL first; compare installed financial/KYC fingerprints and all 24 legacy denials before any installed application. Install only after those checks pass. Rollback is application-only/fail-closed; retain additive tables and immutable decisions. No destructive down migration is authorized.
