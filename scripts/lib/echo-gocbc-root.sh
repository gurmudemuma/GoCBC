#!/usr/bin/env bash
# shellcheck disable=SC1091
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/load-repo-root.sh"
if [ "${1:-}" = "--check-portability" ]; then
    printf '%s|%s\n' "$GO_CBC_ROOT" "$(date -d '+2 days' -I)"
else
    echo "$GO_CBC_ROOT"
fi