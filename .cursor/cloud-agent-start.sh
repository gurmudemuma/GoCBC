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

cd "$ROOT"

bash "$ROOT/.cursor/ensure-docker.sh"

export NBE_USD_BUYING_RATE="${NBE_USD_BUYING_RATE:-132.50}"
export NBE_USD_SELLING_RATE="${NBE_USD_SELLING_RATE:-133.50}"
if [ -z "${REDIS_PASSWORD:-}" ] && [ -f "$ROOT/.env" ]; then
  REDIS_PASSWORD=$(grep '^REDIS_PASSWORD=' "$ROOT/.env" | cut -d= -f2- | tr -d "\"' ")
  export REDIS_PASSWORD
fi

start_host_api_ui() {
  if ! curl -fsS --max-time 2 http://127.0.0.1:3001/health >/dev/null 2>&1; then
    tmux has-session -t cecbs_api 2>/dev/null || tmux new-session -d -s cecbs_api \
      "bash -lc 'cd \"$ROOT/api\" && sg docker -c \"npm run dev\" >> /tmp/cecbs-api.log 2>&1'"
  fi
  if ! curl -fsS --max-time 2 http://127.0.0.1:3000/ >/dev/null 2>&1; then
    tmux has-session -t cecbs_ui 2>/dev/null || tmux new-session -d -s cecbs_ui \
      "bash -lc 'cd \"$ROOT/ui\" && npm run dev >> /tmp/cecbs-ui.log 2>&1'"
  fi
}

mkdir -p logs

api_ok() {
  curl -fsS --max-time 3 "http://127.0.0.1:3001/health" >/dev/null 2>&1
}

ui_ok() {
  curl -fsS --max-time 3 "http://127.0.0.1:3000/" >/dev/null 2>&1
}

if api_ok && ui_ok; then
  exit 0
fi

SESSION=gocbc_startup
if tmux has-session -t "$SESSION" 2>/dev/null; then
  exit 0
fi

tmux new-session -d -s "$SESSION" "bash -lc 'exec \"$ROOT/.cursor/run-start-all.sh\" >> /tmp/cecbs-start-all.log 2>&1; echo START_ALL_EXIT=\$? >> /tmp/cecbs-start-all.log'"

for _ in $(seq 1 60); do
  if api_ok && ui_ok; then
    exit 0
  fi
  sleep 5
done

start_host_api_ui

for _ in $(seq 1 36); do
  if api_ok && ui_ok; then
    exit 0
  fi
  sleep 5
done

exit 0