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
. "$GO_CBC_ROOT/scripts/lib/portable.sh"
echo "========================================"
echo "BLOCKCHAIN DIAGNOSTIC"
echo "========================================"
echo ""

echo "1. Committed Chaincode:"
docker exec peer0.ecta.cecbs.et peer lifecycle chaincode querycommitted --channelID coffeechannel --name coffee 2>&1 | grep Version
echo ""

echo "2. Docker Compose CCID:"
grep "CORE_CHAINCODE_ID_NAME" ${GO_CBC_ROOT}/docker-compose-fabric.yml
echo ""

echo "3. Chaincode Container Status:"
docker ps --filter "name=coffee-chaincode" --format "{{.Names}}: {{.Status}}"
echo ""

echo "4. Chaincode Logs (last 10 lines):"
docker logs coffee-chaincode 2>&1 | tail -10
echo ""

echo "5. Peer Cache:"
docker exec peer0.ecta.cecbs.et ls /var/hyperledger/production/externalbuilder/builds/ 2>&1
echo ""

echo "6. Connection.json in Cache:"
docker exec peer0.ecta.cecbs.et sh -c "cat /var/hyperledger/production/externalbuilder/builds/coffee_2.21-*/bld/connection.json 2>/dev/null | grep -E 'address|tls_required'"
echo ""

echo "7. Quick Chaincode Test:"
portable_run_timeout 10 docker exec peer0.ecta.cecbs.et peer chaincode query -C coffeechannel -n coffee -c '{"Args":["GetAllExporters"]}' 2>&1 | head -5 || echo "TIMEOUT or ERROR"
echo ""

echo "========================================"
