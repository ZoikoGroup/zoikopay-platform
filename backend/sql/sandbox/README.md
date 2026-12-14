# Separate sandbox databases

These SQL files are for explicitly provisioned onboarding and passkey sandbox databases. They are not gateway migrations and must not be included in `db/migrations`, `make migrate`, or sqlc generation.

Apply them only through the approved dedicated-database setup procedure. Runtime database URLs and encryption keys remain private. The recovery-code proposal remains under `docs/reports/proposals`.
