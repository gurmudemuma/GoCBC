#!/usr/bin/env bash
# Resolve repo root from the caller script location and source repo-root.sh.
# Usage (from any project .sh file):
#   # shellcheck disable=SC1091
#   . "$(...)/source-repo-root.sh"   # see gocbc-resolve-root.sh for one-liner

_gocbc_calling_sh="${BASH_SOURCE[1]:-${BASH_SOURCE[0]}}"
_gocbc_from="$(cd "$(dirname "$_gocbc_calling_sh")" && pwd)"
while [ "$_gocbc_from" != "/" ]; do
  if [ -f "$_gocbc_from/scripts/lib/repo-root.sh" ]; then
    # shellcheck disable=SC1091
    . "$_gocbc_from/scripts/lib/repo-root.sh"
    return 0 2>/dev/null || exit 0
  fi
  _gocbc_from="$(dirname "$_gocbc_from")"
done

echo "GoCBC: scripts/lib/repo-root.sh not found above $(dirname "$_gocbc_calling_sh")" >&2
return 1 2>/dev/null || exit 1