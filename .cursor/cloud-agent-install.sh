#!/usr/bin/env bash
set -euo pipefail

if [ -d /agent/repos/gocbc ]; then
  cd /agent/repos/gocbc
elif [ -d /workspace ]; then
  cd /workspace
else
  echo "GoCBC repository root not found" >&2
  exit 1
fi

export NODE_ENV=development

if [ ! -f api/.env ]; then
  cp api/.env.example api/.env
fi

JWT_VALUE=$(grep "^JWT_SECRET=" api/.env 2>/dev/null | cut -d= -f2- | tr -d "\"' " || true)
EXAMPLE_JWT=$(grep "^JWT_SECRET=" api/.env.example 2>/dev/null | cut -d= -f2- | tr -d "\"' " || true)
if [ -z "$JWT_VALUE" ] || [ "${#JWT_VALUE}" -lt 32 ] || [ "$JWT_VALUE" = "$EXAMPLE_JWT" ]; then
  sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -base64 48 | tr -d '\n')|" api/.env
fi

if ! grep -q "^REDIS_PASSWORD=" .env 2>/dev/null; then
  echo "REDIS_PASSWORD=$(openssl rand -base64 32 | tr -d '\n')" >> .env
fi

for fabric_var in FABRIC_ENABLED:true FABRIC_REQUIRED:true; do
  key="${fabric_var%%:*}"
  val="${fabric_var##*:}"
  if grep -q "^${key}=" api/.env 2>/dev/null; then
    sed -i "s|^${key}=.*|${key}=${val}|" api/.env
  else
    echo "${key}=${val}" >> api/.env
  fi
done

for bc_file in .env.blockchain.fixed .env.blockchain; do
  if [ -s "api/$bc_file" ]; then
    continue
  fi
  recovered=false
  for commit in $(git rev-list --all -- "api/$bc_file" 2>/dev/null); do
    if git cat-file -e "$commit:api/$bc_file" 2>/dev/null; then
      if git show "$commit:api/$bc_file" > "api/$bc_file" 2>/dev/null && [ -s "api/$bc_file" ]; then
        recovered=true
      else
        rm -f "api/$bc_file"
      fi
      break
    fi
  done
  if [ "$recovered" = false ]; then
    echo "warning: could not recover api/$bc_file from git history" >&2
  fi
done

(cd api && npm ci)
(cd ui && npm ci)

if [ -f chaincodes/coffee/go.mod ]; then
  (cd chaincodes/coffee && go mod download)
fi

if [ -f go.mod ]; then
  go mod download
fi

(cd api && npm run build)

echo "GoCBC install completed"