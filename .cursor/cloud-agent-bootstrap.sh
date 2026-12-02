#!/usr/bin/env bash
# Canonical Cloud Agent bootstrap — one straight line from install to ready:
#   Docker → Fabric (6 peers + orderer + chaincode) → DB migrations → IPFS
#   → host API (3001) → host UI (3000) → seed users → NBE rates → verify
set -euo pipefail

if [ -d /agent/repos/gocbc ]; then
  ROOT=/agent/repos/gocbc
elif [ -d /workspace ]; then
  ROOT=/workspace
else
  echo "GoCBC repository root not found" >&2
  exit 1
fi

cd "$ROOT"
mkdir -p logs

step() {
  echo ""
  echo "══════════════════════════════════════════════════════════════"
  echo "  $1"
  echo "══════════════════════════════════════════════════════════════"
}

export CECBS_PREFER_HOST_API=1
export NBE_USD_BUYING_RATE="${NBE_USD_BUYING_RATE:-132.50}"
export NBE_USD_SELLING_RATE="${NBE_USD_SELLING_RATE:-133.50}"

if [ -z "${REDIS_PASSWORD:-}" ] && [ -f "$ROOT/.env" ]; then
  REDIS_PASSWORD=$(grep '^REDIS_PASSWORD=' "$ROOT/.env" | cut -d= -f2- | tr -d "\"' ")
  export REDIS_PASSWORD
fi

step "1/6 — Docker daemon"
bash "$ROOT/.cursor/ensure-docker.sh"

if curl -fsS --max-time 3 "http://127.0.0.1:3001/health" >/dev/null 2>&1 \
  && curl -fsS --max-time 3 "http://127.0.0.1:3000/" >/dev/null 2>&1; then
  step "2/6 — Skipped (API and UI already healthy)"
  if [ -f "$ROOT/scripts/set-nbe-initial-data.sh" ]; then
    step "5/6 — NBE exchange rate & COFFEE retention policy (idempotent)"
    bash "$ROOT/scripts/set-nbe-initial-data.sh" || echo "NBE init skipped or already set"
  fi
  step "6/6 — Readiness verification"
  bash "$ROOT/.cursor/verify-system-ready.sh"
  exit 0
fi

step "2/6 — Fabric stack (idempotent)"
bash "$ROOT/.cursor/ensure-fabric-stack.sh"

step "3/6 — Full stack (./start-all.sh: channel → chaincode → DB → API → UI)"
if command -v sg >/dev/null 2>&1 && id -nG | grep -qw docker; then
  sg docker -c "cd '$ROOT' && ./start-all.sh"
else
  ./start-all.sh
fi

step "4/6 — Portal seed users (if needed)"
node "$ROOT/scripts/seed-users.js" || true

step "5/6 — NBE exchange rate (non-interactive defaults)"
if [ -f "$ROOT/scripts/set-nbe-initial-data.sh" ]; then
  bash "$ROOT/scripts/set-nbe-initial-data.sh" || echo "NBE init skipped or already set (see scripts/set-nbe-initial-data.sh)"
fi

step "6/6 — API/UI (fallback if start-all did not leave them healthy)"
if ! curl -fsS --max-time 3 "http://127.0.0.1:3001/health" >/dev/null 2>&1; then
  tmux has-session -t cecbs_api 2>/dev/null || tmux new-session -d -s cecbs_api \
    "bash -lc 'cd \"$ROOT/api\" && export REDIS_PASSWORD=\"$REDIS_PASSWORD\"; sg docker -c \"npm run dev\" >> /tmp/cecbs-api.log 2>&1'"
  for _ in $(seq 1 36); do
    curl -fsS --max-time 3 "http://127.0.0.1:3001/health" >/dev/null 2>&1 && break
    sleep 5
  done
fi

if ! curl -fsS --max-time 3 "http://127.0.0.1:3000/" >/dev/null 2>&1; then
  tmux has-session -t cecbs_ui 2>/dev/null || tmux new-session -d -s cecbs_ui \
    "bash -lc 'cd \"$ROOT/ui\" && npm run dev >> /tmp/cecbs-ui.log 2>&1'"
fi

bash "$ROOT/.cursor/verify-system-ready.sh"

echo ""
echo "Bootstrap complete. Export workflow ends at payment SETTLED (stage 12 in test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh)."