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
echo "=== Force Restarting API ===" > /tmp/api-force-restart.txt

# Kill ALL node processes running the API
echo "1. Killing existing API processes..." >> /tmp/api-force-restart.txt
pkill -9 -f "ts-node-dev.*server.ts" 2>&1 >> /tmp/api-force-restart.txt
pkill -9 -f "node.*api.*server" 2>&1 >> /tmp/api-force-restart.txt
sleep 3

# Verify killed
echo "2. Verifying no API processes remain..." >> /tmp/api-force-restart.txt
ps aux | grep -E "ts-node-dev|api.*server" | grep -v grep >> /tmp/api-force-restart.txt || echo "All API processes killed" >> /tmp/api-force-restart.txt

# Start fresh API
echo "3. Starting API fresh..." >> /tmp/api-force-restart.txt
cd ${GO_CBC_ROOT}/api
nohup npm run dev > /tmp/api-new.log 2>&1 &
API_PID=$!
echo "API started with PID: $API_PID" >> /tmp/api-force-restart.txt

# Wait for startup
echo "4. Waiting 15 seconds for API to start..." >> /tmp/api-force-restart.txt
sleep 15

# Test health
echo "5. Testing API health..." >> /tmp/api-force-restart.txt
curl -s http://localhost:3001/health >> /tmp/api-force-restart.txt 2>&1

echo "" >> /tmp/api-force-restart.txt
echo "6. API startup log (last 20 lines):" >> /tmp/api-force-restart.txt
tail -20 /tmp/api-new.log >> /tmp/api-force-restart.txt

cat /tmp/api-force-restart.txt
