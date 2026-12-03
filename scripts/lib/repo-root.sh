#!/usr/bin/env bash
# Sets GO_CBC_ROOT and PROJECT_ROOT to the repository root (portable: Linux, macOS, Git Bash).
# Usually sourced via scripts/lib/source-repo-root.sh.

if [ -n "${GO_CBC_ROOT:-}" ] && [ -f "${GO_CBC_ROOT}/start-all.sh" ]; then
  export PROJECT_ROOT="$GO_CBC_ROOT"
  return 0 2>/dev/null || exit 0
fi

_lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GO_CBC_ROOT="$(cd "$_lib_dir/../.." && pwd)"
if [ ! -f "${GO_CBC_ROOT}/start-all.sh" ]; then
  echo "GoCBC: invalid repository root: ${GO_CBC_ROOT}" >&2
  return 1 2>/dev/null || exit 1
fi
export GO_CBC_ROOT
export PROJECT_ROOT="$GO_CBC_ROOT"
return 0 2>/dev/null || exit 0