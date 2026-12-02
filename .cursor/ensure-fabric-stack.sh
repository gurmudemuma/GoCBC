#!/usr/bin/env bash
set -euo pipefail

if [ -d /agent/repos/gocbc ]; then
  ROOT=/agent/repos/gocbc
elif [ -d /workspace ]; then
  ROOT=/workspace
else
  exit 1
fi

cd "$ROOT"

docker_do() {
  if docker info >/dev/null 2>&1; then
    docker "$@"
  elif command -v sg >/dev/null 2>&1 && id -nG | grep -qw docker; then
    sg docker -c "docker $(printf '%q ' "$@")"
  else
    sudo docker "$@"
  fi
}

compose_do() {
  if docker info >/dev/null 2>&1; then
    docker compose "$@"
  elif command -v sg >/dev/null 2>&1 && id -nG | grep -qw docker; then
    sg docker -c "cd $(printf '%q' "$ROOT") && docker compose $(printf '%q ' "$@")"
  else
    sudo bash -c "cd $(printf '%q' "$ROOT") && docker compose $(printf '%q ' "$@")"
  fi
}

export REDIS_PASSWORD="${REDIS_PASSWORD:-}"
if [ -z "$REDIS_PASSWORD" ] && [ -f "$ROOT/.env" ]; then
  REDIS_PASSWORD=$(grep '^REDIS_PASSWORD=' "$ROOT/.env" | cut -d= -f2- | tr -d "\"' ")
  export REDIS_PASSWORD
fi

if compose_do -f docker-compose-fabric.yml up -d --remove-orphans 2>/tmp/gocbc-compose-up.log; then
  :
elif compose_do -f docker-compose-fabric.yml start 2>/dev/null \
  && compose_do -f docker-compose-fabric.yml up -d --no-recreate; then
  echo "Recovered existing Fabric stack after compose name conflict" >&2
else
  while IFS= read -r cname; do
    [ -z "$cname" ] && continue
    docker_do start "$cname" 2>/dev/null || true
  done < <(compose_do -f docker-compose-fabric.yml ps -a --format '{{.Name}}' 2>/dev/null || true)
  compose_do -f docker-compose-fabric.yml up -d --no-recreate
fi

if [ "${CECBS_PREFER_HOST_API:-}" = "1" ] || [ "${CECBS_PREFER_HOST_API:-}" = "true" ]; then
  docker_do stop cecbs-api 2>/dev/null || true
  docker_do rm -f cecbs-api 2>/dev/null || true
fi