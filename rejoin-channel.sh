#!/bin/bash
# Quick script to rejoin all peers to the channel after restart

# Portable repository root (Linux / macOS / Git Bash)
if [ -z "${GO_CBC_ROOT:-}" ]; then
  _gocbc_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  while [ "$_gocbc_here" != "/" ]; do
    if [ -f "$_gocbc_here/scripts/lib/repo-root.sh" ]; then
      # shellcheck disable=SC1091
      . "$_gocbc_here/scripts/lib/repo-root.sh"
      break
    fi
    _gocbc_here="$(dirname "$_gocbc_here")"
  done
  [ -n "${GO_CBC_ROOT:-}" ] || { echo "GoCBC: repository root not found" >&2; exit 1; }
fi
echo "Rejoining peers to coffeechannel..."

cd ${GO_CBC_ROOT}/blockchain

# Join each peer to the channel
for peer in ecta ecx banks nbe customs shipping; do
    echo "Joining peer0.${peer} to channel..."
    docker exec -e CORE_PEER_LOCALMSPID="${peer^^}MSP" \
                -e CORE_PEER_MSPCONFIGPATH=/etc/hyperledger/fabric/msp \
                peer0.${peer}.cecbs.et \
                peer channel join -b /etc/hyperledger/fabric/channel-artifacts/coffeechannel.block 2>&1 | grep -E "success|already|Error"
done

echo "Done! Restarting API to reconnect..."
docker restart cecbs-api

echo "✅ All peers rejoined to channel"
