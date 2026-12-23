# Isolated full-stack SANDBOX: ports and names. Sourced by the other scripts in this folder.
# Everything runs in a separate Docker Compose project (zpfst) with its own volumes, on its own ports,
# so the normal local stack (55432, 8080-8090, 8180, 4000, 5173) and its data are never touched.
# TEST only; every credential is a local development default.

FST_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FST_DIR="$FST_ROOT/backend/.data/fullstack-sandbox"   # git-ignored: generated realm, logs, pids, binaries
FST_PROJECT=zpfst

export ZP_PG_PORT=56432
export ZP_TEMPORAL_PORT=17233 ZP_TEMPORAL_UI_PORT=18233
export ZP_KEYCLOAK_PORT=18180
export ZP_MAILPIT_PORT=18025
export ZP_MINIO_PORT=19000 ZP_MINIO_CONSOLE_PORT=19001
export ZP_GRAFANA_PORT=13001 ZP_OTLP_GRPC_PORT=14317 ZP_OTLP_HTTP_PORT=14318
# Keycloak email stays inside the isolated mail catcher, whatever deploy/compose/.env says.
export ZP_SMTP_HOST= ZP_SMTP_PORT= ZP_SMTP_USER= ZP_SMTP_PASSWORD= ZP_SMTP_FROM=

FST_GATEWAY=18080 FST_EXECUTION=18081 FST_FINANCE=18082 FST_GOVERNANCE=18083 FST_RELAY=18084 FST_VAULT=18085 FST_MOCKPSP=18090
export ZP_EXECUTION_MTLS_ADDR=:18481 ZP_EXECUTION_URL=https://127.0.0.1:18481
export ZP_VAULT_MTLS_ADDR=:18482 ZP_VAULT_URL=https://127.0.0.1:18482
export ZP_FINANCE_MTLS_ADDR=:18483 ZP_FINANCE_URL=https://127.0.0.1:18483
# BC-03 outbox -> BC-05 ledger inbox (TEST): the relay delivers payment events over mTLS with a signed assertion.
export ZP_OUTBOX_DESTINATIONS="payment=https://127.0.0.1:18483/v1/ledger/payment_events"
export ZP_OUTBOX_ASSERTION_AUDIENCES="payment=zoikopay-d3-finance"
export ZP_OUTBOX_POLL_INTERVAL=1s
export ZP_VAULT_PUBLIC_URL=http://127.0.0.1:18085
export ZP_MOCKPSP_URL=http://127.0.0.1:18090

FST_BFF=14000
FST_WEB=15173
FST_ORIGIN="http://localhost:$FST_WEB"
FST_ISSUER="http://localhost:$ZP_KEYCLOAK_PORT/realms/zoikopay"

fst_compose() {
  docker compose -p "$FST_PROJECT" -f "$FST_ROOT/deploy/compose/compose.yaml" -f "$FST_ROOT/scripts/fullstack-sandbox/compose.override.yaml" "$@"
}
