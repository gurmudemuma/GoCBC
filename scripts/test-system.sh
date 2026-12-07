#!/bin/bash

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
. "$PROJECT_ROOT/scripts/lib/portable.sh"
cd "$PROJECT_ROOT"

echo "=== System Test ==="
echo ""

echo "1. Checking Docker containers..."
docker ps --format "{{.Names}}" | grep -E "peer0|orderer|postgres|redis" | sort
echo ""

echo "2. Checking ports..."
if command -v ss >/dev/null 2>&1; then
    ss -tuln | grep -E ":3001|:7051|:7050|:5432" | awk '{print $5}' | sort -u
elif command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP -sTCP:LISTEN | awk 'NR > 1 {print $9}' | grep -E ':(3001|7051|7050|5432)$' | sort -u
elif command -v netstat >/dev/null 2>&1; then
    netstat -an | grep -E '(:|\\.)((3001|7051|7050|5432))[[:space:]]' || true
else
    echo "No supported port-inspection command found (ss, lsof, or netstat)."
fi
echo ""

echo "3. Testing chaincode deployment..."
portable_run_timeout 30 docker exec peer0.ecta.cecbs.et peer lifecycle chaincode querycommitted --channelID coffeechannel --name coffee 2>&1 | head -20
echo ""

echo "4. Testing API health..."
portable_run_timeout 5 curl -s http://localhost:3001/health 2>&1 | head -5
echo ""

echo "=== Test Complete ==="
