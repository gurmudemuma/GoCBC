#!/usr/bin/env bash
# Start full GoCBC stack (Linux/macOS). On Windows use Git Bash: bash start-system.sh
set -euo pipefail
_ops_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
. "$_ops_dir/../lib/load-repo-root.sh"
exec bash "$GO_CBC_ROOT/start-system.sh" "$@"