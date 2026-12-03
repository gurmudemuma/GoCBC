#!/bin/bash

# Quick service startup for testing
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
set -e

echo "Starting PostgreSQL..."
cd ${GO_CBC_ROOT}
docker compose -f docker-compose-fabric.yml up -d postgres
sleep 5

echo "Checking PostgreSQL..."
docker ps --filter "name=postgres"

echo ""
echo "Starting API server (host-based)..."
cd ${GO_CBC_ROOT}/api
pkill -f "node.*dist/server.js" || true
sleep 2
nohup node dist/server.js > /tmp/api-server.log 2>&1 &
API_PID=$!
echo "API started with PID: $API_PID"

echo "Waiting for API to initialize..."
sleep 5

echo "Checking API health..."
curl -s http://localhost:3001/health | jq '.' || echo "API not ready yet"

echo ""
echo "✓ Services started!"
echo "  - PostgreSQL: docker ps --filter name=postgres"
echo "  - API logs: tail -f /tmp/api-server.log"
echo "  - API health: curl http://localhost:3001/health"
