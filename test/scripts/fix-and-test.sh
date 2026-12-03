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
echo "=== Building API ==="
cd ${GO_CBC_ROOT}/api
npx tsc
echo "Build complete"

echo ""
echo "=== Running Migration ==="
PGCONTAINER=$(docker ps -q -f name=postgres | head -1)
if [ -n "$PGCONTAINER" ]; then
    docker exec -i $PGCONTAINER psql -U postgres -d coffee_export < src/migrations/029_add_missing_portal_tables.sql
    echo "Migration complete"
else
    echo "Postgres container not found"
fi

echo ""
echo "=== Restarting API Server ==="
pkill -9 -f "node.*dist/server.js"
sleep 2
nohup node dist/server.js > /tmp/api-server.log 2>&1 &
sleep 3

echo ""
echo "=== Checking API Health ==="
curl -s http://localhost:3001/health | jq '.' || echo "API not responding"

echo ""
echo "=== Running Comprehensive Portal Tests ==="
cd ${GO_CBC_ROOT}
bash test-all-portals-comprehensive.sh

echo ""
echo "=== Done ==="
