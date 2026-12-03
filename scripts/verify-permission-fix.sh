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
echo "Verifying permission fixes in scripts..."
echo ""

echo "1. Checking start-all.sh for permission fix..."
if grep -q "chown.*CHAINCODE_PACKAGE" ${GO_CBC_ROOT}/start-all.sh; then
    echo "   ✓ start-all.sh has permission fix"
else
    echo "   ✗ start-all.sh missing permission fix"
fi

echo ""
echo "2. Checking deploy-chaincode.sh for permission fix..."
if grep -q "chown.*CHAINCODE_PACKAGE" ${GO_CBC_ROOT}/deploy-chaincode.sh; then
    echo "   ✓ deploy-chaincode.sh has permission fix"
else
    echo "   ✗ deploy-chaincode.sh missing permission fix"
fi

echo ""
echo "3. Checking for sudo fallback logic..."
if grep -q "sudo chown" ${GO_CBC_ROOT}/start-all.sh; then
    echo "   ✓ start-all.sh has sudo fallback"
else
    echo "   ✗ start-all.sh missing sudo fallback"
fi

echo ""
echo "Verification complete!"
