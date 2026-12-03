#!/bin/bash

# Portable repository root (Linux / macOS / Git Bash)
if [ -z "${GO_CBC_ROOT:-}" ]; then
  _gocbc_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  while [ "$_gocbc_here" != "/" ]; do
    if [ -f "$_gocbc_here/scripts/lib/repo-root.sh" ]; then
      # shellcheck disable=SC1091
      . "$_gocbc_here/scripts/lib/repo-root.sh"
      break
    fi
    _gocbc_here="$(dirname "$_gocbc_here")"
  done
  [ -n "${GO_CBC_ROOT:-}" ] || { echo "GoCBC: repository root not found" >&2; exit 1; }
fi
echo "================================================"
echo "Restarting Coffee Chaincode with Correct CCID"
echo "================================================"

cd ${GO_CBC_ROOT}

echo ""
echo "[1/4] Stopping old chaincode container..."
docker compose -f docker-compose-fabric.yml stop coffee-chaincode
docker compose -f docker-compose-fabric.yml rm -f coffee-chaincode

echo ""
echo "[2/4] Starting chaincode with correct CCID..."
docker compose -f docker-compose-fabric.yml up -d coffee-chaincode

echo ""
echo "[3/4] Waiting for chaincode to start (5 seconds)..."
sleep 5

echo ""
echo "[4/4] Chaincode logs (last 30 lines):"
echo "--------------------------------------"
docker logs coffee-chaincode 2>&1 | tail -30

echo ""
echo "================================================"
echo "Chaincode restart complete"
echo "================================================"
echo ""
echo "Next: Wait 30 seconds for peer registration, then test:"
echo "  bash test-api-blockchain.sh"
