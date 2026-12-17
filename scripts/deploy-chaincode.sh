#!/usr/bin/env bash
# Compatibility wrapper.
# Canonical chaincode deployment logic lives in the repository root:
#   deploy-chaincode.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec bash "$ROOT/deploy-chaincode.sh" "$@"
