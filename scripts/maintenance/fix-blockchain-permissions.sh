#!/bin/bash
# Fix blockchain certificate permissions for non-root access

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
echo "Fixing blockchain certificate permissions..."
echo "This script needs sudo to change ownership from root to current user"
echo ""

# Get current user
CURRENT_USER=$(whoami)

# Fix blockchain certificates
echo "1. Fixing blockchain organization certificates..."
sudo chown -R $CURRENT_USER:$CURRENT_USER ${GO_CBC_ROOT}/blockchain/organizations/ 2>/dev/null
sudo chmod -R u+r ${GO_CBC_ROOT}/blockchain/organizations/ 2>/dev/null

# Fix API wallet
echo "2. Fixing API wallet directory..."
sudo chown -R $CURRENT_USER:$CURRENT_USER ${GO_CBC_ROOT}/api/wallet/ 2>/dev/null
sudo chmod -R 700 ${GO_CBC_ROOT}/api/wallet/ 2>/dev/null

# Verify fixes
echo ""
echo "3. Verifying permissions..."
ls -l ${GO_CBC_ROOT}/blockchain/organizations/peerOrganizations/ecta.cecbs.et/users/Admin@ecta.cecbs.et/msp/keystore/priv_sk 2>/dev/null && echo "✅ ECTA certificates readable"
ls -la ${GO_CBC_ROOT}/api/wallet/ 2>/dev/null | head -3

echo ""
echo "✅ Permission fix complete!"
echo "Run: cd ${GO_CBC_ROOT}/api && node simple-test.js"
