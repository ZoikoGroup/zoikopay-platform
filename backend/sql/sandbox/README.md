# Dedicated TEST sandbox schemas

`make up` initializes these files in two independent Compose PostgreSQL services on **fresh volumes**:

- `onboarding-db`: `0001_onboarding_sandbox.sql`, then `0003_screening.sql` (sanctions screening, Q44)
- `passkeys-db`: `0001_passkeys.sql`, then `0002_passkey_recovery.sql`

They are not gateway migrations and must stay outside `db/migrations` and sqlc generation. The NOLOGIN `zp_sandbox_owner` owns every schema/table. The login `zp_sandbox_runtime` has no superuser, owner, role-membership or BYPASSRLS privileges. Append-only records have no UPDATE/DELETE grant; account-scoped passkeys and expiring ceremonies have the deletion rights required by recovery/consumption. Screening snapshots and alerts allow updates only to the guarded columns their triggers permit.

PostgreSQL entrypoint initialization runs once per fresh volume. Existing sandbox volumes are preserved on restart, not silently rewritten. Every database records the files it has applied in `sandbox_meta.applied`.

To add a new file to an **existing** database, keeping its data, run `make sandbox-upgrade` (`deploy/compose/sandbox/upgrade.sh`). It applies each file that is not yet recorded, once, as `zp_sandbox_owner`, in a single transaction, and never drops or rewrites anything. A database made before the ledger existed is first marked with the files its first start applied. Add new files with the next free number, list them in both `init.sh` and `upgrade.sh`, and never edit an applied file. `make nuke` destroys local volumes; it is never an upgrade procedure for data you need to keep.
