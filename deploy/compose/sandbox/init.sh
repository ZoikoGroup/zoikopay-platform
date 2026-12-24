#!/bin/sh
set -eu
# Runs only against this dedicated PostgreSQL container's newly created volume.
psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv runtime_password ZP_SANDBOX_PASSWORD
CREATE ROLE zp_sandbox_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE zp_sandbox_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT PASSWORD :'runtime_password';
REVOKE ALL ON DATABASE zoikopay_sandbox FROM PUBLIC;
GRANT CONNECT ON DATABASE zoikopay_sandbox TO zp_sandbox_runtime;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT CREATE ON DATABASE zoikopay_sandbox TO zp_sandbox_owner;
SQL
case "$ZP_SANDBOX_KIND" in
 onboarding) files='/sandbox-sql/0001_onboarding_sandbox.sql /sandbox-sql/0003_screening.sql'; schema=onboarding ;;
 passkeys) files='/sandbox-sql/0001_passkeys.sql /sandbox-sql/0002_passkey_recovery.sql'; schema=zoiko_security ;;
 *) exit 1 ;;
esac
for file in $files; do
 # Schema/table ownership belongs to the NOLOGIN owner, never the runtime user.
 { printf 'SET ROLE zp_sandbox_owner;\n'; cat "$file"; } | psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"
done
psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v schema="$schema" <<'SQL'
GRANT USAGE ON SCHEMA :"schema" TO zp_sandbox_runtime;
GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA :"schema" TO zp_sandbox_runtime;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA :"schema" TO zp_sandbox_runtime;
SQL

if [ "$schema" = onboarding ]; then
 psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c 'GRANT UPDATE ON onboarding.applications TO zp_sandbox_runtime'
else
 psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c 'GRANT UPDATE, DELETE ON zoiko_security.ceremonies TO zp_sandbox_runtime; GRANT UPDATE, DELETE ON zoiko_security.passkeys TO zp_sandbox_runtime; GRANT UPDATE ON zoiko_security.recovery_codes TO zp_sandbox_runtime'
fi

# Ledger of applied files, so `make sandbox-upgrade` (upgrade.sh) adds only what is missing later.
psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c 'CREATE SCHEMA sandbox_meta; REVOKE ALL ON SCHEMA sandbox_meta FROM PUBLIC; CREATE TABLE sandbox_meta.applied(file text PRIMARY KEY, sha256 text NOT NULL, how text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())'
for file in $files; do
 printf "INSERT INTO sandbox_meta.applied(file,sha256,how) VALUES(:'file',:'sum','init');\n" | psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v file="$(basename "$file")" -v sum="$(sha256sum "$file" | cut -d' ' -f1)"
done
