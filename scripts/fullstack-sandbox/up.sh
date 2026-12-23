#!/usr/bin/env bash
# Isolated full-stack SANDBOX, step 1: infrastructure, migrations, synthetic seed, console-backend database.
# Separate Compose project (zpfst) and volumes; never touches the normal local stack or its data. TEST only.
set -euo pipefail
. "$(dirname "$0")/env.sh"
cd "$FST_ROOT"
mkdir -p "$FST_DIR/keycloak" "$FST_DIR/logs"

echo "== Realm copy for the isolated console origin ($FST_ORIGIN)"
python3 - "$FST_ROOT/deploy/compose/keycloak/zoikopay-realm.json" "$FST_DIR/keycloak/zoikopay-realm.json" "$FST_WEB" <<'PY'
import json, sys
src, dst, port = sys.argv[1], sys.argv[2], sys.argv[3]
text = open(src).read().replace("http://localhost:5173", f"http://localhost:{port}")
json.loads(text)
open(dst, "w").write(text)
PY

echo "== Infrastructure (project $FST_PROJECT)"
fst_compose up -d --wait postgres temporal keycloak mailpit minio

echo "== Gateway and vault migrations"
export ZP_MIGRATOR_DSN="postgres://zp_migrator:local-dev-only-migrator@localhost:$ZP_PG_PORT/zoikopay?sslmode=disable"
export ZP_VAULT_MIGRATOR_DSN="postgres://zp_migrator:local-dev-only-migrator@localhost:$ZP_PG_PORT/zoikopay_vault?sslmode=disable"
go run ./cmd/migrate up -dir db/migrations
go run ./cmd/migrate up -dir db/vault_migrations -dsn-env ZP_VAULT_MIGRATOR_DSN

echo "== Synthetic seed (issuer $FST_ISSUER)"
sed "s|^\\\\set issuer .*|\\\\set issuer '$FST_ISSUER'|" scripts/seed-local.sql \
  | fst_compose exec -T postgres psql -X -q -U postgres -d zoikopay -v ON_ERROR_STOP=1 -f - > "$FST_DIR/logs/seed.log"

echo "== Console-backend sandbox database (zp_bff_sandbox, runtime role zp_bff_rt)"
psqlx() { fst_compose exec -T postgres psql -X -q -U postgres -v ON_ERROR_STOP=1 "$@"; }
if ! psqlx -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='zp_bff_sandbox'" | grep -q 1; then
  psqlx -d postgres -c "CREATE DATABASE zp_bff_sandbox"
  for f in 0001_onboarding_sandbox 0002_verification_attempts 0003_provider_webhooks 0004_merchant_payment_integration 0001_passkeys; do
    awk '/-- \+goose Down/{exit} {print}' "backend/sql/sandbox/$f.sql" | psqlx -d zp_bff_sandbox -f -
  done
  psqlx -d zp_bff_sandbox <<'SQL'
CREATE ROLE zp_bff_rt LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD 'local-dev-only-bff';
DO $$ DECLARE s text; BEGIN
  FOR s IN SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname NOT IN ('information_schema','public') LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO zp_bff_rt', s);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA %I TO zp_bff_rt', s);
    EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA %I TO zp_bff_rt', s);
  END LOOP;
END $$;
REVOKE UPDATE ON onboarding.payment_audit_logs FROM zp_bff_rt;
SQL
fi
key="$FST_DIR/onboarding.key"
[ -f "$key" ] || { (umask 077; openssl rand -hex 32 > "$key"); }
echo "Infrastructure ready."
