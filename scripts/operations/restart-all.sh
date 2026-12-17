#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
. "$SCRIPT_DIR/../lib/load-repo-root.sh"
exec bash "$GO_CBC_ROOT/start-system.sh" restart "$@"
