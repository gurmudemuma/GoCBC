#!/bin/bash

# ═══════════════════════════════════════════════════════════════
# GoCBC Portal Validation - Start System & Run Tests
# ═══════════════════════════════════════════════════════════════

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
echo "╔════════════════════════════════════════════════════════════════╗"
echo "║ GOCBC PORTAL TAB VALIDATION RUNNER                            ║"
echo "╚════════════════════════════════════════════════════════════════╝"
echo ""

# Check if API is already running
if curl -s http://localhost:3001/health > /dev/null 2>&1; then
    echo "✓ API is already running"
    echo ""
else
    echo "⚠ API is not running. Starting system..."
    echo ""
    
    # Start the system
    cd ${GO_CBC_ROOT}
    ./start-all.sh
    
    echo ""
    echo "⏳ Waiting for services to be ready (60 seconds)..."
    sleep 60
    
    # Check if API is now running
    if curl -s http://localhost:3001/health > /dev/null 2>&1; then
        echo "✓ API is now running"
        echo ""
    else
        echo "✗ Failed to start API"
        echo "Please check the logs and start manually with: ./start-all.sh"
        exit 1
    fi
fi

# Run the portal validation test
echo "Starting portal tab validation..."
echo ""

cd ${GO_CBC_ROOT}/test/ui
bash PORTAL-TAB-DATA-VALIDATION.sh

exit $?
