#!/bin/bash

# Start CECBS API Server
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
cd ${GO_CBC_ROOT}/api

echo "================================"
echo "Starting CECBS API Server"
echo "================================"
echo "Time: $(date)"
echo "Directory: $(pwd)"
echo ""

# Check Node.js
echo "Node.js version: $(node --version)"
echo "NPM version: $(npm --version)"
echo ""

# Check environment
if [ -f .env ]; then
    echo "✅ .env file found"
else
    echo "❌ .env file missing"
    exit 1
fi

if [ -f dist/server.js ]; then
    echo "✅ dist/server.js found"
else
    echo "❌ dist/server.js missing - run 'npm run build' first"
    exit 1
fi

echo ""
echo "Starting API server..."
echo "Logs will be written to: /tmp/cecbs-api-server.log"
echo ""

# Start the server
exec node dist/server.js 2>&1 | tee /tmp/cecbs-api-server.log
