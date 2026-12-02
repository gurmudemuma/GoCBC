#!/usr/bin/env bash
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

API_BASE="${API_BASE:-http://127.0.0.1:3001/api/v1}"
failures=0

check() {
  local name=$1
  shift
  if "$@"; then
    echo "  OK: $name"
  else
    echo "  FAIL: $name" >&2
    failures=$((failures + 1))
  fi
}

echo "GoCBC readiness (export workflow: registration → contract → LC → shipment → customs → payment SETTLED)"
echo ""

check "API /health" curl -fsS --max-time 5 "http://127.0.0.1:3001/health" >/dev/null
check "UI HTTP" curl -fsS --max-time 5 "http://127.0.0.1:3000/" >/dev/null

health_json=$(curl -fsS --max-time 5 "http://127.0.0.1:3001/health" 2>/dev/null || echo "{}")
check "PostgreSQL" bash -c "echo '$health_json' | jq -e '.services.database == true' >/dev/null"
check "Hyperledger Fabric" bash -c "echo '$health_json' | jq -e '.services.blockchain == true' >/dev/null"
check "IPFS" bash -c "echo '$health_json' | jq -e '.services.ipfs == true' >/dev/null"

login=$(curl -fsS --max-time 10 -X POST "$API_BASE/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"username":"ecta_admin","password":"password123"}' 2>/dev/null || echo '{}')
check "Portal login (ecta_admin)" bash -c "echo '$login' | jq -e '(.token // .data.token) != null and (.token // .data.token) != \"\"' >/dev/null"

if command -v sg >/dev/null 2>&1 && id -nG | grep -qw docker; then
  check "Fabric chaincode query" sg docker -c \
    'docker exec peer0.ecta.cecbs.et peer chaincode query -C coffeechannel -n coffee -c "{\"Args\":[\"QueryAllLCs\"]}" >/dev/null 2>&1'
fi

echo ""
if [ "$failures" -eq 0 ]; then
  echo "System is ready. Canonical payment terminus: POST /banking/payment/{id}/settle (status SETTLED)."
  echo "Full path: bash test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh"
  exit 0
fi

echo "$failures check(s) failed." >&2
exit 1