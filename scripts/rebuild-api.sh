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
cd ${GO_CBC_ROOT}/api
echo "Cleaning dist folder..."
rm -rf dist
echo "Building TypeScript..."
npm run build > /tmp/api-build.log 2>&1
echo "Build exit code: $?"
echo ""
echo "Build log (last 30 lines):"
tail -30 /tmp/api-build.log
echo ""
echo "Checking if banking.js was created:"
ls -lh dist/routes/banking.js 2>&1 | head -5
