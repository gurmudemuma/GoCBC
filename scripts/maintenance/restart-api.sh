#!/bin/bash

# Kill existing API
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
pkill -f "ts-node-dev.*server.ts"
sleep 3

# Start API in background
cd ${GO_CBC_ROOT}/api
nohup npm run dev > /tmp/api-restart.log 2>&1 &

# Wait for API to start
echo "Waiting for API to start..."
sleep 10

# Test API
curl -s http://localhost:3001/health | jq .

echo ""
echo "API logs (last 30 lines):"
tail -30 /tmp/api-restart.log
