#!/usr/bin/env bash
# Quick confirmation that Linux paths and Windows/Git Bash chaincode helpers resolve the repo.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
fail=0

say() { printf '%s\n' "$*"; }
ok() { say "  OK: $*"; }
bad() { say "  FAIL: $*"; fail=$((fail + 1)); }

say "GoCBC cross-platform checks (host: $(uname -s))"
say ""

# 1. Repo root from nested script
out=$(bash "$ROOT/scripts/lib/echo-gocbc-root.sh" 2>/dev/null || true)
if [ "$out" = "$ROOT" ]; then ok "GO_CBC_ROOT from scripts/lib"; else bad "GO_CBC_ROOT mismatch (got ${out:-empty}, want $ROOT)"; fi

# 2. verify-migrations from arbitrary cwd
vm_log=$(mktemp)
(cd /tmp && bash "$ROOT/verify-migrations.sh" >"$vm_log" 2>&1) || true
if grep -q 'migration file' "$vm_log"; then
  ok "verify-migrations.sh resolves migrations from /tmp"
else
  bad "verify-migrations.sh could not resolve migration dir from /tmp"
fi
rm -f "$vm_log"
cd "$ROOT"

# 3. No hardcoded dev paths in active chaincode shell scripts
hits=$(grep -R -l '/c/goCBC\|C:/goCBC' scripts --include='*.sh' 2>/dev/null | grep -v verify-cross-platform || true)
if [ -z "$hits" ]; then ok "chaincode .sh scripts have no /c/goCBC paths"; else bad "hardcoded Windows paths remain: $hits"; fi

# 4. Syntax of key entrypoints
for f in start-all.sh start-system.sh deploy-chaincode.sh scripts/upgrade-seq2.sh; do
  if bash -n "$ROOT/$f" 2>/dev/null; then ok "bash -n $f"; else bad "bash -n $f"; fi
done

# 5. Live stack (optional — skip if API down)
if curl -fsS --max-time 3 http://127.0.0.1:3001/health >/dev/null 2>&1; then
  if bash "$ROOT/.cursor/verify-system-ready.sh"; then ok "runtime readiness"; else bad "runtime readiness"; fi
else
  say "  SKIP: API not running (start ./start-system.sh for live check)"
fi

say ""
if [ "$fail" -eq 0 ]; then
  say "Cross-platform checks passed. Linux: ./start-system.sh  |  Windows: Git Bash same, or scripts\\*.bat wrappers."
  exit 0
fi
say "$fail check(s) failed."
exit 1