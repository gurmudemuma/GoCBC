#!/usr/bin/env bash
set -euo pipefail

if [ -d /agent/repos/gocbc ]; then
  ROOT=/agent/repos/gocbc
elif [ -d /workspace ]; then
  ROOT=/workspace
else
  echo "GoCBC repository root not found" >&2
  exit 1
fi

# Idempotent agent boot: skip if already ready, else run the canonical bootstrap once.
if curl -fsS --max-time 3 "http://127.0.0.1:3001/health" >/dev/null 2>&1 \
  && curl -fsS --max-time 3 "http://127.0.0.1:3000/" >/dev/null 2>&1; then
  exit 0
fi

SESSION=gocbs_bootstrap
if tmux has-session -t "$SESSION" 2>/dev/null; then
  exit 0
fi

tmux new-session -d -s "$SESSION" "bash -lc 'exec \"$ROOT/.cursor/cloud-agent-bootstrap.sh\" >> /tmp/cecbs-bootstrap.log 2>&1; echo BOOTSTRAP_EXIT=\$? >> /tmp/cecbs-bootstrap.log'"

for _ in $(seq 1 120); do
  if curl -fsS --max-time 3 "http://127.0.0.1:3001/health" >/dev/null 2>&1 \
    && curl -fsS --max-time 3 "http://127.0.0.1:3000/" >/dev/null 2>&1; then
    exit 0
  fi
  sleep 10
done

exit 0