#!/usr/bin/env bash
# Unified operational entrypoint for GoCBC local development workflows.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_DIR="$ROOT/logs"
API_DIR="$ROOT/api"
UI_DIR="$ROOT/ui"
API_PID_FILE="/tmp/cecbs-api.pid"
UI_PID_FILE="/tmp/cecbs-ui.pid"

# Shared portable helpers used by operational subcommands.
# shellcheck disable=SC1091
. "$ROOT/scripts/lib/portable.sh"

usage() {
  cat <<'EOF'
GoCBC Unified Script

Usage:
  bash start-system.sh start [start-all options...]
  bash start-system.sh stop
  bash start-system.sh restart [start-all options...]
  bash start-system.sh status
  bash start-system.sh api start|stop|restart|status
  bash start-system.sh ui  start|stop|restart|status
  bash start-system.sh ops <start|stop|restart|logs|status> [api|ui]
  bash start-system.sh deploy <preflight|prepare|chaincode|full|reset>
  bash start-system.sh chaincode <sync-ccid|chaincode-command...>
  bash start-system.sh maintenance <quick-fix|fix-login|fix-blockchain|restart-api|restart-blockchain>
  bash start-system.sh verify <system|db|sync|data|portal>
  bash start-system.sh test <quick|api|blockchain|all|e2e-portals>
  bash start-system.sh script <relative-path-under-repo> [args...]
  bash start-system.sh help

Notes:
  - "start" and "restart" forward options to start-all.sh.
  - "stop" delegates to stop-all.sh.
  - API/UI commands manage local host processes using PID files and health checks.
  - Chaincode lifecycle helpers are available under "chaincode ...".
EOF
}

have_cmd() { command -v "$1" >/dev/null 2>&1; }

is_port_in_use() {
  local port="$1"
  if have_cmd lsof; then
    lsof -ti:"$port" >/dev/null 2>&1
    return $?
  fi
  if have_cmd ss; then
    ss -ltnH "sport = :$port" 2>/dev/null | grep -q .
    return $?
  fi
  return 1
}

ensure_dir() {
  mkdir -p "$1"
}

run_repo_script() {
  local rel="$1"
  shift || true
  local target="$ROOT/$rel"
  if [ ! -f "$target" ]; then
    echo "Script not found: $rel"
    return 1
  fi
  exec bash "$target" "$@"
}

start_api() {
  cd "$API_DIR"
  ensure_dir "$LOG_DIR"

  local health
  health="$(curl --max-time 2 -fsS http://localhost:3001/health 2>/dev/null || true)"
  if printf '%s' "$health" | grep -Eq '"status"[[:space:]]*:[[:space:]]*"healthy"'; then
    echo "API is already healthy on port 3001."
    return 0
  fi

  if [ -f "$API_PID_FILE" ]; then
    local old_pid
    old_pid="$(cat "$API_PID_FILE")"
    if [[ "$old_pid" =~ ^[0-9]+$ ]] && kill -0 "$old_pid" 2>/dev/null; then
      echo "API PID $old_pid is still running but not healthy; leaving it untouched."
      return 1
    fi
    rm -f "$API_PID_FILE"
  fi

  if is_port_in_use 3001; then
    echo "Port 3001 is already in use; refusing to start another API process."
    return 1
  fi

  if [ ! -d node_modules ]; then
    echo "Installing API dependencies..."
    npm install
  fi

  if [ ! -f .env ] && [ -f .env.example ]; then
    echo "Creating api/.env from .env.example"
    cp .env.example .env
  fi

  echo "Starting API server..."
  nohup npm run dev > "$LOG_DIR/api.log" 2>&1 &
  local api_pid=$!
  echo "$api_pid" > "$API_PID_FILE"
  echo "API started with PID $api_pid"
}

stop_api() {
  if [ ! -f "$API_PID_FILE" ]; then
    echo "API PID file not found; nothing to stop."
    return 0
  fi

  local pid
  pid="$(cat "$API_PID_FILE")"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    sleep 1
    if kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
    fi
    echo "API process stopped (PID $pid)."
  else
    echo "API process was not running (stale PID file)."
  fi
  rm -f "$API_PID_FILE"
}

