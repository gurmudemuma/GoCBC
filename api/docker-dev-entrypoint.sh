#!/bin/sh
set -eu

# The API source is bind-mounted from the host, but node_modules must match
# the Linux container. The dedicated Compose volume keeps Windows npm shims
# out and persists the installed dependencies between container restarts.
lock_hash=$(node -e 'const fs=require("fs");const crypto=require("crypto");process.stdout.write(crypto.createHash("sha256").update(fs.readFileSync("package-lock.json")).digest("hex"))')
hash_file="node_modules/.gocbc-package-lock-hash"
installed_hash=$(cat "$hash_file" 2>/dev/null || true)

# Adopt a valid Linux dependency volume created by the previous Compose
# command, which installed dependencies without writing this lockfile marker.
if [ -z "$installed_hash" ] && \
   [ -x node_modules/.bin/ts-node-dev ] && \
   ! grep -q 'node.exe' node_modules/.bin/ts-node-dev; then
  printf '%s\n' "$lock_hash" > "$hash_file"
  installed_hash=$lock_hash
fi

if [ "$lock_hash" != "$installed_hash" ] || \
   [ ! -x node_modules/.bin/ts-node-dev ] || \
   { [ -f node_modules/.bin/ts-node-dev ] && grep -q 'node.exe' node_modules/.bin/ts-node-dev; }; then
  # Clean node_modules content instead of removing the mount point
  find node_modules -mindepth 1 -maxdepth 1 ! -name '.gocbc-package-lock-hash' -exec rm -rf {} + 2>/dev/null || true
  npm ci
  printf '%s\n' "$lock_hash" > "$hash_file"
fi

# Skip predev hooks inside Docker - dependencies are managed by compose
exec npx ts-node-dev --respawn --transpile-only src/server.ts
