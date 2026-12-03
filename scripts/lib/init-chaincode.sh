#!/usr/bin/env bash
# Chaincode/Fabric scripts: repo root + docker host path for channel-artifacts.
# Requires GO_CBC_ROOT. Sources gocbc-docker-path.sh.

# shellcheck disable=SC1091
. "$GO_CBC_ROOT/scripts/lib/gocbc-docker-path.sh"

PKG_STAGE_UNIX="$GO_CBC_ROOT/blockchain/channel-artifacts"
mkdir -p "$PKG_STAGE_UNIX"
PKG_STAGE="$(gocbc_docker_host_path "$PKG_STAGE_UNIX")"