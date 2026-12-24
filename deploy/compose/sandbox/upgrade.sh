#!/bin/sh
# Adds sandbox SQL files that an EXISTING sandbox database has not applied yet (`make sandbox-upgrade`).
# Runs inside the container (piped through `docker compose exec -T <service> sh -s`), using the
# read-only /sandbox-sql mount. It never drops, truncates or rewrites data: each pending file is
# applied once, as the NOLOGIN owner, in one transaction, and recorded in sandbox_meta.applied.
set -eu
case "$ZP_SANDBOX_KIND" in
 onboarding) initial='0001_onboarding_sandbox.sql'; files='0001_onboarding_sandbox.sql 0003_screening.sql'; marker='onboarding.applications' ;;
 passkeys) initial='0001_passkeys.sql 0002_passkey_recovery.sql'; files="$initial"; marker='zoiko_security.passkeys' ;;
 *) echo "unknown sandbox kind" >&2; exit 1 ;;
esac
q() { psql -X -q -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" "$@"; }

if [ "$(q -tAc "SELECT to_regclass('$marker') IS NOT NULL")" != t ]; then
 echo "$ZP_SANDBOX_KIND: database is not initialised; start it with make up first" >&2; exit 1
fi
q -c 'SET client_min_messages=warning; CREATE SCHEMA IF NOT EXISTS sandbox_meta; REVOKE ALL ON SCHEMA sandbox_meta FROM PUBLIC; CREATE TABLE IF NOT EXISTS sandbox_meta.applied(file text PRIMARY KEY, sha256 text NOT NULL, how text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())'

# Volumes created before the ledger existed: record what their first start applied.
if [ "$(q -tAc 'SELECT count(*) FROM sandbox_meta.applied')" = 0 ]; then
 for f in $initial; do
  printf "INSERT INTO sandbox_meta.applied(file,sha256,how) VALUES(:'file',:'sum','baseline');\n" | q -v file="$f" -v sum="$(sha256sum "/sandbox-sql/$f" | cut -d' ' -f1)"
 done
fi

for f in $files; do
 if [ -n "$(printf "SELECT 1 FROM sandbox_meta.applied WHERE file=:'file';\n" | q -tA -v file="$f")" ]; then continue; fi
 sum=$(sha256sum "/sandbox-sql/$f" | cut -d' ' -f1)
 {
  printf 'BEGIN;\nSET LOCAL ROLE zp_sandbox_owner;\n'
  cat "/sandbox-sql/$f"
  printf "\nRESET ROLE;\nINSERT INTO sandbox_meta.applied(file,sha256,how) VALUES(:'file',:'sum','upgrade');\nCOMMIT;\n"
 } | q -v file="$f" -v sum="$sum"
 echo "$ZP_SANDBOX_KIND: applied $f"
done
echo "$ZP_SANDBOX_KIND: up to date"
