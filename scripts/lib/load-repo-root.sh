#!/usr/bin/env bash
# Portable repo root for any project shell script. Caller must source with:
#   _gocbc_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" ... OR source this via
#   one-liner: see scripts/lib/emit-load-repo-root.sh

_gocbc_entry="${BASH_SOURCE[1]:-${BASH_SOURCE[0]}}"
_gocbc_here="$(cd "$(dirname "$_gocbc_entry")" && pwd)"
while [ "$_gocbc_here" != "/" ]; do
  if [ -f "$_gocbc_here/scripts/lib/repo-root.sh" ]; then
    # shellcheck disable=SC1091
    . "$_gocbc_here/scripts/lib/repo-root.sh"
    return 0 2>/dev/null || exit 0
  fi
  _gocbc_here="$(dirname "$_gocbc_here")"
done
echo "GoCBC: repository root not found (expected start-all.sh under an ancestor of ${_gocbc_entry})" >&2
return 1 2>/dev/null || exit 1