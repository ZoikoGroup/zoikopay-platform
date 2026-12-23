# Dedicated TEST sandbox schemas

`make up` initializes these files in two independent Compose PostgreSQL services on **fresh volumes**:

- `onboarding-db`: `0001_onboarding_sandbox.sql`
- `passkeys-db`: `0001_passkeys.sql`, then `0002_passkey_recovery.sql`

They are not gateway migrations and must stay outside `db/migrations` and sqlc generation. The NOLOGIN `zp_sandbox_owner` owns every schema/table. The login `zp_sandbox_runtime` has no superuser, owner, role-membership or BYPASSRLS privileges. Append-only records have no UPDATE/DELETE grant; account-scoped passkeys and expiring ceremonies have the deletion rights required by recovery/consumption.

PostgreSQL entrypoint initialization runs once per fresh volume. Existing sandbox volumes are preserved on restart, not silently rewritten. Future schema upgrades require versioned, reviewed migrations; do not edit applied files to upgrade existing data. `make nuke` destroys local volumes; it is never an upgrade procedure for data you need to keep.