start_ui() {
  cd "$UI_DIR"
  ensure_dir "$LOG_DIR"

  local headers
  headers="$(curl --max-time 2 -fsSI http://localhost:3000/ 2>/dev/null || true)"
  if printf '%s' "$headers" | grep -qi '^x-powered-by: Next.js'; then
    echo "UI is already running on port 3000."
    return 0
  fi

  if [ -f "$UI_PID_FILE" ]; then
    local old_pid
    old_pid="$(cat "$UI_PID_FILE")"
    if [[ "$old_pid" =~ ^[0-9]+$ ]] && kill -0 "$old_pid" 2>/dev/null; then
      echo "UI PID $old_pid is still running but not identified as Next.js; leaving it untouched."
      return 1
    fi
    rm -f "$UI_PID_FILE"
  fi

  if is_port_in_use 3000; then
    echo "Port 3000 is already in use; refusing to start another UI process."
    return 1
  fi

  if [ ! -d node_modules ]; then
    echo "Installing UI dependencies..."
    npm install
  fi

  if [ -d .next ]; then
    rm -rf .next
  fi

  if [ ! -f .env.local ] && [ -f .env.example ]; then
    echo "Creating ui/.env.local from .env.example"
    cp .env.example .env.local
  fi

  echo "Starting UI server..."
  nohup npm run dev > "$LOG_DIR/ui.log" 2>&1 &
  local ui_pid=$!
  echo "$ui_pid" > "$UI_PID_FILE"
  echo "UI started with PID $ui_pid"
}

stop_ui() {
  if [ ! -f "$UI_PID_FILE" ]; then
    echo "UI PID file not found; nothing to stop."
    return 0
  fi

  local pid
  pid="$(cat "$UI_PID_FILE")"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    sleep 1
    if kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
    fi
    echo "UI process stopped (PID $pid)."
  else
    echo "UI process was not running (stale PID file)."
  fi
  rm -f "$UI_PID_FILE"
}

status_compact() {
  local api="down"
  local ui="down"
  local chain="unknown"

  if curl --max-time 2 -fsS http://localhost:3001/health >/dev/null 2>&1; then
    api="up"
  fi
  if curl --max-time 2 -fsSI http://localhost:3000/ >/dev/null 2>&1; then
    ui="up"
  fi

  if docker compose version >/dev/null 2>&1; then
    if docker compose -f "$ROOT/docker-compose-fabric.yml" ps >/dev/null 2>&1; then
      chain="$(docker compose -f "$ROOT/docker-compose-fabric.yml" ps --services --status running 2>/dev/null | wc -l | tr -d ' ') services running"
    fi
  elif have_cmd docker-compose; then
    if docker-compose -f "$ROOT/docker-compose-fabric.yml" ps >/dev/null 2>&1; then
      chain="$(docker-compose -f "$ROOT/docker-compose-fabric.yml" ps --services 2>/dev/null | wc -l | tr -d ' ') services detected"
    fi
  fi

  echo "API: $api"
  echo "UI: $ui"
  echo "Blockchain: $chain"
}

