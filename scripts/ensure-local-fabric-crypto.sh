#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ORGANIZATIONS_DIR="$ROOT/blockchain/organizations"
CRYPTO_CONFIG="$ROOT/blockchain/crypto-config.yaml"
ORDERER="blockchain/organizations/ordererOrganizations/cecbs.et/orderers/orderer.cecbs.et"
PEER_DOMAINS=(ecta.cecbs.et ecx.cecbs.et banks.cecbs.et nbe.cecbs.et customs.cecbs.et shipping.cecbs.et)

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

required_crypto_exists() {
  local root="$1"
  local peer_domain
  local path

  for path in \
    "$root/ordererOrganizations/cecbs.et/orderers/orderer.cecbs.et/msp/keystore/priv_sk" \
    "$root/ordererOrganizations/cecbs.et/orderers/orderer.cecbs.et/msp/config.yaml" \
    "$root/ordererOrganizations/cecbs.et/orderers/orderer.cecbs.et/msp/signcerts/orderer.cecbs.et-cert.pem" \
    "$root/ordererOrganizations/cecbs.et/orderers/orderer.cecbs.et/msp/tlscacerts/tlsca.cecbs.et-cert.pem" \
    "$root/ordererOrganizations/cecbs.et/orderers/orderer.cecbs.et/tls/server.crt" \
    "$root/ordererOrganizations/cecbs.et/orderers/orderer.cecbs.et/tls/server.key" \
    "$root/ordererOrganizations/cecbs.et/orderers/orderer.cecbs.et/tls/ca.crt" \
    "$root/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/msp/keystore/priv_sk" \
    "$root/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/msp/signcerts/Admin@cecbs.et-cert.pem" \
    "$root/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/tls/client.crt" \
    "$root/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/tls/ca.crt" \
    "$root/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/tls/client.key"; do
    [[ -s "$path" ]] || return 1
  done

  for index in "${!PEER_DOMAINS[@]}"; do
    peer_domain="${PEER_DOMAINS[$index]}"
    for path in \
      "$root/peerOrganizations/$peer_domain/peers/peer0.$peer_domain/msp/config.yaml" \
      "$root/peerOrganizations/$peer_domain/peers/peer0.$peer_domain/msp/signcerts/peer0.$peer_domain-cert.pem" \
      "$root/peerOrganizations/$peer_domain/peers/peer0.$peer_domain/tls/server.crt" \
      "$root/peerOrganizations/$peer_domain/peers/peer0.$peer_domain/msp/keystore/priv_sk" \
      "$root/peerOrganizations/$peer_domain/peers/peer0.$peer_domain/tls/server.key" \
      "$root/peerOrganizations/$peer_domain/peers/peer0.$peer_domain/tls/ca.crt" \
      "$root/peerOrganizations/$peer_domain/users/Admin@$peer_domain/msp/keystore/priv_sk" \
      "$root/peerOrganizations/$peer_domain/users/Admin@$peer_domain/msp/signcerts/Admin@$peer_domain-cert.pem" \
      "$root/peerOrganizations/$peer_domain/users/Admin@$peer_domain/tls/client.crt" \
      "$root/peerOrganizations/$peer_domain/users/Admin@$peer_domain/tls/ca.crt" \
      "$root/peerOrganizations/$peer_domain/users/Admin@$peer_domain/tls/client.key"; do
      [[ -s "$path" ]] || return 1
    done
  done

  while IFS= read -r -d '' key_store; do
    [[ -s "$key_store/priv_sk" ]] || return 1
  done < <(find "$root" -type d -path '*/msp/keystore' -print0)

  while IFS= read -r -d '' tls_dir; do
    if [[ -s "$tls_dir/client.crt" ]]; then
      [[ -s "$tls_dir/client.key" ]] || return 1
    fi
    if [[ -s "$tls_dir/server.crt" ]]; then
      [[ -s "$tls_dir/server.key" ]] || return 1
    fi
  done < <(find "$root" -type d -name tls -print0)
}

if required_crypto_exists "$ORGANIZATIONS_DIR"; then
  printf 'Local Fabric identities already exist and required private keys are present.\n'
  exit 0
fi

[[ -s "$CRYPTO_CONFIG" ]] || fail "Cryptogen configuration is missing: $CRYPTO_CONFIG"
command -v docker >/dev/null 2>&1 || fail 'Docker is required to generate local Fabric identities.'
docker info >/dev/null 2>&1 || fail 'Docker must be running to generate local Fabric identities.'

ledger_resources=(
  orderer.cecbs.et
  peer0.ecta.cecbs.et
  peer0.ecx.cecbs.et
  peer0.banks.cecbs.et
  peer0.nbe.cecbs.et
  peer0.customs.cecbs.et
  peer0.shipping.cecbs.et
)
for resource in "${ledger_resources[@]}"; do
  if docker ps -a --filter "name=^${resource}$" --format '{{.Names}}' | grep -Fxq "$resource" ||
    [[ -n "$(docker volume ls -q --filter "label=com.docker.compose.volume=$resource")" ]]; then
    fail "Required local private keys are missing while Fabric container/volume '$resource' exists. Restore the matching local identity backup; automatic regeneration would make the existing ledger inaccessible. Do not remove ledger volumes unless you explicitly intend to reset this development network."
  fi
done

command -v mktemp >/dev/null 2>&1 || fail 'mktemp is required to stage generated identities safely.'
stage_dir="$(mktemp -d "$ROOT/blockchain/.crypto-bootstrap.XXXXXX")" ||
  fail 'Could not create a temporary identity staging directory.'
cleanup() {
  rm -rf -- "$stage_dir"
}
trap cleanup EXIT

if command -v cygpath >/dev/null 2>&1; then
  docker_root="$(cygpath -w "$ROOT")"
  docker_stage="$(cygpath -w "$stage_dir")"
else
  docker_root="$ROOT"
  docker_stage="$stage_dir"
fi

export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'
printf 'Generating isolated local Fabric identities with Fabric Tools 2.5...\n'
if ! docker run --rm --user "$(id -u):$(id -g)" \
  -v "$docker_root:/work" -v "$docker_stage:/stage" -w /work \
  hyperledger/fabric-tools:2.5 \
  cryptogen generate --config=/work/blockchain/crypto-config.yaml --output=/stage/organizations; then
  fail 'Cryptogen failed; existing local identity files were not replaced.'
fi

generated_dir="$stage_dir/organizations"
required_crypto_exists "$generated_dir" ||
  fail 'Cryptogen completed but one or more required orderer/peer admin private keys are missing.'

find "$generated_dir" -type f \( -name 'priv_sk' -o -name '*.key' \) -exec chmod 600 {} +

previous_dir="$stage_dir/organizations.previous"
if [[ -e "$ORGANIZATIONS_DIR" ]]; then
  mv "$ORGANIZATIONS_DIR" "$previous_dir" ||
    fail 'Could not stage existing generated identity files; nothing was replaced.'
fi
if ! mv "$generated_dir" "$ORGANIZATIONS_DIR"; then
  if [[ -e "$previous_dir" ]]; then
    mv "$previous_dir" "$ORGANIZATIONS_DIR" ||
      fail 'Identity installation failed and automatic restoration of the previous directory also failed.'
  fi
  fail 'Could not install the newly generated local Fabric identities.'
fi

required_crypto_exists "$ORGANIZATIONS_DIR" ||
  fail 'Installed local Fabric identities failed their post-installation check.'
printf 'Generated fresh local Fabric identities. No existing Fabric ledger resources were present.\n'
