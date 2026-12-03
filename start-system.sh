#!/usr/bin/env bash
# Linux/macOS/Git Bash entry point (Windows .bat wrappers in scripts/ call bash helpers).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$ROOT/start-all.sh" "$@"