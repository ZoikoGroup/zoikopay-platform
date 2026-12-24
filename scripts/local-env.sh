#!/usr/bin/env bash
# Runs a command with the local-stack environment for one ZoikoPay service.
#
#   scripts/local-env.sh <service> <command> [args...]
#   scripts/local-env.sh execution go run ./cmd/execution
#
# Values match deploy/compose/compose.yaml and can be overridden in
# deploy/compose/.env. Local development only: these are not real credentials.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$root/deploy/compose/.env" ]; then
  set -a; . "$root/deploy/compose/.env"; set +a
fi
# Outgoing-email settings are for Keycloak only; no Go service gets them.
unset ZP_SMTP_HOST ZP_SMTP_PORT ZP_SMTP_USER ZP_SMTP_PASSWORD ZP_SMTP_FROM

svc="${1:?usage: local-env.sh <service> <command> [args...]}"; shift

case "$svc" in
  gateway)      role=zp_gateway ;;
  execution)    role=zp_execution ;;
  finance)      role=zp_finance ;;
  governance)   role=zp_governance ;;
  outbox-relay) role=zp_relay ;;
  vault)        role=zp_vault ;;
  mockpsp)      role= ;;
  *) echo "unknown service: $svc" >&2; exit 2 ;;
esac

if [ "$svc" = vault ]; then
  export ZP_VAULT_DATABASE_URL="postgres://zp_vault:${ZP_APP_PASSWORD:-local-dev-only-app}@localhost:${ZP_PG_PORT:-55432}/zoikopay_vault?sslmode=disable"
  unset ZP_DATABASE_URL
elif [ -n "$role" ]; then
  export ZP_DATABASE_URL="postgres://${role}:${ZP_APP_PASSWORD:-local-dev-only-app}@localhost:${ZP_PG_PORT:-55432}/zoikopay?sslmode=disable"
fi
if [ "$svc" = gateway ]; then
  # Audit log writer, a separate role from the gateway's (OPEN_QUESTIONS Q38).
  export ZP_AUDIT_DATABASE_URL="postgres://zp_audit:${ZP_APP_PASSWORD:-local-dev-only-app}@localhost:${ZP_PG_PORT:-55432}/zoikopay?sslmode=disable"
fi
export ZP_TEMPORAL_ADDR="localhost:${ZP_TEMPORAL_PORT:-7233}"
export ZP_TEMPORAL_NAMESPACE="zoikopay-execution"
export ZP_OIDC_ISSUER="http://localhost:${ZP_KEYCLOAK_PORT:-8180}/realms/zoikopay"
# Access-token verification (ADR 0007). Public values only; no client secret.
export ZP_OIDC_AUDIENCE="${ZP_OIDC_AUDIENCE:-zoikopay-gateway}"
export ZP_OIDC_JWKS_URL="${ZP_OIDC_ISSUER}/protocol/openid-connect/certs"
export ZP_OIDC_REQUIRED_CLAIMS="${ZP_OIDC_REQUIRED_CLAIMS:-typ=Bearer}"
# The local stack is a sandbox (OPEN_QUESTIONS Q37 37.14).
export ZP_ENVIRONMENT="${ZP_ENVIRONMENT:-TEST}"
# Grant administration lifetimes: required, no default in the gateway
# (OPEN_QUESTIONS Q40). These are local development values only.
export ZP_INVITATION_TTL="${ZP_INVITATION_TTL:-72h}"
export ZP_ACCESS_REQUEST_TTL="${ZP_ACCESS_REQUEST_TTL:-72h}"
# Instant TEST sandboxes (OPEN_QUESTIONS Q42): owner grant lifetime (90 days)
# and the cap per rolling 24 hours. Required, no default in the gateway.
export ZP_SANDBOX_GRANT_TTL="${ZP_SANDBOX_GRANT_TTL:-2160h}"
export ZP_SANDBOX_DAILY_LIMIT="${ZP_SANDBOX_DAILY_LIMIT:-200}"
export ZP_S3_ENDPOINT="http://localhost:${ZP_MINIO_PORT:-9000}"
export ZP_DEV_PKI_DIR="${ZP_DEV_PKI_DIR:-$root/.data/dev-pki}"
export ZP_EXECUTION_MTLS_ADDR="${ZP_EXECUTION_MTLS_ADDR:-:8481}"
export ZP_EXECUTION_URL="${ZP_EXECUTION_URL:-https://127.0.0.1:8481}"
export ZP_VAULT_MTLS_ADDR="${ZP_VAULT_MTLS_ADDR:-:8482}"
export ZP_VAULT_URL="${ZP_VAULT_URL:-https://127.0.0.1:8482}"
export ZP_FINANCE_MTLS_ADDR="${ZP_FINANCE_MTLS_ADDR:-:8483}"
export ZP_FINANCE_URL="${ZP_FINANCE_URL:-https://127.0.0.1:8483}"
export ZP_VAULT_PUBLIC_URL="${ZP_VAULT_PUBLIC_URL:-http://127.0.0.1:8085}"
export ZP_MOCKPSP_URL="${ZP_MOCKPSP_URL:-http://127.0.0.1:8090}"
if [ "$svc" = governance ]; then
  # Webhook dispatcher (OPEN_QUESTIONS Q45): off unless ZP_WEBHOOKS=on, TEST only.
  # `make webhook-kek` creates the git-ignored key file; it is never printed.
  export ZP_WEBHOOKS="${ZP_WEBHOOKS:-off}"
  export ZP_WEBHOOK_KEK_FILE="${ZP_WEBHOOK_KEK_FILE:-$root/deploy/compose/webhook-kek.key}"
  export ZP_WEBHOOK_KEK_ID="${ZP_WEBHOOK_KEK_ID:-local-1}"
fi

exec "$@"
