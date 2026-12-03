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
echo "=== API Process Check ==="
ps aux | grep -E "node.*api|npm.*dev" | grep -v grep || echo "No API processes running"

echo ""
echo "=== Port 3001 Check ==="
ss -tln | grep :3001 || echo "Port 3001 not listening"

echo ""
echo "=== API Health Check ==="
curl -s -m 5 http://localhost:3001/health 2>&1 || echo "API not responding"

echo ""
echo "=== Recent API Logs (last 30 lines) ==="
if [ -f ${GO_CBC_ROOT}/logs/api.log ]; then
    tail -30 ${GO_CBC_ROOT}/logs/api.log
else
    echo "No API log file found"
fi