sync_chaincode_ccid() {
  local peer_container="peer0.ecta.cecbs.et"
  local compose_file="$ROOT/docker-compose-fabric.yml"

  if ! docker ps --format '{{.Names}}' | grep -q "^${peer_container}$"; then
    echo "ERROR: Peer container ${peer_container} is not running"
    echo "Start blockchain first: bash start-system.sh start --skip-build"
    return 1
  fi

  echo "[1/4] Querying committed chaincode definition..."
  local admin_msp="/etc/hyperledger/fabric/users/Admin@ecta.cecbs.et/msp"
  local committed_output
  committed_output="$(MSYS_NO_PATHCONV=1 docker exec \
    -e CORE_PEER_MSPCONFIGPATH="$admin_msp" \
    "$peer_container" \
    peer lifecycle chaincode querycommitted --channelID coffeechannel --name coffee 2>/dev/null || true)"

  local sequence
  sequence="$(printf '%s\n' "$committed_output" | sed -nE 's/.*Sequence: ([0-9]+).*/\1/p' | head -n1)"
  local version
  version="$(printf '%s\n' "$committed_output" | sed -nE 's/.*Version: ([^,]+),.*/\1/p' | head -n1)"
  if [ -z "$sequence" ] || [ -z "$version" ]; then
    echo "ERROR: Could not parse committed chaincode version/sequence"
    [ -n "$committed_output" ] && echo "$committed_output"
    return 1
  fi

  echo "Committed version: $version, sequence: $sequence"
  echo "[1b/4] Querying approved package ID for committed sequence..."
  local approved_output
  approved_output="$(MSYS_NO_PATHCONV=1 docker exec \
    -e CORE_PEER_MSPCONFIGPATH="$admin_msp" \
    "$peer_container" \
    peer lifecycle chaincode queryapproved --channelID coffeechannel --name coffee --sequence "$sequence" 2>/dev/null || true)"

  local package_id
  package_id="$(printf '%s\n' "$approved_output" | sed -nE 's/.*package-id: ([^,]+).*/\1/p' | head -n1 | tr -d ' ')"
  if [ -z "$package_id" ]; then
    echo "ERROR: Could not get approved package ID for sequence $sequence"
    [ -n "$approved_output" ] && echo "$approved_output"
    return 1
  fi
  echo "Found committed package ID: $package_id"

  echo "[2/4] Backing up compose file..."
  local backup_file="${compose_file}.bak.$(date +%Y%m%d_%H%M%S)"
  cp "$compose_file" "$backup_file"
  echo "Backup: $backup_file"

  echo "[3/4] Updating docker-compose-fabric.yml..."
  portable_sed_in_place "s|image: coffee-chaincode:[0-9.]*|image: coffee-chaincode:${version}|" "$compose_file"
  portable_sed_in_place "s|CORE_CHAINCODE_ID_NAME=.*|CORE_CHAINCODE_ID_NAME=${package_id}|" "$compose_file"

  echo "[4/4] Done."
  echo "Next step: docker compose -f \"$compose_file\" up -d --force-recreate coffee-chaincode"
}

