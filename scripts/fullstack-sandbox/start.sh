#!/usr/bin/env bash
# Isolated full-stack SANDBOX, step 2: the seven Go services, the console backend (14000) and frontend (15173),
# all against the zpfst infrastructure from up.sh. Logs and pids in backend/.data/fullstack-sandbox. TEST only.
#   start.sh            start everything
#   start.sh bff        (re)start the console backend only
#   start.sh <service>  (re)start one Go service, e.g. start.sh execution
set -euo pipefail
. "$(dirname "$0")/env.sh"
cd "$FST_ROOT"
mkdir -p "$FST_DIR/bin" "$FST_DIR/logs" "$FST_DIR/pids"

SERVICES="mockpsp vault execution finance governance outbox-relay gateway"
port_of() { case $1 in gateway) echo $FST_GATEWAY;; execution) echo $FST_EXECUTION;; finance) echo $FST_FINANCE;;
  governance) echo $FST_GOVERNANCE;; outbox-relay) echo $FST_RELAY;; vault) echo $FST_VAULT;; mockpsp) echo $FST_MOCKPSP;; esac; }

wait_http() { # name url seconds
  for ((i = 0; i < $3; i++)); do curl -fsS -o /dev/null "$2" 2>/dev/null && { echo "   $1 up"; return 0; }; sleep 1; done
  echo "   $1 did not become healthy; see $FST_DIR/logs/$1.log" >&2; tail -15 "$FST_DIR/logs/$1.log" >&2; return 1
}

# Stops a component by its recorded pid and by whatever still listens on its port (wrappers such as env/nohup).
stop_pid() { # name port
  [ -f "$FST_DIR/pids/$1" ] && kill "$(cat "$FST_DIR/pids/$1")" 2>/dev/null || true
  local l; l=$(lsof -tiTCP:"$2" -sTCP:LISTEN 2>/dev/null || true)
  [ -n "$l" ] && kill $l 2>/dev/null || true
  for _ in $(seq 1 20); do lsof -tiTCP:"$2" -sTCP:LISTEN >/dev/null 2>&1 || return 0; sleep 0.5; done
}

start_go() {
  local svc=$1
  stop_pid "$svc" "$(port_of "$svc")"
  ZP_HTTP_ADDR=":$(port_of "$svc")" ZP_STARTUP_TIMEOUT=60s \
    nohup scripts/local-env.sh "$svc" "$FST_DIR/bin/$svc" >>"$FST_DIR/logs/$svc.log" 2>&1 </dev/null &
  echo $! > "$FST_DIR/pids/$svc"
  wait_http "$svc" "http://127.0.0.1:$(port_of "$svc")/healthz" 90
}

write_bff_env() {
  cat > "$FST_DIR/bff.env" <<EOF
PORT=$FST_BFF
NODE_ENV=development
LOG_LEVEL=info
CONSOLE_PUBLIC_ORIGIN=$FST_ORIGIN
OIDC_ISSUER=$FST_ISSUER
OIDC_CLIENT_ID=zoikopay-console
OIDC_CLIENT_SECRET=local-dev-only-console-secret
SESSION_SECRET=local-dev-only-session-secret-fullstack-sandbox-01
GATEWAY_URL=http://localhost:$FST_GATEWAY
GO_SERVICES=gateway=http://localhost:$FST_GATEWAY,execution=http://localhost:$FST_EXECUTION,finance=http://localhost:$FST_FINANCE,governance=http://localhost:$FST_GOVERNANCE,outbox-relay=http://localhost:$FST_RELAY,mockpsp=http://localhost:$FST_MOCKPSP
DATA_SOURCE=fixtures
TEST_STATE_FILE=$FST_DIR/test-state.json
ONBOARDING_DATABASE_URL=postgres://zp_bff_rt:local-dev-only-bff@127.0.0.1:$ZP_PG_PORT/zp_bff_sandbox
ONBOARDING_DATA_KEY_FILE=$FST_DIR/onboarding.key
SANDBOX_PAYMENT_TENANTS=ten_019a0000000170008000000000000001,ten_019a0000000270008000000000000002
GO_EXECUTION_URL=$ZP_EXECUTION_URL
GO_FINANCE_URL=$ZP_FINANCE_URL
ZP_VAULT_URL=$ZP_VAULT_URL
ZP_VAULT_PUBLIC_URL=http://127.0.0.1:$FST_VAULT/v1/vault/tokens
ZP_DEV_PKI_DIR=$FST_ROOT/.data/dev-pki
WEBHOOK_DELIVERY=on
EOF
}

# Node's --env-file never overrides variables that are already set, so the Go-service values exported by env.sh are
# removed first (the console backend needs the full intake URL, including /v1/vault/tokens).
start_bff() {
  write_bff_env
  stop_pid bff "$FST_BFF"
  (cd backend && env -u ZP_VAULT_PUBLIC_URL -u ZP_VAULT_URL -u ZP_EXECUTION_URL -u ZP_FINANCE_URL -u ZP_MOCKPSP_URL \
    nohup node --env-file="$FST_DIR/bff.env" --import tsx src/server.ts >>"$FST_DIR/logs/bff.log" 2>&1 </dev/null &
    echo $! > "$FST_DIR/pids/bff")
  wait_http bff "http://localhost:$FST_BFF/api/v1/health/live" 240
}

start_web() {
  stop_pid web "$FST_WEB"
  (cd frontend && CONSOLE_BACKEND_URL="http://localhost:$FST_BFF" CONSOLE_IDP_URL="http://localhost:$ZP_KEYCLOAK_PORT" \
    nohup node node_modules/vite/bin/vite.js --port "$FST_WEB" --strictPort >>"$FST_DIR/logs/web.log" 2>&1 </dev/null &
    echo $! > "$FST_DIR/pids/web")
  wait_http web "$FST_ORIGIN/" 90
}

case "${1:-all}" in
  bff) start_bff ;;
  web) start_web ;;
  all)
    echo "== Building Go services"
    for svc in $SERVICES; do go build -o "$FST_DIR/bin/$svc" "./cmd/$svc"; done
    echo "== Starting Go services"
    for svc in $SERVICES; do start_go "$svc"; done
    echo "== Console backend :$FST_BFF and frontend :$FST_WEB"
    start_bff
    start_web
    echo "Full-stack sandbox running: $FST_ORIGIN (Keycloak http://localhost:$ZP_KEYCLOAK_PORT, mail http://localhost:$ZP_MAILPIT_PORT)" ;;
  *) go build -o "$FST_DIR/bin/$1" "./cmd/$1"; start_go "$1" ;;
esac
