#!/bin/bash
# Test if chaincode works in traditional mode (non-CCAAS)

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
echo "Testing chaincode in traditional mode..."

# Temporarily rename the CCAAS package
cd ${GO_CBC_ROOT}/chaincodes/coffee
docker exec peer0.ecta.cecbs.et peer lifecycle chaincode package coffee-traditional.tar.gz \
  --path /opt/gopath/src/github.com/chaincode/coffee \
  --lang golang \
  --label coffee_traditional_1.0 2>&1

echo "Traditional packaging test complete"