cmd="${1:-start}"
case "$cmd" in
  start)
    shift
    exec bash "$ROOT/start-all.sh" "$@"
    ;;
  stop)
    shift || true
    exec bash "$ROOT/stop-all.sh" "$@"
    ;;
  restart)
    shift
    bash "$ROOT/stop-all.sh"
    exec bash "$ROOT/start-all.sh" "$@"
    ;;
  status)
    status_compact
    ;;
  api)
    sub="${2:-status}"
    case "$sub" in
      start) start_api ;;
      stop) stop_api ;;
      restart) stop_api; start_api ;;
      status) if curl --max-time 2 -fsS http://localhost:3001/health >/dev/null 2>&1; then echo "API is up"; else echo "API is down"; fi ;;
      *) usage; exit 1 ;;
    esac
    ;;
  ui)
    sub="${2:-status}"
    case "$sub" in
      start) start_ui ;;
      stop) stop_ui ;;
      restart) stop_ui; start_ui ;;
      status) if curl --max-time 2 -fsSI http://localhost:3000/ >/dev/null 2>&1; then echo "UI is up"; else echo "UI is down"; fi ;;
      *) usage; exit 1 ;;
    esac
    ;;
  ops)
    action="${2:-status}"
    scope="${3:-all}"
    case "$action:$scope" in
      start:all) exec bash "$ROOT/start-all.sh" ;;
      stop:all) exec bash "$ROOT/stop-all.sh" ;;
      restart:all) exec bash "$ROOT/scripts/operations/restart-all.sh" ;;
      status:all) exec bash "$ROOT/scripts/system-status.sh" ;;
      start:api) exec bash "$ROOT/start-system.sh" api start ;;
      stop:api) exec bash "$ROOT/start-system.sh" api stop ;;
      restart:api) exec bash "$ROOT/start-system.sh" api restart ;;
      status:api) exec bash "$ROOT/start-system.sh" api status ;;
      logs:api) exec bash "$ROOT/scripts/operations/logs-api.sh" ;;
      start:ui) exec bash "$ROOT/start-system.sh" ui start ;;
      stop:ui) exec bash "$ROOT/start-system.sh" ui stop ;;
      restart:ui) exec bash "$ROOT/start-system.sh" ui restart ;;
      status:ui) exec bash "$ROOT/start-system.sh" ui status ;;
      logs:ui) exec bash "$ROOT/scripts/operations/logs-ui.sh" ;;
      *)
        echo "Unsupported ops command. Use: ops <start|stop|restart|logs|status> [api|ui]"
        exit 1
        ;;
    esac
    ;;
  deploy)
    sub="${2:-}"
    case "$sub" in
      preflight) run_repo_script "scripts/deployment/preflight-check.sh" "${@:3}" ;;
      prepare) run_repo_script "scripts/deployment/prepare-deployment.sh" "${@:3}" ;;
      chaincode) run_repo_script "deploy-chaincode.sh" "${@:3}" ;;
      full) run_repo_script "scripts/deployment/COMPLETE-DEPLOYMENT.sh" "${@:3}" ;;
      reset) run_repo_script "scripts/deployment/complete-reset-and-deploy.sh" "${@:3}" ;;
      *) echo "Unsupported deploy command. Use: deploy <preflight|prepare|chaincode|full|reset>"; exit 1 ;;
    esac
    ;;
  chaincode)
    sub="${2:-}"
    case "$sub" in
      sync-ccid) sync_chaincode_ccid ;;
      "")
        echo "Usage: bash start-system.sh chaincode <sync-ccid|chaincode-command...>"
        exit 1
        ;;
      *)
        exec bash "$ROOT/scripts/operations/chaincode.sh" "${@:2}"
        ;;
    esac
    ;;
  maintenance)
    sub="${2:-}"
    case "$sub" in
      quick-fix) run_repo_script "scripts/maintenance/fix-all-issues.sh" "${@:3}" ;;
      fix-login) run_repo_script "scripts/maintenance/quick-fix-login.sh" "${@:3}" ;;
      fix-blockchain) run_repo_script "scripts/maintenance/fix-blockchain.sh" "${@:3}" ;;
      restart-api) run_repo_script "scripts/maintenance/restart-api.sh" "${@:3}" ;;
      restart-blockchain) run_repo_script "scripts/maintenance/restart-blockchain.sh" "${@:3}" ;;
      *) echo "Unsupported maintenance command. Use: maintenance <quick-fix|fix-login|fix-blockchain|restart-api|restart-blockchain>"; exit 1 ;;
    esac
    ;;
  verify)
    sub="${2:-}"
    case "$sub" in
      system) run_repo_script "verify-setup.sh" "${@:3}" ;;
      db) run_repo_script "scripts/verify-database-schema.sh" "${@:3}" ;;
      sync) run_repo_script "scripts/verify-full-stack-sync.sh" "${@:3}" ;;
      data) run_repo_script "scripts/verify-data-accuracy.sh" "${@:3}" ;;
      portal) run_repo_script "scripts/verify-portal-data-loading.sh" "${@:3}" ;;
      *) echo "Unsupported verify command. Use: verify <system|db|sync|data|portal>"; exit 1 ;;
    esac
    ;;
  test)
    sub="${2:-}"
    case "$sub" in
      quick) run_repo_script "scripts/quick-test.sh" "${@:3}" ;;
      api) run_repo_script "scripts/testing/test-api.sh" "${@:3}" ;;
      blockchain) run_repo_script "scripts/testing/test-blockchain.sh" "${@:3}" ;;
      all) run_repo_script "scripts/run-all-tests.sh" "${@:3}" ;;
      e2e-portals) run_repo_script "scripts/e2e-portal-test.sh" "${@:3}" ;;
      *) echo "Unsupported test command. Use: test <quick|api|blockchain|all|e2e-portals>"; exit 1 ;;
    esac
    ;;
  script)
    rel="${2:-}"
    if [ -z "$rel" ]; then
      echo "Usage: bash start-system.sh script <relative-path-under-repo> [args...]"
      exit 1
    fi
    run_repo_script "$rel" "${@:3}"
    ;;
  help|-h|--help)
    usage
    ;;
  *)
    echo "Unknown command: $cmd"
    usage
    exit 1
    ;;
esac