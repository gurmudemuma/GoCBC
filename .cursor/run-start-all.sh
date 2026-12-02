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

export CECBS_PREFER_HOST_API=1
export NBE_USD_BUYING_RATE="${NBE_USD_BUYING_RATE:-132.50}"
export NBE_USD_SELLING_RATE="${NBE_USD_SELLING_RATE:-133.50}"

if [ -z "${REDIS_PASSWORD:-}" ] && [ -f "$ROOT/.env" ]; then
  REDIS_PASSWORD=$(grep '^REDIS_PASSWORD=' "$ROOT/.env" | cut -d= -f2- | tr -d "\"' ")
  export REDIS_PASSWORD
fi

if command -v sg >/dev/null 2>&1 && id -nG | grep -qw docker; then
  exec sg docker -c "./start-all.sh"
fi

if docker info >/dev/null 2>&1; then
  exec ./start-all.sh
fi

exec sudo -E ./start-all.sh